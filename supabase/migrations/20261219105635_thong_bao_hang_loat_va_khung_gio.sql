-- Mỗi khung giờ chỉ thu hẹp khoảng đẩy về máy. Chuông trong app và giờ yên giữ nguyên.
CREATE TABLE IF NOT EXISTS app_private.notification_group_windows (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  group_key text NOT NULL CHECK (group_key IN ('work','approval','cash','rooms','staff','systems')),
  start_min integer, end_min integer,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,user_id,group_key),
  CHECK ((start_min IS NULL AND end_min IS NULL) OR
    (start_min IS NOT NULL AND end_min IS NOT NULL AND start_min BETWEEN 0 AND 1439
      AND end_min BETWEEN 0 AND 1439 AND (end_min-start_min+1440)%1440>=15))
);
ALTER TABLE app_private.notification_group_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.notification_group_windows FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.notification_group_v1(p_event text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN p_event IN ('E4','JOB_BLOCKED','ROUTE','CHECK','DEVICE') THEN 'work'
    WHEN p_event IN ('E1','E2','E2b','E2c','E3') THEN 'approval'
    WHEN p_event IN ('E5','E6','E6a','E6b','E6c') THEN 'cash'
    WHEN p_event IN ('LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT','EXIT_HOLD') THEN 'rooms'
    WHEN p_event IN ('LEAVE','ATTENDANCE','BONUS') THEN 'staff'
    WHEN p_event IN ('CAMERA','HERMES_SCHEDULE','ZALO') THEN 'systems' END;
$$;

CREATE OR REPLACE FUNCTION app_private.notification_window_open_v1(p_user uuid,p_org uuid,p_event text,p_at timestamptz)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a int; b int; m int; t time;
BEGIN
  SELECT start_min,end_min INTO a,b FROM app_private.notification_group_windows
    WHERE organization_id=p_org AND user_id=p_user AND group_key=app_private.notification_group_v1(p_event);
  IF a IS NULL THEN RETURN true; END IF;
  t := (p_at AT TIME ZONE app_private.org_timezone_v1(p_org))::time;
  m := extract(hour FROM t)::int*60+extract(minute FROM t)::int;
  RETURN CASE WHEN a<b THEN m>=a AND m<b ELSE m>=a OR m<b END;
END $$;
REVOKE ALL ON FUNCTION app_private.notification_group_v1(text),
  app_private.notification_window_open_v1(uuid,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.notification_prefs_read_v1(p_user uuid, p_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app_private, public AS $$
  SELECT jsonb_object_agg(k.event_key, jsonb_build_object(
    'in_app', coalesce(np.in_app,true), 'push', coalesce(np.push,true),
    'cadence', coalesce(np.cadence,'IMMEDIATE'), 'updated_at', np.updated_at,
    'company_enabled', coalesce((c.events -> k.event_key ->> 'enabled')::boolean,true),
    'push_window', jsonb_build_object('quiet_start',coalesce(c.quiet_start,21),'quiet_end',coalesce(c.quiet_end,7),
      'start_min',w.start_min,'end_min',w.end_min,'updated_at',w.updated_at)))
  FROM unnest(app_private.notification_keys_v1()) k(event_key)
  LEFT JOIN app_private.notification_org_config c ON c.organization_id=p_org
  LEFT JOIN public.notification_preferences np
    ON np.user_id=p_user AND np.organization_id=p_org AND np.event_key=k.event_key
  LEFT JOIN app_private.notification_group_windows w
    ON w.organization_id=p_org AND w.user_id=p_user AND w.group_key=app_private.notification_group_v1(k.event_key);
$$;
REVOKE ALL ON FUNCTION app_private.notification_prefs_read_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Một yêu cầu, một giao dịch. Sửa kênh đi qua setter cũ để giữ kiểm tra quyền và phiên bản từng loại.
CREATE OR REPLACE FUNCTION public.set_notification_batch_v1(p_organization_id uuid,p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid := (SELECT auth.uid());
  target uuid; item jsonb; w jsonb; k text; stamp timestamptz; a int; b int;
  saved jsonb:='[]'; seen uuid[]:='{}';
BEGIN
  IF actor IS NULL OR NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=actor) THEN
    RAISE EXCEPTION 'Không có quyền.' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Chọn từ 1 đến 100 người.' USING ERRCODE='22023';
  END IF;
  IF jsonb_array_length(p_changes)>1 OR p_changes->0->>'user_id' IS DISTINCT FROM actor::text THEN
    PERFORM app_private.require_perm_v1(p_organization_id,'settings.view','xem cấu hình thông báo');
    PERFORM app_private.require_perm_v1(p_organization_id,'settings.edit','sửa cấu hình thông báo');
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_changes) ORDER BY (value->>'user_id')::uuid LOOP
    target := (item->>'user_id')::uuid;
    IF target IS NULL OR NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=target)
      OR (target=actor AND (jsonb_array_length(p_changes)<>1 OR item->'prefs' IS DISTINCT FROM '{}'::jsonb)) THEN
      RAISE EXCEPTION 'Không có quyền sửa thành viên.' USING ERRCODE='42501';
    END IF;
    IF target=ANY(seen) OR jsonb_typeof(item->'prefs') IS DISTINCT FROM 'object'
      OR jsonb_typeof(item->'windows') IS DISTINCT FROM 'object'
      OR (item->'prefs'='{}'::jsonb AND item->'windows'='{}'::jsonb) THEN
      RAISE EXCEPTION 'Lựa chọn không hợp lệ.' USING ERRCODE='22023';
    END IF;
    seen:=array_append(seen,target);
    IF item->'prefs'<>'{}'::jsonb THEN
      PERFORM public.set_member_notification_preferences_v1(p_organization_id,target,item->'prefs',item->'expected');
    END IF;
    FOR k,w IN SELECT key,value FROM jsonb_each(item->'windows') ORDER BY key LOOP
      IF k NOT IN ('work','approval','cash','rooms','staff','systems') OR jsonb_typeof(w)<>'object'
        OR NOT (w ?& ARRAY['start_min','end_min','expected'])
        OR w-'start_min'-'end_min'-'expected'<>'{}'::jsonb OR jsonb_typeof(w->'expected') NOT IN ('null','string')
        OR jsonb_typeof(w->'start_min') NOT IN ('null','number') OR jsonb_typeof(w->'end_min') NOT IN ('null','number') THEN
        RAISE EXCEPTION 'Khung giờ không hợp lệ.' USING ERRCODE='22023';
      END IF;
      a:=(w->>'start_min')::int; b:=(w->>'end_min')::int; stamp:=(w->>'expected')::timestamptz;
      IF stamp IS NULL THEN
        INSERT INTO app_private.notification_group_windows(organization_id,user_id,group_key,start_min,end_min)
          VALUES(p_organization_id,target,k,a,b) ON CONFLICT DO NOTHING;
      ELSE
        UPDATE app_private.notification_group_windows SET start_min=a,end_min=b,updated_at=clock_timestamp()
          WHERE organization_id=p_organization_id AND user_id=target AND group_key=k AND updated_at=stamp;
      END IF;
      IF NOT FOUND THEN RAISE EXCEPTION 'Khung giờ đã thay đổi.' USING ERRCODE='PT409'; END IF;
    END LOOP;
    saved:=saved||jsonb_build_array(jsonb_build_object('user_id',target,'organization_id',p_organization_id,
      'preferences',app_private.notification_prefs_read_v1(target,p_organization_id)));
  END LOOP;
  RETURN jsonb_build_object('organization_id',p_organization_id,'actor_id',actor,'saved',saved);
END $$;

-- Chỉ cho phép nội dung cố định. Giãn cách theo người nhận, kể cả khi có hai quản trị viên thao tác.
CREATE OR REPLACE FUNCTION public.send_member_test_notification_v1(p_organization_id uuid,p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=(SELECT auth.uid()); nid uuid; state text; quiet boolean;
BEGIN
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.view','xem thông báo');
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.edit','gửi thử thông báo');
  IF actor IS NULL OR actor=p_user_id OR p_user_id IS NULL OR
    (SELECT count(*) FROM app_private.notification_members_v1(p_organization_id) m WHERE m IN (actor,p_user_id))<>2 THEN
    RAISE EXCEPTION 'Thành viên không hợp lệ.' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('member-test:'||p_organization_id::text||':'||p_user_id::text,0));
  IF EXISTS (SELECT FROM public.notifications n WHERE n.organization_id=p_organization_id AND n.user_id=p_user_id
    AND n.metadata->>'event'='ADMIN_TEST' AND n.created_at>clock_timestamp()-interval '60 seconds') THEN
    RAISE EXCEPTION 'Chờ 60 giây trước khi gửi lại.' USING ERRCODE='PT429';
  END IF;
  quiet:=app_private.notify_in_quiet_hours_v1(p_user_id,p_organization_id,clock_timestamp());
  state:=CASE WHEN EXISTS (SELECT FROM public.push_subscriptions WHERE user_id=p_user_id AND is_active)
    THEN 'QUEUED' ELSE 'NO_DEVICE' END;
  INSERT INTO public.notifications(organization_id,user_id,channel,type,status,subject,content,metadata,push_state)
    VALUES(p_organization_id,p_user_id,'IN_APP','CUSTOM','PENDING','Thông báo thử',
      'Quản trị viên đang kiểm tra thông báo iHomeCRM. Bạn không cần xử lý.',
      jsonb_build_object('event','ADMIN_TEST','url','/account/notifications'),state)
    RETURNING id,push_state INTO nid,state;
  IF nid IS NULL THEN RAISE EXCEPTION 'Không ghi được thông báo thử.'; END IF;
  RETURN jsonb_build_object('organization_id',p_organization_id,'actor_id',actor,'user_id',p_user_id,
    'id',nid,'push_state',state,'quiet',quiet);
END $$;

-- Chỉ trả loại, thời điểm và trạng thái. Không đưa nội dung, số tiền hay dữ liệu thiết bị vào báo cáo quản trị.
CREATE OR REPLACE FUNCTION public.notification_member_history_v1(
  p_organization_id uuid,p_user_id uuid DEFAULT NULL,p_filter text DEFAULT 'all',p_before jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=(SELECT auth.uid()); result jsonb; cutoff timestamptz; cursor_id uuid;
BEGIN
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.view','xem lịch sử thông báo');
  IF actor IS NULL OR NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=actor)
    OR (p_user_id IS NOT NULL AND NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=p_user_id)) THEN
    RAISE EXCEPTION 'Không có quyền xem.' USING ERRCODE='42501';
  END IF;
  cutoff:=(p_before->>'created_at')::timestamptz; cursor_id:=(p_before->>'id')::uuid;
  IF p_filter IS NULL OR p_filter NOT IN ('all','read','unread','failed','test','sent','pending','no_device')
    OR (p_before IS NOT NULL AND (cutoff IS NULL OR cursor_id IS NULL)) THEN
    RAISE EXCEPTION 'Bộ lọc không hợp lệ.' USING ERRCODE='22023';
  END IF;
  WITH members AS MATERIALIZED (
    SELECT m AS uid FROM app_private.notification_members_v1(p_organization_id) m
      WHERE m<>actor AND (p_user_id IS NULL OR p_user_id=m)
  ), items AS (
    SELECT n.id,n.created_at,n.user_id,
      CASE WHEN n.metadata->>'event'='ADMIN_TEST' THEN 'ADMIN_TEST'
        WHEN n.type='SALARY_BONUS' THEN 'BONUS'
        WHEN n.metadata ? 'delivery_id' THEN n.metadata->>'event'
        ELSE app_private.notify_push_family_v1(n.metadata) END AS event,
      n.status::text AS inbox,coalesce(d.push_status,n.push_state) AS push
    FROM public.notifications n JOIN members m ON m.uid=n.user_id
    LEFT JOIN app_private.lifecycle_reminder_deliveries d ON d.organization_id=n.organization_id
      AND d.user_id=n.user_id AND d.notification_id=n.id
    WHERE n.organization_id=p_organization_id AND n.channel='IN_APP' AND n.status<>'CANCELLED'
      AND n.created_at>=now()-interval '30 days'
    UNION ALL
    SELECT d.id,d.created_at,d.user_id,app_private.lifecycle_family_event_v1(d.source_family),NULL,d.push_status
    FROM app_private.lifecycle_reminder_deliveries d JOIN members m ON m.uid=d.user_id
    WHERE d.organization_id=p_organization_id AND d.push_status<>'DISABLED'
      AND NOT EXISTS (SELECT FROM public.notifications n WHERE n.id=d.notification_id AND n.user_id=d.user_id
        AND n.organization_id=d.organization_id AND n.channel='IN_APP' AND n.status<>'CANCELLED')
      AND d.created_at>=now()-interval '30 days'
  ), page AS (
    SELECT id,created_at,user_id,
      CASE WHEN event IN ('E2b','E2c') THEN 'E2' WHEN event IN ('E6a','E6b','E6c') THEN 'E6'
        WHEN event='ADMIN_TEST' OR event=ANY(app_private.notification_keys_v1()) THEN event ELSE 'OTHER' END AS event,
      inbox,push
    FROM items WHERE (cutoff IS NULL OR (created_at,id)<(cutoff,cursor_id)) AND
      CASE p_filter WHEN 'read' THEN inbox='READ' WHEN 'unread' THEN inbox='PENDING'
        WHEN 'failed' THEN push='FAILED' OR inbox='FAILED' WHEN 'no_device' THEN push='NO_DEVICE'
        WHEN 'test' THEN event='ADMIN_TEST' WHEN 'sent' THEN push='SENT'
        WHEN 'pending' THEN push IN ('SENDING','QUEUED','PENDING') ELSE true END
    ORDER BY created_at DESC,id DESC LIMIT 51
  )
  SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY created_at DESC,id DESC),'[]'::jsonb) INTO result FROM page p;
  RETURN jsonb_build_object('organization_id',p_organization_id,'actor_id',actor,
    'has_more',jsonb_array_length(result)>50,'items',result-50);
