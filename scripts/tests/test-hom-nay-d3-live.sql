-- Chỉ TEST. Chạy bằng test-env:thu-sql, mặc định ROLLBACK. Không ghi dữ liệu thật.
SET LOCAL statement_timeout = '90s';
DO $test$
DECLARE
 org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
 owner_id uuid;
 other_id uuid;
 c public.contracts%ROWTYPE;
 rid uuid;
 e public.contract_exit_cases%ROWTYPE;
 r jsonb;
 tid uuid;
 v_key text;
 s public.job_sources%ROWTYPE;
 d date;
 ask public.jobs%ROWTYPE;
 needed boolean;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM test_env.danh_dau WHERE ref='hzulujxgonszuleqticb') THEN RAISE EXCEPTION 'Chỉ TEST'; END IF;
 SELECT user_id INTO STRICT owner_id FROM public.organization_memberships m JOIN auth.users u ON m.user_id=u.id WHERE m.organization_id=org
   AND u.email='demo.chunha@username.ihomecrm.local' AND m.status='ACTIVE' AND app_private.ie_actor_is_company_owner_v1(org,m.user_id) LIMIT 1;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true),
   set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','iss','https://qa-test.supabase.co/auth/v1')::text,true);
 d:=public.org_today_v1(org);
 SELECT a.* INTO c FROM public.contracts a JOIN public.rooms b ON b.id=a.room_id
  WHERE a.organization_id=org AND a.status IN ('ACTIVE','EXTENDED') AND a.actual_end_date IS NULL
   AND public.can_access_building(b.building_id) AND public.can_do_on_building('contracts','edit',b.building_id)
   AND a.start_date<=d AND NOT app_private.building_excluded_v1(b.building_id)
   AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases x WHERE x.contract_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM public.contract_terminations x WHERE x.contract_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM public.contracts x WHERE x.id<>a.id AND x.room_id=a.room_id AND x.status IN ('ACTIVE','EXTENDED'))
   AND NOT EXISTS(SELECT 1 FROM public.contract_meter_boundary_sets x WHERE x.contract_id=a.id AND x.kind='MOVE_OUT')
   ORDER BY a.created_at DESC LIMIT 1;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Thiếu hợp đồng demo'; END IF;
 IF app_private.turnover_notice_sync_v1(c.id) <> 'off' THEN RAISE EXCEPTION 'Công tắc mặc định'; END IF;
 r:=public.get_org_work_settings_v1(org);
 PERFORM public.set_org_work_settings_v1(org,'{"flags":{"autogen":true,"turnover":true}}'::jsonb,(r->>'version')::bigint);
 v_key:='contract:'||c.id;
 UPDATE public.contracts SET expected_move_out_date=d+5 WHERE id=c.id RETURNING * INTO c;
 INSERT INTO public.contract_move_out_notice_events(organization_id,contract_id,actor_id,previous_date,new_date,reason,contract_updated_at)
   VALUES(org,c.id,owner_id,NULL,d+5,'QA',c.updated_at);
 SELECT * INTO STRICT s FROM public.job_sources WHERE organization_id=org AND source_type='CLEAN_ROOM' AND source_key=v_key;
 IF s.job_id IS NOT NULL OR s.planned_on IS DISTINCT FROM d+5 OR s.state<>'PLANNED' THEN RAISE EXCEPTION 'Lập lịch'; END IF;
 UPDATE public.contracts SET expected_move_out_date=d+8 WHERE id=c.id;
 PERFORM app_private.turnover_notice_sync_v1(c.id);
 IF NOT EXISTS(SELECT 1 FROM public.job_sources WHERE id=s.id AND planned_on=d+8 AND job_id IS NULL) THEN RAISE EXCEPTION 'Đổi ngày'; END IF;
 UPDATE public.contracts SET expected_move_out_date=NULL WHERE id=c.id;
 PERFORM app_private.turnover_notice_sync_v1(c.id);
 IF NOT EXISTS(SELECT 1 FROM public.job_sources WHERE id=s.id AND state='CANCELLED') THEN RAISE EXCEPTION 'Hủy báo trả'; END IF;
 UPDATE public.contracts SET expected_move_out_date=d+3 WHERE id=c.id RETURNING * INTO c;
 PERFORM app_private.turnover_notice_sync_v1(c.id);
 IF NOT EXISTS(SELECT 1 FROM public.job_sources WHERE id=s.id AND state='PLANNED' AND planned_on=d+3) THEN RAISE EXCEPTION 'Báo lại'; END IF;
 RAISE NOTICE 'Đạt báo trả, đổi ngày, hủy, báo lại';
 SELECT b.id INTO STRICT rid FROM public.rooms b WHERE b.organization_id=org AND b.id<>c.room_id AND NOT app_private.building_excluded_v1(b.building_id) LIMIT 1;
 BEGIN
   INSERT INTO public.salary_holidays(organization_id,holiday_date,user_id,name)
     SELECT org,d+i,owner_id,'QA ngày nghỉ' FROM generate_series(0,5) i ON CONFLICT DO NOTHING;
   INSERT INTO public.contract_transfers(organization_id,contract_id,transfer_type,status,old_room_id,new_room_id,user_id,transfer_date,approved_at)
     VALUES(org,c.id,'ROOM_CHANGE','COMPLETED',rid,c.room_id,owner_id,d,now()) RETURNING id INTO tid;
   PERFORM public.confirm_contract_return_v1(org,c.id,c.updated_at,'qa:'||gen_random_uuid(),d,'NATURAL_EXPIRY','DEFERRED',NULL,NULL,'QA nghỉ lễ dài');
   SET CONSTRAINTS z60_turnover_exit_jobs IMMEDIATE;
   SELECT * INTO STRICT e FROM public.contract_exit_cases WHERE contract_id=c.id;
   PERFORM app_private.job_autogen_turnover_v1(org,now());
   IF (SELECT count(*) FROM app_private.turnover_pending_events WHERE organization_id=org AND ref_id IN (tid,e.id))<>2
     OR EXISTS(SELECT 1 FROM public.job_sources WHERE organization_id=org AND source_key IN (v_key,'transfer:'||tid) AND job_id IS NOT NULL)
     THEN RAISE EXCEPTION 'Sai lịch ngày nghỉ'; END IF;
   PERFORM app_private.job_autogen_turnover_v1(org,app_private.org_next_workday_v1(org,d)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh');
   IF EXISTS (SELECT 1 FROM app_private.turnover_pending_events WHERE organization_id=org AND ref_id IN (tid,e.id))
     OR (SELECT count(*) FROM public.job_sources WHERE organization_id=org AND source_key IN (v_key,'transfer:'||tid) AND job_id IS NOT NULL)<>2
     THEN RAISE EXCEPTION 'Sót việc sau đợt nghỉ dài'; END IF;
   RAISE EXCEPTION 'Bỏ dữ liệu ngày nghỉ' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RAISE NOTICE 'Đạt ngày nghỉ dài, chuyển và trả phòng chỉ sinh việc vào ngày làm';
 INSERT INTO public.contract_transfers(organization_id,contract_id,transfer_type,status,old_room_id,new_room_id,user_id,transfer_date,approved_at)
 VALUES(org,c.id,'ROOM_CHANGE','COMPLETED',rid,c.room_id,owner_id,d,now()) RETURNING id INTO tid;
 IF NOT EXISTS(SELECT 1 FROM public.job_sources x JOIN public.jobs j ON x.job_id=j.id
   WHERE x.organization_id=org AND x.source_key='transfer:'||tid AND j.room_id=rid AND j.held_reason='UNASSIGNED') THEN RAISE EXCEPTION 'Chuyển phòng không dọn phòng cũ'; END IF;
 IF app_private.turnover_transfer_ensure_v1(tid,now())<>'clean_exists' THEN RAISE EXCEPTION 'Trùng việc chuyển'; END IF;
 RAISE NOTICE 'Đạt chuyển phòng và gọi lặp';
 FOREACH needed IN ARRAY ARRAY[true,false] LOOP
  BEGIN
   PERFORM public.confirm_contract_return_v2(org,c.id,c.updated_at,'qa:'||gen_random_uuid(),d,'EARLY_RETURN','DEFERRED',NULL,NULL,
     'QA sang nhượng, chỉ trong ROLLBACK','{"early_reason":"SELF_FOUND"}'::jsonb);
   SET CONSTRAINTS z60_turnover_exit_jobs IMMEDIATE;
   SELECT * INTO STRICT e FROM public.contract_exit_cases WHERE contract_id=c.id;
   IF EXISTS (SELECT 1 FROM public.job_sources WHERE id=s.id AND job_id IS NOT NULL) THEN RAISE EXCEPTION 'Dọn khi chưa hỏi'; END IF;
   UPDATE public.jobs j SET assignee_id=owner_id,held_reason=NULL,held_at=NULL
    FROM public.job_sources x WHERE x.source_type='ASK_CLEAN_PASS' AND x.source_ref_id=e.id AND x.job_id=j.id
      AND x.state='OPEN' RETURNING j.* INTO STRICT ask;
   BEGIN
    UPDATE public.jobs SET status='COMPLETED' WHERE id=ask.id;
    RAISE EXCEPTION 'Không chặn Xong thiếu câu trả lời';
   EXCEPTION
    WHEN SQLSTATE '55000' THEN
     IF to_regprocedure('app_private.work_action_guard_v1()') IS NOT NULL THEN RAISE; END IF;
    WHEN SQLSTATE 'PT409' THEN
     IF SQLERRM <> 'Mở Sổ ngày để xử lý đúng nghiệp vụ' THEN RAISE; END IF;
   END;
   BEGIN
    PERFORM public.decide_turnover_clean_v1(ask.id,needed,ask.updated_at-interval '1 second');
    RAISE EXCEPTION 'Không chặn phiên bản cũ';
   EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
   PERFORM public.decide_turnover_clean_v1(ask.id,needed,ask.updated_at);
   PERFORM app_private.turnover_exit_ensure_v1(e.id,now());
   IF NOT EXISTS (SELECT 1 FROM public.job_sources x JOIN public.jobs j ON j.id=x.job_id
     WHERE x.job_id=ask.id AND x.state='DONE' AND j.status='COMPLETED' AND (x.meta->>'needs_cleaning')::boolean=needed)
     OR NOT EXISTS (SELECT 1 FROM public.job_sources WHERE id=s.id AND
       ((needed AND state='OPEN' AND job_id IS NOT NULL) OR (NOT needed AND state='CANCELLED' AND job_id IS NULL)))
     THEN RAISE EXCEPTION 'Sai kết quả sang nhượng %',needed; END IF;
   BEGIN
    PERFORM public.decide_turnover_clean_v1(ask.id,NOT needed,ask.updated_at);
    RAISE EXCEPTION 'Cho trả lời hai lần';
   EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
   RAISE EXCEPTION 'Bỏ dữ liệu mô phỏng' USING ERRCODE='Z0010';
  EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 END LOOP;
 RAISE NOTICE 'Đạt sang nhượng, trả lời Có và Không, không dọn sớm, không đóng tay';
 PERFORM public.confirm_contract_return_v1(org,c.id,c.updated_at,'qa:'||gen_random_uuid(),d,'NATURAL_EXPIRY','DEFERRED',NULL,NULL,'QA kiểm trả phòng, chỉ trong ROLLBACK');
 SET CONSTRAINTS z60_turnover_exit_jobs IMMEDIATE;
 SELECT * INTO STRICT e FROM public.contract_exit_cases WHERE contract_id=c.id;
 IF NOT EXISTS (SELECT 1 FROM public.job_sources x JOIN public.jobs j ON x.job_id=j.id
   WHERE x.id=s.id AND x.state='OPEN' AND j.room_id=c.room_id AND j.held_reason='UNASSIGNED') THEN RAISE EXCEPTION 'Không nhận lại dòng dự kiến'; END IF;
 IF app_private.turnover_exit_ensure_v1(e.id,now())<>'clean_exists' THEN RAISE EXCEPTION 'Trùng việc trả'; END IF;
 r:=app_private.job_autogen_run_v1(org,now());
 IF r#>>'{TURNOVER,errors}' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'Quét bù lỗi %',r->'TURNOVER'; END IF;
 RAISE NOTICE 'Đạt thanh lý, gọi lặp và quét lại';
 IF has_function_privilege('anon','public.cancel_contract_exit_case_v1(uuid,bigint,text)','EXECUTE')
    OR has_table_privilege('authenticated','app_private.contract_exit_cancellations','SELECT')
    OR has_function_privilege('authenticated','app_private.turnover_notice_sync_v1(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Sai quyền'; END IF;
 SELECT user_id INTO STRICT other_id FROM public.organization_memberships m
   WHERE m.organization_id=org AND m.status='ACTIVE' AND NOT app_private.ie_actor_is_company_owner_v1(org,m.user_id) LIMIT 1;
 BEGIN
   PERFORM set_config('request.jwt.claim.sub',other_id::text,true),
      set_config('request.jwt.claims',jsonb_build_object('sub',other_id,'role','authenticated')::text,true);
   PERFORM public.cancel_contract_exit_case_v1(e.id,e.version,'Người không phải chủ');
   RAISE EXCEPTION 'Chưa chặn người không phải chủ';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   r:=public.get_org_work_settings_v1(org);
   PERFORM public.set_org_work_settings_v1(org,'{"flags":{"turnover":false}}'::jsonb,(r->>'version')::bigint);
   PERFORM public.cancel_contract_exit_case_v1(e.id,e.version,'Đang tắt');
   RAISE EXCEPTION 'Chưa chặn khi tắt';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   PERFORM public.cancel_contract_exit_case_v1(e.id,e.version+1,'Kiểm phiên bản');
   RAISE EXCEPTION 'Nhận nhầm phiên bản';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 BEGIN
   PERFORM public.cancel_contract_exit_case_v1(e.id,e.version,'   ');
   RAISE EXCEPTION 'Thiếu lý do';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 BEGIN
   UPDATE public.contracts SET expected_move_out_date=d+7 WHERE id=c.id;
   PERFORM public.cancel_contract_exit_case_v1(e.id,e.version,'Phải từ chối sau khi sửa');
   RAISE EXCEPTION 'Nhận nhầm hồ sơ đã đổi';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN
   UPDATE public.contract_exit_cases SET state='CANCELLED',version=version+1 WHERE id=e.id;
   RAISE EXCEPTION 'Cho đổi sang CANCELLED trực tiếp';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   DELETE FROM public.contract_exit_cases WHERE id=e.id;
   RAISE EXCEPTION 'Cho xoá trực tiếp';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   INSERT INTO app_private.contract_exit_settlement_drafts(case_id,payload,version,created_by,updated_by)
    VALUES(e.id,'{}',1,owner_id,owner_id);
   PERFORM public.cancel_contract_exit_case_v1(e.id,e.version,'Hồ sơ có bản nháp');
   RAISE EXCEPTION 'Chưa chặn khi đã có nháp';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 RAISE NOTICE 'Đạt kiểm tra quyền, công tắc, phiên bản, lý do, thay đổi hợp đồng, bản nháp';
 PERFORM public.cancel_contract_exit_case_v1(e.id,e.version,'Huỷ ca thử nghiệm');
 IF NOT EXISTS (SELECT 1 FROM public.contracts a WHERE a.id=c.id AND a.status=c.status AND actual_end_date IS NULL)
   OR EXISTS(SELECT 1 FROM public.contract_exit_cases WHERE contract_id=c.id)
   OR NOT EXISTS(SELECT 1 FROM app_private.contract_exit_cancellations WHERE case_id=e.id AND snapshot->>'state'='CANCELLED')
   OR EXISTS(SELECT 1 FROM app_private.contract_exit_cancel_gate)
   OR EXISTS(SELECT 1 FROM public.contract_meter_boundary_sets WHERE contract_id=c.id AND kind='MOVE_OUT')
   OR EXISTS(SELECT 1 FROM app_private.customer_residence_events WHERE source_key LIKE 'contract_exit_cases:'||e.id||':%')
   OR NOT EXISTS(SELECT 1 FROM public.job_sources x JOIN public.jobs j ON j.id=x.job_id
      WHERE x.id=s.id AND x.state='CANCELLED' AND j.system_close_reason='EXIT_CANCELLED')
   OR NOT EXISTS(SELECT 1 FROM public.job_sources x WHERE x.source_key=v_key AND x.state='PLANNED' AND x.job_id IS NULL)
   THEN RAISE EXCEPTION 'Chưa khôi phục đúng'; END IF;
 BEGIN
   DELETE FROM app_private.contract_exit_cancellations WHERE case_id=e.id;
   RAISE EXCEPTION 'Sổ huỷ phải bất biến';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 SELECT * INTO c FROM public.contracts WHERE id=e.contract_id;
 PERFORM public.confirm_contract_return_v1(org,c.id,c.updated_at,'qa:'||gen_random_uuid(),d,'NATURAL_EXPIRY','DEFERRED',NULL,NULL,'QA trả phòng lần sau');
 IF NOT EXISTS (SELECT 1 FROM public.contract_exit_cases WHERE contract_id=c.id AND id<>e.id) THEN RAISE EXCEPTION 'Không thể trả lại'; END IF;
 RAISE NOTICE 'Đạt huỷ, lưu trữ, khôi phục, trả lại';
END
$test$;
