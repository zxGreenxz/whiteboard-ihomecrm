-- Tên kế toán do người cấp link đặt. Link cũ và link có nhãn bất kỳ vẫn là link chủ nhà.
BEGIN;

ALTER TABLE app_private.landlord_share_links
  ADD COLUMN IF NOT EXISTS accountant_name text
    CHECK (accountant_name IS NULL OR (length(btrim(accountant_name)) BETWEEN 1 AND 80
                                       AND accountant_name !~ '[[:cntrl:]]'));

-- Dấu kiểm tách khỏi sổ và ảnh chốt. Giữ lịch sử kể cả khi bỏ dấu hoặc thu hồi link.
CREATE TABLE IF NOT EXISTS app_private.landlord_voucher_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES public.buildings(id),
  period_month date NOT NULL CHECK (extract(day FROM period_month) = 1),
  check_key text NOT NULL CHECK (check_key ~ '^[0-9a-f]{64}$'),
  share_token text NOT NULL REFERENCES app_private.landlord_share_links(token),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  unchecked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS landlord_voucher_checks_active
  ON app_private.landlord_voucher_checks(building_id, period_month, check_key)
  WHERE unchecked_at IS NULL;
REVOKE ALL ON app_private.landlord_voucher_checks FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.landlord_accountant_link_create_v1(p_building_id uuid, p_name text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_link jsonb;
  v_name text := btrim(p_name);
BEGIN
  IF auth.uid() IS NULL OR app_private.landlord_actor_can_manage_v1(p_building_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Bạn không có quyền cấp link của toà này' USING ERRCODE = '42501';
  END IF;
  IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 80 OR v_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Nhập tên kế toán từ 1 đến 80 ký tự' USING ERRCODE = '22023';
  END IF;
  -- Dùng chung cách sinh và thu hồi token. Hai bước trong cùng giao dịch.
  v_link := public.landlord_share_link_create_v1(p_building_id, NULL);
  UPDATE app_private.landlord_share_links
     SET accountant_name = v_name
   WHERE token = v_link->>'token' AND building_id = p_building_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không cấp được link kế toán' USING ERRCODE = '55000'; END IF;
  RETURN v_link || jsonb_build_object('accountant_name', v_name);
END
$fn$;
REVOKE ALL ON FUNCTION public.landlord_accountant_link_create_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.landlord_accountant_link_create_v1(uuid,text) TO authenticated;

-- Dùng cả id phiếu, sổ, số tiền và nội dung của đúng dòng trong kỳ, trước khi ẩn dữ liệu nội bộ.
-- Giữ nguyên thứ tự, số liệu, cách che chi tiết hạn chế của landlord_strip_public_v1.
CREATE OR REPLACE FUNCTION app_private.landlord_checked_statement_v1(p_building_id uuid, p_month date, p_stmt jsonb)
RETURNS jsonb LANGUAGE sql STABLE STRICT SET search_path TO ''
AS $fn$
  WITH rows AS MATERIALIZED (
    SELECT v, ord, CASE WHEN v->>'status' = 'APPROVED' AND v->>'group' = 'PNL'
      AND v->>'type' IN ('INCOME','EXPENSE') AND v->>'id' IS NOT NULL
      AND v->>'cash_reversed' = 'false' AND v->>'cash_unposted' = 'false'
      THEN encode(sha256(convert_to(jsonb_build_array(p_building_id, p_month, v)::text, 'UTF8')), 'hex')
    END AS k
    FROM jsonb_array_elements(p_stmt->'vouchers') WITH ORDINALITY AS e(v, ord)
  )
  SELECT app_private.landlord_strip_public_v1(jsonb_set(p_stmt, '{vouchers}', COALESCE(jsonb_agg(
    CASE WHEN r.k IS NULL THEN r.v ELSE r.v || jsonb_build_object('review', jsonb_build_object(
      'key', r.k, 'checked', CASE WHEN c.id IS NOT NULL THEN
        jsonb_build_object('name', l.accountant_name, 'at', c.checked_at) END)) END ORDER BY r.ord
  ), '[]'::jsonb)))
  FROM rows r
  LEFT JOIN app_private.landlord_voucher_checks c ON c.building_id = p_building_id
    AND c.period_month = p_month AND c.check_key = r.k AND c.unchecked_at IS NULL
  LEFT JOIN app_private.landlord_share_links l ON l.token = c.share_token;
$fn$;
REVOKE ALL ON FUNCTION app_private.landlord_checked_statement_v1(uuid,date,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Gói tháng chung cho /qt và cổng PIN. Giữ nguyên lựa chọn tháng và xác nhận bàn giao của chủ nhà.
DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('public.landlord_share_links_v1(uuid)'::regprocedure,
      $old$'label', l.label,$old$, $new$'label', l.label, 'accountant_name', l.accountant_name,$new$),
    ('public.landlord_settlement_confirm_v1(text,date,integer,text)'::regprocedure,
      'WHERE l.token = p_token AND l.revoked_at IS NULL;',
      'WHERE l.token = p_token AND l.revoked_at IS NULL AND l.accountant_name IS NULL;'),
    ('app_private.landlord_settlement_month_payload_v1(uuid,date,boolean)'::regprocedure,
      'app_private.landlord_strip_public_v1(v_stmt)',
      'app_private.landlord_checked_statement_v1(p_building_id, v_month, v_stmt)')
  ) AS edits(fn, original, revised)
  LOOP
    body := replace(pg_get_functiondef(edit.fn), chr(13), '');
    IF strpos(body, edit.revised) > 0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body, edit.original)) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm cập nhật link quyết toán trong %', edit.fn USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(body, edit.original, edit.revised);
  END LOOP;
