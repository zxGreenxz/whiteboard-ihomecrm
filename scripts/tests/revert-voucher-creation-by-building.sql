-- Chỉ dùng để tạo migration tiến mới khi cần lùi B và C, không chạy trực tiếp.
-- Lùi ba hàm phí trước ba hàm lập phiếu trong cùng giao dịch, giữ quyền ghi bảng cũ đã thu hồi.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pay_period_fee(uuid,text,numeric,text,text,date,text,text,uuid,jsonb,boolean)', '5e051ed0ea9e5fc3f522a92afa46c04f', 'b3441ecda8131cfd91baa76e78c3fd08', ARRAY[
ARRAY[$v0a$  IF p_category_key = 'quan_ly' AND NOT app_private.authorize_income_expense_on_building(
    auth.uid(), v_org, 'restricted_create', p_building_id
  ) THEN
    RAISE EXCEPTION 'Không có quyền tạo hạng mục thu/chi hạn chế' USING ERRCODE = '42501';
  END IF;$v0a$,
$v0b$  IF p_category_key = 'quan_ly' AND NOT public.can_create_restricted_ie() THEN
    RAISE EXCEPTION 'Bạn không có quyền tạo phiếu hạng mục hạn chế' USING ERRCODE = '42501';
  END IF;$v0b$],
