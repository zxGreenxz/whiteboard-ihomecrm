-- Thu theo sổ của đúng kỳ đang xem. Lưu mã sổ cùng phiếu cho các lần chốt mới.
-- Chỉ RPC quản trị tổng hợp chi tiết. Ảnh cũ chỉ có tên sổ lúc chốt.
BEGIN;

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('app_private.landlord_settlement_compute_v1(uuid,date)'::regprocedure,
     'a.name AS so_quy,', 'a.name AS so_quy, a.code AS ma_so_quy,'),
    ('app_private.landlord_settlement_compute_v1(uuid,date)'::regprocedure,
     'p.account_id, p.so_quy,', 'p.account_id, p.so_quy, p.ma_so_quy,'),
    ('app_private.landlord_settlement_compute_v1(uuid,date)'::regprocedure,
     $old$'account_name', ct.so_quy,$old$,
     $new$'account_name', ct.so_quy, 'account_id', ct.account_id, 'account_code', ct.ma_so_quy,$new$),
    ('app_private.landlord_strip_public_v1(jsonb)'::regprocedure,
     $old$e.value - 'id' - 'foreign_landlord_account'$old$,
     $new$e.value - 'id' - 'foreign_landlord_account' - 'account_id' - 'account_code'$new$),
    ('public.landlord_settlement_month_v1(uuid,date)'::regprocedure,
     '  RETURN v_payload;',
     $new$  IF jsonb_typeof(v_payload->'statement') = 'object' THEN
    v_payload := jsonb_set(v_payload, '{statement,landlord_income_accounts}', (
      SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.amount DESC, b.name, b.code, b.id), '[]'::jsonb)
        FROM (
          SELECT v->>'account_id' AS id, v->>'account_code' AS code, v->>'account_name' AS name,
                 sum((v->>'amount')::numeric) AS amount
            FROM jsonb_array_elements(v_payload->'statement'->'vouchers') AS rows(v)
           WHERE v->>'status' = 'APPROVED' AND v->>'group' = 'PNL'
             AND v->>'type' = 'INCOME' AND v->>'side' = 'LANDLORD'
           GROUP BY v->>'account_id', v->>'account_code', v->>'account_name'
        ) b
    ));
  END IF;
  RETURN v_payload;$new$)
  ) AS edits(fn, original, revised)
  LOOP
    body := replace(pg_get_functiondef(edit.fn), chr(13), '');
    IF strpos(body, edit.revised) > 0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body, edit.original)) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm cập nhật sổ quỹ trong %', edit.fn USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(body, edit.original, edit.revised);
  END LOOP;
END
$patch$;

COMMIT;
