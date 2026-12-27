-- Chạy trong ROLLBACK trên TEST, chỉ với nhóm và ảnh giả của DEMO.
DO $test$
DECLARE
 o constant uuid:='dddd0000-0000-4000-8000-000000000001';
 u uuid; h uuid; a uuid; c uuid; r uuid; dest text; t timestamptz; first_run text; again text;
 j public.zalo_send_queue; z uuid; bind_id uuid; batch uuid;
BEGIN
 IF to_regclass('test_env.danh_dau') IS NULL THEN RAISE EXCEPTION 'Chỉ TEST'; END IF;
 t:=(public.org_today_v1(o)+time '16:00') AT TIME ZONE 'Asia/Ho_Chi_Minh';
 SELECT m.user_id,b.id INTO STRICT u,h FROM public.organization_memberships m JOIN public.buildings b ON b.organization_id=m.organization_id
 WHERE m.organization_id=o AND m.status='ACTIVE' AND b.deleted_at IS NULL AND NOT app_private.ie_actor_is_company_owner_v1(o,m.user_id)
   AND app_private.duty_can_view_v1(m.user_id,b.id) LIMIT 1;
 INSERT INTO public.zalo_accounts(organization_id,user_id,name,status,zalo_uid)
 VALUES(o,u,'QA nhắc việc','connected','889922110000999') RETURNING id INTO a;
 INSERT INTO public.zalo_conversations(organization_id,user_id,account_id,thread_type,thread_id,peer_name)
 VALUES(o,u,a,'group','111222333','QA không gửi') RETURNING id INTO c;
 dest:=encode(sha256(convert_to(concat_ws('|',o,a,'889922110000999',c,'111222333'),'UTF8')),'hex');
 INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,building,state)
 VALUES(o,u,'photo',gen_random_uuid(),public.org_today_v1(o)-7,h,'done') RETURNING id INTO r;
 IF app_private.work_ai_manager_reminder_v1(dest,t) IS DISTINCT FROM 'nothing_pending'
   THEN RAISE EXCEPTION 'Nhắc cả ảnh ngoài bảy ngày'; END IF;
 UPDATE app_private.work_ai_queue SET work_day=work_day+1 WHERE id=r;
 IF app_private.work_ai_manager_reminder_v1(dest,t-interval '1 minute') IS DISTINCT FROM 'outside_window'
    OR app_private.work_ai_manager_reminder_v1(dest,t+interval '10 minutes') IS DISTINCT FROM 'outside_window'
    OR app_private.work_ai_manager_reminder_v1('sai',t) IS DISTINCT FROM 'target_unavailable'
    THEN RAISE EXCEPTION 'Không chặn sai giờ hoặc sai đích'; END IF;
 UPDATE public.zalo_accounts SET status='disconnected' WHERE id=a;
 IF app_private.work_ai_manager_reminder_v1(dest,t) IS DISTINCT FROM 'target_unavailable' THEN RAISE EXCEPTION 'Nick ngắt kết nối'; END IF;
 UPDATE public.zalo_accounts SET status='connected' WHERE id=a;
 first_run:=app_private.work_ai_manager_reminder_v1(dest,t);
 again:=app_private.work_ai_manager_reminder_v1(dest,t);
 IF first_run IS DISTINCT FROM 'queued' OR again IS DISTINCT FROM 'duplicate'
    OR (SELECT count(*) FROM public.zalo_send_queue WHERE organization_id=o AND conversation_id=c AND account_id=a
      AND payload->>'thread_id'='111222333' AND payload->>'body' LIKE '%https://chillhome.io.vn/my-day%' AND status='queued')<>1
    THEN RAISE EXCEPTION 'Không xếp đúng một tin. Hai lượt % %',first_run,again; END IF;
 -- Ảnh vẫn nằm trong cửa sổ vào ngày hôm sau. Chỉ khóa ngày gửi được phép chặn.
 UPDATE app_private.work_ai_queue SET work_day=public.org_today_v1(o) WHERE id=r;
 SELECT * INTO STRICT j FROM public.zalo_send_queue WHERE conversation_id=c;
 IF NOT app_private.work_ai_manager_admit_v1(j,t)
   OR app_private.work_ai_manager_admit_v1(j,t+interval '10 minutes')
   OR app_private.work_ai_manager_admit_v1(j,t+interval '1 day')
   THEN RAISE EXCEPTION 'Không chặn đúng giờ khi chờ kết nối'; END IF;
 UPDATE public.zalo_accounts SET zalo_uid='9999999' WHERE id=a;
 IF app_private.work_ai_manager_admit_v1(j,t) THEN RAISE EXCEPTION 'Đổi UID vẫn gửi'; END IF;
 UPDATE public.zalo_accounts SET zalo_uid='889922110000999' WHERE id=a;
 UPDATE app_private.work_ai_queue SET manager_note='Chỉ góp ý' WHERE id=r;
 IF app_private.work_ai_manager_reminder_v1(dest,t) IS DISTINCT FROM 'nothing_pending' THEN RAISE EXCEPTION 'Đã góp ý vẫn nhắc'; END IF;
 IF app_private.work_ai_manager_admit_v1(j,t) THEN RAISE EXCEPTION 'Đã giải quyết trong khi chờ vẫn gửi'; END IF;
 BEGIN
   UPDATE public.zalo_send_queue SET provider_started_at=clock_timestamp() WHERE id=j.id;
   RAISE EXCEPTION 'Không chặn hàng đợi' USING ERRCODE='22023';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN
   IF SQLERRM NOT LIKE 'Đã dừng tin nhắc%' THEN RAISE; END IF;
 END;
 INSERT INTO app_private.work_ai_accounts(account,org,manager,changed_by)
 VALUES(a,o,u,u) RETURNING binding INTO bind_id;
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type)
 VALUES(o,u,c,a,'in','Có việc','text') RETURNING id INTO z;
 INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,account,binding,state)
 VALUES(o,u,'zalo',gen_random_uuid(),public.org_today_v1(o),a,bind_id,'done') RETURNING id INTO batch;
 INSERT INTO app_private.work_ai_suggestions(queued,org,actor,account,binding,source,title,reason)
 VALUES(batch,o,u,a,bind_id,z,'Việc TEST','Chỉ TEST');
 IF NOT app_private.work_ai_manager_admit_v1(j,t) THEN RAISE EXCEPTION 'Bỏ sót khi chỉ có Zalo'; END IF;
 UPDATE public.zalo_messages SET hidden_at=now() WHERE id=z;
 IF app_private.work_ai_manager_admit_v1(j,t) THEN RAISE EXCEPTION 'Nhắc cả tin ẩn'; END IF;
 UPDATE public.zalo_messages SET hidden_at=NULL WHERE id=z;
 UPDATE app_private.work_ai_accounts SET binding=gen_random_uuid() WHERE account=a;
 IF app_private.work_ai_manager_admit_v1(j,t) THEN RAISE EXCEPTION 'Nhắc sau khi đổi người phụ trách'; END IF;
 IF has_function_privilege('authenticated','app_private.work_ai_manager_reminder_v1(text,timestamptz)','execute')
   OR has_function_privilege('service_role','app_private.work_ai_manager_reminder_v1(text,timestamptz)','execute') THEN RAISE EXCEPTION 'Lộ hàm'; END IF;
END $test$;
