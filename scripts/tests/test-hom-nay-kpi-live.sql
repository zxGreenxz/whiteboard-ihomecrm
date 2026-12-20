-- Chỉ chạy sau migration trên TEST trong ROLLBACK bằng test-env:thu-sql.
-- Không ghi fixture trên production. Dùng phiếu TEST có sẵn để kiểm nguyên trạng trước/sau.
SET LOCAL statement_timeout='60s';
CREATE FUNCTION pg_temp.use_role_test(a uuid) returns void language plpgsql AS $x$
BEGIN
  perform set_config('request.jwt.claim.sub',a::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated')::text,true);
END$x$;
GRANT EXECUTE ON FUNCTION pg_temp.use_role_test(uuid) TO authenticated;
DO $qa$
DECLARE
 o uuid:='aaaa0000-0000-4000-8000-000000000001'; b uuid; u uuid; d date:=public.vn_local_date(now()); j public.jobs%rowtype; args jsonb; r jsonb; q jsonb; p uuid; n bigint; m uuid; old_day date; pay jsonb; evidence jsonb; unit uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau WHERE ref='hzulujxgonszuleqticb') THEN RAISE EXCEPTION 'only TEST';END IF;
 SELECT user_id into strict b from public.organization_memberships where organization_id=o AND status='ACTIVE' AND app_private.ie_actor_is_company_owner_v1(o,user_id) limit 1;
 SELECT x INTO STRICT u FROM app_private.staff_day_member_ids_v1(o,d) x LIMIT 1;
 SELECT a.* INTO j FROM public.jobs a where a.organization_id=o and a.status='COMPLETED' and a.source_kind='OWNER' and a.assignee_id in (select x from app_private.staff_day_member_ids_v1(o,d) x) AND a.system_close_reason is null AND a.user_id<>a.assignee_id AND app_private.ie_actor_is_company_owner_v1(o,a.user_id) and a.completion_time is not null and not exists(select 1 from app_private.day_actions da where da.job_id=a.id) order by completion_time desc limit 1;
 IF j.id IS NULL THEN RAISE EXCEPTION 'Cần có phiếu do chủ giao đã hoàn thành trên TEST';END IF;
 b:=j.user_id;u:=j.assignee_id;
 old_day:=public.vn_local_date(j.completion_time);
 SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO evidence FROM public.salary_attendance_day t WHERE organization_id=o AND user_id=u;
 pay:=app_private.v5_month_money_for_user_v1(u,date_trunc('month',d)::date);
 IF has_function_privilege('authenticated','app_private.work_items_v1(uuid,uuid,date)','EXECUTE')
   OR has_function_privilege('anon','app_private.work_items_v1(uuid,uuid,date)','EXECUTE') THEN RAISE EXCEPTION 'Quyền đọc nội bộ'; END IF;
 PERFORM pg_temp.use_role_test(b);
 SET LOCAL ROLE authenticated;
 args:=jsonb_build_object('op','create','date',d,'targets',jsonb_build_array(u),'freq','daily','title','TEST lịch của chủ','urgent',false,'slot',1,'step',1,'first_min',480,'times',3,'gap',10);
 r:=public.day_work_v1(o,args); p:=(r#>>'{ids,0}')::uuid;
 IF p is null THEN RAISE EXCEPTION 'no plan';END IF;
 PERFORM pg_temp.use_role_test(u);
 r:=public.day_work_v1(o,jsonb_build_object('op','read','date',d));
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(r->'items') h WHERE h->>'id'=p::text) THEN RAISE EXCEPTION 'missing';END IF;
 BEGIN
 PERFORM public.day_work_v1(o,jsonb_build_object('op','pause','id',p,'revision',0));
 RAISE EXCEPTION 'manager paused owner plan';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 r:=public.day_work_v1(o,args||jsonb_build_object('targets','[]'::jsonb,'title','TEST riêng','freq','weekly','slot',extract(isodow from d)::int));m:=(r#>>'{ids,0}')::uuid;
 r:=public.day_work_v1(o,args||jsonb_build_object('targets','[]'::jsonb,'title','TEST tháng','freq','monthly','slot',extract(day from d)::int));
 r:=public.day_work_v1(o,jsonb_build_object('op','read','date',d));
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(r->'rules') h WHERE h->>'id'=m::text AND h->>'assignee'=u::text AND h->>'author'=u::text) THEN RAISE EXCEPTION 'assignee';END IF;
 IF (r->>'pending_today')::boolean THEN
   BEGIN
     PERFORM public.day_work_v1(o,jsonb_build_object('id',p,'op','reported','date',d,'note','TEST trước xác nhận'));
     RAISE EXCEPTION 'Bỏ qua xác nhận khi báo xong';
   EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM<>'day_confirm_first' THEN RAISE; END IF; END;
 END IF;
 RAISE NOTICE 'PASS daily/weekly/monthly, self default, inherited read-only';
 PERFORM public.day_work_v1(o,jsonb_build_object('op','confirm','date',d,'note','TEST'));
 PERFORM public.day_work_v1(o,jsonb_build_object('op','confirm','date',d,'note','TEST'));
 IF (public.day_work_v1(o,jsonb_build_object('op','read','date',d-1))->>'pending_today')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'Xác nhận không khớp khi xem ngày cũ'; END IF;
 RESET ROLE;
 IF (SELECT count(*) FROM app_private.day_actions WHERE actor=u AND organization_id=o AND state='confirmed' AND work_day=d)<>1 THEN RAISE EXCEPTION 'Xác nhận bị trùng';END IF;
 SELECT id INTO STRICT unit FROM app_private.work_items_v1(o,u,d) w WHERE w.plan=p;
 IF (SELECT count(distinct id) FROM app_private.work_items_v1(o,u,d+1) w WHERE w.plan=p)<>2 THEN RAISE EXCEPTION 'Hai lần lặp phải khác mã'; END IF;
 IF EXISTS(SELECT FROM app_private.work_items_v1('dddd0000-0000-4000-8000-000000000001',u,d) WHERE id=unit) THEN RAISE EXCEPTION 'Khác org'; END IF;
 SET LOCAL ROLE authenticated;
 q:=jsonb_build_object('id',p,'op','reported','date',d,'note','TEST xong');
 r:=public.day_work_v1(o,q);
 RESET ROLE;
 IF (SELECT result FROM app_private.work_outcomes_v1(o,u,d) WHERE job=unit) IS DISTINCT FROM 'DONE' THEN RAISE EXCEPTION 'Thiếu lịch trong KPI';END IF;
 SELECT max(seq) into strict n from app_private.day_actions where plan=p and state='reported';
 IF n IS NULL THEN RAISE EXCEPTION 'result not saved'; END IF;
 SET LOCAL ROLE authenticated;
 q:=q||jsonb_build_object('op','redo','seq',n,'note','TEST xem lại');
 BEGIN
 PERFORM public.day_work_v1(o,q);
 RAISE EXCEPTION 'recipient could reopen';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.use_role_test(b);
 PERFORM public.day_work_v1(o,q);
 BEGIN
 PERFORM public.day_work_v1(o,q);
 RAISE EXCEPTION 'stale write allowed';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 RESET ROLE;
 IF EXISTS(SELECT FROM app_private.work_outcomes_v1(o,u,d) WHERE job=unit AND result='DONE') THEN RAISE EXCEPTION 'Lịch đã trả vẫn xong';END IF;
 SELECT max(seq) into strict n from app_private.day_actions where plan=p and state='redo';
 PERFORM pg_temp.use_role_test(u);
 SET LOCAL ROLE authenticated;
 PERFORM public.day_work_v1(o,q||jsonb_build_object('op','reported','seq',n));
 RESET ROLE;
 RAISE NOTICE 'PASS save without approval, recipient cannot redo, sender reopens, stale denied, resubmit';
 IF (SELECT result FROM app_private.work_outcomes_v1(o,u,d) WHERE job=unit) IS DISTINCT FROM 'DONE' THEN RAISE EXCEPTION 'Thiếu kết quả gửi lại'; END IF;
 IF (SELECT result FROM app_private.work_outcomes_v1(o,u,old_day) WHERE job=j.id) IS DISTINCT FROM 'DONE' THEN RAISE EXCEPTION 'Thiếu phiếu đối chứng'; END IF;
 PERFORM pg_temp.use_role_test(b);
 q:=jsonb_build_object('job_id',j.id,'id',j.id,'op','redo','date',public.vn_local_date(j.completion_time),'completed',j.completion_time,'author',b,'assignee',u,'note','TEST xử lý tiếp');
 SET LOCAL ROLE authenticated;
 PERFORM public.day_work_v1(o,q);
 r:=public.day_work_v1(o,jsonb_build_object('op','read','date',d,'who',u));
 IF NOT EXISTS (select from jsonb_array_elements(r->'followups') f where f->>'id'=j.id::text) then raise exception 'missing from followups';end if;
 RESET ROLE;
 IF EXISTS(SELECT FROM app_private.work_outcomes_v1(o,u,old_day) WHERE job=j.id AND result='DONE') THEN RAISE EXCEPTION 'Phiếu đã trả còn được tính';END IF;
 IF NOT EXISTS(SELECT FROM app_private.work_items_v1(o,u,d) i WHERE i.id=j.id AND i.returned AND i.completion_time IS NULL) THEN RAISE EXCEPTION 'Mất việc trả lại';END IF;
 SELECT max(seq) INTO n FROM app_private.day_actions WHERE job_id=j.id;
 PERFORM pg_temp.use_role_test(u);
 SET LOCAL ROLE authenticated;
 PERFORM public.day_work_v1(o,q||jsonb_build_object('op','reported','seq',n,'note','Đã làm lại'));
 RESET ROLE;
 IF (SELECT count(*) FROM app_private.work_outcomes_v1(o,u,d) WHERE job=j.id AND result='DONE')<>1 OR
    (old_day<>d AND EXISTS(SELECT FROM app_private.work_outcomes_v1(o,u,old_day) WHERE job=j.id AND result='DONE'))
 THEN RAISE EXCEPTION 'Phải ghi nhận duy nhất ngày gửi lại'; END IF;
 IF to_jsonb(j) IS DISTINCT FROM (SELECT to_jsonb(t) FROM public.jobs t WHERE id=j.id)
   OR evidence IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.salary_attendance_day t WHERE organization_id=o AND user_id=u)
   OR pay IS DISTINCT FROM app_private.v5_month_money_for_user_v1(u,date_trunc('month',d)::date)
 THEN RAISE EXCEPTION 'Lệch phiếu / công / lương cũ'; END IF;
 PERFORM pg_temp.use_role_test(b);
 SET LOCAL ROLE authenticated;
 PERFORM public.staff_day_team_v1(d,o);
 PERFORM public.staff_period_report_v1(d-20,d,o);
 PERFORM public.work_book_v1(o,d,u);
 RESET ROLE;
 RAISE NOTICE 'PASS phiếu, gửi lại đúng ngày, không thay phiếu, công hoặc lương hiện tại';
