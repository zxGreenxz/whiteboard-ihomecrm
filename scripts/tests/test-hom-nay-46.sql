-- Dữ liệu DEMO trên TEST, chỉ qua test-env:thu-sql với ROLLBACK.
SET LOCAL statement_timeout='90s';
DO $qa$
DECLARE
 org constant uuid:='dddd0000-0000-4000-8000-000000000001'; boss uuid; u uuid; c public.contracts%ROWTYPE;
 h uuid; rid uuid; crew uuid; con uuid; j uuid; rev_test int; t date; d date:=public.org_today_v1(org); a jsonb; z jsonb; tok text; path text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau WHERE ref='hzulujxgonszuleqticb') THEN RAISE EXCEPTION 'TEST only'; END IF;
 FOR i IN 0..6 LOOP
  IF round(app_private.work_day_factor_v1(6,i)*600)<>(6-i)*100 THEN RAISE EXCEPTION 'Tỷ lệ 6 việc'; END IF;
 END LOOP;
 IF app_private.work_day_factor_v1(0,0)<>1 THEN RAISE EXCEPTION 'Không việc'; END IF;
 SELECT id INTO STRICT boss FROM auth.users WHERE email='demo.chunha@username.ihomecrm.local';
 SELECT user_id INTO STRICT u FROM public.organization_memberships WHERE organization_id=org AND status='ACTIVE'
   AND NOT app_private.ie_actor_is_company_owner_v1(org,user_id) LIMIT 1;
 PERFORM set_config('request.jwt.claim.sub',boss::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',boss,'role','authenticated')::text,true);
 IF app_private.work_ask_day_v1(org,'2027-02-01')<>'2027-02-15' OR app_private.work_ask_day_v1(org,'2027-01-01')<>'2027-01-11'
  THEN RAISE EXCEPTION 'Lịch gia hạn'; END IF;
 IF app_private.org_work_flag_v1(org,'autogen') THEN RAISE EXCEPTION 'Bật mặc định'; END IF;
 a:=public.get_org_work_settings_v1(org);
 a:=public.set_org_work_settings_v1(org,'{"flags":{"autogen":true,"postpone":true,"renewal_ask":true,"overdue_close":true,"turnover":true,
   "cleaning_portal":true,"ai_review":true,"collection":true,"repair":true,"residence":true,"arrival":true,"network":true,"meter":true,"reservation":true,
   "deposit":true,"sale_info":true,"decor":true},"decor_mode":"BUILDING_MANAGER"}',(a->>'version')::bigint);
 SELECT x.* INTO STRICT c FROM public.contracts x JOIN public.rooms r ON r.id=x.room_id
 WHERE x.organization_id=org AND x.status='ACTIVE' AND x.actual_end_date IS NULL AND x.expected_move_out_date IS NULL AND x.deleted_at IS NULL
  AND r.deleted_at IS NULL AND NOT app_private.building_excluded_v1(r.building_id) AND x.end_date>=app_private.work_ask_day_v1(org,x.end_date)
  AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=x.id)
  AND NOT EXISTS(SELECT 1 FROM public.contracts v WHERE v.parent_contract_id=x.id)
 ORDER BY x.end_date DESC LIMIT 1;
 t:=app_private.work_ask_day_v1(org,c.end_date);
 PERFORM app_private.work_renewals_v1(org,t);
 PERFORM app_private.work_renewals_v1(org,t);
 SELECT s.job_id INTO STRICT j FROM public.job_sources s JOIN public.jobs jj ON jj.id=s.job_id
  WHERE s.organization_id=org AND s.source_ref_id=c.id AND s.source_type='RENEWAL_ASK'
   AND jj.deadline=(t+time '17:00') AT TIME ZONE 'Asia/Ho_Chi_Minh';
 BEGIN
   UPDATE public.jobs SET status='COMPLETED' WHERE id=j;
   RAISE EXCEPTION 'Bỏ qua hợp đồng';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 PERFORM app_private.work_renewals_v1(org,app_private.org_next_workday_v1(org,c.end_date+1));
 IF EXISTS(SELECT 1 FROM public.job_sources WHERE source_type='OVERDUE_CLOSE' AND source_ref_id=c.id) THEN RAISE EXCEPTION 'Trùng chốt'; END IF;
 UPDATE public.contracts SET expected_move_out_date=d+4 WHERE id=c.id;
 IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=j AND status='COMPLETED' AND system_close_reason='MOVE_OUT_NOTICE') THEN RAISE EXCEPTION 'Không tự đóng'; END IF;
 RAISE NOTICE 'Đạt lịch tháng 1, tháng 2, chống trùng, quá hạn và báo trả';
 SELECT r.building_id INTO h FROM public.rooms r WHERE r.id=c.room_id;
 INSERT INTO public.rooms(building_id,name,rent_price,deposit_amount,organization_id,status) VALUES(h,'QA-'||left(gen_random_uuid()::text,7),1000,1000,org,'AVAILABLE') RETURNING id INTO rid;
 INSERT INTO public.cleaning_crews(organization_id,code,display_name) VALUES(org,'QA','Nhóm thử') RETURNING id INTO crew;
 INSERT INTO public.building_duties(organization_id,building_id,manager_user_id,cleaning_crew_id,updated_by)
  VALUES(org,h,boss,crew,boss) ON CONFLICT(building_id) DO UPDATE SET manager_user_id=boss,cleaning_crew_id=crew;
 PERFORM app_private.turnover_clean_open_v1(org,'qa:'||rid,rid,rid,h,d,now(),'{}','QA');
 SELECT job_id INTO STRICT j FROM public.job_sources WHERE source_key='qa:'||rid;
 a:=public.crew_link_v1(org,crew,true); tok:=a->>'token';
 SET LOCAL ROLE anon;
 a:=public.crew_work_v1(tok,'list');
 IF public.crew_work_v1(tok,'upcoming')::text ~ '(price|phone|contract|customer|tenant)' THEN RAISE EXCEPTION 'Dữ liệu sắp tới'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a) v WHERE v->>'id'=j::text)
   OR a::text ~ '(price|phone|contract|customer|tenant)' THEN RAISE EXCEPTION 'Phạm vi cổng'; END IF;
 BEGIN
   PERFORM public.crew_work_v1(tok,'photo',gen_random_uuid()); RAISE EXCEPTION 'Sai việc';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.crew_work_v1(tok,'photo',j); RAISE EXCEPTION 'Cấp đường ảnh qua vai ẩn danh'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RESET ROLE;
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 SET LOCAL ROLE service_role;
 path:=public.crew_work_v1(tok,'photo',j)->>'path';
 RESET ROLE;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',boss,'role','authenticated')::text,true);
 SET LOCAL ROLE anon;
 BEGIN
   INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('cleaning-evidence','other/'||gen_random_uuid(), '{"size":100,"mimetype":"image/jpeg"}');
   RAISE EXCEPTION 'Sai đường ảnh';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RESET ROLE;
 INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('cleaning-evidence',path,'{"size":100,"mimetype":"image/jpeg"}');
 SET LOCAL ROLE anon;
 PERFORM public.crew_work_v1(tok,'issue',j,path,'Quạt hỏng');
 RESET ROLE;
 PERFORM app_private.work_crew_repairs_v1(org,app_private.org_next_workday_v1(org,d));
 PERFORM app_private.work_crew_repairs_v1(org,app_private.org_next_workday_v1(org,d));
 IF (SELECT count(*) FROM public.job_sources WHERE source_type='CREW_REPAIR' AND source_ref_id=j)<>1 THEN RAISE EXCEPTION 'Sửa sau vệ sinh'; END IF;
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 SET LOCAL ROLE service_role;
 path:=public.crew_work_v1(tok,'photo',j)->>'path';
 RESET ROLE;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',boss,'role','authenticated')::text,true);
 INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('cleaning-evidence',path,'{"size":100,"mimetype":"image/jpeg"}');
 SET LOCAL ROLE anon;
 PERFORM public.crew_work_v1(tok,'finish',j,path);
 PERFORM public.crew_work_v1(tok,'finish',j,path);
 RESET ROLE;
 PERFORM public.crew_link_v1(org,crew,false);
 BEGIN PERFORM public.crew_work_v1(tok,'list'); RAISE EXCEPTION 'Link chưa thu hồi'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM app_private.work_rooms_v1(org,app_private.org_next_workday_v1(org,d));
 PERFORM app_private.work_rooms_v1(org,app_private.org_next_workday_v1(org,d));
 IF (SELECT count(*) FROM public.jobs x JOIN public.job_sources s ON s.job_id=x.id WHERE s.source_type='DECOR' AND x.room_id=rid)<>1 THEN RAISE EXCEPTION 'Decor'; END IF;
 PERFORM app_private.work_other_v1(org,app_private.org_next_workday_v1(org,d));
 PERFORM app_private.work_other_v1(org,app_private.org_next_workday_v1(org,d));
 a:=app_private.job_autogen_run_v1(org,now());
 IF a::text LIKE '%"error"%' THEN RAISE EXCEPTION 'Quét %',a; END IF;
 RAISE NOTICE 'Đạt link, giới hạn dữ liệu, chống gọi lặp, thu hồi, decor và quét nguồn';
 -- 6 việc khác nguồn, 5 xong, không dùng số phút làm trọng số.
 t:='2027-02-15';
 a:=public.work_record_v1(org,'rules',jsonb_build_object('day','2027-01-25','rev',0,'choice','trial','people',jsonb_build_array(u),'threshold',60));
 IF (SELECT count(*) FROM app_private.work_blocks_v1(org,u,t,(t+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') WHERE kind='break' AND span=90)<>1
  THEN RAISE EXCEPTION 'Sai giờ nghỉ'; END IF;
 IF has_function_privilege('authenticated','public.v5_apply_lock_adjustments(date)','EXECUTE')
    OR has_function_privilege('anon','public.v5_apply_lock_adjustments(date)','EXECUTE') THEN
   RAISE EXCEPTION 'Tab cũ còn gọi được điều chỉnh lương';
 END IF;
 -- Chỉ dựng dấu giả trong khối con. Không lưu toạ độ, không chạm dữ liệu ngoài DEMO.
 BEGIN
   SET LOCAL session_replication_role=replica;
   INSERT INTO public.invoices(organization_id,user_id,contract_id,building_id,room_id,billing_month,due_date,created_at,deleted_at)
     SELECT c.organization_id,u,gen_random_uuid(),h,rid,to_char(t,'YYYY-MM'),t,
       (t+time '10:00'+(i%15)*interval '1 minute') AT TIME ZONE 'Asia/Ho_Chi_Minh',
       (t+time '15:00') AT TIME ZONE 'Asia/Ho_Chi_Minh' FROM generate_series(0,39) i;
   SET LOCAL session_replication_role=origin;
   IF (SELECT sum(span) FROM app_private.work_blocks_v1(org,u,t,(t+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
         WHERE 'crm_invoices'=ANY(proof)) IS DISTINCT FROM 15 THEN RAISE EXCEPTION 'Tính theo số tờ thay vì ô'; END IF;
   RAISE SQLSTATE 'ZX801';
 EXCEPTION WHEN SQLSTATE 'ZX801' THEN NULL;
 END;
 BEGIN
   SET LOCAL session_replication_role=replica;
   INSERT INTO app_private.gps_checkin_pings(organization_id,user_id,device_ref,external_id,payload_hash,slot_at,recorded_at,
     fix_status,nearest_building_id,nearest_distance_m,accuracy_m,coords_purged_at)
     SELECT c.organization_id,u,rid,repeat(md5(rid::text||i),2),repeat('a',64),ts,ts,'fresh',rid,30,15,now()
     FROM generate_series(0,11) i
     CROSS JOIN LATERAL (SELECT (t+time '09:00'+i*interval '15 minutes') AT TIME ZONE 'Asia/Ho_Chi_Minh' ts) stamp;
   SET LOCAL session_replication_role=origin;
   IF (SELECT sum(span) FROM app_private.work_blocks_v1(org,u,t,(t+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
          WHERE 'gps'=ANY(proof)) IS DISTINCT FROM 180 THEN RAISE EXCEPTION 'Thiếu ô có vị trí'; END IF;
   RAISE SQLSTATE 'ZX802';
 EXCEPTION WHEN SQLSTATE 'ZX802' THEN NULL;
 END;
 RAISE NOTICE 'Đạt 40 tờ một ô, ba giờ có mặt và đóng lệnh V5 cũ';
 INSERT INTO app_private.work_evening(org,person,day,buildings) VALUES(org,u,t,ARRAY[h]);
 IF (SELECT sum(span) FROM app_private.work_blocks_v1(org,u,t,(t+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))<>360 THEN RAISE EXCEPTION 'Tối đi thu'; END IF;
 PERFORM app_private.work_gaps_v1(org,u,t,(t+time '16:00') AT TIME ZONE 'Asia/Ho_Chi_Minh');
 IF NOT EXISTS(SELECT 1 FROM app_private.work_gaps v WHERE v.org='dddd0000-0000-4000-8000-000000000001'::uuid AND v.person=u AND v.day=t) THEN RAISE EXCEPTION 'Không hỏi trống'; END IF;
 PERFORM app_private.work_score_v1(org,u,t);
 SELECT to_jsonb(w) INTO a FROM app_private.work_scores w WHERE w.org='dddd0000-0000-4000-8000-000000000001'::uuid AND w.person=u AND day=t;
 SELECT count(*) INTO rev_test FROM app_private.work_outcomes_v1(org,u,d) WHERE result='DONE';
 FOR i IN 1..6 LOOP
  INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,deadline,status,completion_time)
   VALUES(u,org,'QA ngày '||i,u,(CASE WHEN i<6 THEN d ELSE t END+time '17:00') AT TIME ZONE 'Asia/Ho_Chi_Minh',CASE WHEN i<6 THEN 'COMPLETED' ELSE 'IN_PROGRESS' END,
    CASE WHEN i<6 THEN (d+time '10:00') AT TIME ZONE 'Asia/Ho_Chi_Minh' END) RETURNING id INTO j;
 END LOOP;
 PERFORM app_private.work_score_v1(org,u,t);
 SELECT to_jsonb(w) INTO z FROM app_private.work_scores w WHERE w.org='dddd0000-0000-4000-8000-000000000001'::uuid AND w.person=u AND day=t;
 IF (z->>'jobs')::int-(a->>'jobs')::int<>1 OR (SELECT count(*) FROM app_private.work_outcomes_v1(org,u,d) WHERE result='DONE')-rev_test<>5 OR (z->>'abandoned')::int-(a->>'abandoned')::int<>1 THEN
  RAISE EXCEPTION 'Kết quả ngày'; END IF;
 IF app_private.work_is_live_v1(u,t) OR (z->>'mode')<>'trial' THEN RAISE EXCEPTION 'Tác động lương thật'; END IF;
 PERFORM app_private.work_pay_v1(u,t,true);
 INSERT INTO public.job_deadline_changes(organization_id,job_id,seq,old_deadline,new_deadline,reason_group,reason_text,actor_id,kind)
  VALUES(org,j,1,now(),now()+interval '1 day','QA','Không liên lạc được',u,'POSTPONE') RETURNING id INTO con;
 PERFORM app_private.work_queue_reasons_v1();
 UPDATE app_private.work_ai_queue SET queued_at=now()-interval '1 day' WHERE ref=con;
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO rid;
 SET LOCAL ROLE service_role;
 a:=public.work_ai_claim_v1(rid);
 IF a->>'kind' IS DISTINCT FROM 'reason' OR NOT public.work_ai_finish_v1((a->>'id')::uuid,(a->>'lease')::uuid,
   '{"result":{"verdict":"can_xem","note":"Chưa có thời gian hẹn"},"model":"test"}') THEN RAISE EXCEPTION 'Không chấm được lý do'; END IF;
 RESET ROLE;
 IF NOT EXISTS(SELECT 1 FROM public.job_deadline_changes WHERE id=con AND ai_verdict='can_xem' AND owner_decision IS NULL)
   THEN RAISE EXCEPTION 'Không để riêng quyết định chủ'; END IF;
 PERFORM public.work_record_v1(org,'rules',jsonb_build_object('day','2027-02-16','rev',1,'choice','trial','people',jsonb_build_array(u),'threshold',45,'starts',555,'ends',1065,'standards','{"decor":100}'::jsonb));
 IF (SELECT sum(span) FROM app_private.work_blocks_v1(org,u,t+1,(t+2)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))<>510 THEN RAISE EXCEPTION 'Đổi giờ theo ngày'; END IF;
 RAISE NOTICE 'Đạt AI lý do tách khỏi quyết định của chủ';
 a:=public.work_book_v1(org,d,u);
 IF a->>'person'<>u::text THEN RAISE EXCEPTION 'Bảng ngày'; END IF;
 PERFORM set_config('request.jwt.claim.sub',u::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
 BEGIN PERFORM public.work_book_v1(org,d,boss); RAISE EXCEPTION 'Xem phần người khác'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.work_record_v1(org,'appeal',jsonb_build_object('day',t,'note','QA'));
 BEGIN PERFORM public.work_record_v1(org,'appeal',jsonb_build_object('day',t,'note','QA'));RAISE EXCEPTION 'Gửi hai lần'; EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 RAISE NOTICE 'Đạt chấm ngày, thời gian nghỉ, báo trống, thu tối, quyền người xem, giải trình và cách ly lương thử';
 PERFORM set_config('request.jwt.claim.sub',boss::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',boss,'role','authenticated')::text,true);
 t:='2027-03-01';
 BEGIN
   PERFORM public.work_record_v1(org,'rules',jsonb_build_object('day',t,'rev',2,'choice','live','people',jsonb_build_array(u),'threshold',60));
   RAISE EXCEPTION 'Bật thiếu xác nhận';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM public.work_record_v1(org,'rules',jsonb_build_object('day',t,'rev',2,'choice','live','confirmed',true,'people',jsonb_build_array(u),'threshold',60));
 IF app_private.work_is_live_v1(u,t) IS NOT TRUE THEN RAISE EXCEPTION 'Không xác định đúng ngày bắt đầu'; END IF;
 INSERT INTO app_private.work_scores(org,person,day,rev,mode,jobs,done,postponed,abandoned,factor,gap,private_minutes,minutes,evening_pending)
 VALUES(org,u,t,3,'live',6,5,0,1,app_private.work_day_factor_v1(6,1),0,0,390,false);
 IF app_private.work_streak_v1(u,t) IS DISTINCT FROM 'break' THEN RAISE EXCEPTION 'Không đứt chuỗi'; END IF;
 INSERT INTO public.salary_attendance_day(organization_id,user_id,work_date,status) VALUES(org,u,t,'ticked');
 a:=app_private.work_pay_v1(u,t,false);
 z:=app_private.v5_month_money_for_user_v1(u,t);
 IF round((a->>'equivalent')::numeric*600) IS DISTINCT FROM 500::numeric THEN RAISE EXCEPTION 'Không quy đổi 5/6'; END IF;
 IF (z->>'configured')='false' THEN
   IF (a->>'amount') IS NOT NULL OR (z->>'attend_amount')::numeric<>0 THEN RAISE EXCEPTION 'Công ty chưa cấu hình'; END IF;
   INSERT INTO public.salary_bonus_rules(user_id,organization_id,rules) VALUES(boss,org,'{"system_v5":{},"attendance_v5":{"budget":6000000,"soft_floor":{"amount":3000000,"min_days":1}},"streak_v5":{"budget":0}}')
     ON CONFLICT DO NOTHING;
   UPDATE public.salary_bonus_rules SET rules=rules||'{"system_v5":{},"attendance_v5":{"budget":6000000,"soft_floor":{"amount":3000000,"min_days":1}},"streak_v5":{"budget":0}}'::jsonb
    WHERE organization_id=org AND user_id=boss;
   a:=app_private.work_pay_v1(u,t,false);
   z:=app_private.v5_month_money_for_user_v1(u,t);
 END IF;
 IF (a->>'amount')::numeric IS DISTINCT FROM round(6000000::numeric/(a->>'n')::numeric*5/6) THEN RAISE EXCEPTION 'Công thức 5/6'; END IF;
 IF (z->>'attend_amount')::numeric IS DISTINCT FROM (a->>'amount')::numeric THEN RAISE EXCEPTION 'Lệch tổng ngày'; END IF;
 RAISE NOTICE 'Đạt 5/6, đứt chuỗi, không cho bật thiếu xác nhận, khớp tổng V5, có cấu hình %',z->'configured';
END $qa$;

-- Kiểm tra việc giữ chỗ riêng sau khi xong các phép tính lương phía trên.
DO $giu$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  boss uuid := app_private.job_system_actor_v1(org);
  toa uuid;
  phong uuid;
  giu uuid;
  viec uuid;
  viec_moi uuid;
  hd uuid;
  han date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  hom_nay date;
  qua_han date := app_private.org_next_workday_v1(org, han + 1);
  thu_bay date;
BEGIN
  SELECT max(han-i) INTO hom_nay FROM generate_series(1,366) i WHERE app_private.org_is_workday_v1(org,han-i);
  SELECT b.id INTO STRICT toa FROM public.buildings b WHERE b.organization_id=org AND b.deleted_at IS NULL
   AND NOT coalesce(b.is_virtual,false) AND NOT app_private.building_excluded_v1(b.id) ORDER BY b.id LIMIT 1;
  SELECT c.id INTO STRICT hd FROM public.contracts c WHERE c.organization_id=org AND c.deleted_at IS NULL LIMIT 1;
  INSERT INTO public.rooms(building_id,name,rent_price,deposit_amount,organization_id,status)
    VALUES(toa,'QA-'||left(gen_random_uuid()::text,7),1000,1000,org,'AVAILABLE') RETURNING id INTO phong;
  INSERT INTO public.room_reservations(organization_id,building_id,room_id,customer_hint,created_by,idempotency_key,payload_hash)
    VALUES(org,toa,phong,'Khách thử',boss,'qa-hold-'||phong,md5(phong::text)) RETURNING id INTO giu;
  PERFORM app_private.work_other_v1(org,hom_nay);
  IF EXISTS(SELECT 1 FROM public.job_sources WHERE source_ref_id=giu) THEN RAISE EXCEPTION 'Không được nhắc khi chưa có hạn'; END IF;

  -- Trước lúc vá đã có việc mang mã không ngày, máy phải tiếp tục theo dõi đúng việc ấy qua cả ngày hết hạn.
  UPDATE public.room_reservations SET hold_until=han WHERE id=giu;
  viec := app_private.work_spawn_v1(org,'RESERVATION','hold:'||giu,giu,toa,phong,'giu_cho','Nhắc giữ chỗ',hom_nay,0);
  PERFORM app_private.work_other_v1(org,hom_nay);
  PERFORM app_private.work_other_v1(org,han);
  PERFORM app_private.work_other_v1(org,han);
  PERFORM app_private.work_other_v1(org,qua_han);
  IF (SELECT count(*) FROM public.job_sources WHERE source_ref_id=giu)<>1
     OR NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=viec AND status='IN_PROGRESS') THEN
    RAISE EXCEPTION 'Đóng sớm hoặc sinh lại việc giữ chỗ đang mở';
  END IF;

  -- Dùng giờ máy chủ do trigger đóng dấu, kể cả lúc chạy kiểm trước 7 giờ Việt Nam.
  UPDATE public.jobs SET status='COMPLETED' WHERE id=viec;
  UPDATE public.job_sources SET state='DONE' WHERE job_id=viec;
  PERFORM app_private.work_other_v1(org,han);
  IF (SELECT count(*) FROM public.job_sources WHERE source_ref_id=giu)<>1 THEN RAISE EXCEPTION 'Xong rồi lại nhắc trong ngày'; END IF;
  UPDATE public.jobs SET status='IN_PROGRESS' WHERE id=viec;
  PERFORM app_private.work_other_v1(org,han);
  IF NOT EXISTS(SELECT 1 FROM public.job_sources WHERE job_id=viec AND state='OPEN')
     OR (SELECT count(*) FROM public.job_sources WHERE source_ref_id=giu)<>1 THEN RAISE EXCEPTION 'Không dùng lại việc vừa mở'; END IF;
  UPDATE public.jobs SET status='COMPLETED' WHERE id=viec;
  UPDATE public.job_sources SET state='DONE' WHERE job_id=viec;
  PERFORM app_private.work_other_v1(org,qua_han);
  SELECT s.job_id INTO STRICT viec_moi FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id
   WHERE s.source_ref_id=giu AND s.state='OPEN' AND s.source_key='hold:'||giu||':'||qua_han
     AND a.title LIKE 'Giữ chỗ đã quá hạn%';

  UPDATE public.room_reservations SET status='CONVERTED',converted_contract_id=hd WHERE id=giu;
  PERFORM app_private.work_other_v1(org,qua_han);
  IF EXISTS(SELECT 1 FROM public.job_sources WHERE source_ref_id=giu AND state='OPEN') THEN RAISE EXCEPTION 'Ký rồi vẫn nhắc'; END IF;

  IF app_private.org_is_workday_v1(org, han) THEN
    -- Trigger đóng dấu thời gian thật. Chạy trong ngày hiện tại để phân biệt máy đóng với chủ bấm đóng.
    INSERT INTO public.room_reservations(organization_id,building_id,room_id,customer_hint,created_by,idempotency_key,payload_hash,hold_until)
      VALUES(org,toa,phong,'Khách thử',boss,'qa-extend-'||phong,md5(phong::text),han-1) RETURNING id INTO giu;
    PERFORM app_private.work_other_v1(org,han);
    SELECT job_id INTO STRICT viec_moi FROM public.job_sources WHERE source_ref_id=giu AND state='OPEN';
    UPDATE public.room_reservations SET hold_until=qua_han+20 WHERE id=giu;
    PERFORM app_private.work_other_v1(org,han);
    IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=viec_moi AND status='COMPLETED' AND system_close_reason='SOURCE_GONE'
      AND (completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=han) THEN RAISE EXCEPTION 'Gia hạn nhưng việc chưa đóng hôm nay'; END IF;
    UPDATE public.room_reservations SET hold_until=han-1 WHERE id=giu;
    PERFORM app_private.work_other_v1(org,han);
    PERFORM app_private.work_other_v1(org,han);
    IF (SELECT count(*) FROM public.job_sources WHERE source_ref_id=giu AND state='OPEN' AND job_id<>viec_moi)<>1
       OR (SELECT count(*) FROM public.job_sources WHERE source_ref_id=giu)<>2
      THEN RAISE EXCEPTION 'Rút lại gia hạn thiếu việc hoặc có hai việc'; END IF;
    UPDATE public.room_reservations SET status='CANCELLED' WHERE id=giu;
    PERFORM app_private.work_other_v1(org,han);
  ELSE
    RAISE NOTICE 'Hôm nay công ty nghỉ, bỏ qua ca gia hạn rồi rút hạn';
  END IF;

  SELECT x::date INTO STRICT thu_bay FROM generate_series(date '2027-03-01',date '2027-05-31',interval '1 day') x
   WHERE extract(dow FROM x)=6 AND app_private.org_is_workday_v1(org,x::date)
     AND app_private.org_next_workday_v1(org,x::date+1)=x::date+2 LIMIT 1;
  INSERT INTO public.room_reservations(organization_id,building_id,room_id,customer_hint,created_by,idempotency_key,payload_hash,hold_until)
    VALUES(org,toa,phong,'Khách thử',boss,'qa-mon-'||phong,md5(phong::text),thu_bay+2) RETURNING id INTO giu;
  PERFORM app_private.work_other_v1(org,thu_bay);
  IF (SELECT count(*) FROM public.job_sources WHERE source_ref_id=giu AND state='OPEN')<>1
    THEN RAISE EXCEPTION 'Thứ Bảy cần nhắc giữ chỗ đến hạn thứ Hai'; END IF;
  PERFORM app_private.work_other_v1(org,thu_bay+1);
  SELECT s.job_id INTO STRICT viec FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id
   WHERE s.source_ref_id=giu AND s.state='OPEN' AND a.title LIKE 'Kiểm tra giữ chỗ sắp hết%';
  UPDATE public.room_reservations SET status='CANCELLED' WHERE id=giu;
  PERFORM app_private.work_other_v1(org,thu_bay+1);
  IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=viec AND system_close_reason='SOURCE_GONE') THEN RAISE EXCEPTION 'Nhả rồi vẫn nhắc'; END IF;
  RAISE NOTICE 'Đạt giữ chỗ tới khi ký hoặc nhả, quá hạn, ngày nghỉ, Xong và mở lại, gia hạn rồi rút hạn';
END $giu$;
