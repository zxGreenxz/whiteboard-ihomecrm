-- Link chủ nhà hiển thị tên sổ thực nhận trên phiếu thu và phần thu của từng sổ.
-- Lấy từ cùng statement để kỳ đã chốt giữ nguyên tên và số tiền tại thời điểm chốt.
BEGIN;

CREATE OR REPLACE FUNCTION app_private.landlord_strip_public_v1(p_statement jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $fn$
  WITH vouchers AS (
    SELECT e.value AS v, e.ordinality
    FROM pg_catalog.jsonb_array_elements(p_statement->'vouchers') WITH ORDINALITY AS e
  ), owner_books AS (
    SELECT v->>'account_id' AS id, v->>'account_name' AS name, sum((v->>'amount')::numeric) AS amount
    FROM vouchers
    WHERE v->>'type' = 'INCOME' AND v->>'side' = 'LANDLORD'
      AND v->>'status' = 'APPROVED' AND v->>'group' = 'PNL'
    GROUP BY v->>'account_id', v->>'account_name'
  )
  SELECT CASE WHEN p_statement IS NULL THEN NULL ELSE
    (CASE WHEN pg_catalog.jsonb_typeof(p_statement->'categories') = 'object'
       THEN pg_catalog.jsonb_set(p_statement - 'building_id', '{categories}', pg_catalog.jsonb_build_object(
         'income', app_private.landlord_public_categories_v1(p_statement->'categories'->'income'),
         'expense', app_private.landlord_public_categories_v1(p_statement->'categories'->'expense')))
       ELSE p_statement - 'building_id' END)
    || pg_catalog.jsonb_build_object(
      'landlord_income_accounts', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', NULL, 'code', NULL, 'name', name, 'amount', amount)
                                    ORDER BY amount DESC, name, id)
        FROM owner_books), '[]'::jsonb),
      'vouchers', COALESCE((
        SELECT pg_catalog.jsonb_agg(
          (v - 'id' - 'foreign_landlord_account' - 'account_id' - 'account_code'
             - CASE WHEN (v->>'restricted')::boolean IS TRUE
                 THEN ARRAY['room_name', 'invoice', 'lines']::text[] ELSE ARRAY[]::text[] END)
          || pg_catalog.jsonb_build_object(
            'account_name', CASE
              WHEN (v->>'foreign_landlord_account')::boolean IS TRUE AND v->>'type' = 'INCOME' THEN 'Sổ ngoài toà'
              WHEN v->>'type' = 'INCOME' AND NULLIF(v->>'account_name', '') IS NOT NULL THEN v->>'account_name'
              WHEN v->>'source' IN ('TERMINATION_REVENUE','FORFEIT_REVENUE','DEPOSIT_OFFSET','RENT_REFUND_INTERNAL')
                   AND v->>'side' = 'MANAGER' THEN 'Cấn trừ cọc (nội bộ)'
              WHEN v->>'type' = 'INCOME' THEN NULL
              WHEN v->>'side' = 'LANDLORD' THEN 'Sổ chủ nhà'
              ELSE 'Sổ quản lý' END,
            'name', CASE WHEN (v->>'restricted')::boolean IS TRUE
                     THEN pg_catalog.to_jsonb('Khoản hạn chế (ẩn chi tiết)'::text)
                     ELSE COALESCE(v->'name', 'null'::jsonb) END)
          ORDER BY ordinality)
        FROM vouchers), '[]'::jsonb))
  END;
$fn$;

COMMIT;
