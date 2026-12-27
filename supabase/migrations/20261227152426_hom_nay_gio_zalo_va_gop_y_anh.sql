-- Phản hồi của người kiểm tra tách riêng khỏi quyết định giao làm lại của chủ.
ALTER TABLE app_private.work_ai_queue
 ADD COLUMN IF NOT EXISTS manager_feedback text CHECK(manager_feedback IN ('agree','wrong')),
 ADD COLUMN IF NOT EXISTS manager_note text CHECK(length(manager_note) BETWEEN 1 AND 500);

CREATE OR REPLACE FUNCTION public.work_ai_board_v1(p_org uuid, p_day date, p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE u uuid:=auth.uid(); own boolean; lo date:=p_day-p_days+1; cfg app_private.work_ai_settings%ROWTYPE;
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 31 OR p_day IS NULL OR p_day>public.org_today_v1(p_org) THEN
   RAISE EXCEPTION 'Khoảng ngày không hợp lệ.' USING ERRCODE='22023';
 END IF;
 own:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
 RETURN jsonb_build_object('owner',own,'revision',coalesce(cfg.revision,0),
  'settings',jsonb_build_object('zalo',coalesce(cfg.zalo,false),'photos',coalesce(cfg.photos,false),'timeline',coalesce(cfg.timeline,false)),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'name',z.name,'status',z.status,'manager',a.manager,'mine',coalesce(a.manager=u,false))
    ORDER BY z.name,z.id) FROM public.zalo_accounts z LEFT JOIN app_private.work_ai_accounts a ON a.org=z.organization_id AND a.account=z.id
     WHERE z.organization_id=p_org AND (own OR a.manager=u)),'[]'::jsonb),
  'people',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',coalesce(p.full_name,'Thành viên')) ORDER BY p.full_name,m.user_id)
     FROM public.organization_memberships m LEFT JOIN public.profiles p ON p.id=m.user_id
     WHERE own AND m.organization_id=p_org AND m.status='ACTIVE'),'[]'::jsonb),
  'buildings',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name)
     FROM public.buildings b WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT app_private.building_excluded_v1(b.id)
       AND b.id IN (SELECT public.accessible_building_ids())),'[]'::jsonb),
  'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'kind',x.kind,'name',p.full_name,'actor',x.actor,'day',x.work_day,
    'building',h.name,'area',x.area,'state',x.state,'answer',x.result,'metrics',x.metrics,'feedback',x.feedback,'redo',x.redo_job,
    'manager_feedback',x.manager_feedback,'manager_note',x.manager_note,
    'image',CASE WHEN x.kind='photo' AND x.state='done' THEN ph.storage_path END) ORDER BY x.work_day DESC,x.queued_at DESC,x.id)
    FROM app_private.work_ai_queue x LEFT JOIN public.profiles p ON p.id=x.actor
    LEFT JOIN public.buildings h ON h.id=x.building AND h.organization_id=x.org
    LEFT JOIN public.inspection_photos ph ON ph.id=x.ref AND ph.organization_id=x.org AND x.kind='photo'
    WHERE x.org=p_org AND x.work_day BETWEEN lo AND p_day AND (own OR x.actor=u) AND x.state<>'cancelled' AND x.kind<>'reason'
     AND (x.kind<>'photo' OR (own OR app_private.duty_can_view_v1(u,x.building)))
     AND (x.kind<>'zalo' OR EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.binding=x.binding AND a.manager=x.actor))
    ),'[]'::jsonb),
  'suggestions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'account',z.name,'source_day',public.vn_local_date(coalesce(msg.sent_at,msg.created_at)),
      -- Tin trực tiếp lưu giờ Zalo theo mili giây, created_at là lúc worker nhận được.
      'reported_at',CASE WHEN s.state='resolved' AND msg.direction='in' THEN coalesce(msg.sent_at,
        CASE WHEN msg.zalo_raw->>'ts' ~ '^[1-9][0-9]{12}$' THEN to_timestamp((msg.zalo_raw->>'ts')::double precision/1000) END,
        msg.created_at) END,
      'resolved_at',CASE WHEN s.state='resolved' THEN s.decided_at END,
      'building_id',q.building,'room',q.area,'source_kind',msg.msg_type,
      'contact_alias',CASE WHEN s.state='new' AND q.building IS NOT NULL THEN contact.work_alias END,
      'title',s.title,'reason',s.reason,'state',s.state,'job',s.job) ORDER BY s.created_at DESC)
     FROM app_private.work_ai_suggestions s JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
     JOIN public.zalo_accounts z ON z.id=s.account AND z.organization_id=s.org
     JOIN public.zalo_messages msg ON msg.id=s.source AND msg.account_id=s.account AND msg.organization_id=s.org
     JOIN app_private.work_ai_queue q ON q.id=s.queued AND q.org=s.org
     LEFT JOIN public.zalo_conversations contact ON contact.id=msg.conversation_id AND contact.account_id=s.account
       AND contact.organization_id=s.org AND contact.thread_type='user'
     WHERE s.org=p_org AND s.actor=u AND (s.state='new' OR q.work_day BETWEEN lo AND p_day)
       AND (s.state<>'new' OR q.building IS NULL OR app_private.work_ai_room_current_v1(q,s.source))
       AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','recalled','deleted','revoked')),'[]'::jsonb),
  'stats',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM (
    SELECT s.state,coalesce(s.dismiss_reason,'') reason,count(*) n FROM app_private.work_ai_suggestions s
      JOIN app_private.work_ai_queue q ON q.org=s.org AND q.id=s.queued
      WHERE own AND s.org=p_org AND q.work_day BETWEEN lo AND p_day GROUP BY 1,2) v),'[]'::jsonb)
 );
