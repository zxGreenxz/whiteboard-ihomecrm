DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='public.create_invoice_with_credit_v1(uuid,uuid,uuid,text,date,date,text,numeric,numeric,numeric,numeric,jsonb,text,numeric,text,boolean,jsonb,uuid,text,numeric,numeric,text,jsonb)'::regprocedure)
      NOT IN ('9a76b5203c3e6a3f815128904372c5ec','348aff22057f9c738393a1865fe10700') THEN
    RAISE EXCEPTION 'Thân hàm create_invoice_with_credit_v1 đã thay đổi' USING ERRCODE='55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='public.restore_invoice_with_credit_v1(uuid,text)'::regprocedure)
      NOT IN ('871759af885eef3d2608f71423ed938a','f58db0c91ed6262a27f36d1628871203') THEN
    RAISE EXCEPTION 'Thân hàm restore_invoice_with_credit_v1 đã thay đổi' USING ERRCODE='55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='app_private.spend_b0_source_v1(text,text)'::regprocedure)
      NOT IN ('35400038901f79a27d2e80875435c687','e2ee4f97cd264979b2248a07d2a183dc') THEN
    RAISE EXCEPTION 'Thân hàm spend_b0_source_v1 đã thay đổi' USING ERRCODE='55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='app_private.reverse_customer_credit_application_lifo_v1(uuid,uuid,text,text)'::regprocedure)
      NOT IN ('00b63abff4f9a9e61f8d01ccb908bfbf','9cf3dbe147f3eb0aab0a755a7ee4f39c') THEN
    RAISE EXCEPTION 'Thân hàm reverse_customer_credit_application_lifo_v1 đã thay đổi' USING ERRCODE='55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='app_private.thu_chi_xet_huy_v1(public.income_expenses,jsonb)'::regprocedure)
      NOT IN ('9a65f1d83249279b00892cf8aee70412','0701c6b0412bc61e095985c1929f7221') THEN
    RAISE EXCEPTION 'Thân hàm thu_chi_xet_huy_v1 đã thay đổi' USING ERRCODE='55000';
  END IF;
END
$check$;

-- Mỗi lần trừ một lô vào hoá đơn chỉ được ghi nhận một lần. Huỷ rồi khôi phục tạo
-- lần trừ mới, giữ nguyên liên kết của những lần đã huỷ để đối chiếu.
CREATE TABLE IF NOT EXISTS app_private.customer_credit_recognitions (
  application_id uuid PRIMARY KEY REFERENCES public.customer_credit_applications(id),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  voucher_id uuid NOT NULL UNIQUE REFERENCES public.income_expenses(id)
);
ALTER TABLE app_private.customer_credit_recognitions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.customer_credit_recognitions FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu và lần trừ dư phải cùng có hiệu lực hoặc cùng được gỡ.
-- Kiểm cuối giao dịch vì huỷ hoá đơn gỡ lần trừ sau khi huỷ phiếu.
CREATE OR REPLACE FUNCTION app_private.guard_customer_credit_recognition_cancel_v1()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_number text;
  v_active boolean;
BEGIN
  SELECT i.invoice_number, a.reversed_at IS NULL INTO v_number, v_active
    FROM app_private.customer_credit_recognitions r
    JOIN public.customer_credit_applications a ON a.id=r.application_id AND a.organization_id=r.organization_id
    JOIN public.income_expenses h ON h.id=r.voucher_id AND h.organization_id=r.organization_id
    LEFT JOIN public.invoices i ON i.id=a.invoice_id AND i.organization_id=r.organization_id
   WHERE r.voucher_id=OLD.id AND r.organization_id=OLD.organization_id
     AND (a.reversed_at IS NULL) IS DISTINCT FROM (h.approval_status='APPROVED' AND h.deleted_at IS NULL);
  IF FOUND THEN
    IF v_active THEN
      RAISE EXCEPTION 'Phiếu này đi theo hoá đơn %. Huỷ hoá đơn thì phiếu tự huỷ.',coalesce(v_number,'gốc')
        USING ERRCODE='P0001', HINT='job_rule:credit_voucher';
    END IF;
    RAISE EXCEPTION 'Phiếu này đi theo hoá đơn %. Khôi phục hoá đơn thì phiếu tự có lại.',coalesce(v_number,'gốc')
      USING ERRCODE='P0001', HINT='job_rule:credit_voucher';
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app_private.guard_customer_credit_recognition_cancel_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS guard_customer_credit_recognition_cancel ON public.income_expenses;
CREATE CONSTRAINT TRIGGER guard_customer_credit_recognition_cancel
AFTER UPDATE ON public.income_expenses DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD.system_source='customer_credit.recognition'
                   AND (NEW.approval_status IS DISTINCT FROM OLD.approval_status
                        OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at))
