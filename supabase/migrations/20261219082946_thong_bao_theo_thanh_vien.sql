-- Kênh theo người nhận, không đổi quyền nhận, phạm vi toà, dữ liệu lương hay thiết bị.
CREATE OR REPLACE FUNCTION app_private.notification_keys_v1()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT ARRAY['E1','E2','E3','E4','E5','E6','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT',
    'JOB_BLOCKED','ROUTE','CHECK','DEVICE','LEAVE','ATTENDANCE','BONUS','EXIT_HOLD','CAMERA','HERMES_SCHEDULE','ZALO'];
$$;
REVOKE ALL ON FUNCTION app_private.notification_keys_v1() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.notification_preferences DROP CONSTRAINT IF EXISTS notification_preferences_event_key_ck;
ALTER TABLE public.notification_preferences ADD CONSTRAINT notification_preferences_event_key_ck
  CHECK (event_key IN ('E1','E2','E3','E4','E5','E6','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT',
    'JOB_BLOCKED','ROUTE','CHECK','DEVICE','LEAVE','ATTENDANCE','BONUS','EXIT_HOLD','CAMERA','HERMES_SCHEDULE','ZALO'));

-- Giữ nguyên bộ kiểm dữ liệu và cách ghép từng trường ở cả hai setter cũ.
DO $keys$
DECLARE
  fn regprocedure;
  src text;
  anchor constant text := $old$array['E1','E2','E3','E4','E5','E6','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT']$old$;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app_private.notification_events_normalize_v1(jsonb)'::regprocedure,
                             'app_private.notification_prefs_normalize_v1(jsonb)'::regprocedure] LOOP
    src := pg_get_functiondef(fn);
    IF strpos(src,'app_private.notification_keys_v1()') > 0 THEN CONTINUE; END IF;
    IF length(src)-length(replace(src,anchor,'')) <> length(anchor) THEN
      RAISE EXCEPTION 'Danh mục thông báo đã đổi ở %', fn;
    END IF;
    EXECUTE replace(replace(src,anchor,'app_private.notification_keys_v1()'),
      ' Chỉ nhận E1, E2, E3, E4, E5, E6, LIFECYCLE, BILLING, CONTRACT_EXPIRY, DEPOSIT.', '');
  END LOOP;
END $keys$;

