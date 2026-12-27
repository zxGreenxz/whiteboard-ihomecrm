-- C. Khoá công ty trước khoá tư vấn và trước khi hỏi quyền.
-- Mỗi phí đều cần quyền lập tại toà tương ứng. Chỉ nêu tên toà được xem.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pay_period_fee(uuid,text,numeric,text,text,date,text,text,uuid,jsonb,boolean)', 'b3441ecda8131cfd91baa76e78c3fd08', '5e051ed0ea9e5fc3f522a92afa46c04f', ARRAY[
ARRAY[$v0a$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;$v0a$,
$v0b$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  IF NOT app_private.authorize_income_expense_on_building(auth.uid(), v_org, 'create', p_building_id) THEN
    RAISE EXCEPTION 'Không có quyền tạo phiếu thu/chi cho toà này' USING ERRCODE = '42501';
  END IF;$v0b$],
ARRAY[$v1a$    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_so_chon := COALESCE(p_account_id, (SELECT fa.default_account_id FROM building_fee_accounts fa$v1a$,
$v1b$    v_so_chon := COALESCE(p_account_id, (SELECT fa.default_account_id FROM building_fee_accounts fa$v1b$],
ARRAY[$v2a$  IF p_category_key = 'quan_ly' AND NOT public.can_create_restricted_ie() THEN
    RAISE EXCEPTION 'Bạn không có quyền tạo phiếu hạng mục hạn chế' USING ERRCODE = '42501';
  END IF;$v2a$,
$v2b$  IF p_category_key = 'quan_ly' AND NOT app_private.authorize_income_expense_on_building(
    auth.uid(), v_org, 'restricted_create', p_building_id
  ) THEN
    RAISE EXCEPTION 'Không có quyền tạo hạng mục thu/chi hạn chế' USING ERRCODE = '42501';
  END IF;$v2b$]
    ]),
    ('public.pay_utility_bill(uuid,text,numeric,text,date,text,text,uuid,jsonb,uuid)', '31ca5334e7c0195168e85269296f8387', 'afa2a087ee7fb2473415ef916ac0aa04', ARRAY[
ARRAY[$v0a$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;$v0a$,
$v0b$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  IF NOT app_private.authorize_income_expense_on_building(auth.uid(), v_org, 'create', p_building_id) THEN
    RAISE EXCEPTION 'Không có quyền tạo phiếu thu/chi cho toà này' USING ERRCODE = '42501';
  END IF;$v0b$],
ARRAY[$v1a$    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_acc := NULL;$v1a$,
$v1b$    v_acc := NULL;$v1b$]
    ]),
    ('public.generate_special_fees_v1(text,uuid[],text,uuid)', '9e762151ba99215484c654cfe2e94f41', '063cb63b5c5ea7ae126572ac15fb532a', ARRAY[
ARRAY[$v0a$  v_ids   uuid[] := '{}';$v0a$,
$v0b$  v_ids   uuid[] := '{}';
  v_bo_qua text[] := '{}';$v0b$],
ARRAY[$v1a$  -- ROUTE OFF: cỗ máy này tự đẻ phiếu hàng loạt nên phải có công tắc riêng.$v1a$,
$v1b$  PERFORM app_private.lock_org_for_decision_v1(v_org);

  -- ROUTE OFF: cỗ máy này tự đẻ phiếu hàng loạt nên phải có công tắc riêng.$v1b$],
ARRAY[$v2a$    IF NOT (public.can_access_building(r.building_id)
         OR public.ie_all_buildings_scope(r.building_id)
         OR public.is_admin() OR public.is_super_admin()) THEN
      CONTINUE;
    END IF;
    IF r.fee_category = 'quan_ly' AND NOT public.can_create_restricted_ie() THEN
      CONTINUE;   -- hạng mục hạn chế: bỏ qua thay vì làm hỏng cả lượt
    END IF;$v2a$,
$v2b$    IF NOT (public.can_access_building(r.building_id)
         OR public.ie_all_buildings_scope(r.building_id)
         OR public.is_admin() OR public.is_super_admin()) THEN
      CONTINUE;
    END IF;
    IF NOT app_private.authorize_income_expense_on_building(v_actor, v_org, 'create', r.building_id)
       OR (r.fee_category='quan_ly' AND NOT app_private.authorize_income_expense_on_building(
            v_actor, v_org, 'restricted_create', r.building_id)) THEN
      IF NOT r.building_name = ANY(v_bo_qua) THEN
        v_bo_qua := array_append(v_bo_qua, r.building_name);
      END IF;
      CONTINUE;
    END IF;$v2b$],
ARRAY[$v3a$    'posted', v_posted,
    'note', CASE WHEN app_private.thu_chi_mot_duong_v1(v_org)$v3a$,
$v3b$    'posted', v_posted, 'skippedBuildings', to_jsonb(v_bo_qua),
    'note', CASE WHEN cardinality(v_bo_qua)>0 THEN
      'Bỏ qua phí không có quyền lập ở ' || array_to_string(v_bo_qua, ', ') || '. '
      ELSE '' END || CASE WHEN app_private.thu_chi_mot_duong_v1(v_org)$v3b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE = '55000';
    END IF;

    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.edits, 1) LOOP
      IF (length(ddl) - length(replace(ddl, r.edits[i][1], ''))) / length(r.edits[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE = '55000';
      END IF;
      ddl := replace(ddl, r.edits[i][1], r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;

    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