END $function$;
REVOKE ALL ON FUNCTION public.work_ai_board_v1(uuid,date,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_board_v1(uuid,date,integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.work_ai_action_v1(p_org uuid,p_action text,p_options jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 u uuid:=auth.uid(); owner_ok boolean; today date:=public.org_today_v1(p_org); d date:=coalesce((p_options->>'day')::date,today);
 account_id_arg uuid:=(p_options->>'account')::uuid; manager_arg uuid:=(p_options->>'manager')::uuid;
 id_arg uuid:=(p_options->>'id')::uuid; cnt int; cfg app_private.work_ai_settings%ROWTYPE;
 s app_private.work_ai_suggestions%ROWTYPE; q app_private.work_ai_queue%ROWTYPE; j uuid;
 why text:=nullif(btrim(p_options->>'reason'),''); bld uuid:=(p_options->>'building')::uuid; due date;
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 owner_ok:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 IF p_action='photo_feedback' THEN
   SELECT * INTO q FROM app_private.work_ai_queue
    WHERE id=id_arg AND org=p_org AND actor=u AND kind='photo' AND state='done' AND NOT owner_ok
      AND app_private.duty_can_view_v1(u,building) FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Bạn không thể phản hồi ảnh này.' USING ERRCODE='42501'; END IF;
   IF p_options->>'vote' IN ('agree','wrong') AND NOT (p_options ? 'note') THEN
     UPDATE app_private.work_ai_queue SET manager_feedback=p_options->>'vote' WHERE id=q.id;
   ELSIF jsonb_typeof(p_options->'note')='string' AND length(p_options->>'note')<=500 AND NOT (p_options ? 'vote') THEN
     UPDATE app_private.work_ai_queue SET manager_note=nullif(btrim(p_options->>'note',E' \t\n\r'),'') WHERE id=q.id;
   ELSE RAISE EXCEPTION 'Phản hồi ảnh không hợp lệ.' USING ERRCODE='22023';
   END IF;
   RETURN jsonb_build_object('ok',true);
 END IF;
 IF NOT owner_ok AND p_action NOT IN ('zalo','create','confirmed','resolved','ignored','day','retry_zalo') THEN
   RAISE EXCEPTION 'Chỉ chủ công ty.' USING ERRCODE='42501';
 END IF;
 IF p_action IN ('settings','assign') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('work_ai_settings:'||p_org,0));
   SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org FOR UPDATE;
   IF coalesce(cfg.revision,0) IS DISTINCT FROM (p_options->>'revision')::bigint THEN
     RAISE EXCEPTION 'Cài đặt đã thay đổi. Mở lại màn hình.' USING ERRCODE='PT409';
   END IF;
   IF p_action='settings' THEN
     IF NOT (p_options ?& ARRAY['timeline','photos','zalo']) THEN RAISE EXCEPTION 'Thiếu lựa chọn' USING ERRCODE='22023'; END IF;
     INSERT INTO app_private.work_ai_settings AS w(org,timeline,photos,zalo,changed_by)
       VALUES(p_org,(p_options->>'timeline')::boolean,(p_options->>'photos')::boolean,(p_options->>'zalo')::boolean,u)
       ON CONFLICT (org) DO UPDATE SET timeline=excluded.timeline,photos=excluded.photos,zalo=excluded.zalo,
        changed_at=now(),changed_by=u,revision=w.revision+1 RETURNING * INTO cfg;
   ELSE
     PERFORM 1 FROM public.zalo_accounts z WHERE z.id=account_id_arg AND z.organization_id=p_org FOR SHARE;
     IF NOT FOUND OR (manager_arg IS NOT NULL AND NOT coalesce(app_private.org_active_member_v1(p_org,manager_arg),false)) THEN
       RAISE EXCEPTION 'Không tìm thấy nick hoặc người nhận hợp lệ.' USING ERRCODE='42501';
     END IF;
     IF manager_arg IS NULL THEN
       DELETE FROM app_private.work_ai_accounts WHERE org=p_org AND account=account_id_arg;
     ELSE
       INSERT INTO app_private.work_ai_accounts AS a(org,account,manager,changed_by)
        VALUES(p_org,account_id_arg,manager_arg,u) ON CONFLICT(account) DO UPDATE
        SET manager=excluded.manager,binding=gen_random_uuid(),changed_at=now(),changed_by=u
        WHERE a.org=excluded.org AND a.manager IS DISTINCT FROM excluded.manager;
     END IF;
     UPDATE app_private.work_ai_queue x SET state='cancelled',lease=NULL WHERE x.org=p_org AND x.account=account_id_arg
       AND state IN ('pending','running','failed') AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_accounts a
         WHERE a.org=p_org AND a.account=account_id_arg AND a.binding=x.binding);
     INSERT INTO app_private.work_ai_settings AS w(org,changed_by) VALUES(p_org,u)
      ON CONFLICT(org) DO UPDATE SET changed_at=now(),changed_by=u,revision=w.revision+1 RETURNING * INTO cfg;
   END IF;
   RETURN jsonb_build_object('ok',true,'revision',cfg.revision);
 ELSIF p_action IN ('zalo','day','photo') THEN
   IF d>today OR d<today-90 OR (p_action='day' AND d=today) THEN
     RAISE EXCEPTION 'Chọn ngày hợp lệ. Đánh giá cả ngày sau khi hết ngày.' USING ERRCODE='22023';
   END IF;
   SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
   IF NOT FOUND OR NOT (CASE p_action WHEN 'zalo' THEN cfg.zalo WHEN 'day' THEN cfg.timeline ELSE cfg.photos END) THEN
      RAISE EXCEPTION 'Chủ chưa bật tính năng này.' USING ERRCODE='42501';
   END IF;
   IF p_action='zalo' AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.manager=u)
     THEN RAISE EXCEPTION 'Chưa có nick công việc được giao.' USING ERRCODE='42501'; END IF;
   cnt:=app_private.work_ai_enqueue_v1(p_org,d,p_action,CASE WHEN p_action='zalo' OR NOT owner_ok THEN u ELSE NULL END);
   RETURN jsonb_build_object('ok',true,'added',cnt);
 ELSIF p_action IN ('create','confirmed','resolved','ignored') THEN
   SELECT x.* INTO s FROM app_private.work_ai_suggestions x JOIN app_private.work_ai_accounts a
     ON a.account=x.account AND a.manager=x.actor AND a.binding=x.binding AND a.org=x.org
     JOIN public.zalo_messages msg ON msg.id=x.source AND msg.organization_id=x.org AND msg.account_id=x.account
     WHERE x.org=p_org AND x.actor=u AND x.id=id_arg AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','deleted','revoked','recalled')
      FOR UPDATE OF x,a;
   IF NOT FOUND THEN RAISE EXCEPTION 'Gợi ý không còn thuộc bạn.' USING ERRCODE='42501'; END IF;
   IF s.state<>'new' THEN
     IF s.state='confirmed' AND p_action='confirmed' THEN
       RETURN jsonb_build_object('ok',true,'confirmed',true);
     END IF;
     IF s.state='created' AND p_action='create' THEN RETURN jsonb_build_object('ok',true,'job',s.job); END IF;
     RAISE EXCEPTION 'Gợi ý đã xử lý.' USING ERRCODE='PT409';
   END IF;
   SELECT * INTO STRICT q FROM app_private.work_ai_queue WHERE id=s.queued AND org=p_org AND actor=u AND kind='zalo';
   IF q.building IS NOT NULL AND (NOT app_private.work_ai_room_current_v1(q,s.source)
       OR (p_action='create' AND bld IS NOT NULL AND bld<>q.building)) THEN
     RAISE EXCEPTION 'Phòng hoặc tòa đã thay đổi. Tải lại gợi ý.' USING ERRCODE='PT409';
   END IF;
   -- Nhân viên đã tự tạo ở màn khác. Chỉ đổi gợi ý thuộc nick hiện tại, không sửa việc hay chấm công.
   IF p_action='confirmed' THEN
     UPDATE app_private.work_ai_suggestions SET state='confirmed',decided_at=now() WHERE id=s.id;
     RETURN jsonb_build_object('ok',true,'confirmed',true);
   END IF;
   IF p_action='ignored' AND coalesce(length(why),0) NOT BETWEEN 1 AND 300 THEN
     RAISE EXCEPTION 'Chọn lý do bỏ qua.' USING ERRCODE='22023';
   END IF;
   IF p_action='create' THEN
     IF q.building IS NOT NULL THEN bld:=q.building; END IF;
     IF bld IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.buildings h WHERE h.id=bld AND h.organization_id=p_org
          AND h.deleted_at IS NULL AND NOT app_private.building_excluded_v1(h.id) AND app_private.duty_can_view_v1(u,h.id))
       THEN RAISE EXCEPTION 'Toà không hợp lệ.' USING ERRCODE='42501'; END IF;
     IF NOT coalesce(public.is_super_admin() OR CASE WHEN bld IS NULL THEN public.can_access_org_entity('tasks','create')
         ELSE bld=ANY(app_private.buildings_for_v3('tasks.create')) END,false) THEN
       RAISE EXCEPTION 'Bạn chưa có quyền tạo việc.' USING ERRCODE='42501';
     END IF;
     PERFORM pg_advisory_xact_lock(hashtextextended('ai_suggest:'||p_org||':'||u,0));
     SELECT id INTO j FROM public.jobs WHERE organization_id=p_org AND assignee_id=u AND status='IN_PROGRESS'
       AND lower(btrim(title))=lower(s.title) AND building_id IS NOT DISTINCT FROM bld ORDER BY created_at DESC LIMIT 1;
     IF NOT FOUND THEN
       due:=app_private.org_next_workday_v1(p_org,today);
       INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,building_id,deadline)
        VALUES(u,p_org,s.title,u,bld,(due+time '23:59:59') AT TIME ZONE 'Asia/Ho_Chi_Minh') RETURNING id INTO j;
     END IF;
   END IF;
   UPDATE app_private.work_ai_suggestions SET state=CASE WHEN p_action='create' THEN 'created' ELSE p_action END,
     dismiss_reason=CASE WHEN p_action='ignored' THEN why END,job=j,decided_at=now() WHERE id=s.id;
   RETURN jsonb_build_object('ok',true,'job',j);
 ELSIF p_action='retry_zalo' THEN
   SELECT * INTO q FROM app_private.work_ai_queue WHERE id=id_arg AND org=p_org AND actor=u AND kind='zalo' FOR UPDATE;
   IF NOT FOUND OR NOT app_private.work_ai_eligible_v1(q) THEN
     RAISE EXCEPTION 'Lượt đọc không thuộc bạn.' USING ERRCODE='42501';
   END IF;
   IF q.state='failed' OR (q.state='done' AND (q.result->>'unreadable')::int>0) THEN
     UPDATE app_private.work_ai_queue SET state='pending',attempts=0,available_at=now(),result=NULL WHERE id=q.id;
     RETURN jsonb_build_object('ok',true,'added',1);
   END IF;
   RAISE EXCEPTION 'Lượt đọc đã thay đổi.' USING ERRCODE='PT409';
 ELSIF p_action IN ('agree','wrong','redo','retry') THEN
   SELECT * INTO q FROM app_private.work_ai_queue WHERE id=id_arg AND org=p_org FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy lượt đánh giá' USING ERRCODE='42501'; END IF;
   IF p_action='retry' AND q.state='failed' AND app_private.work_ai_eligible_v1(q) THEN
     UPDATE app_private.work_ai_queue SET state='pending',attempts=0,available_at=now() WHERE id=q.id;
   ELSIF q.state='done' AND q.kind='photo' AND p_action IN ('agree','wrong') THEN
     UPDATE app_private.work_ai_queue SET feedback=p_action,feedback_by=u WHERE id=q.id;
   ELSIF q.state='done' AND q.kind='photo' AND p_action='redo' AND q.result->>'verdict'='redo' AND q.feedback IS DISTINCT FROM 'wrong' THEN
     IF q.redo_job IS NOT NULL THEN RETURN jsonb_build_object('ok',true,'job',q.redo_job); END IF;
     IF NOT coalesce(app_private.org_active_member_v1(p_org,q.actor) AND app_private.duty_can_view_v1(q.actor,q.building)
       AND NOT app_private.building_excluded_v1(q.building) AND (public.is_super_admin() OR q.building=ANY(app_private.buildings_for_v3('tasks.create'))),false)
       THEN RAISE EXCEPTION 'Kiểm lại quyền giao việc ở toà này.' USING ERRCODE='42501'; END IF;
     due:=app_private.org_next_workday_v1(p_org,today);
     INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,building_id,deadline,description)
       VALUES(u,p_org,'Kiểm tra lại khu vực '||left(q.area,65),q.actor,q.building,
         (due+time '23:59:59') AT TIME ZONE 'Asia/Ho_Chi_Minh',q.result->>'note') RETURNING id INTO j;
     INSERT INTO public.job_sources(organization_id,source_type,source_key,source_ref_id,job_id,state)
       VALUES(p_org,'AI_REDO','review:'||q.id,q.id,j,'OPEN');
     UPDATE app_private.work_ai_queue SET redo_job=j WHERE id=q.id;
   ELSE RAISE EXCEPTION 'Lượt đánh giá đã đổi.' USING ERRCODE='PT409';
   END IF;
   RETURN jsonb_build_object('ok',true,'job',j);
 END IF;
 RAISE EXCEPTION 'Thao tác không hợp lệ.' USING ERRCODE='22023';
