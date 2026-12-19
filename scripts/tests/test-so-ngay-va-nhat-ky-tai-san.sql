-- Chỉ chạy trên TEST qua npm run test-env:thu-sql -- <file>. Dùng DEMO.
-- Runner luôn rollback. Khối cuối còn tự huỷ bằng SQLSTATE riêng.
SET LOCAL statement_timeout='60s';
SET LOCAL lock_timeout='1500ms';
DO $qa$
DECLARE
  o constant uuid:='dddd0000-0000-4000-8000-000000000001'; boss uuid; u uuid;
  d date; v bigint; j integer; svc uuid; room0 uuid; building0 uuid; meter0 uuid; job0 uuid; new_plan uuid; vv jsonb; step text; day0 date; other_room uuid; asset0 uuid; check_ids uuid[]; prev jsonb; n int; m int; flag text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau) OR NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=o AND is_demo)
    THEN RAISE EXCEPTION 'Yêu cầu TEST và DEMO'; END IF;
  SELECT user_id INTO boss FROM public.organization_memberships WHERE organization_id=o AND status='ACTIVE' AND app_private.ie_actor_is_company_owner_v1(o,user_id) LIMIT 1;
  SELECT user_id INTO u FROM public.organization_memberships om WHERE organization_id=o AND status='ACTIVE' AND NOT app_private.ie_actor_is_company_owner_v1(o,user_id)
    ORDER BY (SELECT count(*) FROM public.jobs j WHERE j.organization_id=o AND j.assignee_id=om.user_id AND j.status='IN_PROGRESS' AND j.deadline IS NOT NULL) LIMIT 1;
  IF boss IS NULL OR u IS NULL THEN RAISE EXCEPTION 'QL no demo actor'; END IF;
  PERFORM set_config('request.jwt.claim.sub',boss::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',boss,'role','authenticated')::text,true);
  IF to_regprocedure('app_private.work_gaps_v1(uuid,uuid,date,timestamp with time zone)') IS NULL THEN RAISE EXCEPTION 'QL work_gaps missing on TEST'; END IF;

  BEGIN
    day0:=public.org_today_v1(o);
    step:='org';
    SET LOCAL ROLE authenticated;
    vv:=public.staff_period_report_v1(day0,day0,o);
    IF (vv->>'organization_id')::uuid IS DISTINCT FROM o THEN RAISE EXCEPTION 'QL-02 báo cáo'; END IF;
    vv:=public.staff_period_review_set_v2(o,u,day0,day0,'A','QA');
    IF (vv->>'organization_id')::uuid IS DISTINCT FROM o OR (vv->>'user_id')::uuid IS DISTINCT FROM u THEN
      RAISE EXCEPTION 'QL-02 biên nhận'; END IF;
    BEGIN
      PERFORM public.staff_period_review_set_v2(gen_random_uuid(),u,day0,day0,'B','QA');
      RAISE EXCEPTION 'QL-02 sai công ty';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;
    IF NOT EXISTS(SELECT 1 FROM app_private.staff_period_reviews WHERE organization_id=o AND user_id=u
        AND period_from=day0 AND period_to=day0 AND note='QA') THEN RAISE EXCEPTION 'QL-02 thiếu nhận xét'; END IF;
    RAISE NOTICE 'QL-02 đúng org khi xem, khi ghi và chặn org khác';
    step:='settings';vv:=public.get_org_work_settings_v1(o);
    PERFORM public.set_org_work_settings_v1(o,'{"flags":{"autogen":true,"meter":true,"arrival":true}}',(vv->>'version')::bigint);
    step:='arrival_date';
    SELECT c.start_date INTO d FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=o
      WHERE c.organization_id=o AND c.status='ACTIVE' AND c.deleted_at IS NULL AND c.actual_end_date IS NULL AND r.deleted_at IS NULL
        AND NOT app_private.building_excluded_v1(r.building_id) AND app_private.org_is_workday_v1(o,c.start_date)
        AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=c.id AND e.state<>'CANCELLED')
      ORDER BY c.start_date DESC LIMIT 1;
    IF d IS NOT NULL THEN
      step:='arrival_spawn'; PERFORM app_private.work_other_v1(o,d);
      SELECT array_agg(s.job_id) INTO check_ids FROM public.job_sources s JOIN public.jobs jj ON jj.id=s.job_id JOIN public.contracts c ON c.id=s.source_ref_id
        WHERE s.organization_id=o AND s.source_type='ARRIVAL' AND s.state='OPEN' AND jj.status='IN_PROGRESS' AND jj.source_kind='SYSTEM' AND c.start_date=d;
      step:='arrival_recheck'; PERFORM app_private.work_other_v1(o,d+2);
      SELECT count(*) INTO n FROM public.jobs WHERE id=ANY(check_ids) AND status='IN_PROGRESS';
      PERFORM app_private.work_other_v1(o,d+3);

      IF coalesce(cardinality(check_ids),0)=0 OR n<>cardinality(check_ids) OR
        (SELECT count(*) FROM public.jobs WHERE id=ANY(check_ids) AND status='IN_PROGRESS')<>n
        THEN RAISE EXCEPTION 'QL-01 bàn giao D+3'; END IF;
      RAISE NOTICE 'QL-01 bàn giao quá hạn vẫn mở %',n;
    ELSE RAISE EXCEPTION 'QL-01 thiếu hợp đồng DEMO'; END IF;
    step:='meter_room';
    SELECT r.id,b.id INTO STRICT room0,building0 FROM public.rooms r JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=o
      WHERE r.organization_id=o AND r.deleted_at IS NULL AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false)
       AND NOT app_private.building_excluded_v1(b.id) ORDER BY (app_private.building_manager_v1(b.id) IS NOT NULL) DESC LIMIT 1;
    step:='meter_service';
    SELECT id INTO svc FROM public.services s WHERE s.organization_id=o AND s.deleted_at IS NULL AND s.type='METER_READING' LIMIT 1;
    IF svc IS NULL THEN
      INSERT INTO public.services(organization_id,user_id,name,type,unit_price,unit)
      VALUES(o,boss,'QA '||gen_random_uuid()::text,'METER_READING',1,'kWh') RETURNING id INTO svc;
    END IF;
    step:='meter_insert';
    INSERT INTO public.meters(organization_id,user_id,code,building_id,room_id,service_id,meter_type,status)
      VALUES(o,boss,'QA-'||left(gen_random_uuid()::text,8),building0,room0,svc,'ELECTRICITY','ACTIVE') RETURNING id INTO meter0;
    step:='meter_day';
    SELECT ('2027-03-31'::date-i) INTO STRICT d FROM generate_series(0,2) i WHERE app_private.org_is_workday_v1(o,'2027-03-31'::date-i) ORDER BY i LIMIT 1;
    step:='meter_first_scan'; PERFORM app_private.work_other_v1(o,d);
    SELECT s.job_id INTO job0 FROM public.job_sources s WHERE s.organization_id=o AND s.source_type='METER' AND s.source_ref_id=meter0 AND s.state='OPEN' AND s.source_key LIKE '%:2027-03' LIMIT 1;
    RAISE NOTICE 'QL-01 v2 demo meter source=% generated_system_job=%',job0 IS NOT NULL,EXISTS(SELECT 1 FROM public.jobs WHERE id=job0 AND status='IN_PROGRESS' AND source_kind='SYSTEM');
    step:='meter_repeat'; PERFORM app_private.work_other_v1(o,d);
    SELECT count(*) INTO n FROM public.job_sources s JOIN public.jobs jj ON jj.id=s.job_id WHERE s.organization_id=o AND s.source_type='METER' AND s.source_ref_id=meter0 AND s.state='OPEN' AND jj.status='IN_PROGRESS';
    step:='meter_next'; PERFORM app_private.work_other_v1(o,'2027-04-01'::date);

    IF n<>1 OR NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=job0 AND status='IN_PROGRESS' AND source_kind='SYSTEM')
      THEN RAISE EXCEPTION 'QL-01 chốt công tơ thiếu số'; END IF;
    INSERT INTO public.meter_readings(organization_id,user_id,meter_id,service_id,room_id,building_id,meter_type,settlement_month,reading_date,current_reading)
      VALUES(o,boss,meter0,svc,room0,building0,'ELECTRICITY','2027-03',d,1);
    PERFORM app_private.work_other_v1(o,'2027-04-02');
    IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=job0 AND status='COMPLETED' AND system_close_reason='SOURCE_GONE' AND exclude_from_salary)
      THEN RAISE EXCEPTION 'QL-01 công tơ đủ số tháng cũ'; END IF;
    RAISE NOTICE 'QL-01 công tơ qua kỳ, quét lặp và ghi bù';
    step:='asset';
    SELECT r.id INTO STRICT other_room FROM public.rooms r WHERE r.organization_id=o AND r.deleted_at IS NULL AND r.id<>room0 LIMIT 1;
    INSERT INTO public.assets(user_id,organization_id,name,room_id,building_id,quantity)
      VALUES(boss,o,'QA-'||gen_random_uuid()::text,room0,building0,1) RETURNING id INTO asset0;
    INSERT INTO public.asset_movements(organization_id,user_id,asset_id,from_room_id,to_room_id,quantity,movement_date,from_location)
      VALUES(o,boss,asset0,room0,other_room,1,day0,'QA');
    IF NOT EXISTS(SELECT 1 FROM public.asset_movements x JOIN public.rooms r ON r.id=x.from_room_id
      JOIN public.assets a ON a.id=x.asset_id WHERE x.asset_id=asset0 AND x.from_location=r.name AND a.room_id=room0)
      THEN RAISE EXCEPTION 'QL-09 tên phòng và vị trí'; END IF;
    BEGIN
      INSERT INTO public.asset_movements(organization_id,user_id,asset_id,from_room_id,to_room_id,quantity,movement_date)
        VALUES(o,boss,asset0,room0,other_room,2,day0);
      RAISE EXCEPTION 'QL-09 vượt lượng';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      INSERT INTO public.asset_movements(organization_id,user_id,asset_id,from_room_id,to_room_id,quantity,movement_date)
        VALUES(o,boss,asset0,room0,room0,1,day0);
      RAISE EXCEPTION 'QL-09 trùng đích';
    EXCEPTION WHEN check_violation THEN NULL; END;
    RAISE NOTICE 'QL-09 nhật ký giữ vị trí, đúng tên, chặn trùng nguồn đích và vượt lượng';

    SELECT coalesce(max(rev),0)+1 INTO v FROM app_private.work_rules WHERE org=o;
    step:='live_rule'; d:='2027-03-01';
    INSERT INTO app_private.work_rules(org,rev,first_day,mode,people,threshold,actor) VALUES(o,v,d,'live',ARRAY[u],60,boss);
    SELECT d+k INTO STRICT d FROM generate_series(0,6) k WHERE app_private.org_is_workday_v1(o,d+k) AND NOT app_private.staff_on_leave_v1(u,d+k) ORDER BY k LIMIT 1;
    step:='day_plans';
    FOR j IN SELECT i FROM generate_series(540,1005,15) i WHERE i NOT BETWEEN 720 AND 795 AND i NOT IN (540,555,600,615,840,855,900,915) LOOP
      INSERT INTO app_private.day_plans(organization_id,author,assignee,title,starts,freq,step,slot,first_min,times,gap)
      VALUES(o,u,u,'QA gap '||j,d,'once',1,1,j,1,15) RETURNING id INTO new_plan;
      INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
      VALUES(o,u,new_plan,d,'done',(d::timestamp+make_interval(mins=>j)) AT TIME ZONE 'Asia/Ho_Chi_Minh');
    END LOOP;
    RAISE NOTICE 'QL-03 v2 events=%',(SELECT count(*) FROM app_private.day_actions WHERE organization_id=o AND actor=u AND work_day=d);
    FOR i IN 1..2 LOOP
      step:='gaps';
      IF i=2 THEN
       INSERT INTO app_private.work_rules(org,rev,first_day,mode,people,threshold,actor) VALUES(o,v+1,'2027-03-01','live',ARRAY[u],30,boss);
      END IF;
      PERFORM app_private.work_gaps_v1(o,u,d,(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh');
      step:='score'; PERFORM app_private.work_score_v1(o,u,d);
      SELECT to_jsonb(q) INTO STRICT vv FROM app_private.work_scores q WHERE org=o AND person=u AND day=d;
      SELECT count(*) INTO n FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND minutes>0;
      step:='streak'; flag:=app_private.work_streak_v1(u,d);

      IF n<>4 OR (vv->>'minutes')::int IS DISTINCT FROM 270 OR (vv->>'gap')::int IS DISTINCT FROM 120
        THEN RAISE EXCEPTION 'QL-03 số ô %',n; END IF;
    END LOOP;
    RAISE NOTICE 'QL-03 120 phút cộng dồn, 4 ô giải thích, giữ nguyên cách tính';
    step:='load';
    prev:=app_private.work_load_v1(o,u,d);
    INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,deadline,status)
      VALUES(u,o,'QA workload',u,NULL,'IN_PROGRESS');
    INSERT INTO app_private.work_evening(org,person,day,buildings) VALUES(o,u,d,ARRAY[building0]);
    vv:=app_private.work_load_v1(o,u,d);
    IF (vv->>'open')::int-(prev->>'open')::int IS DISTINCT FROM 1 OR
       (vv->>'minutes')::int-(prev->>'minutes')::int IS DISTINCT FROM 15 OR
       (vv->>'end')::int IS DISTINCT FROM 900 THEN RAISE EXCEPTION 'QL-08 lệch tải'; END IF;
    RAISE NOTICE 'QL-08 một việc không hạn, 15 phút, kết ca lúc 15h';

    step:='review';
    d:=date_trunc('week',day0)::date-14;
    INSERT INTO app_private.work_scores(org,person,day,rev,mode,jobs,done,postponed,abandoned,factor,gap,private_minutes,minutes,evening_pending,score_time)
      VALUES(o,u,d,v,'live',0,0,0,0,1,0,0,15,false,now()-interval '48 hours');
    INSERT INTO app_private.work_gaps(org,person,day,minute,minutes,choice,accepted) VALUES(o,u,d,540,120,'office',NULL),(o,u,d,765,255,'office',NULL);
    SET LOCAL ROLE authenticated;
    vv:=public.work_book_v1(o,d,boss);
    IF jsonb_array_length(vv->'pending_gaps') IS DISTINCT FROM 2 OR vv->>'week_locked' IS DISTINCT FROM 'false'
      THEN RAISE EXCEPTION 'QL-04 danh sách giải thích'; END IF;
    PERFORM public.work_record_v1(o,'review_gap',jsonb_build_object('day',d,'person',u,'minute',540,'accept',true));
    vv:=public.work_book_v1(o,d,u);
    IF jsonb_array_length(vv->'pending_gaps') IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'QL-04 sau duyệt'; END IF;
    PERFORM public.work_record_v1(o,'lock',jsonb_build_object('day',d));
    vv:=public.work_book_v1(o,d,u);
    IF vv->>'week_locked' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'QL-04 sau chốt'; END IF;
    BEGIN
      PERFORM public.work_record_v1(o,'review_gap',jsonb_build_object('day',d,'person',u,'minute',765,'accept',true));
      RAISE EXCEPTION 'QL-04 duyệt sau chốt';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub',u::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    vv:=public.work_book_v1(o,d,u);
    IF jsonb_array_length(vv->'pending_gaps') IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'QL-04 nhân viên thấy danh sách'; END IF;
    BEGIN
      PERFORM public.work_book_v1(o,d,boss);
      RAISE EXCEPTION 'QL-13 sai người';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;
    RAISE NOTICE 'QL-04 danh sách riêng chủ, khóa sau chốt. QL-13 kiểm người xem';
    step:='notification';
    PERFORM app_private.work_alert_v1(o,boss,d,'review:'||u,'QA');
    IF NOT EXISTS(SELECT 1 FROM public.notifications WHERE organization_id=o AND user_id=boss
       AND metadata->>'url'='/my-day/so-ngay?tab=timeline&day='||d||'&person='||u||'&org='||o)
      THEN RAISE EXCEPTION 'QL-13 thiếu đích thông báo DEMO'; END IF;
    RAISE NOTICE 'QL-13 link đúng ngày, người, công ty';

    step:='tick';
    SELECT day0-i INTO STRICT d FROM generate_series(0,6) i
      WHERE NOT EXISTS(SELECT 1 FROM public.salary_attendance_day sd WHERE sd.user_id=u AND sd.work_date=day0-i)
      ORDER BY i LIMIT 1;
    FOR i IN 1..3 LOOP
      vv:=public.v5_tick_attendance(u,d,'FULL',gen_random_uuid(),NULL);
      IF (vv->>'newly_ticked')::boolean IS DISTINCT FROM (i=1) OR (i>1 AND (vv->>'attend_delta')::numeric IS DISTINCT FROM 0)
        THEN RAISE EXCEPTION 'QL-05 thông báo công lần %',i; END IF;
    END LOOP;
    IF NOT EXISTS(SELECT 1 FROM public.salary_attendance_day sd WHERE sd.user_id=u AND sd.work_date=d
      AND sd.status='ticked' AND jsonb_array_length(sd.evidence)=3) THEN RAISE EXCEPTION 'QL-05 chứng cứ'; END IF;
    RAISE NOTICE 'QL-05 ba lần FULL, đúng một lần phát sinh ngày công';
    RAISE SQLSTATE 'ZA001';
  EXCEPTION WHEN SQLSTATE 'ZA001' THEN RAISE NOTICE 'Đã hoàn tác toàn bộ ca QL';
    WHEN OTHERS THEN RAISE EXCEPTION 'QL % thất bại [%] %',step,SQLSTATE,SQLERRM;
  END;
END $qa$;

-- QL-03. Giữa hai lần quét, giờ nghỉ trưa làm tổng trống xuống dưới 120 phút.
DO $qa$
DECLARE
  o constant uuid:='dddd0000-0000-4000-8000-000000000001'; boss uuid; u uuid;
  d date; v bigint; j integer; new_plan uuid; step text; n int; m int;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau) OR NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=o AND is_demo)
    THEN RAISE EXCEPTION 'Yêu cầu TEST và DEMO'; END IF;
  SELECT user_id INTO boss FROM public.organization_memberships WHERE organization_id=o AND status='ACTIVE' AND app_private.ie_actor_is_company_owner_v1(o,user_id) LIMIT 1;
  SELECT user_id INTO u FROM public.organization_memberships om WHERE organization_id=o AND status='ACTIVE' AND NOT app_private.ie_actor_is_company_owner_v1(o,user_id)
    ORDER BY (SELECT count(*) FROM public.jobs j WHERE j.organization_id=o AND j.assignee_id=om.user_id AND j.status='IN_PROGRESS' AND j.deadline IS NOT NULL) LIMIT 1;
  IF boss IS NULL OR u IS NULL THEN RAISE EXCEPTION 'QL no demo actor'; END IF;
  PERFORM set_config('request.jwt.claim.sub',boss::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',boss,'role','authenticated')::text,true);
  IF to_regprocedure('app_private.work_gaps_v1(uuid,uuid,date,timestamp with time zone)') IS NULL THEN RAISE EXCEPTION 'QL work_gaps missing on TEST'; END IF;

  BEGIN
    SELECT coalesce(max(rev),0)+1 INTO v FROM app_private.work_rules WHERE org=o;
    step:='live_rule'; d:='2027-03-01';
    INSERT INTO app_private.work_rules(org,rev,first_day,mode,people,threshold,actor) VALUES(o,v,d,'live',ARRAY[u],60,boss);
    SELECT d+k INTO STRICT d FROM generate_series(0,6) k WHERE app_private.org_is_workday_v1(o,d+k) AND NOT app_private.staff_on_leave_v1(u,d+k) ORDER BY k LIMIT 1;
    step:='day_plans';
    FOR j IN SELECT i FROM generate_series(540,1005,15) i WHERE i IN (570,615) OR i>=720 LOOP
      INSERT INTO app_private.day_plans(organization_id,author,assignee,title,starts,freq,step,slot,first_min,times,gap)
      VALUES(o,u,u,'QA gap '||j,d,'once',1,1,j,1,15) RETURNING id INTO new_plan;
      INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
      VALUES(o,u,new_plan,d,'done',(d::timestamp+make_interval(mins=>j)) AT TIME ZONE 'Asia/Ho_Chi_Minh');
    END LOOP;

    step:='first_scan';
    PERFORM app_private.work_gaps_v1(o,u,d,(d+time '11:30') AT TIME ZONE 'Asia/Ho_Chi_Minh');
    SELECT count(*) INTO n FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND minutes>0;
    IF n<>3 THEN RAISE EXCEPTION 'expected 3 gaps, got %',n; END IF;
    UPDATE app_private.work_gaps SET choice='office',note='DEMO',accepted=NULL WHERE org=o AND person=u AND day=d AND minute=540 AND minutes=30;
    IF NOT FOUND THEN RAISE EXCEPTION '09:00 gap missing'; END IF;
    step:='second_scan';
    PERFORM app_private.work_gaps_v1(o,u,d,(d+time '12:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
    SELECT count(*) INTO n FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND minutes>0 AND choice='office';
    SELECT count(*) INTO m FROM app_private.work_blocks_v1(o,u,d,(d+time '12:00') AT TIME ZONE 'Asia/Ho_Chi_Minh')
     AS b WHERE b.m=540 AND kind='gap' AND span=30 AND explanation='office';
    RAISE NOTICE 'QL03 at noon pending_visible=% score_source=%',n,m;
    IF n<>1 OR m<>1 THEN RAISE EXCEPTION 'QL03 pending review disappeared'; END IF;
    IF EXISTS (SELECT FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND minute IN (585,630) AND minutes>0)
      THEN RAISE EXCEPTION 'Unexpected pending earlier gap or lunch'; END IF;
    step:='add_proof';
    INSERT INTO app_private.day_plans(organization_id,author,assignee,title,starts,freq,step,slot,first_min,times,gap)
      VALUES(o,u,u,'QA work',d,'once',1,1,540,1,15) RETURNING id INTO new_plan;
    INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
      VALUES(o,u,new_plan,d,'done',(d+time '09:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
    PERFORM app_private.work_gaps_v1(o,u,d,(d+time '12:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
    IF EXISTS (SELECT FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND minute=540 AND minutes>0)
      THEN RAISE EXCEPTION 'Gap retained despite evidence'; END IF;
    RAISE NOTICE 'QL03 passed lunch, then evidence';
    RAISE SQLSTATE 'ZA001';
  EXCEPTION WHEN SQLSTATE 'ZA001' THEN RAISE NOTICE 'Đã hoàn tác toàn bộ ca QL';
    WHEN OTHERS THEN RAISE EXCEPTION 'QL % thất bại [%] %',step,SQLSTATE,SQLERRM;
  END;
END $qa$;