EXECUTE FUNCTION app_private.guard_customer_credit_recognition_cancel_v1();

-- Chỉ gọi sau khi đã kiểm quyền, khoá hợp đồng, lập hoá đơn và trừ dư thành công.
-- Hoá đơn khôi phục được giữ mức trừ cũ, còn doanh thu luôn chịu trần của kỳ gốc.
CREATE OR REPLACE FUNCTION app_private.recognize_invoice_credit_v1(
  p_invoice uuid, p_result jsonb, p_restore boolean
) RETURNS void LANGUAGE plpgsql SET search_path TO 'pg_catalog','public','app_private'
AS $recognize$
DECLARE
  inv public.invoices%ROWTYPE;
  a record;
  v_limit numeric(15,2);
  v_amount numeric(15,2);
  v_actor uuid := auth.uid();
  v_type uuid;
  v_voucher uuid;
  v_month date;
  v_today date;
  v_item text;
BEGIN
  SELECT * INTO STRICT inv FROM public.invoices WHERE id=p_invoice FOR UPDATE;
  IF (p_result->>'invoice_id')::uuid IS DISTINCT FROM p_invoice
     OR p_result->>'application_kind' IS DISTINCT FROM 'INVOICE_DISCOUNT'
     OR v_actor IS NULL THEN
    RAISE EXCEPTION 'Không xác định được lần trừ tiền dư của hoá đơn.' USING ERRCODE='55000';
  END IF;

  SELECT greatest(0, coalesce(sum(i.amount),0)
            - greatest(0,coalesce(inv.discount_amount,0)-(p_result->>'applied_amount')::numeric))
    INTO v_limit FROM public.invoice_items i
    WHERE i.invoice_id=inv.id AND i.organization_id=inv.organization_id
      AND i.accounting_class NOT IN ('DEPOSIT','NON_PNL');
  IF NOT p_restore AND (p_result->>'applied_amount')::numeric>v_limit THEN
    RAISE EXCEPTION 'Tiền dư chỉ trừ được vào tiền phòng và dịch vụ tháng này, tối đa %đ.',
      replace(to_char(v_limit,'FM999,999,999,999,990'),',','.') USING ERRCODE='PT409', HINT='job_rule:credit_limit';
  END IF;

  -- Bỏ qua lô không có bằng chứng thu tiền, kể cả khi lô đó đi chung với lô có chứng từ.
  -- Không tự ghi thêm cho lần cũ khi máy khách gửi lại cùng mã lệnh.
  FOR a IN
    SELECT ca.id,ca.amount FROM jsonb_array_elements(p_result->'applications') WITH ORDINALITY e(data,stt)
      JOIN public.customer_credit_applications ca ON ca.id=(e.data->>'application_id')::uuid
      JOIN public.customer_credit_lots l ON l.id=ca.credit_lot_id AND l.organization_id=ca.organization_id
      JOIN public.invoice_payment_collections c ON c.id=l.source_collection_id AND c.organization_id=l.organization_id AND c.status='ACTIVE'
      WHERE ca.invoice_id=inv.id AND ca.organization_id=inv.organization_id AND l.contract_id=inv.contract_id
        AND ca.application_kind='INVOICE_DISCOUNT' AND ca.reversed_at IS NULL
        AND l.amount=(
          SELECT sum(x.amount) FROM public.invoice_payment_allocations x
            JOIN public.income_expenses v ON v.id=x.voucher_id AND v.organization_id=l.organization_id
            JOIN public.income_expense_items it ON it.id=x.income_expense_item_id AND it.income_expense_id=v.id
            WHERE x.collection_id=c.id AND x.accounting_class='CUSTOMER_CREDIT'
              AND it.accounting_class='CUSTOMER_CREDIT' AND v.business_result_accounting IS DISTINCT FROM true
              AND v.deleted_at IS NULL AND v.approval_status='APPROVED'
        )
      ORDER BY e.stt
  LOOP
    EXIT WHEN v_limit<=0;
    v_amount:=least(a.amount,v_limit);
    v_limit:=v_limit-v_amount;
    CONTINUE WHEN EXISTS(SELECT FROM app_private.customer_credit_recognitions r WHERE r.application_id=a.id);
    IF v_type IS NULL THEN
      v_today:=public.org_today_v1(inv.organization_id);
      v_month:=to_date(inv.billing_month,'YYYY-MM');
      v_item:='Tiền dư trừ cho hoá đơn tháng '||to_char(v_month,'MM/YYYY');
      IF app_private.profit_month_locked_v1(inv.building_id,v_today) THEN
        RAISE EXCEPTION 'Lợi nhuận tháng % đã chốt, chưa thể ghi nhận tiền dư.',to_char(v_today,'MM/YYYY')
          USING ERRCODE='PT409', HINT='job_rule:profit_month_closed';
      END IF;
      IF app_private.profit_month_locked_v1(inv.building_id,v_month) THEN
        v_month:=date_trunc('month',v_today)::date;
      END IF;
      SELECT t.id INTO v_type FROM public.income_expense_types t
        WHERE t.organization_id=inv.organization_id AND lower(t.type)='income' AND NOT t.is_deposit
        ORDER BY t.is_default DESC,
          CASE WHEN lower(btrim(t.name)) IN ('thu tiền hoá đơn','thu tiền hóa đơn') THEN 0 ELSE 1 END,t.created_at,t.id
        LIMIT 1 FOR SHARE;
      IF v_type IS NULL THEN RAISE EXCEPTION 'Chưa có hạng mục thu tiền hoá đơn.' USING ERRCODE='PT409', HINT='job_rule:credit_category'; END IF;
    END IF;

    -- Không gắn invoice_id vào phiếu. Thu phần còn lại phải đối chiếu riêng tiền thực thu.
    -- Ghi nhận ngay để phiếu không vào hàng chờ và không báo lại tin người duyệt đã đọc.
    INSERT INTO public.income_expenses(user_id,organization_id,type,name,building_id,room_id,contract_id,
      voucher_date,total_amount,approval_status,approved_by,approved_at,review_state,posting_mode,posting_status,
      system_source,notes)
    VALUES(inv.user_id,inv.organization_id,'INCOME','Tiền dư trừ vào hoá đơn '||coalesce(inv.invoice_number,''),
      inv.building_id,inv.room_id,inv.contract_id,v_today,v_amount,'APPROVED',v_actor,now(),'RESOLVED',
      'NON_CASH','NOT_APPLICABLE','customer_credit.recognition',v_item)
    RETURNING id INTO v_voucher;
    INSERT INTO public.income_expense_items(income_expense_id,income_expense_type_id,description,quantity,unit_price,start_date,end_date,accounting_class)
    VALUES(v_voucher,v_type,v_item,1,v_amount,v_month,(v_month+interval '1 month - 1 day')::date,'PNL');

    INSERT INTO app_private.customer_credit_recognitions(application_id,organization_id,voucher_id)
    VALUES(a.id,inv.organization_id,v_voucher);
  END LOOP;
