-- Mỗi dòng của phiếu thu gọi lại phép tính cọc. Lấy phiếu của hợp đồng
-- trước khi đọc hạng mục để dùng chỉ mục của cả hai đường liên kết.
DO $precondition$
BEGIN
  IF to_regprocedure('public.contract_deposit_paid_derived(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Thiếu hàm tính cọc hiện hành của hợp đồng';
  END IF;
END;
$precondition$;

CREATE OR REPLACE FUNCTION public.contract_deposit_paid_derived(p_contract_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  WITH contract_vouchers AS (
    SELECT id
    FROM public.income_expenses
    WHERE contract_id = p_contract_id
    -- Một phiếu có thể vừa gắn trực tiếp vừa có dòng liên kết.
    UNION
    SELECT income_expense_id
    FROM public.contract_deposit_links
    WHERE contract_id = p_contract_id
  )
  SELECT GREATEST(COALESCE(SUM(
           CASE WHEN voucher.type = 'EXPENSE' THEN -1 ELSE 1 END
           * COALESCE(item.amount, item.unit_price * item.quantity)
         ), 0), 0)::numeric(15,2)
  FROM contract_vouchers
  JOIN public.income_expenses voucher ON voucher.id = contract_vouchers.id
  JOIN public.income_expense_items item ON item.income_expense_id = voucher.id
  WHERE voucher.approval_status = 'APPROVED'
    AND voucher.deleted_at IS NULL
    AND item.accounting_class = 'DEPOSIT';
$function$;
