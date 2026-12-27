-- B. Cả hai đường lập phiếu cùng hỏi quyền theo đúng toà nhà.
-- Không nâng khoá công ty ở hàm hỏi quyền. Đường ghi tương thích phải khoá trước khi hỏi.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.authorize_income_expense_on_building(uuid,uuid,text,uuid)', '65bdaefe776f08128100282491b6c48a', 'cd26cf8af9e1c1ebe49a15ef3094100b', ARRAY[
ARRAY[$v0a$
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
$v0a$,
$v0b$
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
$v0b$]
    ]),
    ('app_private.authorize_collaborative_income_expense_v1(uuid,uuid,text,uuid)', '404e27fdfe79eadfe17f027574b84341', '3ed6b03cdd42815caea20b5a595ec14f', ARRAY[
ARRAY[$v0a$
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
END $v0a$,
$v0b$
BEGIN
  RETURN app_private.authorize_income_expense_on_building(p_actor,p_organization_id,p_action,p_building_id);
END;
$v0b$]
    ]),
    ('public.ie_compat_insert_v2(jsonb,jsonb)', '4ff38778419cfcd340c9f5460ebc20fa', 'fe753fbd37ea8170c595ab9b67e49b3d', ARRAY[
ARRAY[$v0a$  -- 25/12/2026: phiếu chi sinh ra để trống sổ; sổ đã chọn dùng cho bước chi ngay ở cuối hàm.$v0a$,
$v0b$  IF NOT v_copilot_draft THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);
    IF NOT app_private.authorize_income_expense_on_building(
      auth.uid(), v_org, 'create', NULLIF(p_row ->> 'building_id','')::uuid
    ) THEN
      RAISE EXCEPTION 'Không có quyền tạo phiếu thu/chi cho toà này' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 25/12/2026: phiếu chi sinh ra để trống sổ; sổ đã chọn dùng cho bước chi ngay ở cuối hàm.$v0b$],
ARRAY[$v1a$  IF v_mot_duong THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_so_chon := NULLIF(p_row ->> 'account_id', '')::uuid;$v1a$,
$v1b$  IF v_mot_duong THEN
    v_so_chon := NULLIF(p_row ->> 'account_id', '')::uuid;$v1b$],
ARRAY[$v2a$  -- Ordinary callers retain the established user override; the Copilot
  -- branch above always keeps the authenticated actor as the owner.
  IF NOT v_copilot_draft THEN
    v_clean := v_clean || jsonb_build_object(
      'user_id', COALESCE((p_row ->> 'user_id')::uuid, auth.uid())
    );
  END IF;$v2a$,
$v2b$  -- Người lập luôn là người đăng nhập.$v2b$],
ARRAY[$v3a$  INSERT INTO public.income_expenses$v3a$,
$v3b$  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_items) e
    JOIN public.income_expense_types t ON t.id = nullif(e ->> 'income_expense_type_id','')::uuid
    WHERE t.is_restricted
  ) AND NOT app_private.authorize_income_expense_on_building(
    auth.uid(), v_org, 'restricted_create', NULLIF(p_row ->> 'building_id','')::uuid
  ) THEN
    RAISE EXCEPTION 'Không có quyền tạo hạng mục thu/chi hạn chế' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.income_expenses$v3b$]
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