END
$recognize$;
REVOKE ALL ON FUNCTION app_private.recognize_invoice_credit_v1(uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_invoice_with_credit_v1(p_contract_id uuid, p_building_id uuid, p_room_id uuid, p_billing_month text, p_issue_date date, p_due_date date, p_kind text, p_subtotal numeric, p_discount_amount numeric, p_total_amount numeric, p_previous_debt numeric, p_items jsonb, p_idempotency_key text, p_prepaid_amount numeric DEFAULT 0, p_discount_notes text DEFAULT NULL::text, p_electricity_prev_overridden boolean DEFAULT false, p_previous_debt_sources jsonb DEFAULT '[]'::jsonb, p_template_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_applied_credit numeric DEFAULT 0, p_non_credit_discount_amount numeric DEFAULT 0, p_creator_name text DEFAULT NULL::text, p_rent_support_context jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_invoice_result json;
  v_invoice_id uuid;
  v_credit_result jsonb;
  v_had_credit boolean;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$' THEN
    RAISE EXCEPTION 'Invalid idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF p_applied_credit IS NULL OR p_applied_credit = 'NaN'::numeric
     OR p_applied_credit <= 0
     OR p_applied_credit IS DISTINCT FROM round(p_applied_credit, 2) THEN
    RAISE EXCEPTION 'Applied credit must be positive' USING ERRCODE = '22023';
  END IF;
  IF p_non_credit_discount_amount IS NULL
     OR p_non_credit_discount_amount = 'NaN'::numeric
     OR p_non_credit_discount_amount < 0
     OR p_non_credit_discount_amount IS DISTINCT FROM round(
       p_non_credit_discount_amount, 2
     )
     OR p_discount_amount IS NULL
     OR p_discount_amount IS DISTINCT FROM round(p_discount_amount, 2)
     OR round(p_discount_amount, 2) IS DISTINCT FROM round(
       p_non_credit_discount_amount + p_applied_credit, 2
     ) THEN
    RAISE EXCEPTION
      'Invoice discount must equal non-credit discount plus applied credit'
      USING ERRCODE = '22023';
  END IF;

  v_invoice_result := app_private.create_invoice_rent_support_core_v1(
    p_contract_id, p_building_id, p_room_id, p_billing_month,
    p_issue_date, p_due_date, p_kind, p_subtotal, p_discount_amount,
    p_total_amount, p_previous_debt, p_items, v_key, p_prepaid_amount,
    p_discount_notes, p_electricity_prev_overridden,
    p_previous_debt_sources, p_template_id, p_notes, p_applied_credit, p_creator_name, p_rent_support_context, true
  );
  v_invoice_id := NULLIF(v_invoice_result->>'invoice_id', '')::uuid;
  IF v_invoice_id IS NULL THEN
    RAISE EXCEPTION 'create_invoice_v1 returned no invoice_id'
      USING ERRCODE = '55000';
  END IF;

  -- Gửi lại một lần đã xong trước bản vá không được ghi bù doanh thu.
  SELECT EXISTS(SELECT FROM public.customer_credit_applications
    WHERE invoice_id=v_invoice_id AND application_kind='INVOICE_DISCOUNT') INTO v_had_credit;
  v_credit_result := app_private.apply_customer_credit_fifo_v1(
    v_actor, p_contract_id, round(p_applied_credit, 2), v_invoice_id,
    'INVOICE_DISCOUNT',
    'Apply customer credit to invoice ' ||
      COALESCE(v_invoice_result->>'invoice_number', v_invoice_id::text),
    v_key
  );

  IF NOT v_had_credit THEN
    PERFORM app_private.recognize_invoice_credit_v1(v_invoice_id,v_credit_result,false);
  END IF;
  RETURN to_jsonb(v_invoice_result) || jsonb_build_object('credit', v_credit_result);
END;
$function$;

CREATE OR REPLACE FUNCTION public.restore_invoice_with_credit_v1(p_invoice_id uuid, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_contract_id uuid;
  v_invoice public.invoices%ROWTYPE;
  v_active_count integer;
  v_restore_amount numeric(15,2);
  v_restore_fingerprint text;
  v_apply_key text;
  v_credit jsonb;
BEGIN
  -- RENT_SUPPORT_LIFECYCLE_LOCK_V1
  PERFORM app_private.invoice_rent_support_lock_v1(p_invoice_id);
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$' THEN
    RAISE EXCEPTION 'Invalid idempotency_key' USING ERRCODE = '22023';
  END IF;

  SELECT invoice_row.contract_id INTO v_contract_id
  FROM public.invoices invoice_row
  WHERE invoice_row.id = p_invoice_id;
  IF v_contract_id IS NOT NULL THEN
    PERFORM 1 FROM public.contracts contract_row
    WHERE contract_row.id = v_contract_id FOR UPDATE;
  END IF;

  SELECT * INTO v_invoice
  FROM public.invoices invoice_row
  WHERE invoice_row.id = p_invoice_id
    AND invoice_row.deleted_at IS NULL
  FOR UPDATE;
  IF v_invoice.id IS NULL THEN
    RAISE EXCEPTION 'Invoice not found' USING ERRCODE = '42501';
  END IF;
  IF NOT app_private.can_edit_invoice_building_v1(v_invoice.building_id) THEN
    RAISE EXCEPTION 'Missing permission to restore invoice'
      USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.require_building_perm_v1(v_invoice.building_id, 'khôi phục hoá đơn đã huỷ', 'invoices.cancel', 'invoices.delete'); -- [q26] kiểm quyền máy chủ khớp web
  IF v_invoice.status = 'APPROVED' THEN
    RETURN jsonb_build_object(
      'invoice', to_jsonb(v_invoice),
      'credit', NULL,
      'noop', true
    );
  END IF;
  IF v_invoice.status <> 'CANCELLED' THEN
    RAISE EXCEPTION 'Only cancelled invoices can be restored'
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO v_active_count
  FROM public.customer_credit_applications application_row
  WHERE application_row.invoice_id = p_invoice_id
    AND application_row.reversed_at IS NULL;

  SELECT COALESCE(sum(application_row.amount), 0)::numeric(15,2),
         md5(COALESCE(string_agg(
           application_row.id::text, ',' ORDER BY application_row.id
         ), ''))
    INTO v_restore_amount, v_restore_fingerprint
  FROM public.customer_credit_applications application_row
  WHERE application_row.invoice_id = p_invoice_id
    AND application_row.reversed_at IS NOT NULL
    AND application_row.restored_at IS NULL;

  IF v_active_count > 0 AND v_restore_amount > 0 THEN
    RAISE EXCEPTION 'Invoice has mixed active and pending-restoration credit applications'
      USING ERRCODE = '55000';
  END IF;

  IF v_restore_amount > 0 THEN
    IF v_contract_id IS NULL THEN
      RAISE EXCEPTION 'Credit invoice has no contract' USING ERRCODE = '55000';
    END IF;
    v_apply_key := left(v_key, 150) || ':cycle:' || v_restore_fingerprint;
    v_credit := app_private.apply_customer_credit_fifo_v1(
      v_actor, v_contract_id, v_restore_amount, p_invoice_id,
      'INVOICE_DISCOUNT',
      'Reapply customer credit while restoring invoice', v_apply_key
    );
    PERFORM app_private.recognize_invoice_credit_v1(p_invoice_id,v_credit,true);
  ELSE
    v_credit := jsonb_build_object(
      'invoice_id', p_invoice_id,
      'applied_amount', 0,
      'applications', '[]'::jsonb
    );
  END IF;

  PERFORM app_private.begin_accounting_chain_write_v1();
  IF v_restore_amount > 0 THEN
    UPDATE public.customer_credit_applications
       SET restored_at = clock_timestamp(),
           restored_by = v_actor,
           restoration_idempotency_key = v_apply_key
     WHERE invoice_id = p_invoice_id
       AND reversed_at IS NOT NULL
       AND restored_at IS NULL;
  END IF;

  UPDATE public.invoices
     SET status = 'APPROVED',
         approved_at = clock_timestamp(),
         approved_by = v_actor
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

CREATE OR REPLACE FUNCTION app_private.spend_b0_source_v1(p_source text, p_direction text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT (p_source, p_direction) IN (
    -- A · thu tiền thật, có người bấm + chứng từ
    ('invoice.collection.v5',          'INCOME'),
    ('invoice.collection.reverse.v5',  'EXPENSE'),
    ('invoice.payment',                'INCOME'),
    ('contract.deposit',               'INCOME'),
    ('contract.create.v2',             'INCOME'),
    ('deposit.reservation',            'INCOME'),
    ('termination.extra_receipt',      'INCOME'),
    -- B · hai người đã xác nhận với nhau
    ('handover.transfer',              'EXPENSE'),
    ('handover.transfer',              'INCOME'),
    ('cashbook.transfer',              'EXPENSE'),
    ('cashbook.transfer',              'INCOME'),
    -- C · bút toán sổ theo dõi, không có tiền thật
    ('termination.offset',             'EXPENSE'),
    ('termination.revenue',            'INCOME'),
    ('termination.forfeit_offset',     'EXPENSE'),
    ('termination.forfeit_revenue',    'INCOME'),
    ('customer_credit.recognition',    'INCOME'),
    ('termination.rent_refund_offset', 'EXPENSE'),
    ('termination.rent_refund_revenue','INCOME'),
    ('adjustment.close_coc',           'EXPENSE'),
    ('adjustment.close_coc',           'INCOME'),
    -- D · đã qua một bước chốt riêng
    ('salary.staff',                   'EXPENSE'),
    ('reservation.refund',             'EXPENSE'),
    ('backfill.initial_deposit',       'INCOME'));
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
  v_recognition uuid;
  v_month date;
  v_voucher_date date;
  v_member uuid;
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

  IF v_application.application_kind='INVOICE_DISCOUNT' THEN
    SELECT r.voucher_id, i.start_date, h.voucher_date INTO v_recognition,v_month,v_voucher_date
      FROM app_private.customer_credit_recognitions r
      JOIN public.income_expenses h ON h.id=r.voucher_id AND h.organization_id=r.organization_id
      JOIN public.income_expense_items i ON i.income_expense_id=h.id
      WHERE r.organization_id=v_org AND r.application_id=v_application.id
      FOR UPDATE OF h;
    IF FOUND THEN
      IF app_private.profit_month_locked_v1(v_building_id,v_month) THEN
        RAISE EXCEPTION 'Lợi nhuận tháng % đã chốt, chưa thể huỷ ghi nhận tiền dư.',to_char(v_month,'MM/YYYY')
          USING ERRCODE='PT409', HINT='job_rule:profit_month_closed';
      END IF;
      IF date_trunc('month',v_voucher_date) <> date_trunc('month',v_month)
         AND app_private.profit_month_locked_v1(v_building_id,v_voucher_date) THEN
        RAISE EXCEPTION 'Phiếu ghi nhận tiền dư lập ngày %. Lợi nhuận tháng % đã chốt. Nhờ chủ mở khoá tháng đó rồi huỷ lại.',
          to_char(v_voucher_date,'DD/MM/YYYY'),to_char(v_voucher_date,'MM/YYYY')
          USING ERRCODE='PT409', HINT='job_rule:profit_month_closed';
      END IF;
      SELECT m.membership_id INTO v_member FROM app_private.ie_compat_actor_v2(v_org) m WHERE m.user_id=p_actor;
      PERFORM app_private.cancel_income_voucher_core_v1(v_recognition,v_reason,p_actor,v_member);
    END IF;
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
  v_preview jsonb;
BEGIN
  IF v_tt = 'DA_HUY' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'Phiếu đã huỷ.', 'ma', v_ma, 'mode', v_mode, 'effects', '[]'::jsonb, 'kem', v_kem);
  END IF;
  IF p_ie.type='INCOME' THEN
    v_ly_do:=app_private.forfeit_deposit_block_v1(p_ie.id);
    IF v_ly_do IS NOT NULL THEN
      RETURN jsonb_build_object('allowed',false,'reason',v_ly_do,'ma','55000','mode','THU','effects','[]'::jsonb,'kem',v_kem);
    END IF;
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
    BEGIN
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
    END;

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
  ELSIF p_ie.system_source='customer_credit.recognition' THEN
    v_mode := 'THU';
    v_ma := '55000';
    v_ly_do := format('Phiếu này đi theo hoá đơn %s. Huỷ hoá đơn thì phiếu tự huỷ.',coalesce((
      SELECT i.invoice_number FROM app_private.customer_credit_recognitions x
        JOIN public.customer_credit_applications c ON c.id=x.application_id AND c.organization_id=x.organization_id
        JOIN public.invoices i ON i.id=c.invoice_id AND i.organization_id=x.organization_id
        WHERE x.voucher_id=p_ie.id AND x.organization_id=p_ie.organization_id),'gốc'));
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
         WHERE t.collection_id = ANY (ARRAY(
           SELECT p_ie.payment_collection_id
           UNION
           SELECT y.collection_id FROM app_private.receipt_parts x JOIN app_private.receipt_parts y USING(receipt_id)
            WHERE x.collection_id=p_ie.payment_collection_id
         )) AND e.payment_collection_id=t.collection_id AND e.id<>p_ie.id AND e.organization_id=p_ie.organization_id
           AND e.deleted_at IS NULL AND e.approval_status <> 'CANCELLED' AND e.reversal_of_income_expense_id IS NULL;
        IF EXISTS (SELECT FROM app_private.receipt_parts x WHERE x.collection_id=p_ie.payment_collection_id) THEN
          -- Thay dòng của riêng phiếu đang bấm bằng số thực vào từng sổ, kể cả tiền thối.
          SELECT coalesce(array_agg(
                   CASE WHEN s.tien<0 THEN format('Trả lại %s vào sổ «%s».',app_private.thu_chi_tien_v1(-s.tien),s.name)
                     ELSE format('Trừ %s khỏi sổ «%s».',app_private.thu_chi_tien_v1(s.tien),s.name) END
                   ORDER BY s.name,s.account_id),v_ef) INTO v_ef
            FROM (
              SELECT l.account_id,a.name,sum(l.signed_amount) tien
                FROM (SELECT p_ie.id id UNION ALL
                      SELECT (k->>'voucherId')::uuid FROM jsonb_array_elements(v_kem) k) e
                CROSS JOIN LATERAL app_private.thu_chi_but_toan_song_v1(e.id) g
                JOIN public.income_expense_posting_lines l ON l.posting_id=g.id AND l.organization_id=p_ie.organization_id
                JOIN public.accounts a ON a.id=l.account_id AND a.organization_id=p_ie.organization_id
               GROUP BY l.account_id,a.name
            ) s;
        END IF;
        IF jsonb_array_length(v_kem) > 0 THEN
          v_ef := v_ef || format('Lần thu này gồm %s phiếu, huỷ cùng nhau.', jsonb_array_length(v_kem) + 1);
        END IF;
      END IF;
      IF p_ie.invoice_id IS NOT NULL THEN
        SELECT sum(c.applied_amount) applied_amount,sum(c.credit_amount) credit_amount,
               string_agg('tháng '||to_char(to_date(i.billing_month,'YYYY-MM'),'MM/YYYY'),', ' ORDER BY y.seq) months
          INTO r FROM app_private.receipt_parts x JOIN app_private.receipt_parts y USING(receipt_id)
          JOIN public.invoice_payment_collections c ON c.id=y.collection_id AND c.organization_id=p_ie.organization_id
          JOIN public.invoices i ON i.id=c.invoice_id
         WHERE x.collection_id=p_ie.payment_collection_id HAVING count(*)>1;
        IF FOUND THEN
          v_ef:=array_prepend(format('Huỷ là huỷ cả lần thu này, gồm %s.',r.months),v_ef);
        ELSE
          SELECT c.applied_amount, c.credit_amount INTO r FROM public.invoice_payment_collections c WHERE c.id = p_ie.payment_collection_id;
        END IF;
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
      ELSIF NOT EXISTS (
        SELECT 1 FROM public.contracts c
          JOIN public.rooms rm ON rm.id=c.room_id AND rm.organization_id=c.organization_id AND rm.deleted_at IS NULL
          JOIN public.buildings b ON b.id=rm.building_id AND b.organization_id=c.organization_id AND b.deleted_at IS NULL
         WHERE c.id = p_ie.contract_id AND c.organization_id = p_ie.organization_id AND c.deleted_at IS NULL
      ) THEN
        v_ly_do := 'Phòng hoặc toà không còn tồn tại. Báo chủ công ty trước khi huỷ phiếu trả khách.';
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

-- Ghi nhận doanh thu không đưa thêm tiền vào sổ, không cần chọn sổ.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.get_income_expense_layer_stats(uuid[],uuid[],uuid,text,date,date,text,uuid,numeric,numeric,text,uuid[],uuid[],text[],boolean,text[],boolean,text)', '2755c15fb6e7e0c3e8c4a0cec08b6841', 'da4e3fb7bbd302aa09b59fa793cb2f59', ARRAY[
ARRAY[$v0a$      WHEN approval_status = 'UNAPPROVED' OR account_id IS NULL THEN 'PENDING'$v0a$,
$v0b$      WHEN system_source = 'customer_credit.recognition' THEN 'INTERNAL'
      WHEN approval_status = 'UNAPPROVED' OR account_id IS NULL THEN 'PENDING'$v0b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE='55000';
    END IF;
    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.edits, 1) LOOP
      IF (length(ddl) - length(replace(ddl,r.edits[i][1],''))) / length(r.edits[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE='55000';
      END IF;
      ddl := replace(ddl,r.edits[i][1],r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE='55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
