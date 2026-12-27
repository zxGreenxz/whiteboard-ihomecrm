-- Quyết toán sau khi đã ghi điện kỳ sau: sổ có thể thiếu TLY dù hoá đơn đã tính điện.
-- Chỉ đọc số đã chốt. Không ghi ngược vào sổ tháng, không đổi hoá đơn hoặc mốc cũ.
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
      AND i.status IN ('APPROVED','PAID','PARTIAL_PAID','OVERDUE')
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

-- Hiện số tham chiếu để người phụ trách kiểm tra mốc cũ trước khi sửa, không tự ghi đè.
CREATE OR REPLACE FUNCTION app_private.meter_boundary_set_response_v1(p_set uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
  SELECT jsonb_build_object('id',s.id,'organization_id',s.organization_id,'building_id',s.building_id,'room_id',s.room_id,'contract_id',s.contract_id,
    'kind',s.kind,'effective_on',s.effective_on,'state',s.state,'revision',s.revision,'reason',s.reason,'recorded_by',s.recorded_by,
    'created_at',s.created_at,'updated_at',s.updated_at,'affected_invoice_ids',s.affected_invoice_ids,
    'readings',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',b.id,'meter_id',b.meter_id,'meter_code',b.meter_code,'meter_type',b.meter_type,
      'settlement_reading',CASE WHEN s.kind='MOVE_OUT' AND s.state IN ('REVIEW','MISSING') THEN
        (SELECT f.current_reading FROM app_private.move_out_billed_readings_v1(s.id) f WHERE f.meter_id=b.meter_id) END,
      'reading',b.reading,'measured_at',b.measured_at,'evidence',b.evidence,'state',b.state,'recorded_by',b.recorded_by,'recorded_at',b.recorded_at)
      ORDER BY b.measured_at NULLS LAST,b.meter_id,b.id) FROM public.contract_meter_boundaries b WHERE b.set_id=s.id AND b.revision=s.revision),'[]'::jsonb),
    'history',COALESCE((SELECT jsonb_agg(jsonb_build_object('revision',h.revision,'reason',h.reason,'changed_by',h.actor_id,'changed_at',h.changed_at) ORDER BY h.revision)
      FROM app_private.contract_meter_boundary_history h WHERE h.set_id=s.id),'[]'::jsonb))
  FROM public.contract_meter_boundary_sets s WHERE s.id=p_set
$fn$;

-- Giữ nguyên khoá, lịch sử, giới hạn giờ và điều kiện đủ tất cả đồng hồ của 20261008025958.
CREATE OR REPLACE FUNCTION app_private.sync_move_out_boundary_from_final_reading_v1(p_set_id uuid,
  p_reason text DEFAULT 'Lấy từ chỉ số chốt khi quyết toán')
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE s public.contract_meter_boundary_sets%ROWTYPE; v_actor uuid:=auth.uid(); v_payload jsonb;
  v_meters bigint; v_covered bigint; v_day_end timestamptz;
BEGIN
  -- Lịch sử mốc bắt buộc có người ghi; không có phiên đăng nhập thì để nguyên.
  IF v_actor IS NULL THEN RETURN false; END IF;
  SELECT * INTO s FROM public.contract_meter_boundary_sets WHERE id=p_set_id FOR UPDATE;
  IF NOT FOUND OR s.kind<>'MOVE_OUT' OR s.state<>'MISSING' THEN RETURN false; END IF;
  -- Chỉ số chốt chỉ là số đã tính tiền khi hồ sơ đã quyết toán; còn chờ thì để quyết toán quyết.
  IF NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e
    WHERE e.organization_id=s.organization_id AND e.contract_id=s.contract_id AND e.state='FINALIZED') THEN RETURN false; END IF;
  -- Giờ đo không biết chính xác: lấy lúc ghi chỉ số chốt, không muộn hơn cuối ngày trả phòng.
  v_day_end:=LEAST(clock_timestamp(),((s.effective_on+1)::timestamp AT TIME ZONE app_private.org_timezone_v1(s.organization_id))-interval '1 second');
  WITH active AS (
    SELECT m.id FROM public.meters m
    WHERE m.organization_id=s.organization_id AND m.room_id=s.room_id AND m.building_id=s.building_id
      AND m.status='ACTIVE' AND m.deleted_at IS NULL
  )
  SELECT (SELECT count(*) FROM active),count(f.meter_id),
    jsonb_build_object('state','VERIFIED','reason',NULL,'readings',COALESCE(jsonb_agg(jsonb_build_object(
      'meter_id',f.meter_id,'reading',f.current_reading,'measured_at',LEAST(f.created_at,v_day_end),
      'evidence','Chỉ số chốt khi quyết toán '||COALESCE(f.reading_code,'')) ORDER BY f.meter_id),'[]'::jsonb))
  INTO v_meters,v_covered,v_payload FROM app_private.move_out_billed_readings_v1(s.id) f;
  IF v_meters=0 OR v_covered<>v_meters THEN RETURN false; END IF;
  -- Khoá bắt đầu bằng "~": regex khoá của revise không cho, nên không ai chiếm trước được.
  INSERT INTO app_private.contract_meter_boundary_history(set_id,revision,actor_id,reason,idempotency_key,payload_hash,before_snapshot,requested_payload)
    VALUES(s.id,s.revision+1,v_actor,COALESCE(NULLIF(btrim(p_reason),''),'Lấy từ chỉ số chốt khi quyết toán'),
      '~final-reading-sync:'||s.id::text||':'||(s.revision+1)::text,
      md5(v_payload::text),app_private.meter_boundary_set_response_v1(s.id),v_payload);
  UPDATE public.contract_meter_boundary_sets SET revision=revision+1,state='VERIFIED',reason=NULL,updated_at=clock_timestamp() WHERE id=s.id;
  PERFORM app_private.insert_meter_boundary_revision_v1(s.id,v_payload);
  RETURN true;
END $fn$;

-- Sửa mốc dùng cùng nguồn với bước tự chốt. Giữ quyền, kiểm phiên bản và xác nhận thủ công.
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
      SELECT id FROM public.invoices WHERE organization_id=s.organization_id AND contract_id=s.contract_id AND deleted_at IS NULL AND billing_month>=to_char(s.effective_on,'YYYY-MM')
        AND (approved_at IS NOT NULL OR status::text IN ('APPROVED','OVERDUE','PARTIAL_PAID','PAID','ISSUED'))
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

REVOKE ALL ON FUNCTION app_private.meter_boundary_set_response_v1(uuid),
  app_private.sync_move_out_boundary_from_final_reading_v1(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.revise_contract_meter_boundary_set_v1(uuid,uuid,bigint,text,text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.revise_contract_meter_boundary_set_v1(uuid,uuid,bigint,text,text,jsonb) TO authenticated;