END
$patch$;

CREATE OR REPLACE FUNCTION public.landlord_settlement_public_v1(p_token text, p_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_link app_private.landlord_share_links%ROWTYPE;
  v_detail jsonb;
  v_accountant jsonb;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[A-Za-z0-9_-]{32,64}$' THEN RETURN NULL; END IF;
  SELECT l.* INTO v_link
    FROM app_private.landlord_share_links l
    JOIN app_private.landlord_operations o ON o.building_id = l.building_id AND o.organization_id = l.organization_id
    JOIN public.buildings b ON b.id = o.building_id AND b.organization_id = l.organization_id
   WHERE l.token = p_token AND l.revoked_at IS NULL AND o.is_active
     AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false);
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Gói tháng tự chọn tháng được chia sẻ gần nhất khi chưa chọn hoặc tháng vừa bị ẩn.
  v_detail := app_private.landlord_settlement_month_payload_v1(v_link.building_id, p_month, true);
  IF v_link.accountant_name IS NOT NULL THEN
    SELECT jsonb_build_object('name', v_link.accountant_name,
      'own_keys', COALESCE(jsonb_agg(c.check_key), '[]'::jsonb)) INTO v_accountant
      FROM jsonb_array_elements(v_detail#>'{statement,vouchers}') AS r(v)
      JOIN app_private.landlord_voucher_checks c ON c.check_key = r.v#>>'{review,key}'
       AND c.period_month = (v_detail->>'period_month')::date AND c.building_id = v_link.building_id
       AND c.share_token = p_token AND c.unchecked_at IS NULL;
  END IF;
  RETURN jsonb_build_object('accountant', v_accountant, 'month', v_detail,
    'overview', app_private.landlord_settlement_overview_payload_v1(v_link.building_id, true));
END
$fn$;
REVOKE ALL ON FUNCTION public.landlord_settlement_public_v1(text,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.landlord_settlement_public_v1(text,date) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.landlord_voucher_check_v1(p_token text, p_month date, p_key text, p_checked boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_bid uuid;
  v_detail jsonb;
  v_owner text;
BEGIN
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 OR p_checked IS NULL
      OR p_key IS NULL OR p_key !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Thiếu tháng hoặc dòng thu chi cần kiểm' USING ERRCODE = '22023';
  END IF;
  SELECT l.building_id INTO v_bid FROM app_private.landlord_share_links l
   WHERE l.token = p_token AND l.accountant_name IS NOT NULL AND l.revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cần link kế toán còn hiệu lực' USING ERRCODE = '42501'; END IF;

  -- Cùng khoá với chốt, mở chốt và ẩn tháng. Giữ link tới khi ghi xong để tuần tự với thu hồi.
  PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_bid::text, 0));
  PERFORM 1 FROM app_private.landlord_share_links l
    JOIN app_private.landlord_operations o ON o.building_id = l.building_id AND o.organization_id = l.organization_id
    JOIN public.buildings b ON b.id = l.building_id AND b.organization_id = l.organization_id
   WHERE l.token = p_token AND l.building_id = v_bid AND l.revoked_at IS NULL AND l.accountant_name IS NOT NULL
     AND o.is_active AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)
     AND p_month IN (SELECT app_private.landlord_shared_months_v1(v_bid))
   FOR SHARE OF l, o, b;
  IF NOT FOUND THEN RAISE EXCEPTION 'Link hoặc tháng không còn được chia sẻ' USING ERRCODE = '42501'; END IF;

  v_detail := app_private.landlord_settlement_month_payload_v1(v_bid, p_month, true);
  IF (v_detail->>'period_month')::date IS DISTINCT FROM p_month OR (v_detail->>'is_stale')::boolean
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_detail#>'{statement,vouchers}') AS e(v)
                     WHERE e.v#>>'{review,key}' = p_key) THEN
    RAISE EXCEPTION 'Khoản thu chi đã thay đổi. Vui lòng đối chiếu lại.' USING ERRCODE = 'PT409';
  END IF;

  SELECT share_token INTO v_owner FROM app_private.landlord_voucher_checks
   WHERE building_id = v_bid AND period_month = p_month AND check_key = p_key AND unchecked_at IS NULL;
  IF v_owner IS NOT NULL AND v_owner <> p_token THEN
    RAISE EXCEPTION 'Kế toán khác đã kiểm khoản này' USING ERRCODE = 'PT409';
  END IF;
  IF p_checked AND v_owner IS NULL THEN
    INSERT INTO app_private.landlord_voucher_checks(building_id, period_month, check_key, share_token)
    VALUES (v_bid, p_month, p_key, p_token);
  ELSIF NOT p_checked AND v_owner IS NOT NULL THEN
    UPDATE app_private.landlord_voucher_checks SET unchecked_at = clock_timestamp()
     WHERE building_id = v_bid AND period_month = p_month AND check_key = p_key
       AND share_token = p_token AND unchecked_at IS NULL;
  END IF;
  RETURN jsonb_build_object('key', p_key, 'checked', p_checked);
END
$fn$;
REVOKE ALL ON FUNCTION public.landlord_voucher_check_v1(text,date,text,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.landlord_voucher_check_v1(text,date,text,boolean) TO anon, authenticated;

COMMIT;
