-- A. Giữ sổ và lập phiếu là hai quyền khác nhau. Không ghi lại vai hay ngoại lệ cũ.
-- Việc bỏ quyền ghi bảng cũ vẫn giữ các báo cáo đọc theo bảng này.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.staff_assignments, public.roles
  FROM PUBLIC, anon, authenticated;

DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.thu_chi_giu_so_v1(uuid,uuid,uuid)', 'ef37e7a47b15a3d819a09ecba2c23674', '23f7a3c394aa55a32d910e9352170629', ARRAY[
ARRAY[$v0a$ARRAY['cashbooks.post','income_expenses.create',$v0a$,
$v0b$ARRAY['cashbooks.post',$v0b$]
    ]),
    ('app_private.assert_cashbook_access_v2(uuid,uuid,text,uuid)', 'f2b4db2b384b7fabecb40f507eceb242', '21d24f5a6f14bc18c1b2664bf1e195e3', ARRAY[
ARRAY[$v0a$ARRAY['cashbooks.post','income_expenses.create',$v0a$,
$v0b$ARRAY['cashbooks.post',$v0b$]
    ]),
    ('public.upsert_organization_role_v1(uuid,text,jsonb,bigint,text)', '94b58c1415690e70a2f5802b15beca1c', 'b8938451a466fafd9c1819682fe57180', ARRAY[
ARRAY[$v0a$  v_cu    jsonb;$v0a$,
$v0b$  v_cu    jsonb;
  v_lam_ho uuid;
  v_khoa text;
  v_truoc boolean;
  v_sau boolean;$v0b$],
ARRAY[$v1a$      from jsonb_array_elements(p_permissions) e;$v1a$,
$v1b$      from jsonb_array_elements(p_permissions) e;

    -- Vai làm hộ có các quyền riêng. Chỉ theo thay đổi Cho của hai khoá lập phiếu.
    select company_role_id into v_lam_ho
      from app_private.manager_collaboration_roles
     where organization_id = v_org and source_role_id = v_id;
    if v_lam_ho is not null then
      foreach v_khoa in array array['income_expenses.create','income_expenses.all_buildings'] loop
        v_truoc := v_cu @> jsonb_build_array(jsonb_build_object('permission_key', v_khoa, 'effect', 'ALLOW'));
        v_sau := exists(select 1 from public.role_permissions
                        where organization_id = v_org and role_id = v_id and permission_key = v_khoa and effect = 'ALLOW');
        if v_truoc and not v_sau then
          delete from public.role_permissions
           where organization_id = v_org and role_id = v_lam_ho and permission_key = v_khoa and effect = 'ALLOW';
        elsif not v_truoc and v_sau then
          insert into public.role_permissions(organization_id,role_id,permission_key,effect)
          values (v_org, v_lam_ho, v_khoa, 'ALLOW') on conflict do nothing;
        else
          continue;
        end if;
        if found then
          perform app_private.append_authz_audit_v1(v_org, 'ROLE_UPDATED', 'organization_role', v_lam_ho,
            jsonb_build_object('permission_key', v_khoa, 'allowed', v_truoc),
            jsonb_build_object('permission_key', v_khoa, 'allowed', v_sau, 'source_role_id', v_id),
            'Theo thay đổi quyền lập phiếu của vai gốc');
        end if;
      end loop;
    end if;$v1b$]
    ]),
    ('public.get_member_authorization_v1(uuid)', '77b47f2f174614a3f1af5ad2a2d71012', '67d3b6c764cdadb4d9bf6146938fcb6d', ARRAY[
ARRAY[$v0a$    'overrides', coalesce(($v0a$,
$v0b$    'collaborationPermissions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'sourceRoleId', c.source_role_id, 'permissionKey', rp.permission_key,
               'scopeIds', (select jsonb_agg(bs.scope_id order by bs.scope_id)
                              from public.role_binding_scopes bs
                             where bs.organization_id = v_org and bs.role_binding_id = rb.id))
               order by c.source_role_id, rp.permission_key, rb.id)
        from public.role_bindings rb
        join app_private.manager_collaboration_roles c
          on c.organization_id = rb.organization_id
         and rb.role_id in (c.company_role_id, c.cashbook_role_id, c.cashbook_reader_role_id)
        join public.organization_roles r on r.id = rb.role_id and r.status = 'ACTIVE'
        join public.role_permissions rp
          on rp.organization_id = rb.organization_id and rp.role_id = rb.role_id and rp.effect = 'ALLOW'
       where rb.membership_id = v_m.id and rb.organization_id = v_org
         and rb.inherited_from_binding_id is not null
         and coalesce(rb.valid_from,'-infinity') <= now() and (rb.valid_to is null or rb.valid_to > now())
         and exists(select 1 from public.role_binding_scopes bs where bs.role_binding_id = rb.id)), '[]'::jsonb),
    'overrides', coalesce(($v0b$]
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