END $$;
REVOKE ALL ON FUNCTION public.set_notification_batch_v1(uuid,jsonb),
  public.send_member_test_notification_v1(uuid,uuid),public.notification_member_history_v1(uuid,uuid,text,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_notification_batch_v1(uuid,jsonb),
  public.send_member_test_notification_v1(uuid,uuid),public.notification_member_history_v1(uuid,uuid,text,jsonb)
  TO authenticated;

-- Giữ cả hai luồng lấy hàng, giờ yên, kiểm tra lại người nhận và chống trùng hiện tại.
-- Chỉ thay đúng một neo trên mỗi thân đã đối chiếu ở TEST và production. Thân khác thì dừng.
DO $patch$
DECLARE r record; src text; orig text; digest text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.get_notification_delivery_health_v1(uuid)','d047fe0e1de99600428b77bd106b1b2b',
      $x$WITH q AS (SELECT n.user_id, n.push_state, n.created_at
                           FROM public.notifications n
                          WHERE n.organization_id = p_organization_id AND n.push_state IN ('QUEUED', 'SENDING')),
                   yen AS (SELECT d.user_id, app_private.notify_in_quiet_hours_v1(d.user_id, p_organization_id, v_now) AS quiet
                             FROM (SELECT DISTINCT q.user_id FROM q WHERE q.push_state = 'QUEUED') d)
              SELECT jsonb_build_object(
                       'queued',  count(*) FILTER (WHERE q.push_state = 'QUEUED'),
                       'sending', count(*) FILTER (WHERE q.push_state = 'SENDING'),
                       'oldest_queued_at', min(q.created_at) FILTER (WHERE q.push_state = 'QUEUED'),
                       'oldest_eligible_queued_at',
                         min(q.created_at) FILTER (WHERE q.push_state = 'QUEUED' AND NOT coalesce(yen.quiet, false)),
                       'deferred_quiet', count(*) FILTER (WHERE q.push_state = 'QUEUED' AND coalesce(yen.quiet, false)))
                FROM q LEFT JOIN yen ON yen.user_id = q.user_id)$x$,
      $x$WITH q AS (SELECT n.user_id, n.push_state, n.created_at,
                             app_private.notification_window_open_v1(n.user_id,n.organization_id,
                               CASE WHEN n.type='SALARY_BONUS' THEN 'BONUS' ELSE app_private.notify_push_family_v1(n.metadata) END,v_now) AS in_window
                           FROM public.notifications n
                          WHERE n.organization_id = p_organization_id AND n.push_state IN ('QUEUED', 'SENDING')),
                   yen AS (SELECT d.user_id, app_private.notify_in_quiet_hours_v1(d.user_id, p_organization_id, v_now) AS quiet
                             FROM (SELECT DISTINCT q.user_id FROM q WHERE q.push_state = 'QUEUED') d)
              SELECT jsonb_build_object(
                       'queued',  count(*) FILTER (WHERE q.push_state = 'QUEUED'),
                       'sending', count(*) FILTER (WHERE q.push_state = 'SENDING'),
                       'oldest_queued_at', min(q.created_at) FILTER (WHERE q.push_state = 'QUEUED'),
                       'oldest_eligible_queued_at',
                         min(q.created_at) FILTER (WHERE q.push_state = 'QUEUED' AND q.in_window AND NOT coalesce(yen.quiet, false)),
                       'deferred_quiet', count(*) FILTER (WHERE q.push_state = 'QUEUED' AND (NOT q.in_window OR coalesce(yen.quiet, false))))
                FROM q LEFT JOIN yen ON yen.user_id = q.user_id)$x$),
    ('app_private.notify_claim_push_batch_v2(integer)','1fe9f105525541f7a076bfa33b2a4c72',
      $x$  -- e) Không có thiết bị nào đang hoạt động. NO_DEVICE ≠ FAILED: không phải lỗi, không tính lượt.
  UPDATE public.notifications n
     SET push_state = 'NO_DEVICE', push_leased_at = v_now
   WHERE n.push_state = 'QUEUED'
     AND NOT EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = n.user_id AND ps.is_active);

  -- f) Claim + lease.
  RETURN QUERY
  WITH cand AS (
    SELECT n.id, n.user_id AS c_user, n.organization_id AS c_org, n.subject, n.content,
           n.metadata ->> 'url' AS c_url, n.created_at, n.push_attempts
      FROM public.notifications n
     WHERE n.push_state = 'QUEUED'
       AND n.push_attempts < 3
       AND n.status = 'PENDING'
       -- debounce 10' cho E1 gộp: phiếu được duyệt trong vòng 10' KHÔNG bao giờ push.
       AND (coalesce(n.metadata ->> 'kind', '') <> 'ie_pending' OR n.created_at < v_now - interval '10 minutes')
       AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = n.user_id AND ps.is_active)
       -- giờ yên công ty (theo org_timezone_v1) HOẶC cá nhân ⇒ hoãn tới lượt sau.
       AND NOT app_private.notify_in_quiet_hours_v1(n.user_id, n.organization_id, v_now)$x$,
      $x$  UPDATE public.notifications n
     SET push_state='SKIPPED',push_leased_at=NULL,error_message='push: người nhận hết hiệu lực hoặc thông báo thử đã cũ'
   WHERE n.push_state='QUEUED' AND n.organization_id IS NOT NULL AND (
     NOT EXISTS (SELECT FROM app_private.notification_members_v1(n.organization_id) m WHERE m=n.user_id)
     OR (n.metadata->>'event'='ADMIN_TEST' AND n.created_at<v_now-interval '24 hours'));

  -- e) Không có thiết bị nào đang hoạt động. NO_DEVICE ≠ FAILED: không phải lỗi, không tính lượt.
  UPDATE public.notifications n
     SET push_state = 'NO_DEVICE', push_leased_at = v_now
   WHERE n.push_state = 'QUEUED'
     AND NOT EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = n.user_id AND ps.is_active);

  -- f) Claim + lease.
  RETURN QUERY
  WITH cand AS (
    SELECT n.id, n.user_id AS c_user, n.organization_id AS c_org, n.subject, n.content,
           n.metadata ->> 'url' AS c_url, n.created_at, n.push_attempts
      FROM public.notifications n
     WHERE n.push_state = 'QUEUED'
       AND n.push_attempts < 3
       AND n.status = 'PENDING'
       -- debounce 10' cho E1 gộp: phiếu được duyệt trong vòng 10' KHÔNG bao giờ push.
       AND (coalesce(n.metadata ->> 'kind', '') <> 'ie_pending' OR n.created_at < v_now - interval '10 minutes')
       AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = n.user_id AND ps.is_active)
       -- giờ yên công ty (theo org_timezone_v1) HOẶC cá nhân ⇒ hoãn tới lượt sau.
       AND NOT app_private.notify_in_quiet_hours_v1(n.user_id, n.organization_id, v_now)
       AND (n.organization_id IS NULL OR EXISTS (
         SELECT FROM app_private.notification_members_v1(n.organization_id) m WHERE m=n.user_id))
       AND app_private.notification_window_open_v1(n.user_id,n.organization_id,
         CASE WHEN n.type='SALARY_BONUS' THEN 'BONUS' ELSE app_private.notify_push_family_v1(n.metadata) END,v_now)$x$),
    ('public.lifecycle_reminder_claim_v1(integer)','55f995dbbcb3adcc9d0bbea92289bf49',
      $x$AND NOT app_private.notify_in_quiet_hours_v1(x.user_id,x.organization_id,v_now)$x$,
      $x$AND NOT app_private.notify_in_quiet_hours_v1(x.user_id,x.organization_id,v_now)
      AND app_private.notification_window_open_v1(x.user_id,x.organization_id,app_private.lifecycle_family_event_v1(x.source_family),v_now)$x$),
    ('app_private.notification_delivery_filter_v1()','faa8347d414f8e78fab8f8ca03f8a8a0',
      $x$NOT app_private.notify_push_allowed_now_v1(NEW.user_id,NEW.organization_id)$x$,
      $x$NOT (app_private.notify_push_allowed_now_v1(NEW.user_id,NEW.organization_id)
        AND app_private.notification_window_open_v1(NEW.user_id,NEW.organization_id,family,clock_timestamp()))$x$),
    ('app_private.hermes_task_follow_notify_v1(uuid,uuid,text,jsonb,text,uuid)','09a1ff2dc82bf2641bdb2358c7a7d71b',
      $x$NOT app_private.notify_push_allowed_now_v1(p_user,p_org)$x$,
      $x$NOT (app_private.notify_push_allowed_now_v1(p_user,p_org)
        AND app_private.notification_window_open_v1(p_user,p_org,'E4',clock_timestamp()))$x$),
    ('app_private.hermes_schedule_notify_v1(uuid,text)','0b556e557f3c3c52ddedc3c518787e86',
      $x$NOT app_private.notify_push_allowed_now_v1(i.user_id,i.organization_id)$x$,
      $x$NOT (app_private.notify_push_allowed_now_v1(i.user_id,i.organization_id)
        AND app_private.notification_window_open_v1(i.user_id,i.organization_id,'HERMES_SCHEDULE',clock_timestamp()))$x$),
    ('app_private.hermes_schedule_notify_v2(uuid[],text)','b638c90fbd9447d2d0744fe97eb04dcb',
      $x$NOT app_private.notify_push_allowed_now_v1(v_user,v_org)$x$,
      $x$NOT (app_private.notify_push_allowed_now_v1(v_user,v_org)
        AND app_private.notification_window_open_v1(v_user,v_org,'HERMES_SCHEDULE',clock_timestamp()))$x$),
    ('app_private.zalo_canh_gac_bao_v1(uuid,text,text,text,text,text)','5f4764b27538bef20143168ffa750fc5',
      $x$NOT app_private.notify_push_allowed_now_v1(v_uid, p_org)$x$,
      $x$NOT (app_private.notify_push_allowed_now_v1(v_uid, p_org)
        AND app_private.notification_window_open_v1(v_uid,p_org,'ZALO',clock_timestamp()))$x$)
  ) patches(sig,hash,old_src,new_src) LOOP
    SELECT replace(p.prosrc,chr(13),''),replace(pg_get_functiondef(p.oid),chr(13),'') INTO STRICT orig,src
      FROM pg_proc p WHERE p.oid=r.sig::regprocedure;
    digest:=md5(regexp_replace(replace(orig,r.new_src,r.old_src),
      'https://[a-z0-9]{20}\.supabase\.co','https://<ref>.supabase.co','g'));
    IF digest<>r.hash THEN RAISE EXCEPTION 'Thân hàm % đã thay đổi (%)',r.sig,digest; END IF;
    IF strpos(orig,r.new_src)>0 THEN CONTINUE; END IF;
    IF length(src)-length(replace(src,r.old_src,''))<>length(r.old_src) THEN
      RAISE EXCEPTION 'Neo không duy nhất ở %',r.sig;
    END IF;
    EXECUTE replace(src,r.old_src,r.new_src);
  END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';
