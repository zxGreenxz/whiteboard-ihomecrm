DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'app_private.thu_chi_goc_phieu_v1(public.income_expenses)'::regprocedure)
       NOT IN ('e6211cbb6fddba8b4f243b2aa24b8a23', '7bd57719061a7eb30f8a95e48bd76012') THEN
    RAISE EXCEPTION 'Thân hàm thu_chi_goc_phieu_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'app_private.reverse_customer_credit_application_lifo_v1(uuid,uuid,text,text)'::regprocedure)
       NOT IN ('3a58f8cd30bdb505a9a228039266e768', '00b63abff4f9a9e61f8d01ccb908bfbf') THEN
    RAISE EXCEPTION 'Thân hàm reverse_customer_credit_application_lifo_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'app_private.thu_chi_huy_loi_v1(uuid,text,text,bigint,bigint,text)'::regprocedure)
       NOT IN ('0876dacde03bb4770be9a3895de2b8c6', '46814a01b3d64fe4362638c10d9f4689') THEN
    RAISE EXCEPTION 'Thân hàm thu_chi_huy_loi_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'app_private.thu_chi_xet_huy_v1(public.income_expenses,jsonb)'::regprocedure)
       NOT IN ('74bb80f59877dd555db55f40bbc9dc83', '25e858d8551f8790b1029028d0c449c2') THEN
    RAISE EXCEPTION 'Thân hàm thu_chi_xet_huy_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

-- Trả lại toàn bộ dư của một hợp đồng bằng một phiếu Chi. Lập phiếu và trừ dư phải cùng thành công.
CREATE TABLE IF NOT EXISTS app_private.customer_credit_refund_applications (
  application_id uuid PRIMARY KEY REFERENCES public.customer_credit_applications(id),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  voucher_id uuid NOT NULL REFERENCES public.income_expenses(id)
);
ALTER TABLE app_private.customer_credit_refund_applications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.customer_credit_refund_applications FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS customer_credit_refund_applications_voucher_idx
  ON app_private.customer_credit_refund_applications(organization_id, voucher_id);

-- Các cửa rút/từ chối cũ chỉ huỷ phiếu, không gỡ phần tiền dư đã trừ.
-- Kiểm lúc kết thúc giao dịch để cửa Huỷ ở Thu chi có thể gỡ trọn nhóm lần trừ.
CREATE OR REPLACE FUNCTION app_private.guard_customer_credit_refund_cancel_v1()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM app_private.customer_credit_refund_applications x
    JOIN public.customer_credit_applications a ON a.id = x.application_id AND a.organization_id = x.organization_id
    JOIN public.income_expenses ie ON ie.id = x.voucher_id AND ie.organization_id = x.organization_id
    WHERE x.voucher_id = OLD.id AND x.organization_id = OLD.organization_id AND a.reversed_at IS NULL
      AND (ie.approval_status = 'CANCELLED' OR ie.deleted_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Phiếu trả tiền dư phải huỷ ở Thu chi để trả lại số dư cho khách.' USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app_private.guard_customer_credit_refund_cancel_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS guard_customer_credit_refund_cancel ON public.income_expenses;
CREATE CONSTRAINT TRIGGER guard_customer_credit_refund_cancel
AFTER UPDATE ON public.income_expenses DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD.system_source = 'customer_credit.refund'
                   AND (NEW.approval_status = 'CANCELLED' OR NEW.deleted_at IS NOT NULL))
EXECUTE FUNCTION app_private.guard_customer_credit_refund_cancel_v1();

-- Dùng cùng câu báo khi xem trước và khi thực sự gỡ một lần trừ.
CREATE OR REPLACE FUNCTION app_private.customer_credit_reverse_block_v1(p_application_id uuid)
RETURNS text
LANGUAGE sql STABLE
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT CASE
    WHEN e.code IS NOT NULL THEN format('Tiền dư đã trả lại khách bằng phiếu %s. Huỷ phiếu đó trước.', e.code)
    WHEN i.invoice_number IS NOT NULL THEN format('Tiền dư đã dùng cho hoá đơn %s. Huỷ hoá đơn đó trước.', i.invoice_number)
    ELSE 'Tiền dư đã được dùng tiếp. Gỡ lần dùng gần nhất trước.' END
    FROM public.customer_credit_applications a
    LEFT JOIN app_private.customer_credit_refund_applications x ON x.application_id = a.id AND x.organization_id = a.organization_id
    LEFT JOIN public.income_expenses e ON e.id = x.voucher_id AND e.organization_id = x.organization_id
    LEFT JOIN public.invoices i ON i.id = a.invoice_id AND i.organization_id = a.organization_id
   WHERE a.id = p_application_id;
