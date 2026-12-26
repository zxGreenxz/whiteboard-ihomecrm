-- Đóng nợ chỉ kết thúc việc thu tiền. Số điện đã chốt trên hóa đơn thanh lý vẫn là mốc đối soát.
-- Giữ thứ tự ưu tiên của bản 20261226023642 và loại hóa đơn hủy thông thường.
CREATE OR REPLACE FUNCTION app_private.move_out_billed_readings_v1(p_set uuid)
RETURNS TABLE(meter_id uuid, current_reading numeric, reading_code text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
  WITH handover AS (
    SELECT s.* FROM public.contract_meter_boundary_sets s WHERE s.id=p_set AND s.kind='MOVE_OUT'
  ), active AS (
    SELECT m.id,m.name,m.code,m.meter_type
    FROM handover s JOIN public.meters m ON m.organization_id=s.organization_id
      AND m.room_id=s.room_id AND m.building_id=s.building_id
    WHERE m.status='ACTIVE' AND m.deleted_at IS NULL
  ), final_readings AS (
    SELECT DISTINCT ON (r.meter_id) r.meter_id,r.current_reading,r.reading_code::text,r.created_at
    FROM handover s JOIN public.meter_readings r ON r.contract_id=s.contract_id AND r.organization_id=s.organization_id
      AND r.reading_date=s.effective_on
    JOIN active a ON a.id=r.meter_id
    WHERE r.status='APPROVED' AND r.deleted_at IS NULL AND r.reading_code LIKE 'TLY%'
      AND r.current_reading>=0 AND r.current_reading<'Infinity'::numeric
    ORDER BY r.meter_id,r.created_at DESC,r.current_reading DESC,r.id DESC
  ), billed AS (
    -- Dòng điện ghi tay không lưu meter_id. Chỉ chấp nhận đúng một dòng, một công tơ
    -- đã có lúc bàn giao và còn khớp tên. Đọc cột số, không tách số từ mô tả.
    SELECT i.invoice_number,it.description,it.previous_reading,it.current_reading,it.created_at
    FROM handover s JOIN public.contract_exit_cases e ON e.organization_id=s.organization_id
      AND e.contract_id=s.contract_id AND e.actual_move_out_on=s.effective_on AND e.state='FINALIZED'
    JOIN public.invoices i ON i.organization_id=s.organization_id AND i.contract_id=s.contract_id
      AND i.room_id=s.room_id AND i.building_id=s.building_id
      -- Khi bỏ cọc, tiền điện ở hoá đơn thu thêm, tách khỏi hoá đơn bù cọc.
      AND i.id::text=CASE WHEN e.current_kind='FORFEIT' THEN e.settlement_result #>> '{termination,extra_invoice_id}'
        ELSE e.settlement_result #>> '{termination,settlement_invoice_id}' END
      AND i.kind='SETTLEMENT' AND i.deleted_at IS NULL
      AND (i.status IN ('APPROVED','PAID','PARTIAL_PAID','OVERDUE')
        OR (i.status='CANCELLED' AND EXISTS (
          SELECT 1 FROM app_private.invoice_loss_requests r
          WHERE r.invoice_id=i.id AND r.organization_id=i.organization_id
            AND r.building_id=i.building_id AND r.room_id=i.room_id AND r.contract_id=i.contract_id
            AND r.status='APPROVED'
        )))
    JOIN public.invoice_items it ON it.organization_id=s.organization_id AND it.invoice_id=i.id
    WHERE it.type='SERVICE' AND starts_with(it.description,'Tiền điện ')
  )
  SELECT * FROM final_readings
  UNION ALL
  SELECT a.id,b.current_reading,'hoá đơn '||b.invoice_number,b.created_at
  FROM handover s CROSS JOIN active a CROSS JOIN billed b
  WHERE a.meter_type='ELECTRICITY' AND (SELECT count(*) FROM active WHERE meter_type='ELECTRICITY')=1
    AND NOT EXISTS(SELECT 1 FROM final_readings f WHERE f.meter_id=a.id)
    AND (SELECT count(*) FROM billed)=1
    AND b.previous_reading>=0 AND b.current_reading>=b.previous_reading AND b.current_reading<'Infinity'::numeric
    AND starts_with(b.description,'Tiền điện '||COALESCE(NULLIF(a.name,''),a.code)||' (')
    AND EXISTS(SELECT 1 FROM public.contract_meter_boundaries h
      WHERE h.set_id=s.id AND h.revision=1 AND h.meter_id=a.id AND h.meter_code IS NOT DISTINCT FROM a.code)
$fn$;
REVOKE ALL ON FUNCTION app_private.move_out_billed_readings_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Hóa đơn thanh lý có thể không có approved_at. Giữ hóa đơn đã đóng nợ trong danh sách
-- cần đối chiếu, kể cả khi đó là hóa đơn duy nhất và số điện nhập lại bị lệch.
CREATE OR REPLACE FUNCTION public.revise_contract_meter_boundary_set_v1(p_organization_id uuid,p_set_id uuid,p_expected_revision bigint,p_idempotency_key text,p_reason text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE s public.contract_meter_boundary_sets%ROWTYPE;h app_private.contract_meter_boundary_history%ROWTYPE;v_hash text;v_ids uuid[];v_state text;
  v_reconfirm boolean:=false;v_submitted bigint:=0;v_billed bigint:=0;v_all_match boolean:=false;v_exit_kind text;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(p_organization_id=ANY(public.my_org_ids()),false) THEN RAISE EXCEPTION 'Wrong handover organization' USING ERRCODE='42501'; END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL OR p_idempotency_key IS NULL OR p_idempotency_key!~'^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$' THEN RAISE EXCEPTION 'Correction needs a reason and request key' USING ERRCODE='22023'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_organization_id);
  SELECT * INTO s FROM public.contract_meter_boundary_sets WHERE id=p_set_id AND organization_id=p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Meter boundary not found' USING ERRCODE='42501'; END IF;
  PERFORM app_private.assert_meter_boundary_writer_v1(s.organization_id,s.building_id);
  v_hash:=md5(jsonb_build_object('set_id',s.id,'expected_revision',p_expected_revision,'reason',btrim(p_reason),'payload',p_payload)::text);
  SELECT * INTO h FROM app_private.contract_meter_boundary_history WHERE set_id=s.id AND actor_id=auth.uid() AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF h.payload_hash<>v_hash THEN RAISE EXCEPTION 'Correction key reused with different facts' USING ERRCODE='23505'; END IF;
    RETURN app_private.meter_boundary_set_response_v1(s.id);
  END IF;
  IF p_expected_revision IS NULL OR s.revision<>p_expected_revision THEN RAISE EXCEPTION 'Meter boundary changed; reload' USING ERRCODE='PT409'; END IF;
  PERFORM app_private.validate_meter_boundary_payload_v1(s.organization_id,s.room_id,s.building_id,p_payload);
  IF s.state='REVIEW' AND p_payload->>'state'='VERIFIED' THEN
    SELECT count(*)=jsonb_array_length(p_payload->'readings') AND bool_and(EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->'readings') x
        WHERE (x->>'meter_id')::uuid=b.meter_id AND (x->>'reading')::numeric=b.reading))
      INTO v_reconfirm FROM public.contract_meter_boundaries b WHERE b.set_id=s.id AND b.revision=s.revision;
    v_reconfirm:=COALESCE(v_reconfirm,false);
  END IF;
  IF s.kind='MOVE_OUT' THEN
    SELECT e.current_kind INTO v_exit_kind FROM public.contract_exit_cases e
      WHERE e.organization_id=s.organization_id AND e.contract_id=s.contract_id;
    SELECT count(*),count(billed.current_reading),COALESCE(bool_and(billed.current_reading=(x->>'reading')::numeric),false)
      INTO v_submitted,v_billed,v_all_match
      FROM jsonb_array_elements(p_payload->'readings') x
      LEFT JOIN app_private.move_out_billed_readings_v1(s.id) billed ON billed.meter_id=(x->>'meter_id')::uuid;
  END IF;
  IF v_reconfirm
    OR (s.kind='MOVE_OUT' AND p_payload->>'state'='MISSING')
    -- VERIFIED rỗng chỉ qua được validate khi phòng không có đồng hồ ACTIVE: không có số nào để lệch.
    OR (s.kind='MOVE_OUT' AND p_payload->>'state'='VERIFIED' AND v_submitted=0)
    OR (s.kind='MOVE_OUT' AND v_submitted>0 AND v_billed=v_submitted AND v_all_match)
    OR (s.kind='MOVE_OUT' AND v_billed=0 AND v_exit_kind='FORFEIT') THEN
    v_ids:=ARRAY[]::uuid[];
    v_state:=p_payload->>'state';
  ELSE
    SELECT COALESCE(array_agg(DISTINCT x.id ORDER BY x.id),ARRAY[]::uuid[]) INTO v_ids FROM (
      SELECT i.id FROM public.invoices i WHERE organization_id=s.organization_id AND contract_id=s.contract_id AND deleted_at IS NULL AND billing_month>=to_char(s.effective_on,'YYYY-MM')
        AND (approved_at IS NOT NULL OR status::text IN ('APPROVED','OVERDUE','PARTIAL_PAID','PAID','ISSUED')
          OR (s.kind='MOVE_OUT' AND i.kind='SETTLEMENT' AND i.status='CANCELLED' AND EXISTS (
            SELECT 1 FROM app_private.invoice_loss_requests r
            WHERE r.invoice_id=i.id AND r.organization_id=i.organization_id
              AND r.building_id=i.building_id AND r.room_id=i.room_id AND r.contract_id=i.contract_id
              AND r.status='APPROVED'
          )))
      UNION SELECT unnest(s.affected_invoice_ids)) x;
    v_state:=CASE WHEN cardinality(v_ids)>0 OR s.state='REVIEW' THEN 'REVIEW' ELSE p_payload->>'state' END;
  END IF;
  INSERT INTO app_private.contract_meter_boundary_history(set_id,revision,actor_id,reason,idempotency_key,payload_hash,before_snapshot,requested_payload)
    VALUES(s.id,s.revision+1,auth.uid(),btrim(p_reason),p_idempotency_key,v_hash,app_private.meter_boundary_set_response_v1(s.id),p_payload);
  UPDATE public.contract_meter_boundary_sets SET revision=revision+1,state=v_state,reason=CASE WHEN v_state='VERIFIED' THEN NULL ELSE btrim(p_reason) END,
    affected_invoice_ids=v_ids,updated_at=clock_timestamp() WHERE id=s.id;
  PERFORM app_private.insert_meter_boundary_revision_v1(s.id,p_payload);
  RETURN app_private.meter_boundary_set_response_v1(s.id);
END $fn$;

REVOKE ALL ON FUNCTION public.revise_contract_meter_boundary_set_v1(uuid,uuid,bigint,text,text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.revise_contract_meter_boundary_set_v1(uuid,uuid,bigint,text,text,jsonb) TO authenticated;
