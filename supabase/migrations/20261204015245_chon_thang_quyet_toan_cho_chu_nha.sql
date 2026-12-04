-- Lựa chọn theo toà dùng chung cho link token và cổng PIN. Mỗi lần ghi chỉ đổi một tháng.
BEGIN;

ALTER TABLE app_private.landlord_operations
  ADD COLUMN IF NOT EXISTS shared_months date[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.landlord_set_month_visible_v1(
  p_building_id uuid, p_month date, p_visible boolean
)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_from date;
BEGIN
  IF auth.uid() IS NULL OR NOT app_private.landlord_actor_can_manage_v1(p_building_id) THEN
    RAISE EXCEPTION 'Bạn không có quyền chia sẻ quyết toán của toà này' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || p_building_id::text, 0));
  SELECT o.effective_from INTO STRICT v_from
    FROM app_private.landlord_operations o WHERE o.building_id = p_building_id FOR UPDATE;
  IF p_visible IS NULL OR p_month IS NULL OR extract(day FROM p_month) <> 1
     OR p_month NOT BETWEEN v_from AND app_private.landlord_current_month_v1() THEN
    RAISE EXCEPTION 'Chọn một tháng trong thời gian áp dụng của toà' USING ERRCODE = '22023';
  END IF;

  UPDATE app_private.landlord_operations o
     SET shared_months = CASE WHEN p_visible THEN array_append(o.shared_months, p_month)
                              ELSE array_remove(o.shared_months, p_month) END
   WHERE o.building_id = p_building_id AND (p_month = ANY(o.shared_months)) <> p_visible;
  RETURN p_visible;
END
$fn$;
REVOKE ALL ON FUNCTION public.landlord_set_month_visible_v1(uuid,date,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.landlord_set_month_visible_v1(uuid,date,boolean) TO authenticated;

-- Dùng lại phạm vi ngày hiệu lực cả khi quản trị đổi tháng bắt đầu sau khi đã chia sẻ.
CREATE OR REPLACE FUNCTION app_private.landlord_shared_months_v1(p_building_id uuid)
RETURNS SETOF date
LANGUAGE sql STABLE SET search_path TO ''
AS $fn$
  SELECT m FROM app_private.landlord_operations o, unnest(o.shared_months) AS m
   WHERE o.building_id = p_building_id
     AND m BETWEEN o.effective_from AND app_private.landlord_current_month_v1();
$fn$;
REVOKE ALL ON FUNCTION app_private.landlord_shared_months_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Sửa tại hai hàm dựng dữ liệu chung để cả hai loại link cùng lọc ở database.
-- Giữ các bổ sung của các migration trước. Mỗi điểm sửa phải khớp đúng một lần.
DO $patch$
DECLARE
  overview_fn regprocedure := 'app_private.landlord_settlement_overview_payload_v1(uuid,boolean)'::regprocedure;
  month_fn regprocedure := 'app_private.landlord_settlement_month_payload_v1(uuid,date,boolean)'::regprocedure;
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    (overview_fn, 'WHILE v_m <= v_now LOOP',
     $new$WHILE v_m <= v_now LOOP
    IF p_public AND NOT (v_m = ANY(v_cfg.shared_months)) THEN
      v_m := (v_m + interval '1 month')::date;
      CONTINUE;
    END IF;$new$),
    (overview_fn, $old$'period_month', v_m,$old$,
     $new$'period_month', v_m, 'visible_to_landlord', v_m = ANY(v_cfg.shared_months),$new$),
    -- Tổng và danh sách thanh toán của link cũng chỉ gồm các tháng được chọn.
    (overview_fn, 'WHERE p.building_id = p_building_id AND p.voided_at IS NULL;',
     $new$WHERE p.building_id = p_building_id AND p.voided_at IS NULL
     AND (NOT p_public OR date_trunc('month', p.paid_on)::date IN
          (SELECT app_private.landlord_shared_months_v1(p_building_id)));$new$),
    (overview_fn, 'AND (NOT p_public OR p.voided_at IS NULL);',
     $new$AND (NOT p_public OR (p.voided_at IS NULL AND date_trunc('month', p.paid_on)::date IN
          (SELECT app_private.landlord_shared_months_v1(p_building_id))));$new$),
    (overview_fn, $old$  RETURN pg_catalog.jsonb_build_object($old$,
     $new$  IF p_public THEN
    v_percent := COALESCE((v_months->-1->>'manager_percent')::numeric, 0);
    v_fixed := COALESCE((v_months->-1->>'manager_fixed_amount')::numeric, 0);
    IF NOT (v_cfg.effective_from = ANY(v_cfg.shared_months)) THEN
      v_cfg.opening_balance := 0;
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object($new$),
    -- Link mở lần đầu hoặc tháng vừa bị ẩn thì lấy tháng được chia sẻ gần nhất.
    (month_fn, 'IF v_month IS NULL OR v_month < v_cfg.effective_from OR v_month > v_now THEN',
     $new$IF p_public THEN
    SELECT m INTO v_month FROM app_private.landlord_shared_months_v1(p_building_id) AS m
     ORDER BY (m = v_month) DESC NULLS LAST, m DESC LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  IF v_month IS NULL OR v_month < v_cfg.effective_from OR v_month > v_now THEN$new$),
    -- Kiểm lại sau khi lấy cùng khoá với thao tác ẩn tháng, trước khi đọc lần chốt.
    ('public.landlord_settlement_confirm_v1(text,date,integer,text)'::regprocedure,
     $old$PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_link.building_id::text, 0));$old$,
     $new$PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_link.building_id::text, 0));
  IF v_month NOT IN (SELECT app_private.landlord_shared_months_v1(v_link.building_id)) THEN
    RAISE EXCEPTION 'Tháng này chưa được chia sẻ' USING ERRCODE = '42501';
  END IF;$new$),
    ('public.landlord_portal_confirm_v1(text,text,text,date,integer,text)'::regprocedure,
     $old$PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_bid::text, 0));$old$,
     $new$PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_bid::text, 0));
  IF v_month NOT IN (SELECT app_private.landlord_shared_months_v1(v_bid)) THEN
    RAISE EXCEPTION 'Tháng này chưa được chia sẻ' USING ERRCODE = '42501';
  END IF;$new$)
  ) AS edits(fn, original, revised)
  LOOP
    body := replace(pg_get_functiondef(edit.fn), chr(13), '');
    IF strpos(body, edit.revised) > 0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body, edit.original)) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm sửa phạm vi tháng trong %', edit.fn USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(body, edit.original, edit.revised);
  END LOOP;
END
$patch$;
COMMIT;
