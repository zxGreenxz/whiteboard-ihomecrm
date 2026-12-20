-- Một lượt lịch = một nghĩa vụ theo (lịch, ngày hẹn). Không nhân bản jobs,
-- không thay đổi dữ liệu công, bằng chứng, ngày hoàn thành gốc hay công thức lương.
-- Chỉ các hàm nội bộ đã kiểm quyền người xem mới sử dụng được nguồn này.
CREATE OR REPLACE FUNCTION app_private.work_items_v1(o uuid, u uuid, through_day date)
RETURNS TABLE(id uuid, plan uuid, title text, building_id uuid, job_type_id uuid, source_kind text,
  created_at timestamptz, deadline timestamptz, completion_time timestamptz, excluded boolean, returned boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $items$
  SELECT j.id,NULL::uuid,j.title::text,j.building_id,j.job_type_id,j.source_kind::text,j.created_at,j.deadline,
    CASE WHEN j.status='COMPLETED' THEN
      CASE WHEN z.state IN ('redo','blocked') THEN NULL
           WHEN z.state='reported' THEN z.happened ELSE j.completion_time END
    END,
    j.held_reason IS NOT NULL OR j.system_close_reason IS NOT NULL,
    coalesce(z.state IN ('redo','blocked'),false)
  FROM public.jobs j
  LEFT JOIN LATERAL (
    SELECT a.state,a.happened FROM app_private.day_actions a
    WHERE a.organization_id=o AND a.job_id=j.id AND a.sender=j.user_id AND a.recipient=u
      AND a.job_completed=j.completion_time AND a.state<>'review'
    ORDER BY a.seq DESC LIMIT 1
  ) z ON j.status='COMPLETED'
  WHERE j.organization_id=o AND j.assignee_id=u AND j.status IN ('COMPLETED','IN_PROGRESS')
  UNION ALL
  SELECT md5('day-plan/'||p.id::text||'/'||occ.n::text)::uuid,p.id,p.title,NULL::uuid,NULL::uuid,
    CASE WHEN p.author<>u THEN 'OWNER' ELSE 'SELF' END,p.created_at,
    ((p.starts+occ.n)::timestamp + make_interval(mins=>p.first_min)) AT TIME ZONE 'Asia/Ho_Chi_Minh',
    CASE WHEN z.state IN ('done','reported','approved') THEN z.happened END,false,
    coalesce(z.state='redo',false)
  FROM app_private.day_plans p
  CROSS JOIN LATERAL generate_series(0,least(through_day-p.starts,
    CASE WHEN p.freq='once' THEN 0 END,p.stopped_from-p.starts-1,p.paused_from-p.starts-1)) occ(n)
  LEFT JOIN LATERAL (
    SELECT a.state,a.happened FROM app_private.day_actions a
    WHERE a.organization_id=o AND a.plan=p.id AND a.work_day=p.starts+occ.n AND a.state<>'review'
    ORDER BY a.seq DESC LIMIT 1
  ) z ON true
  WHERE p.organization_id=o AND p.assignee=u AND p.starts<=through_day
    AND app_private.day_due_v1(p,p.starts+occ.n) AND z.state IS DISTINCT FROM 'cancelled'
$items$;
REVOKE ALL ON FUNCTION app_private.work_items_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Hạn trước khi dời, việc bị giữ và phiếu máy tự đóng giữ nguyên cách loại trừ.
CREATE OR REPLACE FUNCTION app_private.work_outcomes_v1(o uuid, u uuid, d date)
 RETURNS TABLE(job uuid, result text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 WITH span AS (SELECT d::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' lo,(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' hi)
 SELECT j.id,CASE
   WHEN j.excluded THEN 'EXCLUDED'
   WHEN j.completion_time>=lo AND j.completion_time<hi THEN 'DONE'
   WHEN ch.owner_decision='REJECTED' OR ch.status='REJECTED' THEN 'ABANDONED'
   WHEN ch.status IN ('PENDING_OWNER','APPLIED') AND ch.new_deadline>=hi THEN 'POSTPONED'
   WHEN coalesce(future.old_deadline,j.deadline)<hi AND (j.completion_time IS NULL OR j.completion_time>=hi) THEN 'ABANDONED'
   ELSE 'EXCLUDED' END
 FROM app_private.work_items_v1(o,u,d) j CROSS JOIN span
 LEFT JOIN LATERAL(SELECT c.* FROM public.job_deadline_changes c
   WHERE c.organization_id=o AND c.job_id=j.id AND c.kind='POSTPONE' AND c.old_deadline>=lo AND c.old_deadline<hi AND c.created_at<hi
   ORDER BY c.created_at DESC,c.seq DESC LIMIT 1) ch ON true
 LEFT JOIN LATERAL(SELECT c.old_deadline FROM public.job_deadline_changes c
   WHERE c.organization_id=o AND c.job_id=j.id AND c.created_at>=hi AND c.status='APPLIED'
   ORDER BY c.created_at,c.seq LIMIT 1) future ON true
 WHERE j.created_at<hi AND (j.completion_time IS NULL OR j.completion_time>=lo)
   -- Đã chốt/đã giải quyết khiếu nại thì không ghi công việc đó thêm lần hai.
   AND NOT EXISTS (
     SELECT 1 FROM app_private.work_results z JOIN app_private.work_scores w USING(org,person,day)
     WHERE z.org=o AND z.person=u AND z.job=j.id AND z.day<d AND z.result='DONE'
       AND (w.reply IS NOT NULL OR EXISTS (
           SELECT 1 FROM public.salary_monthly m WHERE m.organization_id=o AND m.user_id=u
           AND m.period_month=date_trunc('month',z.day)::date AND (m.locked_at IS NOT NULL OR m.paid<>0))
           OR EXISTS (SELECT 1 FROM app_private.work_weeks k
           WHERE k.org=o AND k.monday=date_trunc('week',z.day)::date)))
   AND (coalesce(future.old_deadline,j.deadline)<hi OR j.completion_time<hi OR ch.id IS NOT NULL);
$function$;

CREATE OR REPLACE FUNCTION app_private.work_load_v1(o uuid, u uuid, d date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 WITH rule AS (SELECT * FROM app_private.work_rule_v1(o,d) WHERE mode<>'off' AND u=ANY(people)), a AS (
  SELECT count(*) FILTER(WHERE j.completion_time IS NULL AND (j.deadline IS NULL OR j.deadline<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')) open,
    coalesce(sum(coalesce(((SELECT standards FROM rule)->>t.system_key)::int,t.standard_minutes,15)) FILTER(WHERE j.completion_time IS NULL
     AND (j.deadline IS NULL OR j.deadline<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')),0) duration,
    count(DISTINCT j.building_id) FILTER(WHERE j.completion_time IS NULL AND coalesce(t.on_site,true)
     AND (j.deadline IS NULL OR j.deadline<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')) stops,
    count(*) FILTER(WHERE j.plan IS NULL AND j.source_kind='SELF' AND j.completion_time BETWEEN j.created_at AND j.created_at+interval '5 minutes'
      AND (j.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d) quick,
    count(*) FILTER(WHERE (j.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d) done
  FROM app_private.work_items_v1(o,u,d) j LEFT JOIN public.job_types t ON t.id=j.job_type_id AND t.organization_id=o
   WHERE NOT j.excluded
 )
 SELECT to_jsonb(a)||jsonb_build_object('start',coalesce((SELECT starts FROM rule),540),
   'end',coalesce((SELECT ends FROM rule),1020),'minutes',duration+greatest(stops-1,0)*15,
   'delayed',(SELECT count(DISTINCT job_id) FROM public.job_deadline_changes WHERE organization_id=o AND actor_id=u AND status='APPLIED' AND kind='POSTPONE' AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d),
   'gap',coalesce((SELECT sum(minutes) FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND (choice IS NULL OR accepted IS FALSE)),0),
   'previous',(SELECT jsonb_build_object('done',done,'jobs',jobs,'abandoned',abandoned) FROM app_private.work_scores w WHERE w.org=o AND w.person=u AND w.day=d-1))
 FROM a
$function$;

-- Khi trả việc qua ngày, chỉ tính lại điểm còn mở của lần đó. Không tạo điểm
-- cho ngày chưa chấm, không mở tuần đã chốt, không đổi dữ liệu lương đã khóa.
CREATE OR REPLACE FUNCTION app_private.rescore_work_action_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $rescore$
DECLARE target uuid:=NEW.recipient; item uuid:=NEW.job_id; r record;
BEGIN
 IF NEW.plan IS NOT NULL THEN
   SELECT p.assignee, md5('day-plan/'||p.id::text||'/'||(NEW.work_day-p.starts)::text)::uuid
     INTO target,item FROM app_private.day_plans p
     WHERE p.organization_id=NEW.organization_id AND p.id=NEW.plan;
 END IF;
 FOR r IN SELECT w.day FROM app_private.work_scores w
    JOIN app_private.work_results z USING(org,person,day)
    WHERE z.org=NEW.organization_id AND z.person=target AND z.job=item AND w.reply IS NULL
      AND (z.result='DONE' OR w.day=public.vn_local_date(NEW.happened))
      AND NOT EXISTS(SELECT 1 FROM public.salary_monthly m WHERE m.organization_id=z.org
        AND m.user_id=target AND m.period_month=date_trunc('month',w.day)::date
        AND (m.locked_at IS NOT NULL OR m.paid<>0))
    ORDER BY w.day
 LOOP
   PERFORM app_private.work_score_v1(NEW.organization_id,target,r.day);
 END LOOP;
 RETURN NEW;
END $rescore$;
REVOKE ALL ON FUNCTION app_private.rescore_work_action_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS rescore_work_action ON app_private.day_actions;
CREATE TRIGGER rescore_work_action AFTER INSERT ON app_private.day_actions
 FOR EACH ROW WHEN (NEW.state IN ('redo','reported','done','cancelled','blocked'))
 EXECUTE FUNCTION app_private.rescore_work_action_v1();

-- Thay đúng các đoạn đã kiểm. Giữ nguyên chữ ký RPC, quyền, RLS và phần còn lại.
DO $patch$
DECLARE f regprocedure; src text; old text;
BEGIN
  f := 'public.day_work_v1(uuid,jsonb)'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$CASE WHEN d=today THEN 0 ELSE d-a.starts END,$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$CASE WHEN d=today THEN 0 ELSE least(d-a.starts,coalesce((
          SELECT min(z.work_day)-a.starts FROM app_private.day_actions z
          WHERE z.organization_id=p_org AND z.plan=a.id AND z.state IN ('reported','done','approved')
            AND public.vn_local_date(z.happened)=d),d-a.starts)) END,$new$);
    old := $old$AND (a.starts+n=d OR coalesce(e.state,'open') NOT IN ('reported','approved','done','cancelled')$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$AND (a.starts+n=d OR (d=today AND coalesce(e.state,'open') NOT IN ('reported','approved','done','cancelled'))$new$);
    old := $old$'today',today,'who',who,'owner',owner_ok,$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$'today',today,'who',who,'owner',owner_ok,
      'workday',app_private.org_is_workday_v1(p_org,d),
      'plan_required',who=ANY(team) AND NOT app_private.ie_actor_is_company_owner_v1(p_org,who)
        AND app_private.org_is_workday_v1(p_org,d) AND NOT app_private.staff_on_leave_v1(who,d),
      'pending_today',who=me AND NOT owner_ok AND app_private.org_is_workday_v1(p_org,today)
        AND NOT app_private.staff_on_leave_v1(me,today) AND NOT EXISTS (
          SELECT 1 FROM app_private.day_actions z WHERE z.actor=me AND z.organization_id=p_org
            AND z.work_day=today AND z.state='confirmed'),$new$);
    old := $old$IF op='done' AND NOT EXISTS (
      SELECT 1 FROM app_private.day_actions z WHERE z.actor=me AND z.organization_id=p_org AND z.work_day=today AND z.state='confirmed'
    ) THEN RAISE EXCEPTION 'day_confirm_first' USING ERRCODE='PT409'; END IF;$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$-- Kiểm xác nhận sau khi đã kiểm quyền cả phiếu và lịch.$new$);
    old := $old$IF d IS DISTINCT FROM today OR NOT EXISTS ($old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$IF who<>me OR d IS DISTINCT FROM today OR NOT EXISTS ($new$);
    old := $old$VALUES(p_org,me,today,'confirmed',memo);$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$VALUES(p_org,me,today,'confirmed',memo)
    ON CONFLICT (organization_id,actor,work_day) WHERE state='confirmed' DO NOTHING;$new$);
    old := $old$  IF (op IN ('blocked','review','redo','cancelled') OR (op='done' AND r.contact IS NOT NULL)) AND memo='' THEN$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$  IF op IN ('done','reported') AND NOT owner_ok AND app_private.org_is_workday_v1(p_org,today)
     AND NOT app_private.staff_on_leave_v1(me,today) AND NOT EXISTS (
      SELECT 1 FROM app_private.day_actions z WHERE z.actor=me AND z.organization_id=p_org AND z.work_day=today AND z.state='confirmed'
    ) THEN RAISE EXCEPTION 'day_confirm_first' USING ERRCODE='PT409'; END IF;
  IF (op IN ('blocked','review','redo','cancelled') OR (op='done' AND r.contact IS NOT NULL)) AND memo='' THEN$new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
  f := 'public.staff_period_report_v1(date,date,uuid)'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$    SELECT count(*) AS total,
           count(*) FILTER (WHERE j.status = 'COMPLETED'
                              AND (j.deadline IS NULL OR j.completion_time <= j.deadline)) AS on_time
    INTO v_job
    FROM public.jobs j
    WHERE j.assignee_id = v_member.user_id
      AND (j.building_id IS NULL OR j.building_id = ANY (v_buildings))
      AND j.system_close_reason IS NULL
      AND (
        (j.status = 'COMPLETED'
         AND j.completion_time >= (p_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
         AND j.completion_time < ((v_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
        -- Việc đang làm chỉ tính khi đã thật sự quá hạn, không tính từ sáng của ngày đến hạn.
        OR (j.status = 'IN_PROGRESS'
            AND j.held_reason IS NULL
            AND j.deadline >= (p_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
            AND j.deadline < ((v_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
            AND j.deadline < now())
      );$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$    SELECT count(*) AS total,
           count(*) FILTER (WHERE j.completion_time IS NOT NULL
                              AND (j.deadline IS NULL OR j.completion_time <= j.deadline)) AS on_time
    INTO v_job
    FROM app_private.work_items_v1(v_org,v_member.user_id,v_to) j
    WHERE (j.building_id IS NULL OR j.building_id = ANY(v_buildings)) AND NOT j.excluded
      AND (public.vn_local_date(j.completion_time) BETWEEN p_from AND v_to
        OR (j.completion_time IS NULL AND j.deadline<now()
            AND public.vn_local_date(j.deadline) BETWEEN p_from AND v_to));
$new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
  f := 'public.staff_day_team_v1(date,uuid)'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$SELECT count(*) FROM jsonb_array_elements(v_events) e WHERE e->>'kind' = 'job_done'$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$SELECT count(*) FROM app_private.work_items_v1(v_org,v_member.user_id,v_date) j
        WHERE NOT j.excluded AND (j.building_id IS NULL OR j.building_id=ANY(v_buildings))
          AND public.vn_local_date(j.completion_time)=v_date$new$);
    old := $old$'jobs_done', ($old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$'rest_day', NOT app_private.org_is_workday_v1(v_org,v_date),
      'jobs_done', ($new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
  f := 'public.work_book_v1(uuid,date,uuid)'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$'tasks',coalesce((SELECT$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$'calendar',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id',i.id,'title',i.title,'deadline',i.deadline,'result',z.result,'returned',i.returned) ORDER BY i.deadline)
     FROM app_private.work_items_v1(p_org,u,d) i
     LEFT JOIN app_private.work_results z ON z.org=p_org AND z.person=u AND z.day=d AND z.job=i.id
     WHERE NOT i.excluded AND (i.plan IS NOT NULL OR i.returned)
       AND (i.building_id IS NULL OR own OR app_private.duty_can_view_v1(u,i.building_id))
       AND (z.job IS NOT NULL AND i.plan IS NOT NULL OR d=today AND i.completion_time IS NULL)),'[]'::jsonb),
   'tasks',coalesce((SELECT$new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
  f := 'public.start_inspection(uuid,text,uuid,double precision,double precision,double precision,text)'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$  PERFORM pg_advisory_xact_lock(hashtext('v5_insp'$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$  IF p_type='FULL' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('full-person:'||v_uid::text,0));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('v5_insp'$new$);
    old := $old$  v_restart := NOT v_found OR v_sess.type <> p_type$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$  -- Chỉ chuyển sau khi kiểm quyền và GPS. Giữ phiên, giờ gốc và mọi ảnh đã nộp.
  IF p_type='FULL' THEN
    UPDATE public.inspection_sessions s
    SET reqs=coalesce(s.reqs,'{}'::jsonb)||jsonb_build_object('full_paused',true,'paused_at',clock_timestamp()),
        updated_at=clock_timestamp()
    WHERE s.user_id=v_uid AND s.type='FULL' AND s.status IN ('open','presence')
      AND s.organization_id=(SELECT b.organization_id FROM public.buildings b WHERE b.id=p_building)
      AND (s.session_date=v_today OR s.started_at>=now()-interval '4 hours')
      AND s.id IS DISTINCT FROM v_sess.id AND s.reqs->>'full_paused' IS DISTINCT FROM 'true';
  END IF;
  v_restart := NOT v_found OR v_sess.type <> p_type OR coalesce(v_sess.reqs->>'full_paused'='true',false)$new$);
    old := $old$v_reqs := COALESCE(v_sess.reqs, v_reqs) ||$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$v_reqs := (COALESCE(v_sess.reqs, v_reqs) - 'full_paused' - 'paused_at') ||$new$);
    old := $old$start_checked_at = CASE WHEN v_restart THEN now() ELSE start_checked_at END$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$start_checked_at = CASE WHEN v_restart THEN clock_timestamp() ELSE start_checked_at END$new$);
    old := $old$v_dist, 'ok', now())$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$v_dist, 'ok', clock_timestamp())$new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
  f := 'public.complete_inspection(uuid,text,double precision,double precision,double precision,text)'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$  SELECT * INTO v_sess FROM public.inspection_sessions WHERE id = p_session FOR UPDATE;$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$  PERFORM pg_advisory_xact_lock(hashtextextended('full-person:'||v_uid::text,0));
  SELECT * INTO v_sess FROM public.inspection_sessions WHERE id = p_session FOR UPDATE;$new$);
    old := $old$  v_dist := app_private.require_inspection_location_v1$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$  IF v_sess.type='FULL' AND (v_sess.reqs->>'full_paused'='true' OR EXISTS(
      SELECT 1 FROM public.inspection_sessions s
       WHERE s.organization_id=v_sess.organization_id AND s.user_id=v_uid
         AND s.id<>p_session AND s.status IN ('open','presence') AND s.type='FULL'
         AND s.reqs->>'full_paused' IS DISTINCT FROM 'true'
         AND (s.session_date=public.vn_local_date(now()) OR s.started_at>=now()-interval '4 hours')
    )) THEN
    RAISE EXCEPTION 'Phiên FULL đã tạm dừng. Mở lại tại tòa để tính lại 10 phút. Ảnh đã nộp vẫn còn.'
      USING DETAIL = '{"reason":"reopen"}', HINT = 'full_start_location';
  END IF;
  v_dist := app_private.require_inspection_location_v1$new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
  f := 'app_private.staff_day_now_v1(uuid,date,uuid[])'::regprocedure;
  src := replace(pg_get_functiondef(f),chr(13),'');
  IF position('ihome-work-2012' IN src)=0 THEN
    old := $old$'started_at', s.started_at,$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$'started_at', greatest(s.started_at,s.start_checked_at),$new$);
    old := $old$    AND s.session_date = p_date$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$    AND s.session_date = p_date
    AND s.reqs->>'full_paused' IS DISTINCT FROM 'true'$new$);
    old := $old$  ORDER BY s.started_at DESC$old$;
    IF length(src)-length(replace(src,old,''))<>length(old) THEN RAISE EXCEPTION 'Khác định nghĩa %', f; END IF;
    src := replace(src,old,$new$  ORDER BY greatest(s.started_at,s.start_checked_at) DESC$new$);
    EXECUTE replace(src,'AS $function$',E'AS $function$\n-- ihome-work-2012');
  END IF;
END $patch$;
