-- Phần C. Chỉ thao tác của chủ có đủ bản trước và sau mới được mở các chốt bất biến.
CREATE TABLE IF NOT EXISTS app_private.forfeit_reversal_gate (
  txid bigint PRIMARY KEY, actor uuid NOT NULL, snapshot_id uuid NOT NULL,
  contract_id uuid NOT NULL, case_id uuid, termination_id uuid NOT NULL, meter_set uuid, revenue uuid, offset_id uuid
);
CREATE TABLE IF NOT EXISTS app_private.forfeit_reversal_archive (
  snapshot_id uuid PRIMARY KEY, organization_id uuid NOT NULL, contract_id uuid NOT NULL, actor_id uuid NOT NULL,
  case_id uuid, reason text NOT NULL, request_key text NOT NULL, archived_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  termination_row jsonb NOT NULL, authorization_row jsonb, exit_case_row jsonb, resident_events jsonb NOT NULL, result jsonb NOT NULL,
  UNIQUE(organization_id,actor_id,request_key)
);
ALTER TABLE app_private.forfeit_reversal_gate ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.forfeit_reversal_archive ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.forfeit_reversal_gate,app_private.forfeit_reversal_archive FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.forfeit_unchanged_after_reversal_v1(p_case uuid,p_kind text,p_id uuid,p_stamp timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT EXISTS(SELECT 1 FROM app_private.contract_forfeit_snapshots x WHERE x.case_id=p_case AND x.reversed_at IS NOT NULL
    AND (x.reversal_data->p_kind->>p_id::text)::timestamptz=p_stamp)
$function$;
REVOKE ALL ON FUNCTION app_private.forfeit_unchanged_after_reversal_v1(uuid,text,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Giữ nguyên các giá trị đã chụp nhưng bỏ qua cột được thêm sau đó.
-- Với tập dòng theo id, vẫn phải có đúng các id cũ, kể cả khi tập ban đầu trống.
CREATE OR REPLACE FUNCTION app_private.forfeit_snapshot_changed_v1(
  p_old jsonb, p_now jsonb, p_many boolean DEFAULT false, p_ignore text[] DEFAULT '{}')
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN p_old IS NOT DISTINCT FROM p_now THEN false
    WHEN jsonb_typeof(p_old) IS DISTINCT FROM 'object' OR jsonb_typeof(p_now) IS DISTINCT FROM 'object' THEN true
    ELSE EXISTS (
      SELECT FROM jsonb_each(CASE WHEN p_many THEN p_old ELSE jsonb_build_object('row',p_old) END) o
      FULL JOIN jsonb_each(CASE WHEN p_many THEN p_now ELSE jsonb_build_object('row',p_now) END) n USING(key)
      WHERE o.key IS NULL OR n.key IS NULL OR EXISTS (
        SELECT FROM jsonb_each(o.value - p_ignore) field WHERE n.value->field.key IS DISTINCT FROM field.value
      )
    ) END
$function$;
REVOKE ALL ON FUNCTION app_private.forfeit_snapshot_changed_v1(jsonb,jsonb,boolean,text[]) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.reverse_contract_forfeit_v1(p_contract_id uuid,p_reason text,p_key text,p_check_only boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog' SET lock_timeout TO '3s'
AS $function$
DECLARE
  actor uuid:=auth.uid(); org uuid; reason text:=btrim(p_reason); key_value text:=btrim(p_key);
  c public.contracts%ROWTYPE; room public.rooms%ROWTYPE; e public.contract_exit_cases%ROWTYPE;
  snap app_private.contract_forfeit_snapshots%ROWTYPE; prev app_private.forfeit_reversal_archive%ROWTYPE;
  before_row jsonb; after_row jsonb; live jsonb; old_case public.contract_exit_cases%ROWTYPE;
  old_room public.rooms%ROWTYPE; old_contract public.contracts%ROWTYPE; old_meter public.contract_meter_boundary_sets%ROWTYPE;
  inv public.invoices%ROWTYPE; old_inv public.invoices%ROWTYPE; ie public.income_expenses%ROWTYPE;
  rec record; rev uuid; off_id uuid; term uuid; v_boundary_set_id uuid; settlement uuid; extra uuid;
  invoice_ids uuid[]; voucher_ids uuid[]; immediate boolean; dep numeric; failure text;
  original_voucher jsonb; discard_meter boolean; restore_meter boolean; reversed_lots text[]; restored_deposit numeric;
  debts jsonb:='[]'; result_row jsonb; touched jsonb; residents jsonb; bills jsonb; stamps jsonb;
BEGIN
  SELECT organization_id INTO org FROM public.contracts WHERE id=p_contract_id AND deleted_at IS NULL;
  IF actor IS NULL OR org IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false)
    OR NOT coalesce(app_private.ie_actor_is_company_owner_v1(org,actor),false) THEN
    RAISE EXCEPTION 'Chỉ chủ lùi được bỏ cọc' USING ERRCODE='42501';
  END IF;
  IF p_check_only IS NULL OR (NOT p_check_only AND (reason IS NULL OR length(reason) NOT BETWEEN 1 AND 1000
    OR reason !~ '[^[:space:]]' OR key_value IS NULL OR key_value !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$')) THEN
    RAISE EXCEPTION 'Cần ghi lý do và mã lần lùi bỏ cọc.' USING ERRCODE='22023';
  END IF;
  IF NOT p_check_only THEN
    PERFORM app_private.lock_org_for_decision_v1(org);
    PERFORM 1 FROM public.contracts WHERE id=p_contract_id AND organization_id=org FOR UPDATE;
    SELECT * INTO prev FROM app_private.forfeit_reversal_archive
      WHERE organization_id=org AND actor_id=actor AND request_key=key_value;
    IF FOUND THEN
      IF prev.contract_id<>p_contract_id OR prev.reason<>reason THEN
        RAISE EXCEPTION 'Mã lùi bỏ cọc đã dùng cho nội dung khác.' USING ERRCODE='23505';
      END IF;
      RETURN prev.result;
    END IF;
  END IF;
  SELECT * INTO STRICT c FROM public.contracts WHERE id=p_contract_id AND organization_id=org AND deleted_at IS NULL;
  SELECT * INTO snap FROM app_private.contract_forfeit_snapshots
    WHERE organization_id=org AND contract_id=c.id AND reversed_at IS NULL;
  IF NOT FOUND AND EXISTS(SELECT 1 FROM app_private.contract_forfeit_snapshots
     WHERE organization_id=org AND contract_id=c.id AND reversed_at IS NOT NULL)
     AND NOT EXISTS(SELECT 1 FROM public.contract_terminations WHERE contract_id=c.id) THEN
    RAISE EXCEPTION 'Lần bỏ cọc này đã được lùi rồi.'
      USING ERRCODE='PT409',HINT='job_rule:forfeit_already_reversed';
  END IF;
  IF snap.after_state IS NULL THEN
    RAISE EXCEPTION 'Lần bỏ cọc này có trước bản mới, máy không giữ số cũ để lùi.' USING ERRCODE='55000';
  END IF;
  IF NOT p_check_only AND ((key_value LIKE 'undo:%' AND split_part(key_value,':',2)<>snap.id::text)
    OR (key_value LIKE 'cancel:%' AND split_part(key_value,':',2) IS DISTINCT FROM snap.after_state#>>'{pair,revenue_voucher_id}'
      AND split_part(key_value,':',2) IS DISTINCT FROM snap.after_state#>>'{pair,offset_voucher_id}')) THEN
    RAISE EXCEPTION 'Lần bỏ cọc đã đổi. Đóng rồi xem lại trước khi xác nhận.' USING ERRCODE='55000';
  END IF;
  before_row:=snap.before_state; after_row:=snap.after_state;
  old_contract:=jsonb_populate_record(NULL::public.contracts,before_row->'contract');
  old_room:=jsonb_populate_record(NULL::public.rooms,before_row->'room');
  IF snap.case_id IS NOT NULL THEN old_case:=jsonb_populate_record(NULL::public.contract_exit_cases,before_row->'exit_case'); END IF;
  immediate:=snap.case_id IS NULL OR old_case.settlement_mode='IMMEDIATE';
  dep:=coalesce((snap.writer_result#>>'{termination,forfeit_amount}')::numeric,0);
  rev:=(after_row#>>'{pair,revenue_voucher_id}')::uuid;
  off_id:=(after_row#>>'{pair,offset_voucher_id}')::uuid;
  term:=(after_row#>>'{termination,id}')::uuid;
  settlement:=(snap.writer_result#>>'{termination,settlement_invoice_id}')::uuid;
  extra:=(snap.writer_result#>>'{termination,extra_invoice_id}')::uuid;
  v_boundary_set_id:=(after_row#>>'{meter,id}')::uuid;
  IF term IS NULL OR (dep>0 AND (rev IS NULL OR off_id IS NULL OR settlement IS NULL
      OR NOT ((after_row->'vouchers') ? rev::text AND (after_row->'vouchers') ? off_id::text)
      OR NOT ((after_row->'invoices') ? settlement::text)))
      OR (extra IS NOT NULL AND NOT ((after_row->'invoices') ? extra::text)) THEN
    RAISE EXCEPTION 'Thiếu chứng từ gốc, chưa thể lùi bỏ cọc.' USING ERRCODE='55000';
  END IF;
  SELECT coalesce(array_agg(x.key::uuid),'{}') INTO invoice_ids FROM jsonb_each(after_row->'invoices') x
    WHERE (before_row->'invoices'->x.key) IS DISTINCT FROM x.value;
  SELECT coalesce(array_agg(x.key::uuid),'{}') INTO voucher_ids FROM jsonb_each(after_row->'vouchers') x
    WHERE x.key::uuid IN (rev,off_id) OR (x.value->>'type'='INCOME' AND x.value->>'approval_status'='APPROVED'
      AND x.value->>'deleted_at' IS NULL AND coalesce(x.value->>'system_source','') NOT LIKE 'termination.forfeit%');
  IF NOT p_check_only THEN
    PERFORM 1 FROM app_private.contract_forfeit_snapshots WHERE id=snap.id FOR UPDATE;
    PERFORM 1 FROM public.contract_exit_cases WHERE id=snap.case_id FOR UPDATE;
    PERFORM 1 FROM public.rooms WHERE id=old_room.id FOR UPDATE;
    PERFORM 1 FROM public.invoices WHERE id=ANY(invoice_ids) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.income_expenses WHERE id=ANY(voucher_ids) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.contract_meter_boundary_sets WHERE id=v_boundary_set_id FOR UPDATE;
    PERFORM 1 FROM public.meter_readings m WHERE m.contract_id=c.id AND m.reading_code LIKE 'TLY%' ORDER BY m.id FOR UPDATE;
    PERFORM 1 FROM public.room_pass_listings p WHERE p.room_id=old_room.id ORDER BY p.id FOR UPDATE;
    PERFORM 1 FROM public.customer_credit_lots l WHERE l.contract_id=c.id ORDER BY l.id FOR UPDATE;
  END IF;
  SELECT * INTO STRICT room FROM public.rooms WHERE id=old_room.id AND organization_id=org;
  IF c.room_id<>room.id OR EXISTS(SELECT 1 FROM public.contracts x WHERE x.room_id=room.id AND x.id<>c.id AND x.deleted_at IS NULL
     AND (x.status IN ('ACTIVE','EXTENDED') OR x.created_at>=coalesce(old_case.created_at,snap.captured_at))) THEN
    RAISE EXCEPTION 'Phòng đã có hợp đồng mới, không lùi bỏ cọc được.' USING ERRCODE='55000';
  END IF;
  IF EXISTS(SELECT 1 FROM public.room_next_claims n
       WHERE n.organization_id=org AND n.room_id=room.id AND n.status='LIVE')
     OR EXISTS(SELECT 1 FROM public.room_reservation_holds h
    WHERE h.organization_id=org AND h.room_id=room.id AND h.contract_id IS NULL
      AND h.status IN ('PENDING_APPROVAL','APPROVED') AND h.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Phòng đã có khách giữ chỗ, không lùi bỏ cọc được.'
      USING ERRCODE='PT409',HINT='job_rule:forfeit_room_reserved';
  END IF;
  IF EXISTS(SELECT 1 FROM public.contract_transfer_links l WHERE l.old_exit_case_id=snap.case_id) THEN
    RAISE EXCEPTION 'Đã chuyển hợp đồng cho khách khác, không lùi bỏ cọc được.' USING ERRCODE='55000';
  END IF;
  live:=app_private.contract_forfeit_state_v1(org,c.id);
  IF app_private.forfeit_snapshot_changed_v1(after_row->'termination',live->'termination')
    OR app_private.forfeit_snapshot_changed_v1(after_row->'pair',live->'pair')
    OR app_private.forfeit_snapshot_changed_v1(after_row->'exit_case',live->'exit_case')
    OR app_private.forfeit_snapshot_changed_v1(after_row->'kind_history',live->'kind_history',true) THEN
    RAISE EXCEPTION 'Hồ sơ hoặc cặp phiếu bỏ cọc đã thay đổi.' USING ERRCODE='55000';
  END IF;
  FOR rec IN SELECT unnest(invoice_ids) AS id LOOP
    SELECT * INTO inv FROM public.invoices WHERE id=rec.id AND organization_id=org AND contract_id=c.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Hoá đơn đã thay đổi, không lùi được.' USING ERRCODE='55000'; END IF;
    IF EXISTS(SELECT 1 FROM app_private.invoice_loss_requests x WHERE x.invoice_id=inv.id AND x.status='APPROVED') THEN
      RAISE EXCEPTION 'Hoá đơn % đã đóng nợ không thu hồi được.',inv.invoice_number USING ERRCODE='55000';
    END IF;
    IF inv.id=extra AND coalesce(inv.paid_amount,0)<>0 THEN
      RAISE EXCEPTION 'Hoá đơn thu thêm % đã thu tiền. Hoàn tác lần thu trước.',inv.invoice_number USING ERRCODE='55000';
    END IF;
    -- Lịch quá hạn và thao tác hoàn thu có thể đổi trạng thái, thời điểm cập nhật.
    old_inv:=jsonb_populate_record(NULL::public.invoices,after_row->'invoices'->inv.id::text);
    IF (inv.total_amount,inv.paid_amount,inv.deleted_at) IS DISTINCT FROM
          (old_inv.total_amount,old_inv.paid_amount,old_inv.deleted_at)
       OR ((inv.status='CANCELLED') IS DISTINCT FROM (old_inv.status='CANCELLED')
           AND NOT (inv.id IS NOT DISTINCT FROM extra AND inv.status='CANCELLED' AND coalesce(inv.paid_amount,0)=0)) THEN
      RAISE EXCEPTION 'Hoá đơn % đã thay đổi sau khi bỏ cọc.',inv.invoice_number USING ERRCODE='55000';
    END IF;
    IF app_private.profit_month_locked_v1(room.building_id,(inv.billing_month||'-01')::date) THEN
      RAISE EXCEPTION 'Tháng của hoá đơn % đã chốt.',inv.invoice_number USING ERRCODE='55000';
    END IF;
    IF before_row->'invoices' ? inv.id::text THEN
      old_inv:=jsonb_populate_record(NULL::public.invoices,before_row->'invoices'->inv.id::text);
      debts:=debts||jsonb_build_array(jsonb_build_object('id',inv.id,'code',inv.invoice_number,
        'due',greatest(0,old_inv.total_amount-coalesce(old_inv.paid_amount,0))));
    ELSIF inv.id IS DISTINCT FROM settlement AND inv.id IS DISTINCT FROM extra THEN
      RAISE EXCEPTION 'Không xác định được nguồn hoá đơn %.',inv.invoice_number USING ERRCODE='55000';
    END IF;
  END LOOP;
  FOR rec IN SELECT unnest(voucher_ids) AS id LOOP
    original_voucher:=after_row->'vouchers'->rec.id::text;
    SELECT * INTO ie FROM public.income_expenses WHERE id=rec.id AND organization_id=org;
    -- Đổi sổ, bàn giao, kiểm, ghi chú và KQKD không đổi số cọc hay hiệu lực phiếu.
    IF NOT FOUND OR ie.deleted_at IS NOT NULL OR ie.approval_status<>'APPROVED'
       OR ((original_voucher->>'posting_status') IS DISTINCT FROM 'REVERSED'
           AND (ie.posting_status='REVERSED' OR EXISTS (
             SELECT 1 FROM public.income_expenses x WHERE x.organization_id=org
               AND x.reversal_of_income_expense_id=ie.id AND x.deleted_at IS NULL AND x.approval_status='APPROVED')))
       OR EXISTS (SELECT 1 FROM unnest(ARRAY['type','approval_status','deleted_at','total_amount','change_amount',
            'rounding_amount','contract_id','system_source']) field
          WHERE original_voucher ? field AND to_jsonb(ie)->field IS DISTINCT FROM original_voucher->field) THEN
      RAISE EXCEPTION 'Phiếu cọc gốc hoặc cặp bỏ cọc đã huỷ hay đã thay đổi.' USING ERRCODE='55000';
    END IF;
    IF ie.id IN (rev,off_id) THEN
      failure:=app_private.thu_chi_khoa_ky_v1(ie,'lùi bỏ cọc');
      IF failure IS NOT NULL THEN RAISE EXCEPTION '%',failure USING ERRCODE='55000'; END IF;
      IF ie.voucher_date<=app_private.cashbook_closed_through_v1(ie.account_id) THEN
        RAISE EXCEPTION 'Sổ của phiếu % đã chốt.',ie.code USING ERRCODE='55000';
      END IF;
    END IF;
  END LOOP;
  -- Bộ đã có từ lúc báo đi mà quyết toán không đụng tới phải giữ cả số bổ sung về sau.
  restore_meter:=before_row->'meter' IS DISTINCT FROM after_row->'meter';
  discard_meter:=before_row#>>'{meter,id}' IS NULL AND v_boundary_set_id IS NOT NULL
    AND live#>>'{meter,id}'=v_boundary_set_id::text;
  -- Dòng TLY mới sẽ bị gỡ. Đổi ghi chú hoặc ảnh không làm thay đổi số chốt.
  IF EXISTS (
    SELECT 1 FROM jsonb_each(after_row->'readings') a FULL JOIN jsonb_each(live->'readings') n USING(key)
    WHERE a.key IS NULL OR n.key IS NULL OR CASE WHEN before_row->'readings' ? a.key
      THEN app_private.forfeit_snapshot_changed_v1(a.value,n.value)
      ELSE EXISTS (SELECT 1 FROM unnest(ARRAY['previous_reading','current_reading','meter_id','status']) field
        WHERE a.value ? field AND n.value->field IS DISTINCT FROM a.value->field)
    END)
    OR (restore_meter AND (live#>>'{meter,id}' IS DISTINCT FROM after_row#>>'{meter,id}'
      OR (NOT discard_meter AND (
         app_private.forfeit_snapshot_changed_v1(after_row->'meter',live->'meter')
         OR app_private.forfeit_snapshot_changed_v1(after_row->'boundaries',live->'boundaries',true)
         OR app_private.forfeit_snapshot_changed_v1(after_row->'revisions',live->'revisions',true))))) THEN
    RAISE EXCEPTION 'Mốc điện nước đã thay đổi, không lùi được.' USING ERRCODE='55000';
  END IF;
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['status','room_id','tenant_id','parent_contract_id','actual_end_date',
        'start_date','end_date','expected_move_out_date','rent_price','total_deposit','deposit_paid','notes','deleted_at']) field
      WHERE live->'contract'->field IS DISTINCT FROM after_row->'contract'->field)
    OR (immediate AND (room.status::text IS DISTINCT FROM after_row#>>'{room,status}'
      OR live#>'{room,deleted_at}' IS DISTINCT FROM after_row#>'{room,deleted_at}'
      OR app_private.forfeit_snapshot_changed_v1(after_row->'listings',live->'listings',true,ARRAY['updated_at']))) THEN
    RAISE EXCEPTION 'Hợp đồng, phòng hoặc tin sang nhượng đã đổi sau khi bỏ cọc.' USING ERRCODE='55000';
  END IF;
  -- Chỉ bỏ qua khoản phát sinh sau lúc chụp và đã hoàn tác hết, không lọc khoản cũ.
  reversed_lots:=ARRAY(SELECT x.key FROM jsonb_each(live->'lots') x
    WHERE NOT (after_row->'lots' ? x.key) AND NOT (before_row->'lots' ? x.key)
      AND x.value->>'status'='REVERSED' AND (x.value->>'remaining_amount')::numeric=0);
  IF app_private.forfeit_snapshot_changed_v1(after_row->'lots',(live->'lots')-reversed_lots,true) THEN
    RAISE EXCEPTION 'Tiền dư đã thay đổi sau khi bỏ cọc, cần đối chiếu.' USING ERRCODE='55000';
  END IF;
  -- Như contract_deposit_paid_derived nhưng loại đúng cặp sắp huỷ trước khi cộng.
  -- Cộng ngược vào số đã chặn dưới ở 0 sẽ bỏ sót phiếu hoàn cọc phát sinh sau đó.
  WITH contract_vouchers AS (
    SELECT v.id FROM public.income_expenses v WHERE v.contract_id=c.id
    UNION
    SELECT l.income_expense_id FROM public.contract_deposit_links l WHERE l.contract_id=c.id
  )
  SELECT greatest(coalesce(sum((CASE WHEN v.type='EXPENSE' THEN -1 ELSE 1 END)
         *coalesce(i.amount,i.unit_price*i.quantity)),0),0)::numeric(15,2) INTO restored_deposit
    FROM contract_vouchers cv JOIN public.income_expenses v ON v.id=cv.id
    JOIN public.income_expense_items i ON i.income_expense_id=v.id
    WHERE v.organization_id=org AND v.approval_status='APPROVED' AND v.deleted_at IS NULL
      AND i.accounting_class='DEPOSIT' AND v.id IS DISTINCT FROM rev AND v.id IS DISTINCT FROM off_id;
  IF restored_deposit IS DISTINCT FROM old_contract.deposit_paid THEN
    RAISE EXCEPTION 'Cọc gốc chưa khớp, không thể lùi bỏ cọc.' USING ERRCODE='55000';
  END IF;
  result_row:=jsonb_build_object('contractId',c.id,'snapshotId',snap.id,'deposit',dep,'revenue',dep,'debts',debts,
    'immediate',immediate,'credit',coalesce((snap.writer_result#>>'{credit,applied_amount}')::numeric,0),'checkOnly',p_check_only);
  IF p_check_only THEN RETURN result_row; END IF;
  INSERT INTO app_private.forfeit_reversal_gate VALUES(txid_current(),actor,snap.id,c.id,snap.case_id,term,v_boundary_set_id,rev,off_id);
  IF rev IS NOT NULL THEN
    PERFORM public.set_termination_forfeit_status_v1(rev,'CANCELLED');
    INSERT INTO app_private.income_expense_cancellations
      (income_expense_id,organization_id,cancelled_by,cancel_reason,cancellation_kind,created_at_snap,approved_at_snap,amount_snap,cashbook_snap)
    SELECT v.id,org,actor,reason,'CANCELLED_UNPOSTED',v.created_at,(after_row->'vouchers'->v.id::text->>'approved_at')::timestamptz,v.total_amount,v.account_id
      FROM public.income_expenses v WHERE v.id IN (rev,off_id) AND v.approval_status='CANCELLED';
    IF (SELECT count(*) FROM app_private.income_expense_cancellations x WHERE x.income_expense_id IN(rev,off_id))<>2 THEN
      RAISE EXCEPTION 'Chưa huỷ đủ hai phiếu bỏ cọc.' USING ERRCODE='55000';
    END IF;
  END IF;
  PERFORM app_private.begin_accounting_chain_write_v1();
  UPDATE public.invoices SET status='CANCELLED',updated_at=clock_timestamp()
    WHERE id IN (settlement,extra) AND organization_id=org AND contract_id=c.id AND status<>'CANCELLED';
  FOR old_inv IN SELECT * FROM jsonb_populate_recordset(NULL::public.invoices,coalesce((
    SELECT jsonb_agg(x.value) FROM jsonb_each(before_row->'invoices') x WHERE x.key::uuid=ANY(invoice_ids)),'[]')) LOOP
    UPDATE public.invoices SET total_amount=old_inv.total_amount,status=old_inv.status,notes=old_inv.notes,updated_at=clock_timestamp()
      WHERE id=old_inv.id AND contract_id=c.id AND organization_id=org;
    PERFORM public.recompute_invoice_for_id(old_inv.id);
  END LOOP;
  PERFORM app_private.end_accounting_chain_write_v1();
  DELETE FROM public.meter_readings m WHERE m.contract_id=c.id AND (after_row->'readings' ? m.id::text)
    AND NOT (before_row->'readings' ? m.id::text);
  IF restore_meter AND v_boundary_set_id IS NOT NULL THEN
    DELETE FROM public.contract_meter_boundaries b WHERE b.set_id=v_boundary_set_id AND NOT (before_row->'boundaries' ? b.id::text);
    DELETE FROM app_private.contract_meter_boundary_history h WHERE h.set_id=v_boundary_set_id AND NOT (before_row->'revisions' ? h.revision::text);
    IF before_row#>>'{meter,id}' IS NULL THEN
      DELETE FROM public.contract_meter_boundary_sets WHERE id=v_boundary_set_id;
    ELSE
      old_meter:=jsonb_populate_record(NULL::public.contract_meter_boundary_sets,before_row->'meter');
      UPDATE public.contract_meter_boundary_sets SET state=old_meter.state,revision=old_meter.revision,reason=old_meter.reason,
        affected_invoice_ids=old_meter.affected_invoice_ids,updated_at=old_meter.updated_at WHERE id=v_boundary_set_id;
    END IF;
  END IF;
  FOR rec IN SELECT a.id FROM public.customer_credit_applications a
      JOIN jsonb_array_elements(snap.writer_result#>'{credit,applications}') x ON a.id=(x.value->>'application_id')::uuid
     WHERE a.organization_id=org AND a.application_kind='FORFEIT' AND a.reversed_at IS NULL
     ORDER BY a.applied_at DESC,a.id DESC FOR UPDATE OF a LOOP
    PERFORM app_private.reverse_customer_credit_application_lifo_v1(actor,rec.id,left('Lùi bỏ cọc: '||reason,1000),'undo-forfeit:'||snap.id||':'||rec.id);
  END LOOP;
  IF EXISTS(SELECT 1 FROM public.customer_credit_lots x WHERE x.contract_id=c.id AND x.organization_id=org
      AND NOT (x.id::text=ANY(reversed_lots) AND x.status='REVERSED' AND x.remaining_amount=0)
      AND x.remaining_amount IS DISTINCT FROM (before_row->'lots'->x.id::text->>'remaining_amount')::numeric) THEN
    RAISE EXCEPTION 'Chưa trả lại đủ tiền dư.' USING ERRCODE='55000';
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO residents FROM app_private.customer_residence_events x
    WHERE x.contract_id=c.id AND x.organization_id=org AND (x.source_key LIKE 'contract_terminations:'||term||':%'
      OR (immediate AND x.source_key LIKE 'contract_exit_cases:'||snap.case_id||':%'));
  DELETE FROM app_private.customer_residence_events x WHERE x.contract_id=c.id AND x.organization_id=org
    AND (x.source_key LIKE 'contract_terminations:'||term||':%' OR (immediate AND x.source_key LIKE 'contract_exit_cases:'||snap.case_id||':%'));
  INSERT INTO app_private.forfeit_reversal_archive(snapshot_id,organization_id,contract_id,actor_id,case_id,reason,request_key,
    termination_row,authorization_row,exit_case_row,resident_events,result)
  VALUES(snap.id,org,c.id,actor,snap.case_id,reason,key_value,after_row->'termination',after_row->'pair',after_row->'exit_case',residents,result_row);
  IF snap.case_id IS NOT NULL THEN
    DELETE FROM app_private.contract_exit_kind_history h WHERE h.case_id=snap.case_id
      AND after_row->'kind_history' ? h.version::text AND NOT (before_row->'kind_history' ? h.version::text);
    IF immediate THEN
      -- Gỡ cả hồ sơ IMMEDIATE trước dòng thanh lý để giải phóng FK legacy_termination_id.
      DELETE FROM public.contract_exit_cases WHERE id=snap.case_id AND state='FINALIZED' AND legacy_termination_id=term;
      IF NOT FOUND THEN RAISE EXCEPTION 'Chưa gỡ được hồ sơ bỏ cọc.' USING ERRCODE='55000'; END IF;
      DELETE FROM app_private.contract_exit_pre_states WHERE case_id=snap.case_id;
    ELSE
      UPDATE public.contract_exit_cases SET state='PENDING',current_kind=old_case.current_kind,version=old_case.version,
        settlement_result=NULL,legacy_termination_id=NULL,finalized_at=NULL,settlement_actor=NULL,
        settlement_idempotency_key=NULL,settlement_payload_hash=NULL,updated_at=old_case.updated_at
       WHERE id=snap.case_id AND state='FINALIZED' AND legacy_termination_id=term;
      IF NOT FOUND THEN RAISE EXCEPTION 'Chưa đưa hồ sơ về chờ quyết toán.' USING ERRCODE='55000'; END IF;
      UPDATE public.contract_exit_early_terms SET fee_applied_at=NULL,version=version+1,updated_at=clock_timestamp()
        WHERE exit_case_id=snap.case_id AND contract_id=c.id AND organization_id=org AND fee_applied_at IS NOT NULL;
      IF FOUND THEN
        PERFORM app_private.contract_exit_early_term_event_v1(snap.case_id,'FEE_CHANGED','Lùi bỏ cọc: '||reason,
          NULL,NULL,jsonb_build_object('snapshot_id',snap.id,'fee_applied_at',NULL));
      END IF;
    END IF;
  END IF;
  DELETE FROM public.contract_terminations WHERE id=term AND contract_id=c.id AND termination_type='FORFEIT';
  IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu dòng thanh lý gốc.' USING ERRCODE='55000'; END IF;
  IF rev IS NOT NULL THEN
    DELETE FROM app_private.termination_forfeit_authorizations WHERE contract_id=c.id AND organization_id=org
      AND revenue_voucher_id=rev AND offset_voucher_id=off_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu liên kết cặp phiếu.' USING ERRCODE='55000'; END IF;
  END IF;
  PERFORM public.recompute_contract_deposit_paid(c.id);
  IF (SELECT x.deposit_paid FROM public.contracts x WHERE x.id=c.id) IS DISTINCT FROM old_contract.deposit_paid THEN
    RAISE EXCEPTION 'Cọc gốc chưa khớp, không thể lùi bỏ cọc.' USING ERRCODE='55000';
  END IF;
  IF immediate THEN
    UPDATE public.contracts SET status=old_contract.status,actual_end_date=old_contract.actual_end_date,
      notes=old_contract.notes,updated_at=clock_timestamp() WHERE id=c.id;
    -- Đổi trạng thái xoá ghi chú qua trg_rooms_clear_sale_status_note. Giữ bản quản lý vừa sửa nếu có.
    IF room.sale_status_note IS DISTINCT FROM after_row#>>'{room,sale_status_note}'
       OR room.sale_status_note_key IS DISTINCT FROM after_row#>>'{room,sale_status_note_key}' THEN
      old_room.sale_status_note:=room.sale_status_note;
      old_room.sale_status_note_key:=room.sale_status_note_key;
    END IF;
    UPDATE public.rooms SET status=old_room.status WHERE id=room.id AND status<>old_room.status;
    UPDATE public.rooms SET sale_status_note=old_room.sale_status_note,sale_status_note_key=old_room.sale_status_note_key
      WHERE id=room.id AND (sale_status_note IS DISTINCT FROM old_room.sale_status_note OR sale_status_note_key IS DISTINCT FROM old_room.sale_status_note_key);
    UPDATE public.room_pass_listings p SET active=true,updated_at=clock_timestamp()
      WHERE p.room_id=room.id AND (before_row->'listings'->p.id::text->>'active')::boolean AND NOT p.active;
    FOR rec IN SELECT * FROM public.job_sources j WHERE j.organization_id=org AND
      ((j.source_type='CLEAN_ROOM' AND j.source_key='contract:'||c.id) OR
       (j.source_type='ASK_CLEAN_PASS' AND j.source_key='exit_case:'||snap.case_id) OR j.meta->>'exit_case_id'=snap.case_id::text)
      ORDER BY j.id FOR UPDATE LOOP
      PERFORM app_private.turnover_close_source_v1(rec.id,'EXIT_CANCELLED','CANCELLED','Chủ lùi bỏ cọc');
      UPDATE public.job_sources SET source_key=rec.source_key||':huy:'||snap.id WHERE id=rec.id;
    END LOOP;
    PERFORM app_private.turnover_notice_sync_v1(c.id);
  END IF;
  FOR rec IN SELECT DISTINCT (x->>'customer_id')::uuid AS customer_id FROM jsonb_array_elements(residents) x LOOP
    PERFORM app_private.refresh_residence_customer_v1(rec.customer_id);
  END LOOP;
  SELECT coalesce(jsonb_object_agg(i.id::text,i.updated_at),'{}') INTO bills FROM public.invoices i WHERE i.id=ANY(invoice_ids);
  SELECT coalesce(jsonb_object_agg(v.id::text,v.updated_at),'{}') INTO stamps FROM public.income_expenses v WHERE v.id IN(rev,off_id);
  touched:=jsonb_build_object('invoices',bills,'vouchers',stamps);
  UPDATE app_private.contract_forfeit_snapshots SET reversed_at=clock_timestamp(),reversal_data=touched WHERE id=snap.id;
  DELETE FROM app_private.forfeit_reversal_gate WHERE txid=txid_current();
  RETURN result_row;
END $function$;
REVOKE ALL ON FUNCTION public.reverse_contract_forfeit_v1(uuid,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reverse_contract_forfeit_v1(uuid,text,text,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.forfeit_voucher_reversal_reason_v1(p_contract uuid)
RETURNS text LANGUAGE plpgsql SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  PERFORM public.reverse_contract_forfeit_v1(p_contract,NULL,NULL,true);
  RETURN NULL;
EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE '55000' OR SQLSTATE 'PT409' THEN RETURN SQLERRM;
END $function$;
REVOKE ALL ON FUNCTION app_private.forfeit_voucher_reversal_reason_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE EXECUTE ON FUNCTION public.set_termination_forfeit_status_v1(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.forfeit_deposit_block_v1(p_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN bool_and(s.id IS NOT NULL)
    THEN 'Hợp đồng này đã bỏ cọc. Lùi lại bỏ cọc trước, rồi mới huỷ phiếu cọc.'
    ELSE 'Lần bỏ cọc này có trước bản mới, không huỷ riêng phiếu cọc được. Báo chủ.' END
     FROM app_private.forfeit_deposit_contracts_v1(p_id) c
     JOIN app_private.termination_forfeit_authorizations f
       ON f.contract_id=c.contract_id AND f.organization_id=c.organization_id
     JOIN public.income_expenses e ON e.id IN (f.revenue_voucher_id,f.offset_voucher_id)
      AND e.organization_id=f.organization_id
      LEFT JOIN app_private.contract_forfeit_snapshots s ON s.contract_id=c.contract_id
        AND s.organization_id=c.organization_id AND s.reversed_at IS NULL AND s.after_state IS NOT NULL
     WHERE p_id NOT IN (f.revenue_voucher_id,f.offset_voucher_id)
       AND e.deleted_at IS NULL AND e.approval_status<>'CANCELLED'
     HAVING count(*)>0
$function$;
REVOKE ALL ON FUNCTION app_private.forfeit_deposit_block_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.guard_contract_exit_case_v1()', 'bcde4ab7cbc366d87711e91b3f72e0cf', '745d0b50f6f86cba421a46f44dd7d6d0', ARRAY[
ARRAY[$v0a$BEGIN$v0a$, $v0b$BEGIN

  IF TG_OP IN ('UPDATE','DELETE') AND OLD.state='FINALIZED'
     AND EXISTS (SELECT 1 FROM app_private.forfeit_reversal_gate g WHERE g.txid=txid_current() AND g.actor=auth.uid()
       AND g.case_id=OLD.id AND g.contract_id=OLD.contract_id AND g.termination_id=OLD.legacy_termination_id) THEN
    IF TG_OP='DELETE' AND OLD.settlement_mode='IMMEDIATE' THEN RETURN OLD; END IF;
    IF TG_OP='UPDATE' AND OLD.settlement_mode='DEFERRED' AND NEW.state='PENDING' AND NEW.legacy_termination_id IS NULL
       AND NEW.id=OLD.id AND NEW.contract_id=OLD.contract_id THEN RETURN NEW; END IF;
  END IF;$v0b$]
    ]),
    ('app_private.guard_meter_boundary_immutable_v1()', '227a1488693805210cc4923a148bed23', '21fbc97d6b224b3f3c07ae3e6a0620c3', ARRAY[
ARRAY[$v0a$BEGIN$v0a$, $v0b$BEGIN

  IF EXISTS (SELECT 1 FROM app_private.forfeit_reversal_gate g WHERE g.txid=txid_current() AND g.actor=auth.uid()
    AND g.meter_set=COALESCE(to_jsonb(OLD)->>'set_id',to_jsonb(OLD)->>'id')::uuid) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    IF TG_OP='UPDATE' AND TG_TABLE_NAME='contract_meter_boundary_sets' AND
       (to_jsonb(NEW)-ARRAY['revision','state','reason','affected_invoice_ids','updated_at']) =
       (to_jsonb(OLD)-ARRAY['revision','state','reason','affected_invoice_ids','updated_at']) THEN RETURN NEW; END IF;
  END IF;$v0b$]
    ]),
    ('app_private.guard_contract_exit_history_v1()', '0172fc4ddd1223cf4a080093530daf4e', 'fe06c15f528dbd08f9922388d94b1449', ARRAY[
ARRAY[$v0a$BEGIN$v0a$, $v0b$BEGIN

  IF TG_OP='DELETE' AND EXISTS(SELECT 1 FROM app_private.forfeit_reversal_gate g
     JOIN app_private.contract_forfeit_snapshots s ON s.id=g.snapshot_id WHERE g.txid=txid_current() AND g.actor=auth.uid()
       AND g.case_id=OLD.case_id AND s.after_state->'kind_history' ? OLD.version::text
       AND NOT (s.before_state->'kind_history' ? OLD.version::text)) THEN RETURN OLD; END IF;
 $v0b$]
    ]),
    ('app_private.guard_customer_residence_events_v1()', 'b8d69eb2829943c9c580b0051a684064', '0d7cc340a8deafa7a4a3ae5166b76e78', ARRAY[
ARRAY[$v0a$BEGIN$v0a$, $v0b$BEGIN

  IF TG_OP='DELETE' AND EXISTS(SELECT 1 FROM app_private.forfeit_reversal_gate g WHERE g.txid=txid_current() AND g.actor=auth.uid()
    AND g.contract_id=OLD.contract_id AND (OLD.source_key LIKE 'contract_terminations:'||g.termination_id||':%'
      OR OLD.source_key LIKE 'contract_exit_cases:'||g.case_id||':%')) THEN RETURN OLD; END IF;$v0b$]
    ]),
    ('public.confirm_contract_return_v1(uuid,uuid,timestamp with time zone,text,date,text,text,jsonb,jsonb,text)', '1df01c251002f6051fd52296db11793f', '26a96307c0b08598e3533489f8454201', ARRAY[
ARRAY[$v0a$  SELECT * INTO e FROM public.contract_exit_cases WHERE contract_id=p_contract_id FOR UPDATE;$v0a$, $v0b$  IF EXISTS (SELECT 1 FROM app_private.forfeit_reversal_archive a
     WHERE a.contract_id=p_contract_id AND a.organization_id=p_organization_id
       AND a.exit_case_row->>'settlement_mode'='IMMEDIATE' AND a.exit_case_row->>'physical_actor'=auth.uid()::text
       AND a.exit_case_row->>'physical_idempotency_key'=v_key) THEN
    RAISE EXCEPTION 'Lần bỏ cọc này đã được lùi. Mở lại hộp Thanh lý để làm lần mới.' USING ERRCODE='55000';
  END IF;
  SELECT * INTO e FROM public.contract_exit_cases WHERE contract_id=p_contract_id FOR UPDATE;$v0b$]
    ]),
    ('public.finalize_contract_exit_case_v1(uuid,uuid,bigint,text,text,text,jsonb)', '7ac69eb759c69112279325c1482575ec', 'ba52d28f2f4ea0587256573323efb3ee', ARRAY[
ARRAY[$v0a$  IF e.state='FINALIZED' THEN$v0a$, $v0b$  IF EXISTS (SELECT 1 FROM app_private.forfeit_reversal_archive a
     WHERE a.case_id=e.id AND a.organization_id=p_organization_id
       AND a.exit_case_row->>'settlement_actor'=auth.uid()::text AND a.exit_case_row->>'settlement_idempotency_key'=v_key) THEN
    RAISE EXCEPTION 'Lần bỏ cọc này đã được lùi. Mở lại hộp Thanh lý để làm lần mới.' USING ERRCODE='55000';
  END IF;
  IF e.state='FINALIZED' THEN$v0b$]
    ]),
    ('public.terminate_contract_forfeit_with_credit_v1(uuid,date,jsonb,text)', '6d2cf572563d81110b46eaec80f10a91', '3fbb434d42d0de4a9c8a0dc0dc0f917f', ARRAY[
ARRAY[$v0a$  IF v_operation.completed_at IS NOT NULL THEN$v0a$, $v0b$  IF v_operation.completed_at IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM app_private.contract_forfeit_snapshots s
       WHERE s.contract_id=p_contract_id AND s.organization_id=v_org AND s.actor_id=v_actor AND s.source_key=v_key
         AND s.reversed_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Lần bỏ cọc này đã được lùi. Mở lại hộp Thanh lý để làm lần mới.' USING ERRCODE='55000';
    END IF;$v0b$]
    ]),
    ('public.cancel_contract_exit_case_v1(uuid,bigint,text)', '53c7e288d4dcd0c2a18607afd80ac485', '8a5833c31935fe6b3144b6696c89350d', ARRAY[
ARRAY[$v0a$public.income_expenses x WHERE (x.contract_id=c.id OR x.room_id=r.id)
     AND greatest(x.created_at,x.updated_at)>=e.created_at)$v0a$, $v0b$public.income_expenses x WHERE (x.contract_id=c.id OR x.room_id=r.id)
     AND greatest(x.created_at,x.updated_at)>=e.created_at
     AND NOT app_private.forfeit_unchanged_after_reversal_v1(e.id,'vouchers',x.id,x.updated_at))$v0b$],
ARRAY[$v1a$public.invoices x WHERE x.contract_id=c.id AND greatest(x.created_at,x.updated_at)>=e.created_at)$v1a$, $v1b$public.invoices x WHERE x.contract_id=c.id AND greatest(x.created_at,x.updated_at)>=e.created_at
     AND NOT app_private.forfeit_unchanged_after_reversal_v1(e.id,'invoices',x.id,x.updated_at))$v1b$]
    ]),
    ('public.set_termination_forfeit_status_v1(uuid,text)', 'e0da2b670f37574bcde6aa443dd97868', '9d9f3988da169ef7639bfdf9146fbd3c', ARRAY[
ARRAY[$v0a$  IF upper(COALESCE(p_status, '')) NOT IN ($v0a$, $v0b$  IF p_status IS DISTINCT FROM 'CANCELLED' OR NOT EXISTS(
    SELECT 1 FROM app_private.forfeit_reversal_gate g WHERE g.txid=txid_current() AND g.actor=auth.uid() AND p_voucher_id IN (g.revenue,g.offset_id)) THEN
    RAISE EXCEPTION 'Dùng Lùi lại bỏ cọc để xử lý cả bộ.' USING ERRCODE='55000';
  END IF;
  IF upper(COALESCE(p_status, '')) NOT IN ($v0b$]
    ]),
    ('public.can_cancel_income_voucher_v1(uuid[])', 'ae7b4e44e1420aa003ee0aaef800750f', '4aca3e2140a369694f5621eba9242170', ARRAY[
ARRAY[$v0a$          v_mode := 'FORFEIT_PAIR';
          eligible := true;$v0a$, $v0b$          v_mode := 'FORFEIT_PAIR';
          reason_code := app_private.forfeit_voucher_reversal_reason_v1(v.contract_id);
          eligible := reason_code IS NULL;$v0b$]
    ]),
    ('public.cancel_income_voucher_v1(uuid,text)', '4309ddee332f3d51c9fbafa36445d075', 'c80930dbcea30177682d201107d33f35', ARRAY[
ARRAY[$v0a$    PERFORM public.set_termination_forfeit_status_v1(p_voucher, 'CANCELLED');
    RETURN jsonb_build_object('id', p_voucher, 'changed', true, 'mode', 'FORFEIT_PAIR');$v0a$, $v0b$    RAISE EXCEPTION 'Dùng Lùi lại bỏ cọc để xử lý cả bộ.' USING ERRCODE='55000';$v0b$]
    ]),
    ('app_private.thu_chi_xet_huy_v1(income_expenses,jsonb)', '88664a9aee99297f5dfce842ec1eabfd', '52b6b3ea4ad61a80b282367aca876122', ARRAY[
ARRAY[$v0a$  v_duoc   boolean;$v0a$, $v0b$  v_duoc   boolean;
  v_preview jsonb;$v0b$],
ARRAY[$v1a$    v_ef := ARRAY['Huỷ cả hai phiếu của lần bỏ cọc: phiếu ghi doanh thu và phiếu cấn trừ.',
                  'Hoá đơn bỏ cọc về chưa thu nên khách bị tính nợ lại. Hợp đồng vẫn là đã thanh lý và không ghi nhận bỏ cọc lần nữa được.',
                  'Sổ quỹ không đổi vì bỏ cọc không có tiền ra vào.'];
    IF NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'duyet') THEN
      v_ly_do := 'Huỷ lần bỏ cọc cần quyền duyệt phiếu ở toà này.';
      v_ma := '42501';
    END IF;$v1a$, $v1b$    BEGIN
      v_preview:=public.reverse_contract_forfeit_v1(p_ie.contract_id,NULL,NULL,true);
      v_ef:=ARRAY['Lùi cả lần bỏ cọc. Huỷ cả hai phiếu doanh thu và cấn trừ.',
        format('Trả về cọc %sđ. Giảm doanh thu %sđ.',
          replace(to_char((v_preview->>'deposit')::numeric,'FM999,999,999,999,999,999,990'),',','.'),
          replace(to_char((v_preview->>'revenue')::numeric,'FM999,999,999,999,999,999,990'),',','.'))
        || CASE WHEN (v_preview->>'credit')::numeric>0 THEN format(' Trả lại tiền dư %sđ.',
          replace(to_char((v_preview->>'credit')::numeric,'FM999,999,999,999,999,999,990'),',','.')) ELSE '' END]
        || ARRAY(SELECT format('Hoá đơn %s nợ lại %sđ.', x->>'code',
          replace(to_char((x->>'due')::numeric,'FM999,999,999,999,999,999,990'),',','.')) FROM jsonb_array_elements(v_preview->'debts') x)
        || ARRAY['Sổ quỹ không đổi.'];
    EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE '55000' OR SQLSTATE 'PT409' THEN
      v_ly_do:=SQLERRM; v_ma:=SQLSTATE;
    END;$v1b$]
    ]),
    ('app_private.thu_chi_huy_loi_v1(uuid,text,text,bigint,bigint,text)', '46814a01b3d64fe4362638c10d9f4689', '476b83a8af5c9da651d2cc44dbe7872a', ARRAY[
ARRAY[$v0a$AND v_ie.handover_transfer_id IS NULL THEN$v0a$, $v0b$AND v_ie.handover_transfer_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM app_private.termination_forfeit_authorizations f
      WHERE f.organization_id=v_ie.organization_id AND p_voucher IN(f.revenue_voucher_id,f.offset_voucher_id)) THEN$v0b$],
ARRAY[$v1a$  ELSIF v_mode = 'BO_COC' THEN
    PERFORM public.set_termination_forfeit_status_v1(p_voucher, 'CANCELLED');
    -- Lật cặp bỏ cọc không ghi lý do ở đâu cả: ghi thêm cho cả hai chân.
    INSERT INTO app_private.income_expense_cancellations
      (income_expense_id, organization_id, cancelled_by, cancel_reason, cancellation_kind, created_at_snap, approved_at_snap, amount_snap, cashbook_snap)
    SELECT e.id, e.organization_id, v_uid, v_ly_do, 'CANCELLED_UNPOSTED', e.created_at, v_ie.approved_at, e.total_amount, e.account_id
      FROM public.income_expenses e
     WHERE e.id = p_voucher OR e.id IN (SELECT (k.value->>'voucherId')::uuid FROM jsonb_array_elements(v_xet->'kem') k(value))
    ON CONFLICT (income_expense_id) DO NOTHING;$v1a$, $v1b$  ELSIF v_mode = 'BO_COC' THEN
    PERFORM public.reverse_contract_forfeit_v1(v_ie.contract_id,v_ly_do,'cancel:'||p_voucher||':'||md5(p_key),false);$v1b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi;
    IF v_md5 <> r.md5_cu THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
    v_def := replace(pg_catalog.pg_get_functiondef(v_oid), chr(13), '');
    FOR i IN 1 .. array_length(r.cap, 1) LOOP
      IF (length(v_def) - length(replace(v_def, r.cap[i][1], ''))) / length(r.cap[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.ham USING ERRCODE = '55000';
      END IF;
      v_def := replace(v_def, r.cap[i][1], r.cap[i][2]);
    END LOOP;
    EXECUTE v_def;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_md5 IS DISTINCT FROM r.md5_moi THEN
      RAISE EXCEPTION 'Sau khi vá, thân % không đúng bản mới (%)', r.ham, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;

NOTIFY pgrst, 'reload schema';