END $fn$;

REVOKE ALL ON FUNCTION public.work_ai_action_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_action_v1(uuid,text,jsonb) TO authenticated;

-- Hôm nay chỉ lấy số ảnh còn thiếu phản hồi trong cùng khoảng 7 ngày với màn Kiểm tra nhà.
CREATE OR REPLACE FUNCTION app_private.work_ai_pending_photos_v1(p_org uuid,p_actor uuid,p_day date)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $fn$
 SELECT count(*)::int FROM app_private.work_ai_queue q
 WHERE q.org=p_org AND q.actor=p_actor AND q.kind='photo' AND q.state='done'
   AND q.work_day BETWEEN p_day-6 AND p_day AND q.manager_feedback IS NULL AND q.manager_note IS NULL
   AND app_private.duty_can_view_v1(p_actor,q.building)
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_pending_photos_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.work_ai_pending_photos_v1(p_org uuid)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE u uuid:=auth.uid();
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 IF app_private.ie_actor_is_company_owner_v1(p_org,u) THEN RETURN 0; END IF;
 RETURN app_private.work_ai_pending_photos_v1(p_org,u,public.org_today_v1(p_org));
END $fn$;
REVOKE ALL ON FUNCTION public.work_ai_pending_photos_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_pending_photos_v1(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
