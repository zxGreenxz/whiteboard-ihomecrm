-- Phiếu hoàn bị khoá nội dung ngay khi lập. Một hàm lõi cho cả hai đường gọi.
-- Giữ nguyên kiểm quyền, khoá hoá đơn, giới hạn đã thu, giữ chỗ và chống lập trùng.
CREATE OR REPLACE FUNCTION app_private.reserve_invoice_refund_with_reason_v2(p_org uuid, p_invoice_id uuid, p_building_id uuid, p_amount numeric, p_refund_class text, p_system_source text, p_actor_user uuid, p_actor_membership uuid, p_idempotency_key text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v_inv public.invoices;
  v_refundable numeric(18,2);
  v_live numeric(18,2);
  v_voucher uuid := gen_random_uuid();
  v_birth_op uuid := gen_random_uuid();
  v_hash text := md5(jsonb_build_object('i', p_invoice_id, 'a', p_amount, 'c', p_refund_class, 'k', p_idempotency_key)::text);
  v_counts boolean;
  v_kqkd numeric(18,2);
  v_existing app_private.invoice_refund_reservations;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: amount must be positive' USING ERRCODE = '22023';
  END IF;
  IF p_refund_class NOT IN ('DEPOSIT','CUSTOMER_CREDIT','REFUND_CONTRA_REVENUE') THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: invalid refund_class %', p_refund_class USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) = 0 THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: idempotency key required' USING ERRCODE = '22023';
  END IF;

  -- Idempotent replay.
  SELECT * INTO v_existing FROM app_private.invoice_refund_reservations r
   WHERE r.organization_id = p_org AND r.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('reservationId', v_existing.id, 'refundVoucherId', v_existing.refund_voucher_id,
                              'reservationState', v_existing.reservation_state, 'stateVersion', v_existing.state_version,
                              'replayed', true);
  END IF;

  -- Lock the invoice + refundable cap (paid_amount less already-live reservations).
  SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: invoice % not found', p_invoice_id USING ERRCODE = 'P0002';
  END IF;
  v_refundable := COALESCE(v_inv.paid_amount, 0);

  SELECT COALESCE(sum(r.amount), 0) INTO v_live
  FROM app_private.invoice_refund_reservations r
  WHERE r.organization_id = p_org AND r.invoice_id = p_invoice_id
    AND r.reservation_state IN ('HELD','CONSUMED');

  IF v_live + p_amount > v_refundable THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: refund % exceeds refundable due (live % + new % > paid %)',
      p_amount, v_live, p_amount, v_refundable USING ERRCODE = '55000';
  END IF;

  -- Classification: DEPOSIT/CUSTOMER_CREDIT = no P&L; contra-revenue = negative P&L (blocks close while pending).
  IF p_refund_class = 'REFUND_CONTRA_REVENUE' THEN
    v_counts := true;  v_kqkd := -p_amount;
  ELSE
    v_counts := false; v_kqkd := 0;
  END IF;

  -- Birth ONE pending obligation voucher (UNAPPROVED + UNPOSTED, no cashbook/posting/evidence at source).
  INSERT INTO public.income_expenses (
    id, user_id, type, name, building_id, invoice_id, voucher_date, total_amount, notes,
    approval_status, organization_id, account_id, system_source,
    posting_mode, posting_status, review_state, review_version, approval_version, posting_version,
    maker_user_id, maker_membership_id, birth_operation_id, birth_txid, source_payload_hash,
    counts_in_business_result, kqkd_amount, recognition_date, recognition_source_mode, business_result_accounting
  ) VALUES (
    v_voucher, p_actor_user, 'EXPENSE', 'Hoàn tiền hóa đơn', p_building_id, p_invoice_id, public.org_today_v1(p_org), p_amount,
    CASE WHEN nullif(btrim(p_reason),'') IS NOT NULL THEN '[Lý do hoàn] ' || btrim(p_reason) END,
    'UNAPPROVED', p_org, NULL, COALESCE(p_system_source, 'invoice.refund'),
    'CASHBOOK', 'UNPOSTED', 'PENDING', 1, 1, 1,
    p_actor_user, p_actor_membership, v_birth_op, pg_current_xact_id(), v_hash,
    v_counts, v_kqkd, public.org_today_v1(p_org), 'BASE', v_counts
  );

  INSERT INTO app_private.income_expense_flow_ownership (
    income_expense_id, organization_id, flow_kind, flow_version, lifecycle_owner, lifecycle_state,
    writer_operation, payload_hash_scheme, payload_hash_value, maker_user_id, claimed_by_user_id, correlation_id
  ) VALUES (
    v_voucher, p_org, CASE WHEN COALESCE(p_system_source,'invoice.refund') = 'termination.refund'
                           THEN 'TERMINATION_REFUND' ELSE 'INVOICE_REFUND' END, 2,
    'INVOICE_REFUND', 'UNAPPROVED', 'invoice.refund.reserve.v2', 'PG_MD5_JSONB_TEXT_V1', v_hash, p_actor_user, p_actor_user,
    NULL /* 7ab: correlation uuid + hash scheme — idempotency TEXT đã unique ở invoice_refund_reservations (nhét vào cột uuid gây 42804); scheme 'md5' vi phạm CHECK chỉ nhận PG_MD5_JSONB_TEXT_V1 (23514) */
  );

  INSERT INTO app_private.invoice_refund_reservations (
    id, organization_id, invoice_id, refund_voucher_id, amount, refund_class, reservation_state,
    state_version, idempotency_key, source_payload_hash, created_by_user_id, created_at
  ) VALUES (
    gen_random_uuid(), p_org, p_invoice_id, v_voucher, p_amount, p_refund_class, 'HELD',
    1, p_idempotency_key, v_hash, p_actor_user, now()
  )
  RETURNING id INTO v_existing.id;

  RETURN jsonb_build_object('reservationId', v_existing.id, 'refundVoucherId', v_voucher,
                            'reservationState', 'HELD', 'stateVersion', 1, 'countsInBusinessResult', v_counts, 'replayed', false);
END
$function$;
REVOKE ALL ON FUNCTION app_private.reserve_invoice_refund_with_reason_v2(uuid,uuid,uuid,numeric,text,text,uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Giữ chữ ký cũ cho các luồng tự động không có ghi chú.
DO $patch$
DECLARE
  fn regprocedure := 'app_private.reserve_invoice_refund_obligation_v2'::regproc::oid::regprocedure;
  body text := replace(pg_get_functiondef(fn), chr(13), '');
  original text;
  revised text;
BEGIN
  IF md5(body) = '3ce3609b2114dbe563c2491d2e056321' THEN RETURN; END IF;
  IF md5(body) <> '1fd6b84927c03cdb903620736b705192' THEN
    RAISE EXCEPTION 'Hàm % khác phiên bản đã đối chiếu', fn USING ERRCODE = '55000';
  END IF;
  FOR original, revised IN SELECT * FROM (VALUES
    ($old$DECLARE
  v_inv public.invoices;
  v_refundable numeric(18,2);
  v_live numeric(18,2);
  v_voucher uuid := gen_random_uuid();
  v_birth_op uuid := gen_random_uuid();
  v_hash text := md5(jsonb_build_object('i', p_invoice_id, 'a', p_amount, 'c', p_refund_class, 'k', p_idempotency_key)::text);
  v_counts boolean;
  v_kqkd numeric(18,2);
  v_existing app_private.invoice_refund_reservations;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: amount must be positive' USING ERRCODE = '22023';
  END IF;
  IF p_refund_class NOT IN ('DEPOSIT','CUSTOMER_CREDIT','REFUND_CONTRA_REVENUE') THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: invalid refund_class %', p_refund_class USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) = 0 THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: idempotency key required' USING ERRCODE = '22023';
  END IF;

  -- Idempotent replay.
  SELECT * INTO v_existing FROM app_private.invoice_refund_reservations r
   WHERE r.organization_id = p_org AND r.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('reservationId', v_existing.id, 'refundVoucherId', v_existing.refund_voucher_id,
                              'reservationState', v_existing.reservation_state, 'stateVersion', v_existing.state_version,
                              'replayed', true);
  END IF;

  -- Lock the invoice + refundable cap (paid_amount less already-live reservations).
  SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: invoice % not found', p_invoice_id USING ERRCODE = 'P0002';
  END IF;
  v_refundable := COALESCE(v_inv.paid_amount, 0);

  SELECT COALESCE(sum(r.amount), 0) INTO v_live
  FROM app_private.invoice_refund_reservations r
  WHERE r.organization_id = p_org AND r.invoice_id = p_invoice_id
    AND r.reservation_state IN ('HELD','CONSUMED');

  IF v_live + p_amount > v_refundable THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: refund % exceeds refundable due (live % + new % > paid %)',
      p_amount, v_live, p_amount, v_refundable USING ERRCODE = '55000';
  END IF;

  -- Classification: DEPOSIT/CUSTOMER_CREDIT = no P&L; contra-revenue = negative P&L (blocks close while pending).
  IF p_refund_class = 'REFUND_CONTRA_REVENUE' THEN
    v_counts := true;  v_kqkd := -p_amount;
  ELSE
    v_counts := false; v_kqkd := 0;
  END IF;

  -- Birth ONE pending obligation voucher (UNAPPROVED + UNPOSTED, no cashbook/posting/evidence at source).
  INSERT INTO public.income_expenses (
    id, user_id, type, name, building_id, invoice_id, voucher_date, total_amount,
    approval_status, organization_id, account_id, system_source,
    posting_mode, posting_status, review_state, review_version, approval_version, posting_version,
    maker_user_id, maker_membership_id, birth_operation_id, birth_txid, source_payload_hash,
    counts_in_business_result, kqkd_amount, recognition_date, recognition_source_mode, business_result_accounting
  ) VALUES (
    v_voucher, p_actor_user, 'EXPENSE', 'Hoàn tiền hóa đơn', p_building_id, p_invoice_id, public.org_today_v1(NULL), p_amount,
    'UNAPPROVED', p_org, NULL, COALESCE(p_system_source, 'invoice.refund'),
    'CASHBOOK', 'UNPOSTED', 'PENDING', 1, 1, 1,
    p_actor_user, p_actor_membership, v_birth_op, pg_current_xact_id(), v_hash,
    v_counts, v_kqkd, public.org_today_v1(NULL), 'BASE', v_counts
  );

  INSERT INTO app_private.income_expense_flow_ownership (
    income_expense_id, organization_id, flow_kind, flow_version, lifecycle_owner, lifecycle_state,
    writer_operation, payload_hash_scheme, payload_hash_value, maker_user_id, claimed_by_user_id, correlation_id
  ) VALUES (
    v_voucher, p_org, CASE WHEN COALESCE(p_system_source,'invoice.refund') = 'termination.refund'
                           THEN 'TERMINATION_REFUND' ELSE 'INVOICE_REFUND' END, 2,
    'INVOICE_REFUND', 'UNAPPROVED', 'invoice.refund.reserve.v2', 'PG_MD5_JSONB_TEXT_V1', v_hash, p_actor_user, p_actor_user,
    NULL /* 7ab: correlation uuid + hash scheme — idempotency TEXT đã unique ở invoice_refund_reservations (nhét vào cột uuid gây 42804); scheme 'md5' vi phạm CHECK chỉ nhận PG_MD5_JSONB_TEXT_V1 (23514) */
  );

  INSERT INTO app_private.invoice_refund_reservations (
    id, organization_id, invoice_id, refund_voucher_id, amount, refund_class, reservation_state,
    state_version, idempotency_key, source_payload_hash, created_by_user_id, created_at
  ) VALUES (
    gen_random_uuid(), p_org, p_invoice_id, v_voucher, p_amount, p_refund_class, 'HELD',
    1, p_idempotency_key, v_hash, p_actor_user, now()
  )
  RETURNING id INTO v_existing.id;

  RETURN jsonb_build_object('reservationId', v_existing.id, 'refundVoucherId', v_voucher,
                            'reservationState', 'HELD', 'stateVersion', 1, 'countsInBusinessResult', v_counts, 'replayed', false);
$old$, $new$BEGIN
  RETURN app_private.reserve_invoice_refund_with_reason_v2(
    p_org, p_invoice_id, p_building_id, p_amount, p_refund_class, p_system_source,
    p_actor_user, p_actor_membership, p_idempotency_key, NULL);
$new$)
  ) edits
  LOOP
    IF array_length(string_to_array(body,original),1) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm nối %', fn USING ERRCODE = '55000';
    END IF;
    body := replace(body,original,revised);
  END LOOP;
  EXECUTE body;
  IF md5(pg_get_functiondef(fn)) <> '3ce3609b2114dbe563c2491d2e056321' THEN
    RAISE EXCEPTION 'Sai kết quả cập nhật %', fn USING ERRCODE = '55000';
  END IF;
END
$patch$;

-- Ghi cùng lần tạo. Không cập nhật lại phiếu đã khóa hoặc ghi đè lý do khi gửi lại.
DO $patch$
DECLARE
  fn regprocedure := 'public.create_invoice_refund_obligation_v2'::regproc::oid::regprocedure;
  body text := replace(pg_get_functiondef(fn), chr(13), '');
  original text;
  revised text;
BEGIN
  IF md5(body) = 'da7ab0ffea438f8c36aced30efa34c25' THEN RETURN; END IF;
  IF md5(body) <> 'bb00267c5ba0b6741d70e95f80dafc18' THEN
    RAISE EXCEPTION 'Hàm % khác phiên bản đã đối chiếu', fn USING ERRCODE = '55000';
  END IF;
  FOR original, revised IN SELECT * FROM (VALUES
    ($old$  v_result := app_private.reserve_invoice_refund_obligation_v2(
    v_org, p_invoice_id, v_building, p_amount, p_refund_class, 'invoice.refund',
    v_actor.user_id, v_actor.membership_id,
    COALESCE(p_idempotency_key, 'refund:' || p_invoice_id::text || ':' || md5(p_amount::text || COALESCE(p_reason,''))));
  IF p_reason IS NOT NULL AND (v_result ? 'voucher_id') THEN
    UPDATE public.income_expenses SET notes = COALESCE(notes,'') || E'\n[Lý do hoàn] ' || p_reason
    WHERE id = (v_result->>'voucher_id')::uuid;
  END IF;
$old$, $new$  v_result := app_private.reserve_invoice_refund_with_reason_v2(
    v_org, p_invoice_id, v_building, p_amount, p_refund_class, 'invoice.refund',
    v_actor.user_id, v_actor.membership_id,
    COALESCE(p_idempotency_key, 'refund:' || p_invoice_id::text || ':' || md5(p_amount::text || COALESCE(p_reason,''))),
    p_reason);
$new$)
  ) edits
  LOOP
    IF array_length(string_to_array(body,original),1) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm nối %', fn USING ERRCODE = '55000';
    END IF;
    body := replace(body,original,revised);
  END LOOP;
  EXECUTE body;
  IF md5(pg_get_functiondef(fn)) <> 'da7ab0ffea438f8c36aced30efa34c25' THEN
    RAISE EXCEPTION 'Sai kết quả cập nhật %', fn USING ERRCODE = '55000';
  END IF;
END
$patch$;

-- Ngày so sánh hạn theo tổ chức phát hành hoá đơn, kể cả khi máy khách ở múi giờ khác.
DO $patch$
DECLARE
  fn regprocedure := 'public.get_public_latest_invoice_by_contract'::regproc::oid::regprocedure;
  body text := replace(pg_get_functiondef(fn), chr(13), '');
  original text;
  revised text;
BEGIN
  IF md5(body) = '57eeb009f49aa53a48b26906231e04f9' THEN RETURN; END IF;
  IF md5(body) <> '0f8fbd20bcceb7c7464cc487f69ea092' THEN
    RAISE EXCEPTION 'Hàm % khác phiên bản đã đối chiếu', fn USING ERRCODE = '55000';
  END IF;
  FOR original, revised IN SELECT * FROM (VALUES
    ($old$      'due_date', i.due_date,$old$, $new$      'due_date', i.due_date,
      'business_date', public.org_today_v1(i.organization_id),$new$)
  ) edits
  LOOP
    IF array_length(string_to_array(body,original),1) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm nối %', fn USING ERRCODE = '55000';
    END IF;
    body := replace(body,original,revised);
  END LOOP;
  EXECUTE body;
  IF md5(pg_get_functiondef(fn)) <> '57eeb009f49aa53a48b26906231e04f9' THEN
    RAISE EXCEPTION 'Sai kết quả cập nhật %', fn USING ERRCODE = '55000';
  END IF;
END
$patch$;