END$qa$;

-- Hai lần chấm một việc. Thử tín hiệu trả việc với tuần còn mở và đã khóa.
DO $frozen$
DECLARE
 o constant uuid:='dddd0000-0000-4000-8000-000000000001'; u uuid; b uuid;
 d date:='2027-02-17'; p uuid; item uuid; before_score jsonb; after_score jsonb;
BEGIN
 IF NOT EXISTS(SELECT FROM test_env.danh_dau WHERE ref='hzulujxgonszuleqticb')
 OR NOT EXISTS(SELECT FROM public.organizations WHERE id=o AND is_demo) THEN RAISE EXCEPTION 'Chỉ TEST DEMO'; END IF;
 SELECT user_id INTO STRICT b FROM public.organization_memberships WHERE organization_id=o AND status='ACTIVE'
    AND app_private.ie_actor_is_company_owner_v1(o,user_id) LIMIT 1;
 SELECT user_id INTO STRICT u FROM public.organization_memberships WHERE organization_id=o AND status='ACTIVE'
    AND user_id<>b AND NOT app_private.ie_actor_is_company_owner_v1(o,user_id) LIMIT 1;
 INSERT INTO app_private.work_rules(org,rev,first_day,mode,people,threshold,actor)
 VALUES(o,912345,d,'trial',ARRAY[u],60,b);
 INSERT INTO app_private.day_plans(organization_id,author,assignee,title,starts,urgent,freq,slot,first_min,step,times,gap)
 VALUES(o,b,u,'TEST chốt tuần',d,false,'once',1,480,1,1,10) RETURNING id INTO p;
 INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
 VALUES (o,u,p,d,'reported',(d+time '09:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
 SELECT id INTO STRICT item FROM app_private.work_items_v1(o,u,d) WHERE plan=p;
 IF NOT app_private.work_score_v1(o,u,d) THEN RAISE EXCEPTION 'Chưa có điểm đối chứng'; END IF;
 IF (SELECT result FROM app_private.work_results WHERE org=o AND person=u AND day=d AND job=item) IS DISTINCT FROM 'DONE'
 THEN RAISE EXCEPTION 'Thiếu điểm lịch'; END IF;
 INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
 VALUES (o,b,p,d,'redo',(d+time '10:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
 IF (SELECT result FROM app_private.work_results WHERE org=o AND person=u AND day=d AND job=item) IS DISTINCT FROM 'ABANDONED'
 THEN RAISE EXCEPTION 'Không cập nhật việc trả'; END IF;
 INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
 VALUES (o,u,p,d,'reported',(d+time '11:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
 IF (SELECT result FROM app_private.work_results WHERE org=o AND person=u AND day=d AND job=item) IS DISTINCT FROM 'DONE'
 THEN RAISE EXCEPTION 'Không chấm lại'; END IF;
 SELECT to_jsonb(w) INTO STRICT before_score FROM app_private.work_scores w WHERE org=o AND person=u AND day=d;
 INSERT INTO app_private.work_weeks(org,monday,locked_by) VALUES(o,date_trunc('week',d)::date,b);
 INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
 VALUES (o,b,p,d,'redo',(d+1+time '10:00') AT TIME ZONE 'Asia/Ho_Chi_Minh'),
        (o,u,p,d,'reported',(d+1+time '11:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
 SELECT to_jsonb(w) INTO STRICT after_score FROM app_private.work_scores w WHERE org=o AND person=u AND day=d;
 IF before_score IS DISTINCT FROM after_score OR EXISTS(SELECT FROM app_private.work_outcomes_v1(o,u,d+1) WHERE job=item AND result='DONE')
 THEN RAISE EXCEPTION 'Đổi điểm tuần khóa hoặc tính hai lần'; END IF;
 RAISE NOTICE 'PASS trả việc sau chấm, giữ tuần khóa và không cộng lần hai';
END $frozen$;
