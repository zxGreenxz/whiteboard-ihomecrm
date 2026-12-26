-- Hai hộp chi tiết cùng bỏ thu đã hoàn tác như invoice_statistics_money_v1.
-- Giữ nguyên chữ ký, quyền, phạm vi và cách tính. Chỉ hiện thối của hoá đơn huỷ khi lọc Đã huỷ.
DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'public.get_change_breakdown_v2(uuid,uuid,public.invoice_status,date,date,text,text,uuid[])'::regprocedure)
       NOT IN ('cd4000d82b2bac5933d1005ffa1692b3', 'fccb534c283c6cd180619c05e4283830') THEN
    RAISE EXCEPTION 'Thân hàm public.get_change_breakdown_v2(uuid,uuid,public.invoice_status,date,date,text,text,uuid[]) đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'public.get_deposit_breakdown_v2(uuid,uuid,date,date,text,uuid[])'::regprocedure)
       NOT IN ('cc50777f3a3f7b0177e2d4b3a098aac9', '8c85f82202f6c7d2ee06d244855ecd4b') THEN
    RAISE EXCEPTION 'Thân hàm public.get_deposit_breakdown_v2(uuid,uuid,date,date,text,uuid[]) đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION public.get_change_breakdown_v2(p_building_id uuid DEFAULT NULL::uuid, p_room_id uuid DEFAULT NULL::uuid, p_status invoice_status DEFAULT NULL::invoice_status, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_billing_month text DEFAULT NULL::text, p_payment_status text DEFAULT NULL::text, p_building_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(account_id uuid, account_name text, billing_month text, building_name text, room_name text, payer_name text, voucher_date date, change_amount numeric, code text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT ie.change_account_id, COALESCE(ca.name,'(chưa gán sổ thối)'),
    i.billing_month, b.name, r.name,
    COALESCE(NULLIF(ie.payer_name,''), NULLIF(ie.creator_name,''), ''),
    ie.voucher_date, ie.change_amount, ie.code
  FROM income_expenses ie
  JOIN invoices i ON i.id = ie.invoice_id
  LEFT JOIN accounts ca ON ca.id = ie.change_account_id
  LEFT JOIN buildings b ON b.id = i.building_id
  LEFT JOIN rooms r ON r.id = i.room_id
  WHERE ie.deleted_at IS NULL AND ie.type='INCOME' AND ie.change_amount > 0
    AND i.deleted_at IS NULL
    AND (ie.payment_collection_id IS NULL OR EXISTS (
          SELECT 1 FROM public.invoice_payment_collections active_collection
           WHERE active_collection.id = ie.payment_collection_id AND active_collection.status = 'ACTIVE'))
    AND (ie.payment_id IS NULL OR EXISTS (
          SELECT 1 FROM public.active_payments active_payment WHERE active_payment.id = ie.payment_id))
    AND (p_status IS NOT DISTINCT FROM 'CANCELLED' OR i.status <> 'CANCELLED')
    -- scope set-based (thay can_access_building(i.building_id) per-row):
    AND (
      ( (SELECT public.has_full_building_scope())
        AND NOT (i.building_id = ANY (((SELECT public.demo_building_ids()))::uuid[])) )
      OR i.building_id IN (SELECT public.accessible_building_ids())
    )
    AND (p_building_id IS NULL OR i.building_id = p_building_id)
    AND (p_building_ids IS NULL OR i.building_id = ANY(p_building_ids))
    AND (p_room_id IS NULL OR i.room_id = p_room_id)
    AND (p_status IS NULL OR i.status = p_status)
    AND (p_start_date IS NULL OR i.issue_date >= p_start_date)
    AND (p_end_date IS NULL OR i.issue_date <= p_end_date)
    AND (p_billing_month IS NULL OR i.billing_month = p_billing_month)
    AND (p_payment_status IS NULL
      OR (p_payment_status='paid' AND i.status='PAID')
      OR (p_payment_status='partial' AND i.status='PARTIAL_PAID')
      OR (p_payment_status='unpaid' AND i.status NOT IN ('PAID','PARTIAL_PAID')))
  ORDER BY ca.name, i.billing_month, b.name, r.name;
$function$;

CREATE OR REPLACE FUNCTION public.get_deposit_breakdown_v2(p_building_id uuid DEFAULT NULL::uuid, p_room_id uuid DEFAULT NULL::uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_billing_month text DEFAULT NULL::text, p_building_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(building_id uuid, building_name text, room_id uuid, room_name text, contract_id uuid, contract_number text, total_deposit numeric, deposit_paid numeric, deposit_remaining numeric, deposit_debt_mode text, voucher_id uuid, code text, voucher_date date, amount numeric, account_name text, notes text, invoice_id uuid, invoice_number text, invoice_total numeric)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT ie.building_id, b.name, ie.room_id, r.name,
    ie.contract_id, c.contract_number,
    c.total_deposit, c.deposit_paid, c.deposit_remaining, c.deposit_debt_mode,
    ie.id, ie.code, ie.voucher_date,
    dep.amount,
    COALESCE(a.name,''), ie.notes,
    inv.id, inv.invoice_number, inv.total_amount
  FROM income_expenses ie
  JOIN LATERAL (
    SELECT COALESCE(SUM(it.amount), 0) AS amount
    FROM income_expense_items it
    JOIN income_expense_types t ON t.id = it.income_expense_type_id
    WHERE it.income_expense_id = ie.id AND t.is_deposit = TRUE
  ) dep ON dep.amount > 0
  LEFT JOIN buildings b ON b.id = ie.building_id
  LEFT JOIN rooms r ON r.id = ie.room_id
  LEFT JOIN contracts c ON c.id = ie.contract_id
  LEFT JOIN accounts a ON a.id = ie.account_id
  LEFT JOIN invoices inv ON inv.id = ie.invoice_id AND inv.deleted_at IS NULL
  WHERE ie.deleted_at IS NULL AND ie.type='INCOME' AND ie.approval_status='APPROVED'
    AND (ie.payment_collection_id IS NULL OR EXISTS (
          SELECT 1 FROM public.invoice_payment_collections active_collection
           WHERE active_collection.id = ie.payment_collection_id AND active_collection.status = 'ACTIVE'))
    AND (ie.payment_id IS NULL OR EXISTS (
          SELECT 1 FROM public.active_payments active_payment WHERE active_payment.id = ie.payment_id))
    -- scope set-based (thay can_access_building(ie.building_id) per-row);
    -- đặt TRƯỚC các filter khác về mặt logic — planner sẽ lọc scope bằng
    -- InitPlan trước khi chạy LATERAL SUM cho dòng ngoài phạm vi.
    AND (
      ( (SELECT public.has_full_building_scope())
        AND NOT (ie.building_id = ANY (((SELECT public.demo_building_ids()))::uuid[])) )
      OR ie.building_id IN (SELECT public.accessible_building_ids())
    )
    AND (p_building_id IS NULL OR ie.building_id = p_building_id)
    AND (p_building_ids IS NULL OR ie.building_id = ANY(p_building_ids))
    AND (p_room_id IS NULL OR ie.room_id = p_room_id)
    AND (p_start_date IS NULL OR ie.voucher_date >= p_start_date)
    AND (p_end_date IS NULL OR ie.voucher_date <= p_end_date)
    AND (p_billing_month IS NULL OR to_char(ie.voucher_date,'YYYY-MM') = p_billing_month)
  ORDER BY b.name, r.name, ie.voucher_date;
$function$;
