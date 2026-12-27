-- Huỷ hợp đồng lập nhầm. Không qua thanh lý. Lùi bằng cách thu quyền gọi RPC trước khi hạ web.
CREATE TABLE IF NOT EXISTS app_private.mistaken_contract_cancellations (
  contract_id uuid PRIMARY KEY REFERENCES public.contracts(id),
  organization_id uuid NOT NULL, building_id uuid NOT NULL,
  actor_id uuid NOT NULL, request_key text NOT NULL, request_hash text NOT NULL,
  reason text NOT NULL, cancelled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  snapshot jsonb NOT NULL, result jsonb NOT NULL,
  UNIQUE(organization_id,actor_id,request_key)
);
CREATE TABLE IF NOT EXISTS app_private.mistaken_contract_gate (
  txid bigint PRIMARY KEY, actor_id uuid NOT NULL, organization_id uuid NOT NULL, contract_id uuid NOT NULL,
  voucher_ids uuid[] NOT NULL, boundary_sets uuid[] NOT NULL
);
REVOKE ALL ON app_private.mistaken_contract_gate, app_private.mistaken_contract_cancellations
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.mistaken_contract_allowed_v1(p_org uuid,p_contract uuid,p_voucher uuid,p_meter uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT EXISTS(SELECT FROM app_private.mistaken_contract_gate g
    WHERE g.txid=txid_current() AND g.actor_id=auth.uid() AND g.organization_id=p_org
      AND (p_contract IS NULL OR g.contract_id=p_contract)
      AND (p_voucher IS NULL OR p_voucher=ANY(g.voucher_ids))
      AND (p_meter IS NULL OR p_meter=ANY(g.boundary_sets))
      AND (p_contract IS NOT NULL OR p_meter IS NOT NULL))
$function$;
REVOKE ALL ON FUNCTION app_private.mistaken_contract_allowed_v1(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Hai cửa đều khoá hoá đơn và kiểm quyền riêng trước khi dùng phần còn lại của cancel_invoice_with_credit_v1.
CREATE OR REPLACE FUNCTION app_private.cancel_unpaid_invoice_core_v1(p_invoice_id uuid,v_key text,v_actor uuid,p_allow_overdue boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $function$
DECLARE v_invoice public.invoices%ROWTYPE; v_credit jsonb;
BEGIN
  SELECT * INTO STRICT v_invoice FROM public.invoices WHERE id=p_invoice_id AND deleted_at IS NULL FOR UPDATE;
  IF v_invoice.status = 'CANCELLED' THEN
    RETURN jsonb_build_object(
      'invoice', to_jsonb(v_invoice),
      'credit', NULL,
      'noop', true
    );
  END IF;
  -- H1.1 (rà soát 15/09): hàng rào status/paid_amount phải nằm Ở ĐÂY.
  -- Trước bản này, `canCancelInvoice` bên client là hàng rào DUY NHẤT: gọi thẳng
  -- PostgREST là huỷ được hoá đơn đã thu tiền, và restore sau đó trả về APPROVED
  -- thay vì PARTIAL_PAID — số đã thu vẫn còn nhưng trạng thái nói ngược lại.
  -- Cùng một luật với soft_delete_invoice_with_credit_v1 đã có sẵn ngay dưới.
  -- Super admin KHÔNG đi đường này: họ có super_admin_force_cancel_invoice_with_credit_v1
  -- (hàm đó tự kiểm payment và unwind credit trước khi huỷ).
  -- Chỉ cửa huỷ hợp đồng lập nhầm cho phép tờ quá hạn sau khi đã hoàn tác cọc.
  IF v_invoice.status IS NULL OR (v_invoice.status NOT IN ('DRAFT', 'APPROVED')
       AND NOT (p_allow_overdue IS TRUE AND v_invoice.status='OVERDUE'))
     OR COALESCE(v_invoice.paid_amount, 0) <> 0 THEN
    RAISE EXCEPTION
      'Không thể huỷ hoá đơn ở trạng thái này (chỉ huỷ được hoá đơn nháp/đã duyệt và chưa thu đồng nào)';
  END IF;

  PERFORM app_private.assert_invoice_credit_cancellable_v1(p_invoice_id);
  v_credit := app_private.reverse_invoice_customer_credit_v1(
    v_actor, p_invoice_id, 'Cancel invoice and restore applied customer credit', v_key
  );

  PERFORM app_private.begin_accounting_chain_write_v1();
  UPDATE public.invoices
     SET status = 'CANCELLED'
   WHERE id = p_invoice_id
   RETURNING * INTO v_invoice;
  PERFORM app_private.end_accounting_chain_write_v1();

  RETURN jsonb_build_object(
    'invoice', to_jsonb(v_invoice),
    'credit', v_credit,
    'noop', false
  );
END;
$function$;
REVOKE ALL ON FUNCTION app_private.cancel_unpaid_invoice_core_v1(uuid,text,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.contract_exit_early_terms_on_contract_v1()', '7a9192f3a2e301d338a17b57dbb20ca2', 'd44b8a43c97845009724fdc0ce5c5f36', ARRAY[
ARRAY[$v0a$    AND t.new_contract_id IS NULL AND t.reopened_at IS NULL AND t.hold_until>now() AND e.state='PENDING'$v0a$, $v0b$    AND t.new_contract_id IS NULL AND t.reopened_at IS NULL
    AND ((e.state='PENDING' AND t.hold_until>now())
      OR (e.state='FINALIZED' AND EXISTS (
        SELECT FROM app_private.mistaken_contract_cancellations mc
        WHERE mc.organization_id=t.organization_id AND mc.cancelled_at>clock_timestamp()-interval '3 days'
          AND mc.snapshot->'earlyTerms' @> jsonb_build_array(jsonb_build_object(
            'exit_case_id',t.exit_case_id,'new_contract_id',mc.contract_id)))))$v0b$]
    ]),
    ('public.income_expenses_check_lock()', 'd7863061a60b1b1e7c47e096d01e53d5', '350de1b11af6550cf4af20579acef0aa', ARRAY[
ARRAY[$v0a$
BEGIN
$v0a$, $v0b$
BEGIN
  -- Huỷ hợp đồng lập nhầm chỉ gỡ liên kết phiếu giữ chỗ. Kiểm toàn bộ các cột còn lại.
  IF TG_OP='UPDATE' AND OLD.contract_id IS NOT NULL AND NEW.contract_id IS NULL
    AND (to_jsonb(OLD)-ARRAY['contract_id','updated_at'])=(to_jsonb(NEW)-ARRAY['contract_id','updated_at'])
    AND app_private.mistaken_contract_allowed_v1(OLD.organization_id,OLD.contract_id,OLD.id,NULL)
  THEN RETURN NEW; END IF;
$v0b$]
    ]),
    ('public.income_expenses_check_profit_lock()', '480de4b72c239e42b9e0c8c99d6e5a48', '9a8ae20017c3ce63795cd0689116e195', ARRAY[
ARRAY[$v0a$
BEGIN
$v0a$, $v0b$
BEGIN
  -- Huỷ hợp đồng lập nhầm chỉ gỡ liên kết phiếu giữ chỗ. Kiểm toàn bộ các cột còn lại.
  IF TG_OP='UPDATE' AND OLD.contract_id IS NOT NULL AND NEW.contract_id IS NULL
    AND (to_jsonb(OLD)-ARRAY['contract_id','updated_at'])=(to_jsonb(NEW)-ARRAY['contract_id','updated_at'])
    AND app_private.mistaken_contract_allowed_v1(OLD.organization_id,OLD.contract_id,OLD.id,NULL)
  THEN RETURN NEW; END IF;
$v0b$]
    ]),
    ('public.restore_invoice_v1(uuid)', 'b4f47d165f612264c9af0c92814915f2', '2d99a3020fe7d8ffa2b11b84a9d78dc3', ARRAY[
ARRAY[$v0a$  IF EXISTS (
    SELECT 1 FROM public.customer_credit_applications application_row$v0a$, $v0b$  IF EXISTS (SELECT FROM app_private.mistaken_contract_cancellations mc
             WHERE mc.contract_id = v_invoice.contract_id AND mc.organization_id = v_invoice.organization_id) THEN
    RAISE EXCEPTION 'Hợp đồng này đã huỷ vì lập nhầm, không phục hồi hoá đơn được.' USING ERRCODE = 'P0001', HINT = 'job_rule:mistaken_contract_invoice';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.customer_credit_applications application_row$v0b$]
    ]),
    ('public.get_customer_residence_history_v1(uuid,uuid,bigint,integer)', '5cdedaf64dff55246d5913138e9c843a', '0324728476fba5aeb7b742fddb13899c', ARRAY[
ARRAY[$v0a$    WHERE c.organization_id = p_organization_id
      AND app_private.residence_scope_v1(c.organization_id, r.building_id)$v0a$, $v0b$    WHERE c.organization_id = p_organization_id
      AND c.deleted_at IS NULL
      AND app_private.residence_scope_v1(c.organization_id, r.building_id)$v0b$]
    ]),
    ('public.restore_invoice_with_credit_v1(uuid,text)', 'f58db0c91ed6262a27f36d1628871203', '3c106a1cae9af044e6e7c7506212fd4c', ARRAY[
ARRAY[$v0a$  IF v_invoice.status = 'APPROVED' THEN$v0a$, $v0b$  IF EXISTS (SELECT FROM app_private.mistaken_contract_cancellations mc
             WHERE mc.contract_id = v_invoice.contract_id AND mc.organization_id = v_invoice.organization_id) THEN
    RAISE EXCEPTION 'Hợp đồng này đã huỷ vì lập nhầm, không phục hồi hoá đơn được.' USING ERRCODE = 'P0001', HINT = 'job_rule:mistaken_contract_invoice';
  END IF;
  IF v_invoice.status = 'APPROVED' THEN$v0b$]
    ]),
    ('public.cancel_invoice_with_credit_v1(uuid,text)', 'e88972e512dabdfe3afdcf9d0d001cee', 'b22f34a3bb03cb7226b2d614c40bd85e', ARRAY[
ARRAY[$v0a$  IF v_invoice.status = 'CANCELLED' THEN
    RETURN jsonb_build_object(
      'invoice', to_jsonb(v_invoice),
      'credit', NULL,
      'noop', true
    );
  END IF;
  -- H1.1 (rà soát 15/09): hàng rào status/paid_amount phải nằm Ở ĐÂY.
  -- Trước bản này, `canCancelInvoice` bên client là hàng rào DUY NHẤT: gọi thẳng
  -- PostgREST là huỷ được hoá đơn đã thu tiền, và restore sau đó trả về APPROVED
  -- thay vì PARTIAL_PAID — số đã thu vẫn còn nhưng trạng thái nói ngược lại.
  -- Cùng một luật với soft_delete_invoice_with_credit_v1 đã có sẵn ngay dưới.
  -- Super admin KHÔNG đi đường này: họ có super_admin_force_cancel_invoice_with_credit_v1
  -- (hàm đó tự kiểm payment và unwind credit trước khi huỷ).
  IF v_invoice.status NOT IN ('DRAFT', 'APPROVED')
     OR COALESCE(v_invoice.paid_amount, 0) <> 0 THEN
    RAISE EXCEPTION
      'Không thể huỷ hoá đơn ở trạng thái này (chỉ huỷ được hoá đơn nháp/đã duyệt và chưa thu đồng nào)';
  END IF;

  PERFORM app_private.assert_invoice_credit_cancellable_v1(p_invoice_id);
  v_credit := app_private.reverse_invoice_customer_credit_v1(
    v_actor, p_invoice_id, 'Cancel invoice and restore applied customer credit', v_key
  );

  PERFORM app_private.begin_accounting_chain_write_v1();
  UPDATE public.invoices
     SET status = 'CANCELLED'
   WHERE id = p_invoice_id
   RETURNING * INTO v_invoice;
  PERFORM app_private.end_accounting_chain_write_v1();

  RETURN jsonb_build_object(
    'invoice', to_jsonb(v_invoice),
    'credit', v_credit,
    'noop', false
  );
$v0a$, $v0b$  RETURN app_private.cancel_unpaid_invoice_core_v1(p_invoice_id,v_key,v_actor,false);
$v0b$]
    ]),
    -- Trong BEFORE UPDATE, NEW.deposit_remaining chưa được tính. Vẫn so cả hai cột nguồn của số dư.
    ('app_private.guard_contract_soft_delete_v1()', 'ccc4c103bf36360161742cc6e63c35b4', 'dc64ed0126c1059f29d01bdbc3b513cd', ARRAY[
ARRAY[$v0a$BEGIN$v0a$, $v0b$BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
    AND (to_jsonb(NEW)-ARRAY['deleted_at','updated_at','deposit_remaining'])=(to_jsonb(OLD)-ARRAY['deleted_at','updated_at','deposit_remaining'])
    AND app_private.mistaken_contract_allowed_v1(OLD.organization_id,OLD.id,NULL,NULL) THEN RETURN NEW; END IF;$v0b$]
    ]),
    ('app_private.guard_meter_boundary_immutable_v1()', '21fbc97d6b224b3f3c07ae3e6a0620c3', 'c11358318bdd8f81b0aded96af15cb1f', ARRAY[
ARRAY[$v0a$BEGIN$v0a$, $v0b$BEGIN
  IF TG_OP='DELETE' AND TG_TABLE_NAME IN ('contract_meter_boundaries','contract_meter_boundary_sets','contract_meter_boundary_history')
    AND EXISTS(SELECT FROM app_private.mistaken_contract_gate g WHERE g.txid=txid_current() AND g.actor_id=auth.uid()
      AND COALESCE(to_jsonb(OLD)->>'set_id',to_jsonb(OLD)->>'id')::uuid=ANY(g.boundary_sets))
  THEN RETURN OLD; END IF;$v0b$]
    ]),
    ('app_private.guard_income_expense_owned_payload()', '8e0b026b52c3c8f2b6fef813af31ceee', '397e6b3219a7ee0817437aa1768d8123', ARRAY[
ARRAY[$v0a$  if tg_op = 'UPDATE' then$v0a$, $v0b$  if tg_op = 'UPDATE' then
    IF OLD.contract_id IS NOT NULL AND NEW.contract_id IS NULL
      AND (to_jsonb(OLD)-ARRAY['contract_id','updated_at'])=(to_jsonb(NEW)-ARRAY['contract_id','updated_at'])
      AND app_private.mistaken_contract_allowed_v1(OLD.organization_id,OLD.contract_id,OLD.id,NULL)
    THEN RETURN NEW; END IF;$v0b$]
    ]),
    ('app_private.guard_reservation_voucher_v1()', 'b479e8ae992426f559de72aa0b1a0de6', '955d37b27b9fd02f280ec8324e63476f', ARRAY[
ARRAY[$v0a$  oldj:=to_jsonb(OLD); newj:=to_jsonb(NEW);$v0a$, $v0b$  oldj:=to_jsonb(OLD); newj:=to_jsonb(NEW);
  IF TG_TABLE_NAME='contract_deposit_links' AND TG_OP='DELETE'
    AND app_private.mistaken_contract_allowed_v1((oldj->>'organization_id')::uuid,(oldj->>'contract_id')::uuid,
       (oldj->>'income_expense_id')::uuid,NULL) THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME='income_expenses' AND TG_OP='UPDATE' AND oldj->>'contract_id' IS NOT NULL AND newj->>'contract_id' IS NULL
    AND (oldj-ARRAY['contract_id','updated_at'])=(newj-ARRAY['contract_id','updated_at'])
    AND app_private.mistaken_contract_allowed_v1((oldj->>'organization_id')::uuid,(oldj->>'contract_id')::uuid,
       (oldj->>'id')::uuid,NULL) THEN RETURN NEW; END IF;$v0b$]
    ]),
    ('public.cancel_contract_exit_case_v1(uuid,bigint,text)', '8a5833c31935fe6b3144b6696c89350d', 'c7918f3df3de59f5ba8dd8ec10727a74', ARRAY[
ARRAY[$v0a$WHERE x.room_id=r.id AND x.id<>c.id AND$v0a$, $v0b$WHERE x.room_id=r.id AND x.id<>c.id AND x.deleted_at IS NULL AND$v0b$]
    ]),
    ('public.get_dashboard_summary(uuid)', 'e15d58ab3d3010a60fbd958598c9919e', '2ff365ee0ef5fc1ba5c30076e21b4c2c', ARRAY[
ARRAY[$v0a$WHERE c.status = 'ACTIVE' AND c.room_id IS NOT NULL$v0a$, $v0b$WHERE c.status = 'ACTIVE' AND c.deleted_at IS NULL AND c.room_id IS NOT NULL$v0b$],
ARRAY[$v1a$HĐ mới trong tháng: như cũ — KHÔNG lọc deleted_at, KHÔNG lọc tòa$v1a$, $v1b$HĐ mới trong tháng, bỏ hợp đồng đã huỷ nhầm, giữ nguyên phạm vi toà$v1b$],
ARRAY[$v2a$FROM contracts
  WHERE created_at >= v_month_start$v2a$, $v2b$FROM contracts
  WHERE deleted_at IS NULL AND created_at >= v_month_start$v2b$]
    ]),
    ('app_private.job_autogen_turnover_v1(uuid,timestamp with time zone)', 'e2a9e50fb9dc32e99b4a4d924e279e76', '0c5217f4bc313e4ea2de28d7d203fb1b', ARRAY[
ARRAY[$v0a$SELECT 'NOTICE', c.id FROM public.contracts c WHERE c.organization_id=p_org AND ($v0a$, $v0b$SELECT 'NOTICE', c.id FROM public.contracts c WHERE c.organization_id=p_org AND c.deleted_at IS NULL AND ($v0b$]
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

-- Cả xem trước và xác nhận đều xét lại cùng các điều kiện trong giao dịch.
CREATE OR REPLACE FUNCTION public.cancel_mistaken_contract_v1(
  p_contract_id uuid,p_expected_updated_at timestamptz,p_reason text,p_key text,p_check_only boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $function$
DECLARE
  actor uuid:=auth.uid(); org uuid; membership uuid; owner_ok boolean; allowed_here boolean;
  c public.contracts%ROWTYPE; r public.rooms%ROWTYPE; maker uuid; made_at timestamptz; first_invoice uuid;
  old app_private.mistaken_contract_cancellations%ROWTYPE;
  inv public.invoices%ROWTYPE; v public.income_expenses%ROWTYPE; collection public.invoice_payment_collections%ROWTYPE;
  h public.cash_handovers%ROWTYPE; row_change record; reservation public.room_reservations%ROWTYPE;
  reason text:=btrim(p_reason); fingerprint text; why text; book text; actions jsonb:='[]'; issues text[]:='{}';
  bills uuid[]:='{}'; cancel_ids uuid[]:='{}'; keep_ids uuid[]:='{}'; sets uuid[]:='{}'; receipts uuid[]:='{}';
  undo_ids uuid[]:='{}'; before_change jsonb; answer jsonb; room_reserved boolean;
BEGIN
  SELECT organization_id INTO org FROM public.contracts WHERE id=p_contract_id;
  IF actor IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'Không có quyền xem hợp đồng này' USING ERRCODE='42501';
  END IF;
  IF p_expected_updated_at IS NULL OR p_check_only IS NULL OR p_key IS NULL OR p_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$'
     OR (NOT p_check_only AND (nullif(reason,'') IS NULL OR length(reason)>1000)) THEN
    RAISE EXCEPTION 'Nhập lý do huỷ và mở lại hợp đồng để kiểm tra' USING ERRCODE='22023';
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(org);
  SELECT * INTO STRICT c FROM public.contracts WHERE id=p_contract_id AND organization_id=org FOR UPDATE;
  SELECT * INTO r FROM public.rooms WHERE id=c.room_id AND organization_id=org AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Phòng không còn sử dụng' USING ERRCODE='55000'; END IF;
  SELECT m.id INTO membership FROM public.organization_memberships m WHERE m.user_id=actor AND m.organization_id=org
    AND m.status='ACTIVE' AND coalesce(m.valid_from,'-infinity')<=now() AND coalesce(m.valid_to,'infinity')>now() LIMIT 1;
  owner_ok:=coalesce(app_private.ie_actor_is_company_owner_v1(org,actor),false);
  SELECT op.actor_id,op.completed_at,(op.response_payload#>>'{invoice,id}')::uuid INTO maker,made_at,first_invoice
    FROM app_private.canonical_write_operations op WHERE op.organization_id=org AND op.operation='contract.create.v2'
      AND op.subject_id=c.id AND op.completed_at IS NOT NULL ORDER BY op.completed_at LIMIT 1;
  IF NOT owner_ok THEN
    SELECT allowed INTO allowed_here FROM app_private.authorize_tenant_action_v3(actor,org,'contracts.create',r.building_id,NULL);
    IF membership IS NULL OR NOT coalesce(allowed_here,false) OR NOT coalesce(public.can_access_building(r.building_id),false)
      OR maker IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'Chỉ người lập còn quyền tại toà hoặc chủ công ty được huỷ hợp đồng này.' USING ERRCODE='42501';
    END IF;
  END IF;
  fingerprint:=md5(jsonb_build_array(c.id,extract(epoch FROM p_expected_updated_at),reason)::text);
  SELECT * INTO old FROM app_private.mistaken_contract_cancellations x WHERE x.organization_id=org AND x.actor_id=actor AND x.request_key=p_key;
  IF FOUND THEN
    IF old.contract_id<>c.id OR old.request_hash<>fingerprint THEN RAISE EXCEPTION 'Mã huỷ đã dùng cho dữ kiện khác' USING ERRCODE='23505'; END IF;
    RETURN old.result;
  END IF;
  IF NOT owner_ok AND (made_at IS NULL OR clock_timestamp()>=made_at+interval '24 hours') THEN
    RAISE EXCEPTION 'Quá 24 giờ, nhờ chủ huỷ.' USING ERRCODE='42501';
  END IF;
  IF c.deleted_at IS NOT NULL OR c.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Hợp đồng đã thay đổi. Tải lại trước khi huỷ.' USING ERRCODE='PT409';
  END IF;
  IF c.status IS DISTINCT FROM 'ACTIVE' OR c.actual_end_date IS NOT NULL
    OR EXISTS(SELECT FROM public.contract_exit_cases WHERE contract_id=c.id)
    OR EXISTS(SELECT FROM public.contract_terminations WHERE contract_id=c.id)
    OR EXISTS(SELECT FROM public.contract_transfers WHERE contract_id=c.id)
    OR EXISTS(SELECT FROM public.contract_extensions WHERE contract_id=c.id OR new_contract_id=c.id)
    OR EXISTS(SELECT FROM public.contract_transfer_links WHERE old_contract_id=c.id OR new_contract_id=c.id) THEN
    issues:=array_append(issues,'Hợp đồng không còn ở trạng thái mới lập hoặc đã trả phòng, thanh lý, chuyển, gia hạn.');
  END IF;
  IF EXISTS(SELECT FROM public.contracts x WHERE x.room_id=r.id AND x.id<>c.id AND x.deleted_at IS NULL AND x.status IN ('ACTIVE','EXTENDED')) THEN
    issues:=array_append(issues,'Phòng đã có hợp đồng khác. Kiểm tra lại phòng.');
  END IF;
  IF EXISTS(SELECT FROM public.contract_exit_early_terms t WHERE t.new_contract_id=c.id AND coalesce(t.support_amount,0)<>0 FOR UPDATE) THEN
    issues:=array_append(issues,'Khách cũ đã hỗ trợ tiền cho hợp đồng này. Gỡ khoản hỗ trợ trước.');
  END IF;
  IF EXISTS(SELECT FROM app_private.rent_support_payout_sources s JOIN app_private.rent_support_payout_results z ON z.source_id=s.id
     LEFT JOIN public.income_expenses ie ON ie.id=z.voucher_id WHERE s.contract_id=c.id
       AND (z.voucher_id IS NULL OR (ie.deleted_at IS NULL AND ie.approval_status IS DISTINCT FROM 'CANCELLED')))
    OR EXISTS(SELECT FROM app_private.rent_support_payout_sources s JOIN app_private.rent_support_salary_parts z ON z.source_id=s.id
      JOIN public.income_expenses ie ON ie.id=z.voucher_id WHERE s.contract_id=c.id AND ie.deleted_at IS NULL AND ie.approval_status IS DISTINCT FROM 'CANCELLED') THEN
    issues:=array_append(issues,'Đã chi hỗ trợ tiền phòng hoặc trừ lương. Gỡ khoản chi hoặc phần trừ lương trước.');
  END IF;
  IF EXISTS(SELECT FROM public.excess_amounts WHERE contract_id=c.id AND amount<>0 AND credit_lot_id IS NULL)
    OR EXISTS(SELECT FROM public.customer_credit_lots WHERE contract_id=c.id AND status='ACTIVE' AND remaining_amount>0) THEN
    issues:=array_append(issues,'Hợp đồng còn tiền dư của khách. Đối chiếu tiền dư trước.');
  END IF;
  FOR row_change IN SELECT x.* FROM unnest(ARRAY['sale','broker']) k
    CROSS JOIN LATERAL app_private.contract_commission_live_voucher_v1(org,c.id,k) x LOOP
    issues:=array_append(issues,format('Huỷ phiếu hoa hồng %s trước.',row_change.code));
  END LOOP;

  PERFORM id FROM public.contract_meter_boundary_sets WHERE contract_id=c.id FOR UPDATE;
  SELECT coalesce(array_agg(id),'{}') INTO sets FROM public.contract_meter_boundary_sets
    WHERE contract_id=c.id AND organization_id=org AND room_id=r.id AND kind='MOVE_IN';
  PERFORM id FROM public.contract_meter_boundaries WHERE set_id=ANY(sets) FOR UPDATE;
  IF EXISTS(SELECT FROM public.meter_readings mr WHERE mr.contract_id=c.id AND mr.deleted_at IS NULL)
    OR EXISTS(SELECT FROM public.meter_readings mr JOIN public.contract_meter_boundaries b ON b.id=mr.boundary_id WHERE b.set_id=ANY(sets))
    OR EXISTS(SELECT FROM public.contract_meter_boundary_sets WHERE contract_id=c.id AND NOT id=ANY(sets)) THEN
    issues:=array_append(issues,'Đã có chỉ số điện nước hoặc mốc trả phòng. Kiểm tra sổ chỉ số trước.');
  END IF;
  IF EXISTS(SELECT FROM public.deposits d WHERE d.contract_id=c.id AND d.deleted_at IS NULL) THEN
    issues:=array_append(issues,'Còn cọc theo sổ cũ. Đối chiếu cọc trước.');
  END IF;

  -- Chỉ đảo những lần thu của tờ đầu mà tất cả các dòng và phân bổ đều là cọc.
  FOR inv IN SELECT * FROM public.invoices i WHERE i.contract_id=c.id AND i.organization_id=org AND i.deleted_at IS NULL
    AND i.status IS DISTINCT FROM 'CANCELLED' ORDER BY i.id FOR UPDATE LOOP
    bills:=array_append(bills,inv.id);
    -- Chỉ tờ có lần thu cọc sắp được đảo mới có thể đổi trạng thái trước khi vào lõi.
    IF inv.status IS NULL OR (inv.status NOT IN ('DRAFT','APPROVED','OVERDUE') AND NOT (
      inv.status IN ('PAID','PARTIAL_PAID') AND EXISTS(SELECT FROM public.invoice_payment_collections pc
        WHERE pc.invoice_id=inv.id AND pc.status='ACTIVE'))) THEN
      issues:=array_append(issues,format('Hoá đơn %s chưa ở trạng thái có thể huỷ. Kiểm tra hoá đơn trước.',inv.invoice_number));
    END IF;
    IF inv.building_id IS DISTINCT FROM r.building_id OR (first_invoice IS NOT NULL AND inv.id<>first_invoice)
      OR inv.kind IS DISTINCT FROM 'MONTHLY' THEN
      issues:=array_append(issues,format('Kiểm tra hoá đơn phát sinh %s trước.',inv.invoice_number));
    END IF;
    IF coalesce(inv.paid_amount,0)<>0 OR EXISTS(SELECT FROM public.invoice_payment_collections pc WHERE pc.invoice_id=inv.id AND pc.status='ACTIVE')
      OR EXISTS(SELECT FROM public.payments pm WHERE pm.invoice_id=inv.id AND pm.reversed_at IS NULL AND pm.amount<>0) THEN
      IF inv.id IS DISTINCT FROM first_invoice OR c.deposit_debt_mode IS DISTINCT FROM 'FIRST_INVOICE'
        OR NOT EXISTS(SELECT FROM public.invoice_items WHERE invoice_id=inv.id)
        OR EXISTS(SELECT FROM public.invoice_items WHERE invoice_id=inv.id AND accounting_class IS DISTINCT FROM 'DEPOSIT')
        OR EXISTS(SELECT FROM public.payments pm WHERE pm.invoice_id=inv.id AND pm.reversed_at IS NULL AND pm.collection_id IS NULL)
        OR NOT EXISTS(SELECT FROM public.invoice_payment_collections pc WHERE pc.invoice_id=inv.id AND pc.status='ACTIVE') THEN
        issues:=array_append(issues,format('Hoá đơn %s đã thu ngoài cọc. Hoàn tác lần thu trước.',inv.invoice_number));
      ELSE
        FOR collection IN SELECT * FROM public.invoice_payment_collections pc WHERE pc.invoice_id=inv.id
          AND pc.status='ACTIVE' ORDER BY pc.created_at DESC,pc.id DESC FOR UPDATE LOOP
          IF collection.contract_id IS DISTINCT FROM c.id OR collection.organization_id<>org OR collection.credit_amount<>0
            OR EXISTS(SELECT FROM public.invoice_payment_allocations x WHERE x.collection_id=collection.id AND x.accounting_class IS DISTINCT FROM 'DEPOSIT')
            OR NOT EXISTS(SELECT FROM public.invoice_payment_tenders x WHERE x.collection_id=collection.id AND x.voucher_id IS NOT NULL) THEN
            issues:=array_append(issues,'Lần thu không chỉ có cọc. Hoàn tác lần thu trước.');
          END IF;
          undo_ids:=array_append(undo_ids,collection.id);
          receipts:=receipts||ARRAY(SELECT t.voucher_id FROM public.invoice_payment_tenders t WHERE t.collection_id=collection.id AND t.voucher_id IS NOT NULL);
        END LOOP;
      END IF;
    END IF;
  END LOOP;
  IF cardinality(bills)>1 OR EXISTS(SELECT FROM public.invoice_payment_collections pc WHERE pc.contract_id=c.id
    AND pc.status='ACTIVE' AND NOT pc.id=ANY(undo_ids)) THEN
    issues:=array_append(issues,'Hợp đồng còn hoá đơn phát sinh hoặc lần thu ngoài cọc. Kiểm tra và hoàn tác trước.');
  END IF;

  PERFORM id FROM public.contract_deposit_links WHERE contract_id=c.id FOR UPDATE;
  PERFORM id FROM public.room_reservations WHERE converted_contract_id=c.id FOR UPDATE;
  FOR v IN SELECT ie.* FROM public.income_expenses ie WHERE ie.organization_id=org AND ie.deleted_at IS NULL
     AND ie.approval_status IS DISTINCT FROM 'CANCELLED' AND (ie.contract_id=c.id OR ie.id=ANY(receipts)
       OR EXISTS(SELECT FROM public.contract_deposit_links l WHERE l.income_expense_id=ie.id AND l.contract_id=c.id))
    ORDER BY ie.id FOR UPDATE LOOP
    IF v.commission_kind IS NOT NULL THEN
      issues:=array_append(issues,format('Huỷ phiếu hoa hồng %s trước.',v.code)); CONTINUE;
    END IF;
    IF v.type='EXPENSE' AND v.system_source IS NULL AND v.contract_id=c.id
       AND NOT EXISTS(SELECT FROM public.income_expense_items item
           WHERE item.income_expense_id=v.id AND item.accounting_class='DEPOSIT') THEN
      SELECT a.name INTO book FROM public.accounts a WHERE a.id=v.account_id AND a.organization_id=org;
      actions:=actions||jsonb_build_array(jsonb_build_object('code',v.code,'amount',v.total_amount,
        'book',book,'kind','KEEP_EXPENSE'));
      CONTINUE;
    END IF;
    IF v.type<>'INCOME' OR v.building_id IS DISTINCT FROM r.building_id OR v.room_id IS DISTINCT FROM r.id
      OR v.contract_id IS DISTINCT FROM c.id THEN
      issues:=array_append(issues,format('Phiếu %s không phải cọc của phòng này. Đối chiếu trước.',v.code)); CONTINUE;
    END IF;
    IF EXISTS(SELECT FROM public.income_expense_items item WHERE item.income_expense_id=v.id
        AND item.accounting_class IS DISTINCT FROM 'DEPOSIT') THEN
      issues:=array_append(issues,format('Phiếu %s có dòng thu ngoài cọc. Hoàn tác trước.',v.code)); CONTINUE;
    END IF;
    IF v.id=ANY(receipts) THEN
      -- Phiếu V5 đứng tên chủ toà. Người thực thu nằm trên lần thu.
      IF NOT coalesce(public.is_super_admin(),false) AND NOT coalesce(app_private.is_org_owner_v1(org,actor),false)
        AND EXISTS(SELECT FROM public.invoice_payment_collections pc
        JOIN public.invoice_payment_tenders t ON t.collection_id=pc.id WHERE t.voucher_id=v.id AND pc.actor_id IS DISTINCT FROM actor) THEN
        issues:=array_append(issues,format('Phiếu %s do người khác thu. Nhờ người đó hoặc chủ hoàn tác trước.',v.code));
      END IF;
    ELSIF EXISTS(SELECT FROM public.contract_deposit_links l WHERE l.contract_id=c.id AND l.income_expense_id=v.id AND l.link_source='EXPLICIT_V2')
          AND public.ie_has_deposit_item(v.id) AND NOT app_private.reservation_deposit_is_settled_v1(v.id) THEN
      keep_ids:=array_append(keep_ids,v.id);
    ELSIF v.system_source='contract.create.v2' AND public.ie_has_deposit_item(v.id)
       AND NOT EXISTS(SELECT FROM public.reservation_receipts rr WHERE rr.source_voucher_id=v.id) THEN
      cancel_ids:=array_append(cancel_ids,v.id);
    ELSE
      issues:=array_append(issues,format('Phiếu %s phát sinh ngoài cọc lúc ký. Hoàn tác phiếu trước.',v.code)); CONTINUE;
    END IF;
    SELECT a.name INTO book FROM public.accounts a WHERE a.id=v.account_id AND a.organization_id=org FOR UPDATE;
    IF NOT FOUND THEN issues:=array_append(issues,format('Chưa xác định được sổ của phiếu %s.',v.code)); END IF;
    IF NOT v.id=ANY(keep_ids) THEN
      h:=app_private.thu_chi_phien_ban_giao_v1(v);
      why:=app_private.thu_chi_khoa_ky_v1(v,'huỷ');
      IF h.id IS NOT NULL THEN issues:=array_append(issues,format('Phiếu %s thuộc phiên bàn giao %s. Xử lý phiên trước.',v.code,h.code)); END IF;
      IF why IS NOT NULL THEN issues:=array_append(issues,why); END IF;
    END IF;
    actions:=actions||jsonb_build_array(jsonb_build_object('code',v.code,'amount',v.total_amount,'book',book,
      'kind',CASE WHEN v.id=ANY(keep_ids) THEN 'KEEP' WHEN v.id=ANY(receipts) THEN 'REVERSE' ELSE 'CANCEL' END));
  END LOOP;
  IF EXISTS(SELECT FROM public.contract_deposit_links l WHERE l.contract_id=c.id AND NOT l.income_expense_id=ANY(keep_ids))
     OR cardinality(receipts)<>(SELECT count(*) FROM public.income_expenses ie WHERE ie.id=ANY(receipts)
        AND ie.organization_id=org AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED') THEN
    issues:=array_append(issues,'Không xác định đủ phiếu cọc. Kiểm tra lại liên kết cọc.');
  END IF;
  IF EXISTS(SELECT FROM app_private.receipt_parts first_part JOIN app_private.receipt_parts sibling
    ON sibling.receipt_id=first_part.receipt_id AND sibling.collection_id<>first_part.collection_id
    WHERE first_part.collection_id=ANY(undo_ids)) THEN
    issues:=array_append(issues,'Phiếu cọc nằm trong lần thu nhiều tờ. Hoàn tác cả lần thu trước.');
  END IF;
  IF coalesce(c.deposit_paid,0)>0 AND cardinality(keep_ids||cancel_ids||receipts)=0 THEN
    issues:=array_append(issues,'Không xác định được nguồn cọc đã thu. Kiểm tra sổ cọc.');
  END IF;
  SELECT coalesce(array_agg(msg ORDER BY first_seen),'{}'::text[]) INTO issues FROM (
    SELECT msg,min(pos) first_seen FROM unnest(issues) WITH ORDINALITY u(msg,pos) GROUP BY msg
  ) unique_issues;
  answer:=jsonb_build_object('contract_id',c.id,'cancelled',false,
    'will_relink',EXISTS(SELECT FROM public.contract_exit_early_terms t WHERE t.organization_id=org AND t.new_contract_id=c.id),
    'actions',actions,'issues',to_jsonb(issues),
    'invoices',coalesce((SELECT jsonb_agg(invoice_number) FROM public.invoices WHERE id=ANY(bills)),'[]'::jsonb),
    'signed_draft',EXISTS(SELECT FROM public.contract_draft_signings WHERE contract_id=c.id));
  IF p_check_only THEN RETURN answer; END IF;
  IF cardinality(issues)<>0 THEN RAISE EXCEPTION '%',issues[1] USING ERRCODE='55000'; END IF;

  PERFORM id FROM public.asset_handovers WHERE contract_id=c.id FOR UPDATE;
  PERFORM exit_case_id FROM public.contract_exit_early_terms WHERE new_contract_id=c.id FOR UPDATE;
  before_change:=jsonb_build_object(
    'contract',to_jsonb(c),'room',to_jsonb(r),'creator',maker,
    'invoices',(SELECT jsonb_agg(to_jsonb(i)) FROM public.invoices i WHERE i.id=ANY(bills)),
    'invoiceItems',(SELECT jsonb_agg(to_jsonb(i)) FROM public.invoice_items i WHERE i.invoice_id=ANY(bills)),
    'collections',(SELECT jsonb_agg(to_jsonb(i)) FROM public.invoice_payment_collections i WHERE i.id=ANY(undo_ids)),
    'payments',(SELECT jsonb_agg(to_jsonb(i)) FROM public.payments i WHERE i.invoice_id=ANY(bills)),
    'vouchers',(SELECT jsonb_agg(to_jsonb(i)) FROM public.income_expenses i WHERE i.id=ANY(receipts||cancel_ids||keep_ids)),
    'postings',(SELECT jsonb_agg(to_jsonb(i)) FROM public.income_expense_postings i WHERE i.voucher_id=ANY(receipts||cancel_ids||keep_ids)),
    'postingLines',(SELECT jsonb_agg(to_jsonb(l)) FROM public.income_expense_posting_lines l JOIN public.income_expense_postings p ON p.id=l.posting_id WHERE p.voucher_id=ANY(receipts||cancel_ids||keep_ids)),
    'links',(SELECT jsonb_agg(to_jsonb(i)) FROM public.contract_deposit_links i WHERE i.contract_id=c.id),
    'holds',(SELECT jsonb_agg(to_jsonb(i)) FROM public.room_reservations i WHERE i.converted_contract_id=c.id),
    'claims',(SELECT jsonb_agg(to_jsonb(i)) FROM public.room_next_claims i WHERE i.consumed_contract_id=c.id),
    'assets',(SELECT jsonb_agg(to_jsonb(i)) FROM public.asset_handovers i WHERE i.contract_id=c.id),
    'meters',(SELECT jsonb_agg(to_jsonb(i)) FROM public.contract_meter_boundary_sets i WHERE i.id=ANY(sets)),
    'boundaries',(SELECT jsonb_agg(to_jsonb(i)) FROM public.contract_meter_boundaries i WHERE i.set_id=ANY(sets)),
    'meterHistory',(SELECT jsonb_agg(to_jsonb(i)) FROM app_private.contract_meter_boundary_history i WHERE i.set_id=ANY(sets)),
    'earlyTerms',(SELECT jsonb_agg(to_jsonb(i)) FROM public.contract_exit_early_terms i WHERE i.new_contract_id=c.id));

  FOR row_change IN SELECT unnest(undo_ids) id LOOP
    PERFORM public.reverse_invoice_collection_v5(row_change.id,public.org_today_v1(org),reason,
      'mistake.'||md5(p_key||row_change.id::text));
  END LOOP;
  FOR row_change IN SELECT unnest(bills) id LOOP
    PERFORM app_private.invoice_rent_support_lock_v1(row_change.id);
    PERFORM app_private.cancel_unpaid_invoice_core_v1(row_change.id,'mistake.'||md5(p_key||row_change.id::text),actor,true);
    PERFORM app_private.invoice_rent_support_release_v1(row_change.id,reason);
    UPDATE public.invoices SET notes=concat_ws(E'\n',nullif(notes,''),'Huỷ hợp đồng lập nhầm. '||reason)
      WHERE id=row_change.id AND status='CANCELLED';
    IF NOT FOUND THEN RAISE EXCEPTION 'Chưa huỷ được hoá đơn đầu' USING ERRCODE='55000'; END IF;
  END LOOP;
  FOR row_change IN SELECT unnest(cancel_ids) id LOOP
    PERFORM app_private.cancel_income_voucher_core_v1(row_change.id,reason,actor,membership);
  END LOOP;
  INSERT INTO app_private.mistaken_contract_gate(txid,actor_id,organization_id,contract_id,voucher_ids,boundary_sets)
    VALUES(txid_current(),actor,org,c.id,keep_ids,sets);
  FOR row_change IN SELECT unnest(keep_ids) id LOOP
    DELETE FROM public.contract_deposit_links WHERE organization_id=org AND contract_id=c.id AND income_expense_id=row_change.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Liên kết cọc đã thay đổi' USING ERRCODE='PT409'; END IF;
    UPDATE public.income_expenses SET contract_id=NULL,updated_at=clock_timestamp()
      WHERE organization_id=org AND contract_id=c.id AND id=row_change.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Phiếu giữ chỗ đã đổi' USING ERRCODE='PT409'; END IF;
  END LOOP;
  FOR reservation IN SELECT * FROM public.room_reservations x WHERE x.converted_contract_id=c.id AND x.organization_id=org ORDER BY x.id LOOP
    IF reservation.status<>'CONVERTED' OR reservation.room_id<>r.id THEN
      RAISE EXCEPTION 'Lượt giữ chỗ đã thay đổi' USING ERRCODE='PT409';
    END IF;
    UPDATE public.room_next_claims SET status='LIVE',consumed_contract_id=NULL,updated_at=clock_timestamp()
      WHERE organization_id=org AND reservation_id=reservation.id AND room_id=r.id AND status='CONSUMED' AND consumed_contract_id=c.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Không khôi phục được lượt giữ chỗ' USING ERRCODE='PT409'; END IF;
    UPDATE public.room_reservations SET status='HOLD',converted_contract_id=NULL,revision=revision+1,updated_at=clock_timestamp()
      WHERE id=reservation.id;
    INSERT INTO app_private.room_reservation_history(reservation_id,revision,action,actor_id,idempotency_key,payload_hash,response)
      VALUES(reservation.id,reservation.revision+1,'UNDO_CONVERT',actor,'mistake.'||md5(p_key||reservation.id::text),
        fingerprint,app_private.room_reservation_response_v1(reservation.id));
  END LOOP;
  IF EXISTS(SELECT FROM public.room_next_claims WHERE consumed_contract_id=c.id) THEN
    RAISE EXCEPTION 'Còn lượt giữ chỗ chưa gỡ' USING ERRCODE='55000';
  END IF;
  UPDATE public.asset_handovers SET voided_at=clock_timestamp(),voided_by=actor,void_reason=reason
    WHERE organization_id=org AND contract_id=c.id AND voided_at IS NULL;
  DELETE FROM app_private.contract_meter_boundary_history WHERE set_id=ANY(sets);
  DELETE FROM public.contract_meter_boundaries WHERE set_id=ANY(sets) AND contract_id=c.id AND kind='MOVE_IN';
  DELETE FROM public.contract_meter_boundary_sets WHERE id=ANY(sets) AND contract_id=c.id AND kind='MOVE_IN';
  FOR row_change IN SELECT * FROM public.contract_exit_early_terms WHERE organization_id=org AND new_contract_id=c.id LOOP
    IF row_change.early_reason='SELF_FOUND' THEN
      PERFORM app_private.contract_exit_early_terms_mark_commission_v1(row_change.exit_case_id,'REOPENED',true);
    END IF;
    UPDATE public.contract_exit_early_terms t SET new_contract_id=NULL,linked_at=NULL,version=t.version+1,updated_at=clock_timestamp(),
      hold_until=CASE WHEN e.state='PENDING' THEN clock_timestamp()+interval '3 days' ELSE t.hold_until END,
      expiry_notified_at=CASE WHEN e.state='PENDING' THEN NULL ELSE t.expiry_notified_at END
      FROM public.contract_exit_cases e
      WHERE e.id=t.exit_case_id AND t.exit_case_id=row_change.exit_case_id AND t.new_contract_id=c.id AND coalesce(t.support_amount,0)=0;
    IF NOT FOUND THEN RAISE EXCEPTION 'Hồ sơ khách cũ đã thay đổi' USING ERRCODE='PT409'; END IF;
    PERFORM app_private.contract_exit_early_term_event_v1(row_change.exit_case_id,'HOLD_REOPENED',reason,NULL,NULL,
      jsonb_build_object('cancelled_new_contract',c.id));
  END LOOP;
  PERFORM public.recompute_contract_deposit_paid(c.id);
  UPDATE public.contracts SET deleted_at=clock_timestamp() WHERE id=c.id AND organization_id=org AND deleted_at IS NULL
    AND coalesce(deposit_paid,0)=0 AND status='ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Hợp đồng còn cọc chưa đối chiếu hoặc đã thay đổi' USING ERRCODE='PT409'; END IF;
  DELETE FROM app_private.mistaken_contract_gate WHERE txid=txid_current() AND contract_id=c.id AND actor_id=actor;
  room_reserved:=public.room_has_holding_deposit(r.id);
  IF room_reserved THEN UPDATE public.rooms SET status='RESERVED' WHERE id=r.id;
  ELSE UPDATE public.rooms SET status='AVAILABLE' WHERE id=r.id; END IF;
  answer:=answer||jsonb_build_object('cancelled',true,'reserved',room_reserved);
  INSERT INTO app_private.mistaken_contract_cancellations(contract_id,organization_id,building_id,actor_id,
    request_key,request_hash,reason,snapshot,result) VALUES(c.id,org,r.building_id,actor,p_key,fingerprint,reason,before_change,answer);
  RETURN answer;
END $function$;
REVOKE ALL ON FUNCTION public.cancel_mistaken_contract_v1(uuid,timestamptz,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.cancel_mistaken_contract_v1(uuid,timestamptz,text,text,boolean) TO authenticated;

-- Đường dẫn cũ chỉ cần tên và giờ, không lộ lý do, phiếu hay bản chụp của hợp đồng.
CREATE OR REPLACE FUNCTION public.mistaken_contract_cancellation_info_v1(p_contract_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT jsonb_build_object('cancelled_at',mc.cancelled_at,'cancelled_by',nullif(btrim(p.full_name),''))
  FROM app_private.mistaken_contract_cancellations mc
  JOIN public.contracts c ON c.id=mc.contract_id AND c.organization_id=mc.organization_id
  LEFT JOIN public.profiles p ON p.id=mc.actor_id
  WHERE mc.contract_id=p_contract_id AND c.deleted_at IS NOT NULL
    AND app_private.residence_scope_v1(mc.organization_id,mc.building_id)
$fn$;
REVOKE ALL ON FUNCTION public.mistaken_contract_cancellation_info_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mistaken_contract_cancellation_info_v1(uuid) TO authenticated;
