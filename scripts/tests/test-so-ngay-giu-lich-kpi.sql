-- TEST DEMO, dùng trong giao dịch có ROLLBACK của test-env:thu-sql.
-- Mặc định phải có cả #653 và bản ghép QL. Đối chứng #653 trước khi ghép
-- bằng cách đặt SET LOCAL ihome.ql650_phase = 'before' trước kịch bản.
-- Khi chạy hai lượt chung giao dịch, đặt lại = 'after' trước lượt sau.
DO $ql_regression$
DECLARE
  phase text := coalesce(nullif(current_setting('ihome.ql650_phase',true),''),'after');
  o constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  owner_id uuid; staff_id uuid; site uuid; d date; monday0 date;
  p uuid; item uuid; job0 uuid; later_job uuid; base_load jsonb; cur_load jsonb;
  payload jsonb; member_payload jsonb; mark int; expected_end int; step0 text := 'preflight';
BEGIN
  IF phase NOT IN ('before','after') OR NOT EXISTS(SELECT FROM test_env.danh_dau)
     OR NOT EXISTS(SELECT FROM public.organizations WHERE id=o AND is_demo)
    THEN RAISE EXCEPTION 'Yêu cầu TEST DEMO và chọn đúng lượt kiểm'; END IF;
  IF to_regprocedure('app_private.work_items_v1(uuid,uuid,date)') IS NULL
     OR to_regprocedure('app_private.work_outcomes_v1(uuid,uuid,date)') IS NULL
     OR position('ihome-work-2012' IN pg_get_functiondef('public.work_book_v1(uuid,date,uuid)'::regprocedure))=0
    THEN RAISE EXCEPTION 'Thiếu bản KPI #653'; END IF;
  IF has_function_privilege('authenticated','app_private.work_items_v1(uuid,uuid,date)','EXECUTE')
     OR has_function_privilege('authenticated','app_private.work_load_v1(uuid,uuid,date)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.work_book_v1(uuid,date,uuid)','EXECUTE')
    THEN RAISE EXCEPTION 'Quyền đọc Sổ ngày sai'; END IF;

  d:=public.org_today_v1(o); monday0:=date_trunc('week',d)::date;
  SELECT m.user_id INTO STRICT owner_id FROM public.organization_memberships m
    WHERE m.organization_id=o AND m.status='ACTIVE' AND app_private.ie_actor_is_company_owner_v1(o,m.user_id) LIMIT 1;
  SELECT m.user_id INTO STRICT staff_id FROM public.organization_memberships m
    WHERE m.organization_id=o AND m.status='ACTIVE' AND NOT app_private.ie_actor_is_company_owner_v1(o,m.user_id)
      AND NOT EXISTS(SELECT FROM app_private.work_evening e WHERE e.org=o AND e.person=m.user_id AND e.day=d)
    LIMIT 1;
  SELECT b.id INTO STRICT site FROM public.buildings b
    WHERE b.organization_id=o AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false) LIMIT 1;
  IF EXISTS(SELECT FROM app_private.work_weeks WHERE org=o AND monday=monday0)
    THEN RAISE EXCEPTION 'Tuần hiện tại trên DEMO đã chốt, không mở lại'; END IF;
  SELECT i INTO STRICT mark FROM generate_series(540,990,15) i WHERE NOT EXISTS(
    SELECT FROM app_private.work_gaps g WHERE g.org=o AND g.person=staff_id AND g.day=d AND g.minute=i)
    ORDER BY i LIMIT 1;
  BEGIN
    PERFORM set_config('request.jwt.claim.sub',owner_id::text,true),
      set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
    step0:='baseline';
    base_load:=app_private.work_load_v1(o,staff_id,d);
    expected_end:=(base_load->>'end')::int - CASE WHEN phase='after' THEN 120 ELSE 0 END;
    IF expected_end IS NULL THEN RAISE EXCEPTION 'Thiếu giờ kết ca'; END IF;
    step0:='fixtures';
    INSERT INTO app_private.day_plans(organization_id,author,assignee,title,starts,urgent,freq,slot,first_min,step,times,gap)
      VALUES(o,owner_id,staff_id,'QA kết hợp lịch và ca tối',d,false,'once',1,555,1,1,15)
      RETURNING id INTO p;
    SELECT i.id INTO STRICT item FROM app_private.work_items_v1(o,staff_id,d) i WHERE i.plan=p;
    INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,deadline,status)
      VALUES(staff_id,o,'QA không có hạn',staff_id,NULL,'IN_PROGRESS') RETURNING id INTO job0;
    INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,deadline,status)
      VALUES(staff_id,o,'QA hạn ngày mai',staff_id,(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh','IN_PROGRESS')
      RETURNING id INTO later_job;

    step0:='load-before-evening';
    cur_load:=app_private.work_load_v1(o,staff_id,d);
    IF (cur_load->>'open')::int-(base_load->>'open')::int IS DISTINCT FROM 2
       OR (cur_load->>'minutes')::int-(base_load->>'minutes')::int IS DISTINCT FROM 30
       OR cur_load->>'stops' IS DISTINCT FROM base_load->>'stops'
       OR cur_load->>'end' IS DISTINCT FROM base_load->>'end'
      THEN RAISE EXCEPTION 'Sai tải lịch, việc không hạn hoặc việc tương lai'; END IF;

    step0:='evening';
    INSERT INTO app_private.work_evening(org,person,day,buildings) VALUES(o,staff_id,d,ARRAY[site]);
    INSERT INTO app_private.work_gaps(org,person,day,minute,minutes,choice,accepted)
      VALUES(o,staff_id,d,mark,30,'office',NULL);
    cur_load:=app_private.work_load_v1(o,staff_id,d);
    IF (cur_load->>'end')::int IS DISTINCT FROM expected_end OR
       (cur_load->>'minutes')::int-(base_load->>'minutes')::int IS DISTINCT FROM 30
      THEN RAISE EXCEPTION 'Giờ kết ca hoặc tải việc sai'; END IF;

    step0:='owner-calendar-and-pending';
    SET LOCAL ROLE authenticated;
    payload:=public.work_book_v1(o,d,staff_id);
    RESET ROLE;
    IF (payload->'load'->>'end')::int IS DISTINCT FROM expected_end
       OR NOT EXISTS(SELECT FROM jsonb_array_elements(payload->'people') e WHERE e->>'id'=staff_id::text AND
                     (e->'load'->>'end')::int=expected_end)
       OR (SELECT count(*) FROM jsonb_array_elements(payload->'calendar') e
           WHERE e->>'id'=item::text AND e->>'returned'='false')<>1
       OR NOT EXISTS(SELECT FROM jsonb_array_elements(payload->'tasks') t WHERE t->>'id'=job0::text)
       OR EXISTS(SELECT FROM jsonb_array_elements(payload->'tasks') t WHERE t->>'id'=item::text)
      THEN RAISE EXCEPTION 'Thiếu lịch, việc, hoặc giờ ca cho chủ'; END IF;
    IF phase='after' AND (payload->>'week_locked' IS DISTINCT FROM 'false'
       OR NOT EXISTS(SELECT FROM jsonb_array_elements(payload->'pending_gaps') g
         WHERE g->>'person'=staff_id::text AND g->>'day'=d::text AND (g->>'minute')::int=mark AND g->>'minutes'='30'))
      THEN RAISE EXCEPTION 'Mất ô giải thích chờ duyệt'; END IF;
    IF phase='before' AND (payload ? 'week_locked' OR payload ? 'pending_gaps')
      THEN RAISE EXCEPTION 'Đối chứng phải là bản #653 chưa ghép'; END IF;

    step0:='reported';
    INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
      VALUES(o,staff_id,p,d,'reported',(d+time '10:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
    cur_load:=app_private.work_load_v1(o,staff_id,d);
    IF (cur_load->>'open')::int-(base_load->>'open')::int IS DISTINCT FROM 1
       OR (cur_load->>'minutes')::int-(base_load->>'minutes')::int IS DISTINCT FROM 15
       OR (cur_load->>'done')::int-(base_load->>'done')::int IS DISTINCT FROM 1
       OR cur_load->>'quick' IS DISTINCT FROM base_load->>'quick'
       OR NOT EXISTS(SELECT FROM app_private.work_outcomes_v1(o,staff_id,d) z WHERE z.job=item AND z.result='DONE')
      THEN RAISE EXCEPTION 'Chưa tính đúng một lượt hoàn tất'; END IF;

    step0:='returned';
    INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,happened)
      VALUES(o,owner_id,p,d,'redo',(d+time '11:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
    cur_load:=app_private.work_load_v1(o,staff_id,d);
    IF (cur_load->>'open')::int-(base_load->>'open')::int IS DISTINCT FROM 2
       OR (cur_load->>'minutes')::int-(base_load->>'minutes')::int IS DISTINCT FROM 30
       OR cur_load->>'done' IS DISTINCT FROM base_load->>'done'
       OR (cur_load->>'end')::int IS DISTINCT FROM expected_end
       OR EXISTS(SELECT FROM app_private.work_outcomes_v1(o,staff_id,d) z WHERE z.job=item AND z.result='DONE')
      THEN RAISE EXCEPTION 'Mất việc trả lại hoặc bị trừ ca hai lần'; END IF;

    step0:='member-locked';
    INSERT INTO app_private.work_weeks(org,monday,locked_by) VALUES(o,monday0,owner_id);
    PERFORM set_config('request.jwt.claim.sub',staff_id::text,true),
      set_config('request.jwt.claims',jsonb_build_object('sub',staff_id,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    member_payload:=public.work_book_v1(o,d,staff_id);
    BEGIN
      PERFORM public.work_book_v1(o,d,owner_id);
      RAISE EXCEPTION 'Nhân viên thấy sổ chủ';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;
    IF NOT EXISTS(SELECT FROM jsonb_array_elements(member_payload->'calendar') e
                  WHERE e->>'id'=item::text AND e->>'returned'='true')
       OR (member_payload->'load'->>'end')::int IS DISTINCT FROM expected_end
       OR (phase='after' AND (member_payload->>'week_locked' IS DISTINCT FROM 'true' OR
                               member_payload->'pending_gaps' IS DISTINCT FROM '[]'::jsonb))
      THEN RAISE EXCEPTION 'Thiếu lịch trả lại hoặc sai quyền tuần chốt'; END IF;
    RAISE SQLSTATE 'ZQ650';
  EXCEPTION WHEN SQLSTATE 'ZQ650' THEN NULL;
    WHEN OTHERS THEN RAISE EXCEPTION 'QL merge failed phase=% step=% state=%',phase,step0,SQLSTATE;
  END;
  IF EXISTS(SELECT FROM app_private.day_plans WHERE id=p)
      OR EXISTS(SELECT FROM public.jobs WHERE id IN (job0,later_job))
      OR EXISTS(SELECT FROM app_private.work_evening WHERE org=o AND person=staff_id AND day=d)
      OR EXISTS(SELECT FROM app_private.work_weeks WHERE org=o AND monday=monday0)
      OR EXISTS(SELECT FROM app_private.work_gaps WHERE org=o AND person=staff_id AND day=d AND minute=mark)
    THEN RAISE EXCEPTION 'Chưa hoàn tác dữ liệu mẫu'; END IF;
  RAISE NOTICE 'QL merge PASS phase=% calendar=1 open_delta=2 minutes_delta=30 reported=1 redo=1 owner_member=ok reverted=true',phase;
END $ql_regression$;