ARRAY[$v1a$    v_so_chon := COALESCE(p_account_id, (SELECT fa.default_account_id FROM building_fee_accounts fa$v1a$,
$v1b$    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_so_chon := COALESCE(p_account_id, (SELECT fa.default_account_id FROM building_fee_accounts fa$v1b$],
ARRAY[$v2a$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  IF NOT app_private.authorize_income_expense_on_building(auth.uid(), v_org, 'create', p_building_id) THEN
    RAISE EXCEPTION 'Không có quyền tạo phiếu thu/chi cho toà này' USING ERRCODE = '42501';
  END IF;$v2a$,
$v2b$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;$v2b$]
    ]),
    ('public.pay_utility_bill(uuid,text,numeric,text,date,text,text,uuid,jsonb,uuid)', 'afa2a087ee7fb2473415ef916ac0aa04', '31ca5334e7c0195168e85269296f8387', ARRAY[
ARRAY[$v0a$    v_acc := NULL;$v0a$,
$v0b$    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_acc := NULL;$v0b$],
ARRAY[$v1a$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  IF NOT app_private.authorize_income_expense_on_building(auth.uid(), v_org, 'create', p_building_id) THEN
    RAISE EXCEPTION 'Không có quyền tạo phiếu thu/chi cho toà này' USING ERRCODE = '42501';
  END IF;$v1a$,
$v1b$  IF v_owner IS NULL THEN RAISE EXCEPTION 'Không tìm thấy toà nhà'; END IF;$v1b$]
    ]),
    ('public.generate_special_fees_v1(text,uuid[],text,uuid)', '063cb63b5c5ea7ae126572ac15fb532a', '9e762151ba99215484c654cfe2e94f41', ARRAY[
ARRAY[$v0a$    'posted', v_posted, 'skippedBuildings', to_jsonb(v_bo_qua),
    'note', CASE WHEN cardinality(v_bo_qua)>0 THEN
      'Bỏ qua phí không có quyền lập ở ' || array_to_string(v_bo_qua, ', ') || '. '
      ELSE '' END || CASE WHEN app_private.thu_chi_mot_duong_v1(v_org)$v0a$,
$v0b$    'posted', v_posted,
    'note', CASE WHEN app_private.thu_chi_mot_duong_v1(v_org)$v0b$],
ARRAY[$v1a$    IF NOT (public.can_access_building(r.building_id)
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
    END IF;$v1a$,
$v1b$    IF NOT (public.can_access_building(r.building_id)
         OR public.ie_all_buildings_scope(r.building_id)
         OR public.is_admin() OR public.is_super_admin()) THEN
      CONTINUE;
    END IF;
    IF r.fee_category = 'quan_ly' AND NOT public.can_create_restricted_ie() THEN
      CONTINUE;   -- hạng mục hạn chế: bỏ qua thay vì làm hỏng cả lượt
    END IF;$v1b$],
ARRAY[$v2a$  PERFORM app_private.lock_org_for_decision_v1(v_org);

  -- ROUTE OFF: cỗ máy này tự đẻ phiếu hàng loạt nên phải có công tắc riêng.$v2a$,
$v2b$  -- ROUTE OFF: cỗ máy này tự đẻ phiếu hàng loạt nên phải có công tắc riêng.$v2b$],
ARRAY[$v3a$  v_ids   uuid[] := '{}';
  v_bo_qua text[] := '{}';$v3a$,
$v3b$  v_ids   uuid[] := '{}';$v3b$]
    ]),
    ('app_private.authorize_income_expense_on_building(uuid,uuid,text,uuid)', 'cd26cf8af9e1c1ebe49a15ef3094100b', '65bdaefe776f08128100282491b6c48a', ARRAY[
ARRAY[$v0a$
DECLARE
  v_khoa text;
  v_cho boolean;
  v_ly_do text;
  v_thanh_vien uuid;
BEGIN
  IF p_actor IS NULL OR p_building_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('create','restricted_create') THEN
    RETURN false;
  END IF;
  v_khoa := 'income_expenses.' || p_action;
  SELECT allowed, decision_reason INTO v_cho, v_ly_do
    FROM app_private.authorize_tenant_action_v3(p_actor,p_organization_id,v_khoa,p_building_id,NULL);
  IF v_cho THEN RETURN true; END IF;
  IF v_ly_do IS DISTINCT FROM 'DEFAULT_DENY' THEN RETURN false; END IF;

  -- Ô Mọi toà chỉ mở rộng nơi được lập, không tự cấp quyền và không thắng lệnh Cấm.
  SELECT m.id INTO v_thanh_vien FROM public.organization_memberships m
   WHERE m.organization_id=p_organization_id AND m.user_id=p_actor AND m.status='ACTIVE';
  RETURN coalesce(v_khoa = ANY(app_private.allowed_keys_for_membership_v3(v_thanh_vien)),false)
     AND coalesce((SELECT allowed FROM app_private.authorize_tenant_action_v3(
            p_actor,p_organization_id,'income_expenses.all_buildings',p_building_id,NULL)),false);
END;
$v0a$,
$v0b$
BEGIN
  IF p_action NOT IN ('create', 'restricted_create') THEN
    RETURN false;
  END IF;

  -- Acquire the complete candidate witness graph in a deterministic order. A
  -- permission row inserted after this point cannot be used by this statement;
  -- revocations/edits of existing witnesses wait until it commits.
  PERFORM 1
    FROM public.organization_memberships grantor
   WHERE grantor.organization_id = p_organization_id
     AND grantor.member_type = 'OWNER'
     AND grantor.user_id IN (
       SELECT sa.user_id
         FROM public.staff_assignments sa
        WHERE sa.staff_id = p_actor
          AND sa.organization_id = p_organization_id
     )
   ORDER BY grantor.id
   FOR SHARE;
  PERFORM 1
    FROM public.staff_assignments sa
   WHERE sa.staff_id = p_actor
     AND sa.organization_id = p_organization_id
   ORDER BY sa.id
   FOR SHARE;
  PERFORM 1
    FROM public.roles r
   WHERE r.id IN (
     SELECT sa.role_id
       FROM public.staff_assignments sa
      WHERE sa.staff_id = p_actor
        AND sa.organization_id = p_organization_id
   )
   ORDER BY r.id
   FOR SHARE;
  PERFORM 1
    FROM public.areas a
   WHERE a.id IN (
     SELECT sa.area_id
       FROM public.staff_assignments sa
      WHERE sa.staff_id = p_actor
        AND sa.organization_id = p_organization_id
        AND sa.area_id IS NOT NULL
   )
   ORDER BY a.id
   FOR SHARE;
  PERFORM 1
    FROM public.area_buildings ab
   WHERE ab.building_id = p_building_id
     AND ab.area_id IN (
       SELECT sa.area_id
         FROM public.staff_assignments sa
        WHERE sa.staff_id = p_actor
          AND sa.organization_id = p_organization_id
          AND sa.area_id IS NOT NULL
     )
   ORDER BY ab.area_id, ab.building_id
   FOR SHARE;

  RETURN EXISTS (
    SELECT 1
      FROM public.staff_assignments sa
      JOIN public.roles r
        ON r.id = sa.role_id
       AND r.organization_id = p_organization_id
       AND r.user_id = sa.user_id
      JOIN public.organization_memberships grantor
        ON grantor.organization_id = p_organization_id
       AND grantor.user_id = sa.user_id
       AND grantor.member_type = 'OWNER'
       AND grantor.status = 'ACTIVE'
       AND grantor.valid_from <= clock_timestamp()
       AND (grantor.valid_to IS NULL OR clock_timestamp() < grantor.valid_to)
     WHERE sa.staff_id = p_actor
       AND sa.organization_id = p_organization_id
       AND jsonb_extract_path(
             COALESCE(sa.permissions, r.permissions),
             'income_expenses',
             p_action
           ) = 'true'::jsonb
       AND (
         sa.building_id = p_building_id
         OR (sa.building_id IS NULL AND sa.area_id IS NULL)
         OR jsonb_extract_path(
              COALESCE(sa.permissions, r.permissions),
              'income_expenses',
              'all_buildings'
            ) = 'true'::jsonb
         OR EXISTS (
           SELECT 1
             FROM public.area_buildings ab
             JOIN public.areas a
               ON a.id = ab.area_id
              AND a.organization_id = p_organization_id
              AND a.status = 'ACTIVE'
              AND a.deleted_at IS NULL
            WHERE ab.area_id = sa.area_id
              AND ab.building_id = p_building_id
              AND ab.organization_id = p_organization_id
         )
       )
  );
END;
$v0b$]
    ]),
    ('app_private.authorize_collaborative_income_expense_v1(uuid,uuid,text,uuid)', '3ed6b03cdd42815caea20b5a595ec14f', '404e27fdfe79eadfe17f027574b84341', ARRAY[
ARRAY[$v0a$
BEGIN
  RETURN app_private.authorize_income_expense_on_building(p_actor,p_organization_id,p_action,p_building_id);
END;
$v0a$,
$v0b$
BEGIN
  IF app_private.authorize_income_expense_on_building(p_actor,p_organization_id,p_action,p_building_id) THEN RETURN true; END IF;
  -- Restricted categories keep their old authorization; only selected creation expands.
  RETURN p_action='create' AND p_actor=auth.uid() AND EXISTS(
    SELECT 1 FROM public.role_bindings rb
    JOIN app_private.manager_collaboration_roles c ON c.source_role_id=rb.role_id
    JOIN public.organization_memberships m ON m.id=rb.membership_id
    WHERE m.user_id=p_actor AND m.organization_id=p_organization_id AND m.status='ACTIVE'
      AND coalesce(rb.valid_from,'-infinity')<=now() AND (rb.valid_to IS NULL OR rb.valid_to>now())
  ) AND coalesce((SELECT allowed FROM app_private.authorize_tenant_action_v3(
    p_actor,p_organization_id,'income_expenses.create',p_building_id,NULL)),false);
END $v0b$]
    ]),
    ('public.ie_compat_insert_v2(jsonb,jsonb)', 'fe753fbd37ea8170c595ab9b67e49b3d', '4ff38778419cfcd340c9f5460ebc20fa', ARRAY[
ARRAY[$v0a$  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_items) e
    JOIN public.income_expense_types t ON t.id = nullif(e ->> 'income_expense_type_id','')::uuid
    WHERE t.is_restricted
  ) AND NOT app_private.authorize_income_expense_on_building(
    auth.uid(), v_org, 'restricted_create', NULLIF(p_row ->> 'building_id','')::uuid
  ) THEN
    RAISE EXCEPTION 'Không có quyền tạo hạng mục thu/chi hạn chế' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.income_expenses$v0a$,
$v0b$  INSERT INTO public.income_expenses$v0b$],
ARRAY[$v1a$  -- Người lập luôn là người đăng nhập.$v1a$,
$v1b$  -- Ordinary callers retain the established user override; the Copilot
  -- branch above always keeps the authenticated actor as the owner.
  IF NOT v_copilot_draft THEN
    v_clean := v_clean || jsonb_build_object(
      'user_id', COALESCE((p_row ->> 'user_id')::uuid, auth.uid())
    );
  END IF;$v1b$],
ARRAY[$v2a$  IF v_mot_duong THEN
    v_so_chon := NULLIF(p_row ->> 'account_id', '')::uuid;$v2a$,
$v2b$  IF v_mot_duong THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_so_chon := NULLIF(p_row ->> 'account_id', '')::uuid;$v2b$],
ARRAY[$v3a$  IF NOT v_copilot_draft THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);
    IF NOT app_private.authorize_income_expense_on_building(
      auth.uid(), v_org, 'create', NULLIF(p_row ->> 'building_id','')::uuid
    ) THEN
      RAISE EXCEPTION 'Không có quyền tạo phiếu thu/chi cho toà này' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 25/12/2026: phiếu chi sinh ra để trống sổ; sổ đã chọn dùng cho bước chi ngay ở cuối hàm.$v3a$,
$v3b$  -- 25/12/2026: phiếu chi sinh ra để trống sổ; sổ đã chọn dùng cho bước chi ngay ở cuối hàm.$v3b$]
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