$function$;
REVOKE ALL ON FUNCTION app_private.customer_credit_reverse_block_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.refund_customer_credit_v1(
  p_contract_id uuid, p_expected_amount numeric, p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_org uuid;
  v_actor uuid := auth.uid();
  v_member uuid;
  v_room uuid;
  v_building uuid;
  v_status text;
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_hash text := md5(jsonb_build_object('contract', p_contract_id, 'amount', p_expected_amount)::text);
  v_op app_private.canonical_write_operations;
  v_amount numeric;
  v_result jsonb;
  v_voucher uuid := gen_random_uuid();
  v_code text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Bạn cần đăng nhập.' USING ERRCODE = '42501'; END IF;
  IF v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$' THEN
    RAISE EXCEPTION 'Mã lệnh trả tiền dư không hợp lệ.' USING ERRCODE = '22023';
  END IF;

  SELECT c.organization_id INTO v_org FROM public.contracts c
   WHERE c.id = p_contract_id AND c.deleted_at IS NULL AND c.organization_id = ANY (public.my_org_ids());
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy hợp đồng.' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  SELECT a.membership_id INTO v_member FROM app_private.ie_compat_actor_v2(v_org) a WHERE a.user_id = v_actor;
  SELECT c.room_id, r.building_id, c.status INTO v_room, v_building, v_status
    FROM public.contracts c
    JOIN public.rooms r ON r.id = c.room_id AND r.deleted_at IS NULL AND r.organization_id = v_org
    JOIN public.buildings b ON b.id = r.building_id AND b.deleted_at IS NULL AND b.organization_id = v_org
    JOIN public.organizations o ON o.id = c.organization_id AND o.status = 'ACTIVE'
   WHERE c.id = p_contract_id AND c.organization_id = v_org AND c.deleted_at IS NULL
   FOR UPDATE OF c;
  IF NOT FOUND OR v_member IS NULL THEN RAISE EXCEPTION 'Không tìm thấy hợp đồng.' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM app_private.authorize_tenant_action_v3(
                   v_actor, v_org, 'excess_amounts.edit', v_building, NULL) WHERE allowed) THEN
    RAISE EXCEPTION 'Trả lại khách cần quyền sửa tiền dư của khách.' USING ERRCODE = '42501';
  END IF;

  -- Gửi lại đúng mã lệnh lấy kết quả cũ, kể cả khi số dư đã về 0.
  INSERT INTO app_private.canonical_write_operations (
    organization_id, operation, subject_scope, actor_id, idempotency_key, payload_hash
  ) VALUES (v_org, 'customer.credit.refund.v1', p_contract_id::text, v_actor, v_key, v_hash)
  ON CONFLICT (organization_id, operation, subject_scope, actor_id, idempotency_key) DO NOTHING;
  SELECT * INTO STRICT v_op FROM app_private.canonical_write_operations op
   WHERE op.organization_id = v_org AND op.operation = 'customer.credit.refund.v1'
     AND op.subject_scope = p_contract_id::text AND op.actor_id = v_actor AND op.idempotency_key = v_key
   FOR UPDATE;
  IF v_op.payload_hash IS DISTINCT FROM v_hash THEN
    RAISE EXCEPTION 'Mã lệnh này đã dùng cho số tiền khác.' USING ERRCODE = '23505';
  END IF;
  IF v_op.completed_at IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.income_expenses ie WHERE ie.id = v_op.subject_id AND ie.organization_id = v_org
        AND ie.approval_status <> 'CANCELLED' AND ie.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Phiếu của lần bấm này đã huỷ sau đó. Tải lại trang rồi bấm lại.' USING ERRCODE = 'PT409';
    END IF;
    RETURN v_op.response_payload;
  END IF;

  IF v_status = 'TERMINATED' OR EXISTS (
    SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id = p_contract_id
      AND e.organization_id = v_org AND e.state IN ('PENDING', 'FINALIZED')
  ) THEN
    RAISE EXCEPTION 'Hợp đồng đã thanh lý. Tiền dư xử lý ở phần quyết toán.' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.excess_amounts e WHERE e.organization_id = v_org
      AND e.contract_id = p_contract_id AND e.amount <> 0 AND e.credit_lot_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Số dư này ghi theo kiểu cũ, máy chưa trả được. Báo chủ công ty.' USING ERRCODE = '55000';
  END IF;
  IF app_private.evaluate_feature_route('customer.credit.reverse.v1', v_org) IS DISTINCT FROM 'CANONICAL'
     OR app_private.evaluate_feature_route('customer.credit.apply.v1', v_org) IS DISTINCT FROM 'CANONICAL' THEN
    RAISE EXCEPTION 'Công ty chưa bật tính năng xử lý tiền dư.' USING ERRCODE = '55000';
  END IF;
  BEGIN
    v_amount := app_private.contract_customer_credit_balance_v1(p_contract_id, v_org);
  EXCEPTION WHEN SQLSTATE '55000' THEN
    RAISE EXCEPTION 'Số dư của khách chưa khớp. Báo chủ công ty.' USING ERRCODE = '55000';
  END;
  IF v_amount IS DISTINCT FROM p_expected_amount OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Số dư đã đổi, tải lại trang.' USING ERRCODE = 'PT409';
  END IF;

  v_result := app_private.apply_customer_credit_fifo_v1(
    v_actor, p_contract_id, v_amount, NULL, 'MANUAL', 'Trả lại tiền dư cho khách', 'refund:' || md5(v_key)
  );
  IF (v_result->>'remaining_amount')::numeric IS DISTINCT FROM 0
     OR (v_result->>'applied_amount')::numeric IS DISTINCT FROM v_amount THEN
    RAISE EXCEPTION 'Số dư đã đổi, tải lại trang.' USING ERRCODE = 'PT409';
  END IF;
  INSERT INTO public.income_expenses (
    id, user_id, type, name, building_id, room_id, contract_id, voucher_date, total_amount,
    approval_status, organization_id, account_id, system_source,
    posting_mode, posting_status, review_state, review_version, approval_version, posting_version,
    maker_user_id, maker_membership_id, birth_operation_id, birth_txid, source_payload_hash,
    counts_in_business_result, kqkd_amount, recognition_date, recognition_source_mode, business_result_accounting
  ) VALUES (
    v_voucher, v_actor, 'EXPENSE', 'Trả lại tiền dư cho khách', v_building, v_room, p_contract_id, public.org_today_v1(v_org), v_amount,
    'UNAPPROVED', v_org, NULL, 'customer_credit.refund',
    'CASHBOOK', 'UNPOSTED', 'PENDING', 1, 1, 1,
    v_actor, v_member, gen_random_uuid(), pg_current_xact_id(), v_hash,
    false, 0, public.org_today_v1(v_org), 'BASE', false
  ) RETURNING code INTO v_code;
  INSERT INTO app_private.income_expense_flow_ownership (
    income_expense_id, organization_id, flow_kind, flow_version, lifecycle_owner, lifecycle_state,
    writer_operation, payload_hash_scheme, payload_hash_value, maker_user_id, claimed_by_user_id
  ) VALUES (
    v_voucher, v_org, 'CANONICAL_INCOME_EXPENSE', 1, 'APPROVAL_ENGINE_V2', 'DRAFT',
    'customer.credit.refund.v1', 'PG_MD5_JSONB_TEXT_V1', v_hash, v_actor, v_actor
  );

  INSERT INTO app_private.customer_credit_refund_applications(application_id, organization_id, voucher_id)
    SELECT (a->>'application_id')::uuid, v_org, v_voucher FROM jsonb_array_elements(v_result->'applications') a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không ghi được khoản trả lại khách.' USING ERRCODE = '55000'; END IF;
  v_result := jsonb_build_object('voucher_id', v_voucher, 'code', v_code, 'amount', v_amount);
  UPDATE app_private.canonical_write_operations op
     SET completed_at = clock_timestamp(), subject_id = v_voucher, response_payload = v_result
   WHERE op.organization_id = v_org AND op.operation = 'customer.credit.refund.v1'
     AND op.subject_scope = p_contract_id::text AND op.actor_id = v_actor AND op.idempotency_key = v_key;
  RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.refund_customer_credit_v1(uuid, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refund_customer_credit_v1(uuid, numeric, text) TO authenticated;


CREATE OR REPLACE FUNCTION app_private.thu_chi_goc_phieu_v1(p_ie income_expenses)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT CASE
    WHEN p_ie.system_source = 'customer_credit.refund' THEN 'tiền dư của khách'
    WHEN p_ie.salary_staff_id IS NOT NULL OR p_ie.system_source LIKE 'salary%' THEN 'bảng lương'
    WHEN p_ie.system_source LIKE 'profit.%' THEN 'bảng chia lợi nhuận'
    WHEN p_ie.shareholder_id IS NOT NULL OR p_ie.profit_manager_id IS NOT NULL THEN 'sổ cổ đông'
    WHEN p_ie.system_source LIKE 'handover.%' OR p_ie.handover_transfer_id IS NOT NULL THEN 'phiên bàn giao tiền'
    WHEN p_ie.system_source = 'contract.commission' OR p_ie.commission_kind IS NOT NULL THEN 'hoa hồng của hợp đồng'
    WHEN p_ie.system_source LIKE 'termination.%' OR p_ie.system_source LIKE 'exit%' THEN 'hồ sơ trả phòng'
    WHEN p_ie.utility_account_id IS NOT NULL OR p_ie.system_source LIKE 'utility%' THEN 'hoá đơn điện nước'
    WHEN p_ie.invoice_id IS NOT NULL OR p_ie.payment_id IS NOT NULL OR p_ie.payment_collection_id IS NOT NULL
      OR p_ie.system_source LIKE 'invoice.%' THEN 'hoá đơn của khách'
    WHEN p_ie.system_source LIKE '%deposit%' OR p_ie.system_source LIKE 'reservation.%' OR p_ie.system_source LIKE 'contract.create%'
      OR p_ie.system_source LIKE 'adjustment.%' OR public.ie_has_deposit_item(p_ie.id) THEN 'hồ sơ cọc'
    WHEN p_ie.system_source LIKE '%fee%' THEN 'phí theo kỳ'
    WHEN p_ie.system_source IS NOT NULL OR p_ie.reversal_of_income_expense_id IS NOT NULL
      OR app_private.ie_flow_system_owned_v2(p_ie.id) THEN 'hồ sơ gốc'
  END;
$function$;

CREATE OR REPLACE FUNCTION app_private.reverse_customer_credit_application_lifo_v1(p_actor uuid, p_application_id uuid, p_reason text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_contract_id uuid;
  v_org uuid;
  v_building_id uuid;
  v_owner uuid;
  v_authz boolean;
  v_route text;
  v_hash text;
  v_operation app_private.canonical_write_operations%ROWTYPE;
  v_application public.customer_credit_applications%ROWTYPE;
  v_lot public.customer_credit_lots%ROWTYPE;
  v_latest_application_id uuid;
  v_ledger_balance numeric(15,2);
  v_new_remaining numeric(15,2);
  v_reversal_excess_id uuid;
  v_response jsonb;
BEGIN
  IF p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Invalid credit reversal actor' USING ERRCODE = '42501';
  END IF;
  IF v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$' THEN
    RAISE EXCEPTION 'Invalid idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_reason) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'Credit reversal reason must contain 8-1000 characters'
      USING ERRCODE = '22023';
  END IF;

  SELECT lot.contract_id INTO v_contract_id
  FROM public.customer_credit_applications application_row
  JOIN public.customer_credit_lots lot ON lot.id = application_row.credit_lot_id
  WHERE application_row.id = p_application_id;

  IF v_contract_id IS NULL THEN
    RAISE EXCEPTION 'Customer credit application not found' USING ERRCODE = '42501';
  END IF;

  SELECT contract_row.organization_id, room_row.building_id, contract_row.user_id
    INTO v_org, v_building_id, v_owner
  FROM public.contracts contract_row
  JOIN public.rooms room_row
    ON room_row.id = contract_row.room_id AND room_row.deleted_at IS NULL
  JOIN public.buildings building_row
    ON building_row.id = room_row.building_id
   AND building_row.deleted_at IS NULL
   AND building_row.organization_id = contract_row.organization_id
  JOIN public.organizations organization_row
    ON organization_row.id = contract_row.organization_id
   AND organization_row.status = 'ACTIVE'
  WHERE contract_row.id = v_contract_id
    AND contract_row.deleted_at IS NULL
  FOR UPDATE OF contract_row;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Contract is outside an active organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_application
  FROM public.customer_credit_applications application_row
  WHERE application_row.id = p_application_id
  FOR UPDATE;

  SELECT * INTO v_lot
  FROM public.customer_credit_lots lot
  WHERE lot.id = v_application.credit_lot_id
    AND lot.organization_id = v_org
    AND lot.contract_id = v_contract_id
  FOR UPDATE;

  IF v_lot.id IS NULL OR v_application.organization_id <> v_org THEN
    RAISE EXCEPTION 'Credit application tenant chain is invalid'
      USING ERRCODE = '42501';
  END IF;

  PERFORM app_private.lock_org_for_decision_v1(v_org);
  SELECT allowed INTO v_authz
  FROM app_private.authorize_tenant_action_v3(
    p_actor, v_org, 'excess_amounts.edit', v_building_id, NULL
  );
  IF NOT COALESCE(v_authz, false) THEN
    RAISE EXCEPTION 'Missing permission to reverse customer credit'
      USING ERRCODE = '42501';
  END IF;

  v_hash := md5(jsonb_build_object(
    'application_id', p_application_id,
    'reason', v_reason
  )::text);

  INSERT INTO app_private.canonical_write_operations (
    organization_id, operation, subject_scope, actor_id,
    idempotency_key, payload_hash
  ) VALUES (
    v_org, 'customer.credit.reverse.v1', p_application_id::text,
    p_actor, v_key, v_hash
  ) ON CONFLICT (
    organization_id, operation, subject_scope, actor_id, idempotency_key
  ) DO NOTHING;

  SELECT * INTO v_operation
  FROM app_private.canonical_write_operations operation_row
  WHERE operation_row.organization_id = v_org
    AND operation_row.operation = 'customer.credit.reverse.v1'
    AND operation_row.subject_scope = p_application_id::text
    AND operation_row.actor_id = p_actor
    AND operation_row.idempotency_key = v_key
  FOR UPDATE;

  IF v_operation.payload_hash <> v_hash THEN
    RAISE EXCEPTION 'idempotency_key was reused with a different payload'
      USING ERRCODE = '23505';
  END IF;
  IF v_operation.completed_at IS NOT NULL THEN
    RETURN v_operation.response_payload;
  END IF;

  v_route := app_private.evaluate_feature_route('customer.credit.reverse.v1', v_org);
  IF v_route <> 'CANONICAL' THEN
    RAISE EXCEPTION 'Customer credit writer is not enabled'
      USING ERRCODE = '55000';
  END IF;

  IF v_application.reversed_at IS NOT NULL THEN
    IF v_application.reversal_idempotency_key IS DISTINCT FROM v_key THEN
      RAISE EXCEPTION 'Customer credit application was already reversed'
        USING ERRCODE = '23505';
    END IF;

    v_response := jsonb_build_object(
      'application_id', v_application.id,
      'credit_lot_id', v_application.credit_lot_id,
      'reversal_excess_amount_id', v_application.reversal_excess_amount_id,
      'reversed_amount', v_application.amount,
      'remaining_amount', v_lot.remaining_amount,
      'noop', true
    );
    UPDATE app_private.canonical_write_operations
       SET subject_id = v_application.id,
           completed_at = clock_timestamp(),
           response_payload = v_response
     WHERE organization_id = v_org
       AND operation = 'customer.credit.reverse.v1'
       AND subject_scope = p_application_id::text
       AND actor_id = p_actor
       AND idempotency_key = v_key;
    RETURN v_response;
  END IF;

  SELECT application_row.id INTO v_latest_application_id
  FROM public.customer_credit_applications application_row
  JOIN public.customer_credit_lots lot
    ON lot.id = application_row.credit_lot_id
  WHERE lot.organization_id = v_org
    AND lot.contract_id = v_contract_id
    AND application_row.reversed_at IS NULL
  ORDER BY application_row.applied_at DESC, application_row.id DESC
  LIMIT 1
  FOR UPDATE OF application_row;

  IF v_latest_application_id IS DISTINCT FROM p_application_id THEN
    RAISE EXCEPTION '%', coalesce(app_private.customer_credit_reverse_block_v1(v_latest_application_id),
                                  'Tiền dư đã thay đổi. Tải lại trang rồi thử lại.')
      USING ERRCODE = '55000';
  END IF;
  IF v_lot.status = 'REVERSED'
     OR v_lot.remaining_amount + v_application.amount > v_lot.amount THEN
    RAISE EXCEPTION 'Credit lot cannot absorb the application reversal'
      USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(sum(excess.amount), 0)::numeric(15,2)
    INTO v_ledger_balance
  FROM public.excess_amounts excess
  WHERE excess.organization_id = v_org
    AND excess.credit_lot_id = v_lot.id;
  IF abs(v_ledger_balance - v_lot.remaining_amount) >= 0.01 THEN
    RAISE EXCEPTION 'Credit lot balance does not match the compatibility ledger'
      USING ERRCODE = '55000';
  END IF;

  v_new_remaining := v_lot.remaining_amount + v_application.amount;
  PERFORM app_private.begin_accounting_chain_write_v1();

  INSERT INTO public.excess_amounts (
    organization_id, user_id, contract_id, amount, description,
    source_invoice_id, source_payment_id, credit_lot_id
  ) VALUES (
    v_org, v_owner, v_contract_id, v_application.amount,
    'Reverse customer credit: ' || v_reason,
    v_application.invoice_id, NULL, v_lot.id
  ) RETURNING id INTO v_reversal_excess_id;

  UPDATE public.customer_credit_applications
     SET reversed_at = clock_timestamp(),
         reversed_by = p_actor,
         reversal_excess_amount_id = v_reversal_excess_id,
         reversal_idempotency_key = v_key,
         reversal_reason = v_reason
   WHERE id = v_application.id;

  UPDATE public.customer_credit_lots
     SET remaining_amount = v_new_remaining,
         status = 'ACTIVE'
   WHERE id = v_lot.id;

  v_response := jsonb_build_object(
    'application_id', v_application.id,
    'credit_lot_id', v_lot.id,
    'reversal_excess_amount_id', v_reversal_excess_id,
    'reversed_amount', v_application.amount,
    'remaining_amount', v_new_remaining,
    'noop', false
  );

  UPDATE app_private.canonical_write_operations
     SET subject_id = v_application.id,
         completed_at = clock_timestamp(),
         response_payload = v_response
   WHERE organization_id = v_org
     AND operation = 'customer.credit.reverse.v1'
     AND subject_scope = p_application_id::text
     AND actor_id = p_actor
     AND idempotency_key = v_key;

  PERFORM app_private.end_accounting_chain_write_v1();
  RETURN v_response;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.thu_chi_huy_loi_v1(p_voucher uuid, p_reason text, p_key text, p_expected_approval bigint DEFAULT NULL::bigint, p_expected_posting bigint DEFAULT NULL::bigint, p_operation text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ly_do text := app_private.thu_chi_ly_do_v1(p_reason, 'huỷ');
  v_ie    public.income_expenses;
  v_uid   uuid;
  v_mid   uuid;
  v_op    app_private.canonical_write_operations;
  v_nguoi jsonb;
  v_xet   jsonb;
  v_ten   text;
  v_mode  text;
  v_loi   jsonb;
  v_ctx   uuid;
  v_giu   app_private.invoice_refund_reservations;
  v_application uuid;
  v_cho   boolean := false;
  v_doi   boolean := true;
  v_hd    uuid;
  v_tra   jsonb;
BEGIN
  p_operation := COALESCE(p_operation, 'thu_chi.huy.v1');
  IF p_voucher IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu.' USING ERRCODE = '22023';
  END IF;
  p_key := app_private.thu_chi_ma_lan_bam_v1(p_key);
  -- Đọc chưa khoá để biết người bấm có được thấy phiếu không; loại phiếu quyết thứ tự khoá ở bước sau.
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher;
  IF NOT FOUND OR v_ie.deleted_at IS NOT NULL OR (auth.uid() IS NOT NULL AND NOT (v_ie.organization_id = ANY (public.my_org_ids()))) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  SELECT r.user_id, r.membership_id INTO v_uid, v_mid FROM app_private.thu_chi_nguoi_bam_v1(v_ie.organization_id) r;
  IF NOT COALESCE(app_private.ie_supplement_can_read_v1(p_voucher), false) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  v_ten := app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name);

  -- Phiếu bàn giao và phiếu chia lợi nhuận có hàm riêng tự khoá theo thứ tự của nó.
  IF COALESCE(v_ie.system_source, '') NOT IN ('profit.ledger_payout', 'profit.manager_salary') AND v_ie.handover_transfer_id IS NULL THEN
    PERFORM app_private.thu_chi_khoa_de_huy_v1(p_voucher);
    IF v_ie.system_source = 'customer_credit.refund' THEN
      PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);
      PERFORM 1 FROM public.contracts c WHERE c.id = v_ie.contract_id AND c.organization_id = v_ie.organization_id FOR UPDATE;
    END IF;
    SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher AND ie.deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002'; END IF;
  END IF;
  -- Không xin quyền ghi (token) ở đây: từng nhánh dưới tự xin đúng cho phiếu của nó.
  v_op := app_private.thu_chi_mo_lan_bam_v1(v_ie.organization_id, p_operation, p_voucher, v_uid, v_mid, p_key,
    md5(jsonb_build_object('v', p_voucher, 'r', v_ly_do, 'a', p_expected_approval, 'p', p_expected_posting)::text), false);
  IF v_op.completed_at IS NOT NULL THEN
    RETURN COALESCE(v_op.response_payload, '{}'::jsonb);
  END IF;

  v_nguoi := app_private.thu_chi_ho_so_nguoi_v1(v_ie.organization_id, ARRAY[v_ie.building_id]);
  v_xet := app_private.thu_chi_xet_huy_v1(v_ie, v_nguoi);
  v_mode := v_xet->>'mode';
  IF v_ie.approval_status = 'CANCELLED' THEN
    v_doi := false;
  ELSIF NOT (v_xet->>'allowed')::boolean THEN
    RAISE EXCEPTION '%: %', v_ten, v_xet->>'reason' USING ERRCODE = v_xet->>'ma';
  ELSIF (p_expected_approval IS NOT NULL AND v_ie.approval_version <> p_expected_approval)
     OR (p_expected_posting IS NOT NULL AND v_ie.posting_version <> p_expected_posting) THEN
    RAISE EXCEPTION '%: Phiếu vừa có người đổi. Tải lại rồi bấm Huỷ lần nữa.', v_ten USING ERRCODE = 'PT409';
  ELSIF v_mode = 'BAN_GIAO' THEN
    PERFORM public.request_cancel_handover((app_private.thu_chi_phien_ban_giao_v1(v_ie)).id, v_ly_do);
    v_cho := true;
  ELSIF v_mode = 'BO_COC' THEN
    PERFORM public.set_termination_forfeit_status_v1(p_voucher, 'CANCELLED');
    -- Lật cặp bỏ cọc không ghi lý do ở đâu cả: ghi thêm cho cả hai chân.
    INSERT INTO app_private.income_expense_cancellations
      (income_expense_id, organization_id, cancelled_by, cancel_reason, cancellation_kind, created_at_snap, approved_at_snap, amount_snap, cashbook_snap)
    SELECT e.id, e.organization_id, v_uid, v_ly_do, 'CANCELLED_UNPOSTED', e.created_at, v_ie.approved_at, e.total_amount, e.account_id
      FROM public.income_expenses e
     WHERE e.id = p_voucher OR e.id IN (SELECT (k.value->>'voucherId')::uuid FROM jsonb_array_elements(v_xet->'kem') k(value))
    ON CONFLICT (income_expense_id) DO NOTHING;
  ELSIF v_mode = 'LOI_NHUAN' AND v_ie.system_source IN ('profit.ledger_payout', 'profit.manager_salary') THEN
    v_loi := public.profit_ledger_payout_cancel_v1(p_voucher, v_ly_do, left(regexp_replace(p_key, '[^A-Za-z0-9._:-]', '-', 'g'), 190) || ':ln', NULL);
  ELSIF v_mode = 'CHUYEN_SO' THEN
    PERFORM app_private.cancel_income_voucher_core_v1((v_xet #>> '{kem,0,voucherId}')::uuid, v_ly_do, v_uid, v_mid);
    v_loi := app_private.cancel_income_voucher_core_v1(p_voucher, v_ly_do, v_uid, v_mid);
  ELSIF v_mode = 'THU' THEN
    v_loi := public.cancel_income_voucher_v1(p_voucher, v_ly_do);
  ELSIF v_mode = 'LUONG' THEN
    v_loi := app_private.thu_chi_huy_luong_v1(p_voucher, v_ly_do, v_uid, v_mid);
  ELSE
    v_ctx := app_private.begin_existing_commission_reason_v1(p_voucher, 'CANCEL', v_ly_do);
    -- Hồ sơ cọc giữ chỗ khoá phiếu hoàn của nó: xin quyền ghi đúng lần này. Huỷ xong khách lại ở trạng thái chờ hoàn.
    IF v_ie.system_source = 'reservation.refund' THEN
      PERFORM app_private.reservation_authorize_reversal_v1(p_voucher,
        COALESCE((app_private.thu_chi_but_toan_song_v1(p_voucher)).account_id, v_ie.account_id));
      INSERT INTO app_private.reservation_settlement_write_tokens (settlement_id, xid)
      SELECT l.settlement_id, pg_current_xact_id() FROM public.reservation_settlement_vouchers l WHERE l.voucher_id = p_voucher
      ON CONFLICT DO NOTHING;
    END IF;
    v_loi := app_private.cancel_income_voucher_core_v1(p_voucher, v_ly_do, v_uid, v_mid);
    IF v_ie.system_source = 'customer_credit.refund' THEN
      FOR v_application IN
        SELECT a.id FROM app_private.customer_credit_refund_applications x
          JOIN public.customer_credit_applications a ON a.id = x.application_id AND a.organization_id = x.organization_id
         WHERE x.voucher_id = p_voucher AND x.organization_id = v_ie.organization_id AND a.reversed_at IS NULL
         ORDER BY a.applied_at DESC, a.id DESC
      LOOP
        PERFORM app_private.reverse_customer_credit_application_lifo_v1(
          v_uid, v_application, left('Huỷ phiếu trả tiền dư: ' || v_ly_do, 1000), 'refund-cancel:' || v_application::text
        );
      END LOOP;
    END IF;
    DELETE FROM app_private.reservation_settlement_write_tokens t
     USING public.reservation_settlement_vouchers l
     WHERE l.voucher_id = p_voucher AND t.settlement_id = l.settlement_id AND t.xid = pg_current_xact_id();
    DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;
    IF v_mode = 'HOAN_HOA_DON' THEN
      SELECT * INTO v_giu FROM app_private.invoice_refund_reservations r
       WHERE r.refund_voucher_id = p_voucher AND r.reservation_state IN ('HELD', 'CONSUMED') FOR UPDATE;
      IF FOUND THEN
        PERFORM app_private.transition_invoice_refund_reservation_v2(
          v_ie.organization_id, v_giu.id, CASE WHEN v_giu.reservation_state = 'HELD' THEN 'RELEASED' ELSE 'REVERSED' END,
          (v_loi->>'reversal_posting_id')::uuid, v_giu.state_version, v_ly_do);
      END IF;
    END IF;
    UPDATE public.special_fee_claims c
       SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = v_uid, cancel_reason = v_ly_do
     WHERE c.voucher_id = p_voucher AND c.status = 'GENERATED';
    IF v_ie.contract_id IS NOT NULL AND public.ie_has_deposit_item(p_voucher) THEN
      PERFORM public.recompute_contract_deposit_paid(v_ie.contract_id);
    END IF;
  END IF;
  IF v_doi AND NOT v_cho THEN
    -- Yêu cầu duyệt còn mở của phiếu không còn gì để duyệt.
    UPDATE public.approval_requests ar
       SET state = 'CANCELLED', outcome_kind = 'CANCELLED', outcome_reason = v_ly_do,
           closed_by_membership_id = v_mid, closed_at = now()
     WHERE ar.organization_id = v_ie.organization_id AND ar.subject_type = 'INCOME_EXPENSE'
       AND ar.subject_id = p_voucher AND ar.state = 'PENDING_APPROVAL';
  END IF;

  v_tra := jsonb_build_object(
    'voucherId', p_voucher, 'changed', v_doi, 'pending', v_cho, 'mode', v_mode,
    'effects', CASE WHEN v_doi THEN v_xet->'effects' ELSE '[]'::jsonb END,
    'alsoCancelled', CASE WHEN v_doi THEN v_xet->'kem' ELSE '[]'::jsonb END,
    'cancellationKind', v_loi->>'cancellation_kind', 'reversalPostingId', v_loi->>'reversal_posting_id');
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, p_operation, p_voucher::text, v_uid, p_key, p_voucher, v_tra,
    CASE WHEN v_cho THEN 'PENDING' WHEN v_doi THEN 'CANCELLED' ELSE 'ALREADY_CANCELLED' END,
    v_ie.review_version, NULL, NULL);
  RETURN v_tra;
END
$function$;

CREATE OR REPLACE FUNCTION app_private.thu_chi_xet_huy_v1(p_ie income_expenses, p_nguoi jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_nguoi  uuid := (p_nguoi->>'nguoi')::uuid;
  v_mot    boolean := COALESCE((p_nguoi->>'mot_duong')::boolean, false);
  v_chu    boolean := COALESCE((p_nguoi->>'chu')::boolean, false) OR COALESCE((p_nguoi->>'super')::boolean, false);
  v_nguon  text := COALESCE(p_ie.system_source, '');
  v_tt     text := app_private.thu_chi_trang_thai_v1(p_ie);
  v_mode   text := 'THUONG';
  v_ly_do  text;
  v_ma     text := '55000';
  v_ef     text[] := '{}';
  v_kem    jsonb := '[]'::jsonb;
  v_flow   text;
  v_goc    public.income_expense_postings;
  v_so_ten text;
  v_ma_sau text;
  v_phien  public.cash_handovers;
  v_kia    public.income_expenses;
  v_id     uuid;
  r        record;
  v_phi    boolean := false;
  v_hh     boolean;
  v_duoc   boolean;
BEGIN
  IF v_tt = 'DA_HUY' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'Phiếu đã huỷ.', 'ma', v_ma, 'mode', v_mode, 'effects', '[]'::jsonb, 'kem', v_kem);
  END IF;
  SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id;
  v_goc := app_private.thu_chi_but_toan_song_v1(p_ie.id);
  IF v_goc.id IS NOT NULL THEN
    SELECT a.name INTO v_so_ten FROM public.accounts a WHERE a.id = v_goc.account_id;
    v_ef := v_ef || CASE WHEN p_ie.type = 'EXPENSE'
      THEN format('Trả lại %s vào sổ «%s».', app_private.thu_chi_tien_v1(v_goc.gross_amount), v_so_ten)
      ELSE format('Trừ %s khỏi sổ «%s».', app_private.thu_chi_tien_v1(v_goc.gross_amount), v_so_ten) END;
  ELSIF v_tt <> 'GHI_NHAN' THEN
    v_ef := v_ef || 'Phiếu chưa vào sổ quỹ nên số dư không đổi.'::text;
  END IF;

  -- 1. Phiếu ghi lại một lần thu đã huỷ: huỷ nó là đưa tiền đã trả khách quay lại sổ.
  IF p_ie.reversal_of_income_expense_id IS NOT NULL OR v_flow = 'INVOICE_COLLECTION_REVERSAL_V5' THEN
    v_ly_do := 'Đây là phiếu ghi lại một lần thu đã huỷ, không huỷ riêng.';

  -- 2. Phiếu bàn giao và phiếu nằm trong phiên bàn giao.
  ELSIF v_nguon = 'handover.transfer' OR p_ie.handover_transfer_id IS NOT NULL THEN
    v_mode := 'BAN_GIAO';
    v_phien := app_private.thu_chi_phien_ban_giao_v1(p_ie);
    IF v_phien.id IS NULL THEN
      v_ly_do := 'Phiên bàn giao của phiếu này không còn hiệu lực.';
    ELSIF v_nguoi NOT IN (v_phien.giver_id, v_phien.receiver_id) THEN
      v_ly_do := format('Chỉ người giao hoặc người nhận huỷ được phiên bàn giao %s.', v_phien.code);
      v_ma := '42501';
    ELSIF app_private.thu_chi_so_ngung_v1(ARRAY[v_phien.from_account_id, v_phien.to_account_id]) IS NOT NULL THEN
      v_ly_do := app_private.thu_chi_so_ngung_v1(ARRAY[v_phien.from_account_id, v_phien.to_account_id]);
    ELSIF v_phien.cancel_requested_by IS NOT NULL THEN
      v_ly_do := format(CASE WHEN v_phien.cancel_requested_by = v_nguoi THEN 'Phiên bàn giao %s đang chờ người kia xác nhận huỷ.'
        ELSE 'Người kia đã xin huỷ phiên bàn giao %s. Mở trang Bàn giao tiền để xác nhận hoặc từ chối.' END, v_phien.code);
    ELSE
      v_ef := ARRAY[format('Gửi yêu cầu huỷ phiên bàn giao %s. Người kia xác nhận thì cả phiên mới huỷ và tiền mới về sổ cũ.', v_phien.code)];
    END IF;
    RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'mode', v_mode,
      'effects', CASE WHEN v_ly_do IS NULL THEN to_jsonb(v_ef) ELSE '[]'::jsonb END, 'kem', v_kem);
  ELSIF (app_private.thu_chi_phien_ban_giao_v1(p_ie)).id IS NOT NULL THEN
    v_phien := app_private.thu_chi_phien_ban_giao_v1(p_ie);
    v_ly_do := format('Phiếu nằm trong phiên bàn giao %s. Huỷ phiên đó trước.', v_phien.code);

  -- Chuyển tiền giữa hai sổ.
  ELSIF v_nguon = 'cashbook.transfer' THEN
    v_mode := 'CHUYEN_SO';
    v_kia := app_private.thu_chi_ve_kia_chuyen_so_v1(p_ie);
    v_phien := app_private.thu_chi_phien_ban_giao_v1(v_kia);
    v_id := CASE WHEN p_ie.type = 'EXPENSE' THEN p_ie.account_id ELSE v_kia.account_id END;
    v_so_ten := (SELECT a.name FROM public.accounts a WHERE a.id = v_id);
    v_kem := jsonb_build_array(jsonb_build_object('voucherId', v_kia.id, 'code', v_kia.code));
    v_ef := ARRAY[format('Huỷ cả lần chuyển: %s từ sổ «%s» về lại sổ «%s».', app_private.thu_chi_tien_v1(p_ie.total_amount),
      (SELECT a.name FROM public.accounts a WHERE a.id = CASE WHEN p_ie.type = 'EXPENSE' THEN v_kia.account_id ELSE p_ie.account_id END), v_so_ten)];
    IF NOT v_chu AND NOT COALESCE((p_nguoi->'so') ? v_id::text, false) THEN
      v_ly_do := format('Tiền chuyển ra từ sổ «%s». Người giữ sổ đó hoặc chủ công ty mới huỷ được.', v_so_ten);
      v_ma := '42501';
    ELSIF v_phien.id IS NOT NULL THEN
      v_ly_do := format('Phiếu %s của lần chuyển này nằm trong phiên bàn giao %s. Huỷ phiên đó trước.', v_kia.code, v_phien.code);
    ELSE
      v_ly_do := app_private.thu_chi_khoa_ky_v1(v_kia, 'huỷ');
    END IF;

  -- 3. Tiền phòng đã trừ vào một phiếu lương còn sống: huỷ riêng thì lương vẫn trừ mà hoá đơn lại nợ.
  ELSIF p_ie.type = 'INCOME' AND app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_ie.id) IS NOT NULL
        AND EXISTS (SELECT 1 FROM public.income_expenses l
                     WHERE l.id = app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_ie.id)
                       AND l.deleted_at IS NULL AND l.approval_status <> 'CANCELLED') THEN
    v_ly_do := format('Tiền phòng này trừ vào phiếu lương %s. Huỷ phiếu lương đó thì phiếu này huỷ theo.',
      -- Mã phiếu lương chỉ nói cho người xem được phiếu lương đó.
      COALESCE((SELECT app_private.thu_chi_ten_phieu_v1(l.code, l.name) FROM public.income_expenses l
        WHERE l.id = app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_ie.id) AND app_private.ie_supplement_can_read_v1(l.id)), 'của nhân viên'));

  -- 4. Cặp bỏ cọc.
  ELSIF EXISTS (SELECT 1 FROM app_private.termination_forfeit_authorizations f
                 WHERE f.revenue_voucher_id = p_ie.id OR f.offset_voucher_id = p_ie.id) THEN
    v_mode := 'BO_COC';
    SELECT CASE WHEN f.revenue_voucher_id = p_ie.id THEN f.offset_voucher_id ELSE f.revenue_voucher_id END INTO v_id
      FROM app_private.termination_forfeit_authorizations f
     WHERE f.revenue_voucher_id = p_ie.id OR f.offset_voucher_id = p_ie.id LIMIT 1;
    SELECT jsonb_agg(jsonb_build_object('voucherId', e.id, 'code', e.code)) INTO v_kem FROM public.income_expenses e WHERE e.id = v_id;
    v_ef := ARRAY['Huỷ cả hai phiếu của lần bỏ cọc: phiếu ghi doanh thu và phiếu cấn trừ.',
                  'Hoá đơn bỏ cọc về chưa thu nên khách bị tính nợ lại. Hợp đồng vẫn là đã thanh lý và không ghi nhận bỏ cọc lần nữa được.',
                  'Sổ quỹ không đổi vì bỏ cọc không có tiền ra vào.'];
    IF NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'duyet') THEN
      v_ly_do := 'Huỷ lần bỏ cọc cần quyền duyệt phiếu ở toà này.';
      v_ma := '42501';
    END IF;

  -- 5. Các phiếu có hồ sơ riêng, tiền không ra vào sổ: sửa ở hồ sơ gốc.
  ELSIF v_nguon = 'reservation.refund' THEN
    v_mode := 'HOAN_KHACH';
    -- Phiếu cũ đã đảo tiền thì khoản cọc có thể đã hoàn bằng phiếu khác: huỷ nó không đổi gì ở trang Đặt cọc.
    IF p_ie.posting_status::text <> 'REVERSED' THEN
      v_ef := v_ef || 'Khách lại ở trạng thái chờ hoàn cọc. Hoàn lại ở trang Đặt cọc.'::text;
    END IF;
    -- Hồ sơ cọc giữ chỗ tự đòi người giữ sổ có quyền hoàn tác, chủ công ty cũng vậy (reservation_authorize_reversal_v1).
    IF NOT COALESCE((p_nguoi->'so') ? COALESCE(v_goc.account_id, p_ie.account_id)::text, false)
       OR NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'dao') THEN
      v_ly_do := format('Tiền hoàn cọc giữ chỗ ra từ sổ «%s». Người giữ sổ đó và có quyền hoàn tác phiếu mới huỷ được.',
        COALESCE(v_so_ten, (SELECT a.name FROM public.accounts a WHERE a.id = p_ie.account_id)));
      v_ma := '42501';
    END IF;
  ELSIF v_nguon LIKE 'reservation.%' THEN
    v_ly_do := 'Dòng ghi nhận bỏ cọc giữ chỗ, không có tiền ra vào và không huỷ riêng.';
  ELSIF p_ie.type = 'INCOME' AND (EXISTS (SELECT 1 FROM public.reservation_settlement_vouchers x WHERE x.voucher_id = p_ie.id)
                               OR EXISTS (SELECT 1 FROM public.reservation_deposit_settlements s WHERE s.source_voucher_id = p_ie.id)) THEN
    v_ly_do := 'Cọc giữ chỗ này đã xử lý (hoàn khách hoặc bỏ cọc) nên không huỷ phiếu thu được.';
  ELSIF v_nguon LIKE 'exit.support%' THEN
    v_ly_do := 'Đây là phần cọc khách cũ hỗ trợ khách mới. Đảo số hỗ trợ ở hồ sơ trả phòng.';
  ELSIF v_tt = 'GHI_NHAN' AND (v_nguon LIKE 'termination.%' OR v_nguon LIKE 'adjustment.%' OR v_nguon LIKE 'backfill.%') THEN
    v_ly_do := 'Đây là dòng ghi nhận của hồ sơ trả phòng, không có tiền ra vào. Muốn sửa thì sửa ở hồ sơ đó.';
  -- Phiếu cũ có dòng cấn trừ nằm trong sổ thật: vẫn là một nửa của cặp cấn trừ, huỷ riêng thì hai sổ lệch nhau.
  ELSIF v_nguon LIKE 'termination.%offset' THEN
    v_ly_do := 'Đây là dòng cấn trừ của hồ sơ trả phòng, đi cùng một phiếu thu. Muốn sửa thì sửa ở hồ sơ đó.';

  -- 6. Tiền chia lợi nhuận.
  ELSIF v_nguon IN ('profit.ledger_payout', 'profit.manager_salary') THEN
    v_mode := 'LOI_NHUAN';
    v_ef := v_ef || 'Số đã chia của người nhận giảm lại đúng bằng phiếu này.'::text;
    IF p_ie.approval_status = 'UNAPPROVED' AND p_ie.user_id = v_nguoi THEN NULL;
    ELSIF NOT COALESCE(app_private.can_v3(
                 CASE WHEN p_ie.shareholder_id IS NOT NULL THEN 'shareholder_profit.distribute' ELSE 'shareholder_profit.pay_manager' END,
                 p_ie.building_id, p_ie.account_id), false) THEN
      v_ly_do := 'Bạn không có quyền huỷ phiếu chia lợi nhuận.';
      v_ma := '42501';
    ELSIF v_goc.id IS NOT NULL AND NOT (p_nguoi->'so') ? v_goc.account_id::text THEN
      v_ly_do := format('Tiền ra từ sổ «%s». Người giữ sổ đó mới huỷ được.', v_so_ten);
      v_ma := '42501';
    END IF;

  -- 7. Phiếu THU.
  ELSIF p_ie.type = 'INCOME' THEN
    v_mode := 'THU';
    SELECT * INTO r FROM public.can_cancel_income_voucher_v1(ARRAY[p_ie.id]) c LIMIT 1;
    IF NOT COALESCE(r.eligible, false) THEN
      v_ma := CASE WHEN r.reason_code = 'NOT_OWNER' THEN '42501' ELSE '55000' END;
      IF r.reason_code = 'CREDIT_SPENT' THEN
        SELECT e.code INTO v_ma_sau FROM public.customer_credit_lots l
          JOIN public.customer_credit_applications a ON a.credit_lot_id = l.id AND a.organization_id = l.organization_id
          JOIN app_private.customer_credit_refund_applications x ON x.application_id = a.id AND x.organization_id = a.organization_id
          JOIN public.income_expenses e ON e.id = x.voucher_id AND e.organization_id = x.organization_id
         WHERE l.source_collection_id = p_ie.payment_collection_id AND l.organization_id = p_ie.organization_id
           AND a.reversed_at IS NULL ORDER BY a.applied_at DESC, a.id DESC LIMIT 1;
      END IF;
      v_ly_do := CASE r.reason_code
        WHEN 'NOT_OWNER' THEN 'Chỉ người đã thu khoản này hoặc chủ công ty huỷ được.'
        WHEN 'LIFO_ORDER' THEN format('Hoá đơn này còn khoản thu mới hơn (%s). Huỷ khoản đó trước.', COALESCE(r.blocking_voucher_code, 'không rõ mã'))
        WHEN 'CREDIT_SPENT' THEN CASE WHEN v_ma_sau IS NOT NULL
          THEN format('Tiền thừa của lần thu này đã trả lại khách bằng phiếu %s. Huỷ phiếu đó trước.', v_ma_sau)
          ELSE 'Tiền thừa của lần thu này đã cấn vào hoá đơn khác. Gỡ khoản cấn đó trước.' END
        WHEN 'REFUND_ALIVE' THEN format('Hoá đơn này còn phiếu hoàn khách %s. Huỷ phiếu đó trước rồi mới huỷ lần thu.', r.blocking_voucher_code)
        WHEN 'IS_REVERSAL' THEN 'Đây là phiếu ghi lại một lần thu đã huỷ, không huỷ riêng.'
        WHEN 'COUNTER_ALIVE' THEN format('Khoản thu này đã trả lại bằng phiếu chi %s nên không còn gì để huỷ.', COALESCE(r.blocking_voucher_code, ''))
        WHEN 'INVOICE_NO_PAYMENT' THEN 'Khoản thu này gắn hoá đơn mà thiếu dòng thanh toán. Huỷ ở hồ sơ hoá đơn hoặc hồ sơ trả phòng.'
        WHEN 'ALREADY_CANCELLED' THEN 'Lần thu này đã huỷ trước đó.'
        ELSE COALESCE(app_private.thu_chi_khoa_ky_v1(p_ie, 'huỷ'), 'Phiếu này không huỷ được.') END;
    ELSE
      IF r.mode = 'COLLECTION' THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object('voucherId', e.id, 'code', e.code) ORDER BY e.code), '[]'::jsonb) INTO v_kem
          FROM public.invoice_payment_tenders t
          JOIN public.income_expenses e ON e.id = t.voucher_id
         WHERE t.collection_id = p_ie.payment_collection_id AND e.payment_collection_id = p_ie.payment_collection_id AND e.id <> p_ie.id
           AND e.deleted_at IS NULL AND e.approval_status <> 'CANCELLED' AND e.reversal_of_income_expense_id IS NULL;
        IF jsonb_array_length(v_kem) > 0 THEN
          v_ef := v_ef || format('Lần thu này gồm %s phiếu, huỷ cùng nhau.', jsonb_array_length(v_kem) + 1);
        END IF;
      END IF;
      IF p_ie.invoice_id IS NOT NULL THEN
        SELECT c.applied_amount, c.credit_amount INTO r FROM public.invoice_payment_collections c WHERE c.id = p_ie.payment_collection_id;
        IF NOT FOUND THEN
          v_ef := v_ef || 'Hoá đơn nợ lại số tiền này.'::text;
        ELSE
          IF r.applied_amount > 0 THEN
            v_ef := v_ef || format('Hoá đơn nợ lại %s.', app_private.thu_chi_tien_v1(r.applied_amount));
          END IF;
          IF r.credit_amount > 0 THEN
            v_ef := v_ef || format('Rút lại %s tiền thừa đang ghi cho khách.', app_private.thu_chi_tien_v1(r.credit_amount));
          END IF;
        END IF;
      ELSIF p_ie.contract_id IS NOT NULL THEN
        v_ef := v_ef || 'Số cọc đã thu của hợp đồng tính lại.'::text;
      END IF;
    END IF;

  ELSE
    -- 8. Phiếu CHI. Trước hết là những gì đổi theo, sau đó mới tới quyền.
    v_hh := v_nguon = 'contract.commission' OR p_ie.commission_kind IS NOT NULL;
    IF p_ie.salary_staff_id IS NOT NULL THEN
      v_mode := 'LUONG';
      SELECT sm.id, sm.period_month INTO r FROM public.salary_monthly sm WHERE sm.id = app_private.thu_chi_ky_luong_v1(p_ie.id);
      v_ef := v_ef || format(CASE WHEN v_tt = 'DA_CHI' THEN 'Bảng lương tháng %s của %s: phần đã trả giảm %s.'
                                     ELSE 'Bảng lương tháng %s của %s: phần đã trả không đổi vì phiếu này chưa chi.' END,
        COALESCE(to_char(r.period_month, 'MM/YYYY'), '(không rõ)'),
        COALESCE(app_private.ie_actor_display_name_v1(p_ie.salary_staff_id), 'nhân viên'),
        app_private.thu_chi_tien_v1(COALESCE((SELECT sum(i.amount) FROM public.income_expense_items i
          WHERE i.income_expense_id = p_ie.id AND i.description LIKE 'Tiền thực nhận%'), p_ie.total_amount)));
      SELECT t.id, t.payment_id, t.invoice_id, t.so_tien, e.code, e.organization_id INTO r
        FROM app_private.thu_chi_phieu_tru_phong_v1(p_ie.id) t JOIN public.income_expenses e ON e.id = t.id;
      IF FOUND THEN
        v_kem := jsonb_build_array(jsonb_build_object('voucherId', r.id, 'code', r.code));
        v_ef := v_ef || format('Huỷ luôn phiếu thu tiền phòng %s (%s) đã trừ vào lương; hoá đơn đó nợ lại từng ấy.',
                               r.code, app_private.thu_chi_tien_v1(r.so_tien));
        SELECT e.code INTO v_ma_sau
          FROM public.invoice_payment_collections c
          JOIN public.invoice_payment_tenders t2 ON t2.collection_id = c.id
          JOIN public.income_expenses e ON e.id = t2.voucher_id
         WHERE c.invoice_id = r.invoice_id AND c.status = 'ACTIVE'
           AND c.created_at > (SELECT p.created_at FROM public.payments p WHERE p.id = r.payment_id)
         ORDER BY c.created_at DESC LIMIT 1;
        IF FOUND THEN
          v_ly_do := format('Hoá đơn tiền phòng đã thu thêm sau khi trừ lương (%s). Huỷ khoản thu đó trước.', v_ma_sau);
        ELSE
          v_ly_do := app_private.thu_chi_khoa_ky_v1((SELECT e FROM public.income_expenses e WHERE e.id = r.id), 'huỷ');
          v_ma_sau := app_private.invoice_refund_conflict_v1(ARRAY[r.payment_id]);
          IF v_ly_do IS NULL AND v_ma_sau IS NOT NULL THEN
            v_ly_do := format('Hoá đơn tiền phòng trừ vào lương này còn phiếu hoàn khách %s. Huỷ phiếu đó trước.', v_ma_sau);
          END IF;
        END IF;
      END IF;
      IF v_ly_do IS NULL AND EXISTS (SELECT 1 FROM app_private.rent_support_salary_payments s
                                      WHERE s.organization_id = p_ie.organization_id AND s.salary_voucher_id = p_ie.id) THEN
        v_ly_do := 'Lần trả lương này gắn khoản hỗ trợ tiền phòng. Xử lý khoản hỗ trợ trước.';
      END IF;
    ELSIF v_hh THEN
      v_mode := 'HOA_HONG';
      v_ef := v_ef || 'Hoa hồng của hợp đồng này về chưa lập; lập lại được từ hợp đồng.'::text;
      IF v_tt = 'GHI_NHAN' AND EXISTS (
           SELECT 1 FROM public.salary_monthly sm
            WHERE sm.organization_id = p_ie.organization_id AND sm.status = 'LOCKED'
              AND sm.period_month = date_trunc('month', p_ie.voucher_date)::date
              AND COALESCE(sm.paid, 0) > 0) THEN
        v_ly_do := 'Hoa hồng này đã tính vào bảng lương đã chốt và đã trả. Mở lại bảng lương trước.';
      END IF;
    ELSIF v_nguon = 'customer_credit.refund' THEN
      v_mode := 'HOAN_KHACH';
      IF NOT EXISTS (SELECT 1 FROM app_private.authorize_tenant_action_v3(
                       v_nguoi, p_ie.organization_id, 'excess_amounts.edit', p_ie.building_id, NULL) WHERE allowed) THEN
        v_ly_do := 'Huỷ phiếu này cần quyền sửa tiền dư của khách.';
        v_ma := '42501';
      ELSIF NOT EXISTS (
        SELECT 1 FROM public.contracts c WHERE c.id = p_ie.contract_id
          AND c.organization_id = p_ie.organization_id AND c.deleted_at IS NULL
      ) THEN
        v_ly_do := 'Hợp đồng không còn tồn tại. Báo chủ công ty trước khi huỷ phiếu trả khách.';
      ELSIF app_private.evaluate_feature_route('customer.credit.reverse.v1', p_ie.organization_id) IS DISTINCT FROM 'CANONICAL' THEN
        v_ly_do := 'Công ty chưa bật tính năng gỡ tiền dư.';
      ELSE
        -- Không thể gỡ cả nhóm nếu còn lần trừ khác sau lần sớm nhất trong phiếu.
        WITH nhom AS (
          SELECT a.id, a.applied_at, a.amount FROM app_private.customer_credit_refund_applications x
            JOIN public.customer_credit_applications a ON a.id = x.application_id AND a.organization_id = x.organization_id
            JOIN public.customer_credit_lots l ON l.id = a.credit_lot_id AND l.organization_id = a.organization_id
           WHERE x.voucher_id = p_ie.id AND x.organization_id = p_ie.organization_id
             AND l.contract_id = p_ie.contract_id AND a.reversed_at IS NULL
        )
        SELECT sum(n.amount) AS tra_lai, (
          SELECT a.id FROM public.customer_credit_applications a
            JOIN public.customer_credit_lots l ON l.id = a.credit_lot_id AND l.organization_id = a.organization_id
           WHERE l.organization_id = p_ie.organization_id AND l.contract_id = p_ie.contract_id AND a.reversed_at IS NULL
             AND (a.applied_at, a.id) > (SELECT m.applied_at, m.id FROM nhom m ORDER BY m.applied_at, m.id LIMIT 1)
             AND NOT EXISTS (SELECT 1 FROM nhom m WHERE m.id = a.id)
           ORDER BY a.applied_at DESC, a.id DESC LIMIT 1
        ) AS can_go INTO r FROM nhom n;
        IF r.tra_lai IS DISTINCT FROM p_ie.total_amount THEN
          v_ly_do := 'Tiền dư không khớp với phiếu trả khách. Báo chủ công ty.';
        ELSIF r.can_go IS NOT NULL THEN
          v_ly_do := app_private.customer_credit_reverse_block_v1(r.can_go);
        ELSE
          v_ef := v_ef || format('Số dư của khách trở lại %s.', app_private.thu_chi_tien_v1(r.tra_lai + (
            SELECT coalesce(sum(l.remaining_amount), 0) FROM public.customer_credit_lots l
             WHERE l.contract_id = p_ie.contract_id AND l.organization_id = p_ie.organization_id AND l.status = 'ACTIVE'
          )));
          IF EXISTS (
            SELECT 1 FROM public.contracts c WHERE c.id = p_ie.contract_id
              AND c.organization_id = p_ie.organization_id AND c.status = 'TERMINATED'
          ) OR EXISTS (
            SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id = p_ie.contract_id
              AND e.organization_id = p_ie.organization_id AND e.state IN ('PENDING', 'FINALIZED')
          ) THEN
            v_ef := v_ef || 'Hợp đồng đã trả phòng. Tiền dư này không trả lại được bằng nút Trả lại khách. Hãy đối chiếu ở phần quyết toán.'::text;
          END IF;
        END IF;
      END IF;
    ELSIF v_nguon = 'termination.refund' THEN
      v_mode := 'HOAN_KHACH';
      v_ef := v_ef || CASE WHEN v_goc.id IS NOT NULL
        THEN 'Khoản hoàn cho khách bỏ khỏi hồ sơ trả phòng. Chỉ nhầm sổ hay nhầm ảnh thì dùng Hoàn tác rồi chi lại, đừng huỷ.'
        ELSE 'Khoản hoàn cho khách bỏ khỏi hồ sơ trả phòng. Muốn trả lại thì bấm Tạo bản sao trên phiếu này.' END::text;
    ELSIF v_flow = 'INVOICE_REFUND' THEN
      v_mode := 'HOAN_HOA_DON';
      v_ef := v_ef || 'Khoản tiền giữ để hoàn cho khách được nhả lại.'::text;
    ELSIF v_nguon = 'profit.house_pool_return' THEN
      v_mode := 'LOI_NHUAN';
      IF NOT v_chu THEN v_ly_do := 'Chỉ chủ công ty huỷ được phiếu này.'; v_ma := '42501'; END IF;
    END IF;
    IF v_flow IS NOT NULL AND v_flow NOT IN ('CANONICAL_INCOME_EXPENSE', 'INVOICE_REFUND') THEN
      v_ly_do := 'Phiếu do luồng thu tiền hoá đơn giữ, không huỷ riêng.';
      v_ma := '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM app_private.house_pool_expense_status h WHERE h.voucher_id = p_ie.id AND h.live) THEN
      v_ef := v_ef || 'Quỹ chung nhận lại phần đã trừ cho phiếu này.'::text;
    END IF;
    IF p_ie.repeat_parent_id IS NOT NULL THEN
      v_ef := v_ef || 'Phiếu lặp hằng tháng của kỳ này sẽ không tự lập lại.'::text;
    ELSIF COALESCE(p_ie.repeat_cycle, 'NONE') <> 'NONE' THEN
      v_ef := v_ef || 'Dừng luôn lịch lặp hằng tháng của phiếu này.'::text;
    END IF;

    -- Quyền. Đã chi thì tiền trả về một sổ thật, nên người huỷ phải đang giữ sổ đó hoặc là chủ công ty.
    IF v_ly_do IS NULL AND NOT v_chu THEN
      IF v_nguon IN ('utility.bill', 'fixed_fee', 'special_fee.v1') THEN
        v_phi := COALESCE((p_nguoi->>'admin')::boolean, false)
          OR EXISTS (SELECT 1 FROM public.buildings b WHERE b.id = p_ie.building_id AND b.user_id = v_nguoi)
          OR ((COALESCE(public.can_access_building(p_ie.building_id), false) OR COALESCE(public.ie_all_buildings_scope(p_ie.building_id), false))
              AND COALESCE(app_private.manager_collaboration_fee_auto_allowed_v1(p_ie.building_id), false));
      END IF;
      v_duoc := (p_ie.user_id = v_nguoi OR v_phi OR app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'huy'));
      IF NOT v_duoc THEN
        v_ly_do := 'Bạn không có quyền huỷ phiếu này. Nhờ người lập phiếu hoặc chủ công ty.';
        v_ma := '42501';
      ELSIF v_goc.id IS NOT NULL AND NOT (p_nguoi->'so') ? v_goc.account_id::text
            -- Công tắc tắt: người lập phiếu TAY được huỷ dù không giữ sổ, như trước. Phiếu máy sinh thì chưa bao giờ được.
            AND (v_mot OR NOT ((p_ie.user_id = v_nguoi AND v_nguon = '' AND NOT v_hh AND p_ie.salary_staff_id IS NULL) OR v_phi)) THEN
        v_ly_do := format('Tiền ra từ sổ «%s». Người giữ sổ đó hoặc chủ công ty mới huỷ được.', v_so_ten);
        v_ma := '42501';
      ELSIF COALESCE(p_ie.has_restricted_item, false) AND p_ie.user_id IS DISTINCT FROM v_nguoi
            AND NOT COALESCE((p_nguoi->>'han_che')::boolean, false) THEN
        v_ly_do := 'Phiếu có hạng mục hạn chế, bạn không có quyền huỷ.';
        v_ma := '42501';
      END IF;
    END IF;
    IF v_ly_do IS NULL AND v_goc.id IS NOT NULL AND COALESCE((p_nguoi->>'chuan_ke_toan')::boolean, false) THEN
      v_ly_do := 'Công ty đang bật Chuẩn kế toán: Hoàn tác trước rồi mới Huỷ.';
    END IF;
  END IF;

  IF v_ly_do IS NULL AND app_private.thu_chi_la_can_cu_dau_ky_v1(p_ie) THEN
    v_ly_do := 'Phiếu đã dùng làm căn cứ khoản ứng của cổ đông nên không huỷ được.';
    v_ma := '55000';
  END IF;
  IF v_ly_do IS NULL AND v_mode <> 'THU' THEN
    v_ly_do := app_private.thu_chi_khoa_ky_v1(p_ie, 'huỷ');
  END IF;
  -- Sau cùng, để câu này thay cho câu «đã chốt»: sổ ngưng thì mở lại sổ mới mở khoá kỳ được.
  IF v_ly_do IS NULL OR v_ma <> '42501' THEN
    SELECT COALESCE(app_private.thu_chi_phieu_so_ngung_v1(ARRAY[p_ie.id] || array_agg((k->>'voucherId')::uuid)), v_ly_do) INTO v_ly_do
      FROM jsonb_array_elements(v_kem) k;
    v_ma := '55000';
  END IF;
  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'mode', v_mode,
                            'effects', CASE WHEN v_ly_do IS NULL THEN to_jsonb(v_ef) ELSE '[]'::jsonb END, 'kem', v_kem);
END
$function$;
