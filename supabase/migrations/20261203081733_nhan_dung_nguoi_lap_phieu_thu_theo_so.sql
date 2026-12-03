-- Một phiếu thu có thể chỉ ghi người lập trong bản ghi nguồn của phiếu.
-- Bổ sung trường hợp đó cho nhân viên Biết sổ đang được giao đúng sổ.
DO $precondition$
BEGIN
  IF to_regprocedure('public.list_income_expenses_v2(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Thiếu hàm danh sách phiếu theo sổ hiện hành';
  END IF;
END;
$precondition$;

CREATE OR REPLACE FUNCTION public.list_income_expenses_v2(p_filters jsonb DEFAULT '{}'::jsonb)
RETURNS TABLE (
  id uuid, organization_id uuid, type text, name text, notes text,
  total_amount numeric, approval_status text, review_state text,
  posting_mode text, posting_status text, account_id uuid,
  voucher_date date, recognition_date date, system_source text,
  maker_user_id uuid, created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_private, public
AS $fn$
  WITH canonical_makers AS NOT MATERIALIZED (
    SELECT organization_id, income_expense_id, maker_user_id
    FROM app_private.income_expense_flow_ownership
    WHERE flow_kind = 'CANONICAL_INCOME_EXPENSE'
      AND flow_version = 1
      AND lifecycle_owner = 'APPROVAL_ENGINE_V2'
      AND writer_operation = 'income_expense.create_draft.v1'
  ), visible_ids AS (
    SELECT v.organization_id, v.id
    FROM app_private.finance_v2_visible_vouchers() v
    UNION
    SELECT ie.organization_id, ie.id
    FROM canonical_makers f
    JOIN public.income_expenses ie
      ON ie.organization_id = f.organization_id AND ie.id = f.income_expense_id
    WHERE f.maker_user_id = (SELECT auth.uid())
      AND ie.maker_user_id IS NULL
      AND ie.type = 'INCOME'
      AND ie.deleted_at IS NULL
      AND EXISTS (
        SELECT 1
        FROM public.organization_memberships m
        JOIN public.cashbook_possession_bindings b
          ON b.organization_id = m.organization_id AND b.membership_id = m.id
        WHERE m.organization_id = ie.organization_id
          AND m.user_id = f.maker_user_id
          AND m.status = 'ACTIVE'
          AND m.valid_from <= now() AND (m.valid_to IS NULL OR m.valid_to > now())
          AND b.cashbook_id = ie.account_id
          AND b.possession_kind = 'KNOWER'
          AND b.valid_from <= now() AND (b.valid_to IS NULL OR b.valid_to > now())
      )
  )
  SELECT ie.id, ie.organization_id, ie.type, ie.name, ie.notes,
         ie.total_amount, ie.approval_status, ie.review_state,
         ie.posting_mode, ie.posting_status, ie.account_id,
         ie.voucher_date, ie.recognition_date, ie.system_source,
         COALESCE(ie.maker_user_id, f.maker_user_id), ie.created_at
  FROM visible_ids v
  JOIN public.income_expenses ie ON ie.organization_id = v.organization_id AND ie.id = v.id
  LEFT JOIN canonical_makers f
    ON f.organization_id = ie.organization_id AND f.income_expense_id = ie.id
   AND ie.type = 'INCOME' AND ie.maker_user_id IS NULL
  WHERE (p_filters->>'type' IS NULL OR ie.type = p_filters->>'type')
    AND (p_filters->>'approvalStatus' IS NULL OR ie.approval_status = p_filters->>'approvalStatus')
    AND (p_filters->>'postingStatus' IS NULL OR ie.posting_status = p_filters->>'postingStatus')
    AND (p_filters->>'accountId' IS NULL OR ie.account_id = (p_filters->>'accountId')::uuid)
    AND (p_filters->>'fromDate' IS NULL OR ie.voucher_date >= (p_filters->>'fromDate')::date)
    AND (p_filters->>'toDate' IS NULL OR ie.voucher_date <= (p_filters->>'toDate')::date)
  ORDER BY ie.voucher_date DESC, ie.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE((p_filters->>'limit')::int, 100), 1), 200)
  OFFSET GREATEST(COALESCE((p_filters->>'offset')::int, 0), 0);
$fn$;