CREATE OR REPLACE FUNCTION app_private.notification_prefs_read_v1(p_user uuid, p_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app_private, public AS $$
  SELECT jsonb_object_agg(k.event_key, jsonb_build_object(
    'in_app', coalesce(np.in_app,true), 'push', coalesce(np.push,true),
    'cadence', coalesce(np.cadence,'IMMEDIATE'), 'updated_at', np.updated_at,
    'company_enabled', coalesce((c.events -> k.event_key ->> 'enabled')::boolean,true)))
  FROM unnest(app_private.notification_keys_v1()) k(event_key)
  LEFT JOIN app_private.notification_org_config c ON c.organization_id=p_org
  LEFT JOIN public.notification_preferences np
    ON np.user_id=p_user AND np.organization_id=p_org AND np.event_key=k.event_key;
$$;
REVOKE ALL ON FUNCTION app_private.notification_prefs_read_v1(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Cùng tập thành viên khi đọc và khi lưu, kể cả khi đã thu hồi trước ngày hết hạn.
CREATE OR REPLACE FUNCTION app_private.notification_members_v1(p_org uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT DISTINCT m.user_id FROM public.organization_memberships m
  JOIN public.organizations o ON o.id=m.organization_id AND o.status='ACTIVE'
  WHERE m.organization_id=p_org AND m.user_id IS NOT NULL AND m.status='ACTIVE' AND m.revoked_at IS NULL
    AND (m.valid_from IS NULL OR m.valid_from<=now()) AND (m.valid_to IS NULL OR m.valid_to>now());
$$;
REVOKE ALL ON FUNCTION app_private.notification_members_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_notification_members_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app_private, public AS $$
DECLARE
  actor uuid := (SELECT auth.uid());
  members jsonb;
BEGIN
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.view','xem thông báo của thành viên');
  IF actor IS NULL OR NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=actor) THEN
    RAISE EXCEPTION 'Bạn không thuộc công ty này.' USING ERRCODE='42501';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('user_id',m.uid,'organization_id',p_organization_id,
    'name',coalesce(nullif(trim(p.full_name),''),'Thành viên'),
    'preferences',app_private.notification_prefs_read_v1(m.uid,p_organization_id))
    ORDER BY p.full_name, m.uid) INTO members
  FROM app_private.notification_members_v1(p_organization_id) m(uid)
  LEFT JOIN public.profiles p ON p.id=m.uid WHERE m.uid<>actor;
  RETURN jsonb_build_object('organization_id',p_organization_id,'actor_id',actor,'members',coalesce(members,'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.set_member_notification_preferences_v1(
  p_organization_id uuid, p_user_id uuid, p_prefs jsonb, p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app_private, public AS $$
DECLARE
  actor uuid := (SELECT auth.uid());
  patch jsonb;
  k text;
  v jsonb;
  expected timestamptz;
BEGIN
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.view','xem thông báo của thành viên');
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.edit','sửa thông báo của thành viên');
  IF actor IS NULL OR p_user_id IS NULL OR actor=p_user_id OR
    (SELECT count(*) FROM app_private.notification_members_v1(p_organization_id) m WHERE m IN (actor,p_user_id))<>2 THEN
    RAISE EXCEPTION 'Thành viên không thuộc công ty này.' USING ERRCODE='42501';
  END IF;
  patch := app_private.notification_prefs_normalize_v1(p_prefs);
  FOR k IN SELECT jsonb_object_keys(patch) ORDER BY 1 LOOP
    v := patch->k;
    IF jsonb_typeof(p_expected) IS DISTINCT FROM 'object' OR NOT (p_expected ? k)
      OR jsonb_typeof(p_expected->k) NOT IN ('string','null')
      OR (p_prefs->k) - 'in_app' - 'push' <> '{}'::jsonb OR (p_prefs->k) = '{}'::jsonb THEN
      RAISE EXCEPTION 'Tuỳ chọn hoặc phiên bản % không hợp lệ.',k USING ERRCODE='22023';
    END IF;
    expected := (p_expected->>k)::timestamptz;
    -- NULL chỉ tạo hàng mới. Một công tắc đã thay đổi làm hủy toàn bộ lần sửa nhóm.
    IF expected IS NULL THEN
      INSERT INTO public.notification_preferences(user_id,organization_id,event_key,in_app,push,updated_at)
      VALUES(p_user_id,p_organization_id,k,coalesce((v->>'in_app')::boolean,true),
             coalesce((v->>'push')::boolean,true),clock_timestamp())
      ON CONFLICT (user_id,organization_id,event_key) DO NOTHING;
    ELSE
      UPDATE public.notification_preferences np SET
        in_app=coalesce((v->>'in_app')::boolean,np.in_app), push=coalesce((v->>'push')::boolean,np.push),
        updated_at=clock_timestamp()
      WHERE np.user_id=p_user_id AND np.organization_id=p_organization_id AND np.event_key=k AND np.updated_at=expected;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Tuỳ chọn đã được thay đổi. Hãy tải lại.' USING ERRCODE='PT409';
    END IF;
  END LOOP;
  RETURN jsonb_build_object('organization_id',p_organization_id,'user_id',p_user_id,'actor_id',actor,
    'preferences',app_private.notification_prefs_read_v1(p_user_id,p_organization_id));
END $$;
REVOKE ALL ON FUNCTION public.list_notification_members_v1(uuid),
  public.set_member_notification_preferences_v1(uuid,uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_notification_members_v1(uuid),
  public.set_member_notification_preferences_v1(uuid,uuid,jsonb,jsonb) TO authenticated;

-- Hàng đợi kiểm lại cả các nguồn trước đây gửi thẳng hoặc chỉ dùng khoá E4 lúc tạo.
CREATE OR REPLACE FUNCTION app_private.notify_push_family_v1(p_metadata jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_metadata->>'event' IN ('E1','E2','E2b','E2c','E3','E4','E5','E6a','E6b','E6c','JOB_BLOCKED') THEN p_metadata->>'event'
    WHEN p_metadata->>'event' IN ('HERMES_TASK','MORNING_JOBS','WORK_DAY') THEN 'E4'
    WHEN p_metadata->>'event'='EXIT_HOLD_EXPIRED' THEN 'EXIT_HOLD'
    WHEN p_metadata ? 'bonus_kind' THEN 'BONUS'
    ELSE CASE p_metadata->>'v5'
      WHEN 'pending_check' THEN 'CHECK' WHEN 'digest' THEN 'ROUTE'
      WHEN 'device_issue' THEN 'DEVICE' WHEN 'device_issue_result' THEN 'DEVICE'
      WHEN 'leave_request' THEN 'LEAVE' WHEN 'leave_result' THEN 'LEAVE'
      WHEN 'appeal' THEN 'ATTENDANCE' WHEN 'flagged' THEN 'ATTENDANCE' WHEN 'verdict' THEN 'ATTENDANCE'
      WHEN 'camera_alert' THEN 'CAMERA' WHEN 'hermes_schedule' THEN 'HERMES_SCHEDULE'
      WHEN 'zalo_canh_gac' THEN 'ZALO' END
    END;
$$;
REVOKE ALL ON FUNCTION app_private.notify_push_family_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Chạy sau khi điền organization_id. Bốn loại nhắc có hàng đợi độc lập giữ lifecycle_gate_v2.
-- Không bỏ dòng thưởng vì award_job_bonus dùng nó làm dấu chống tính trùng.
CREATE OR REPLACE FUNCTION app_private.notification_delivery_filter_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  family text;
  gate record;
BEGIN
  IF NEW.channel <> 'IN_APP'
    OR NEW.organization_id IS NULL OR NEW.status IS DISTINCT FROM 'PENDING' THEN RETURN NEW; END IF;
  family := CASE WHEN NEW.type='SALARY_BONUS' THEN 'BONUS'
    ELSE app_private.notify_push_family_v1(NEW.metadata) END;
  IF family IS NULL OR family IN ('E1','E2','E2b','E2c','E3','E4','E5','E6a','E6b','E6c') THEN RETURN NEW; END IF;
  SELECT * INTO gate FROM app_private.notify_gate_v1(NEW.user_id,NEW.organization_id,family,NULL);
  IF NOT gate.g_in_app THEN
    IF family <> 'BONUS' THEN RETURN NULL; END IF;
    NEW.status := 'CANCELLED';
    NEW.push_state := 'SKIPPED';
  ELSIF NOT gate.g_push AND family IN ('CAMERA','HERMES_SCHEDULE','ZALO','BONUS','ROUTE') THEN
    NEW.push_state := 'SKIPPED';
  ELSIF family IN ('ROUTE','BONUS') AND NOT app_private.notify_push_allowed_now_v1(NEW.user_id,NEW.organization_id) THEN
    NEW.push_state := 'QUEUED';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.notification_delivery_filter_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS zz_notification_delivery_filter ON public.notifications;
CREATE TRIGGER zz_notification_delivery_filter BEFORE INSERT ON public.notifications
  FOR EACH ROW WHEN (current_user IN ('postgres','service_role','supabase_admin'))
  EXECUTE FUNCTION app_private.notification_delivery_filter_v1();

-- Các hàm gửi ngoài hàng đợi phải dùng đúng kết quả INSERT. Giữ nguyên điều kiện người nhận,
-- URL từng môi trường, idempotency và phần thân khác. Kiểm tra neo duy nhất cả khi áp lần hai.
DO $patch$
DECLARE
  r record;
  src text;
  orig text;
  digest text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.notify_gate_v1(uuid,uuid,text,numeric)', '26bac6a1b762e336b577bdb6da4587c2',
      'g_in_app := v_in; g_push := v_push;',
      $x$g_in_app := v_in; g_push := v_push AND (v_in OR v_family IN ('LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT'));$x$),
    ('app_private.camera_alert_send_bell_v1(app_private.camera_alert_settings,boolean,text,jsonb,text,timestamptz)',
      'd60fef5a7f5451d3f2ef1f50a0c2add2','RETURNING id INTO v_notification;',
      'RETURNING id INTO v_notification; CONTINUE WHEN v_notification IS NULL;'),
    ('public.v5_run_digest()', 'aa756fca2a302e728a331629e8a6e2d3,596733077792021d07ba59643ad3302f',
      $x$'url', '/my-day'));
            v_ghi := true;$x$,
      $x$'url', '/my-day')) RETURNING push_state IS NULL INTO v_ghi;
            v_ghi := coalesce(v_ghi,false);$x$),
    ('app_private.hermes_schedule_notify_v1(uuid,text)','e2680a72ac0a73bd7185f7f7641fccd8',
      'RETURNING id INTO v_nid;', $x$RETURNING id INTO v_nid;
    IF v_nid IS NULL THEN RETURN jsonb_build_object('skipped','preferences'); END IF;
    IF EXISTS (SELECT FROM public.notifications WHERE id=v_nid AND push_state='SKIPPED') THEN
      RETURN jsonb_build_object('bell',true,'pushDisabled',true); END IF;$x$),
    ('app_private.hermes_schedule_notify_v2(uuid[],text)','14ff85451f6095023bece08df3a01b0d',
      'RETURNING id INTO v_nid;', $x$RETURNING id INTO v_nid;
    IF v_nid IS NULL THEN RETURN jsonb_build_object('skipped','preferences'); END IF;
    IF EXISTS (SELECT FROM public.notifications WHERE id=v_nid AND push_state='SKIPPED') THEN
      RETURN jsonb_build_object('bell',true,'pushDisabled',true,'incidents',v_count); END IF;$x$),
    ('app_private.zalo_canh_gac_bao_v1(uuid,text,text,text,text,text)','6a3317b7668f7d9e18900c1131c1c09a',
      'RETURNING id INTO v_nid;', $x$RETURNING id INTO v_nid;
    CONTINUE WHEN v_nid IS NULL;
    IF EXISTS (SELECT FROM public.notifications WHERE id=v_nid AND push_state='SKIPPED') THEN
      v_nguoi := v_nguoi + 1; CONTINUE; END IF;$x$)
  ) patches(sig,hashes,old_src,new_src) LOOP
    SELECT replace(p.prosrc,chr(13),''),replace(pg_get_functiondef(p.oid),chr(13),'') INTO STRICT orig,src
      FROM pg_proc p WHERE p.oid=r.sig::regprocedure;
    digest := md5(regexp_replace(replace(orig,r.new_src,r.old_src),
      'https://[a-z0-9]{20}\.supabase\.co','https://<ref>.supabase.co','g'));
    IF NOT (digest=ANY(string_to_array(r.hashes,','))) THEN
      RAISE EXCEPTION 'Thân hàm % đã thay đổi (%)',r.sig,digest;
    END IF;
    IF strpos(orig,r.new_src)>0 THEN CONTINUE; END IF;
    IF length(orig)-length(replace(orig,r.old_src,''))<>length(r.old_src) THEN
      RAISE EXCEPTION 'Neo không khớp ở %',r.sig;
    END IF;
    EXECUTE replace(src,r.old_src,r.new_src);
  END LOOP;
END $patch$;

NOTIFY pgrst, 'reload schema';
