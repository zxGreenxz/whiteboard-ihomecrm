-- TEST trong ROLLBACK. Chỉ dùng vai DEMO và tin nhắn mô phỏng, không gọi dịch vụ AI.
DO $test$
DECLARE
 org_id constant uuid:='dddd0000-0000-4000-8000-000000000001';
 owner_id uuid; m uuid; h uuid; sess uuid; a uuid; c uuid; p uuid; d date:=public.org_today_v1(org_id);
 b jsonb; f jsonb; r jsonb; n uuid; suggestion uuid; x integer; gap interval;
 rented uuid; empty_room uuid; media_conv uuid; batch_binding uuid; directory jsonb; batch jsonb;
 sources int; media_sources int; kind_list text[]:='{}'; sources_total int:=0; try_id uuid;
 worker_uid constant text:='90909090909090909';
 chat_grant uuid; op text; repair_id uuid; repair_msg uuid; media_tip uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau WHERE ref='hzulujxgonszuleqticb') THEN RAISE EXCEPTION 'Chỉ TEST'; END IF;
 SELECT u.id INTO STRICT owner_id FROM auth.users u JOIN public.organization_memberships mm ON mm.user_id=u.id
  WHERE u.email='demo.chunha@username.ihomecrm.local' AND mm.organization_id=org_id AND mm.status='ACTIVE';
 SELECT u.id INTO STRICT m FROM auth.users u JOIN public.organization_memberships mm ON mm.user_id=u.id
  WHERE u.email='demo.quanly@username.ihomecrm.local' AND mm.organization_id=org_id AND mm.status='ACTIVE'
    AND NOT app_private.ie_actor_is_company_owner_v1(org_id,u.id);
 -- Bản sao TEST có thể mang theo lượt đang chờ của công ty khác. Gạt chúng trong giao dịch này để worker giả chỉ nhận lượt DEMO.
 UPDATE app_private.work_ai_queue SET state='cancelled' WHERE org<>org_id AND state IN ('pending','running');
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_board_v1(org_id,d,7);
 IF (b->>'owner')::boolean IS NOT TRUE OR (b#>>'{settings,zalo}')::boolean THEN RAISE EXCEPTION 'Công tắc mặc định'; END IF;
 r:=public.work_ai_action_v1(org_id,'settings',jsonb_build_object('timeline',true,'photos',true,'zalo',true,'revision',b->'revision'));
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'settings',jsonb_build_object('timeline',true,'photos',true,'zalo',true,'revision',b->'revision'));
   RAISE EXCEPTION 'Cho đổi cũ';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 RESET ROLE;
 IF has_function_privilege('authenticated','public.work_ai_claim_v1(uuid)','EXECUTE') OR has_function_privilege('anon','public.work_ai_board_v1(uuid,date,integer)','EXECUTE')
    OR has_table_privilege('authenticated','app_private.work_ai_suggestions','SELECT') THEN RAISE EXCEPTION 'Quyền'; END IF;
 IF app_private.work_ai_day_v1(org_id,m,d)->'events' IS NULL THEN RAISE EXCEPTION 'Thiếu dòng thời gian'; END IF;
 BEGIN
   SET LOCAL session_replication_role=replica;
   INSERT INTO public.meter_readings(organization_id,user_id,recorded_by,meter_type,reading_date,current_reading,created_at)
     VALUES (org_id,owner_id,m,'ELECTRICITY',d,21,(d+time '14:05') AT TIME ZONE 'Asia/Ho_Chi_Minh'),
            (org_id,m,NULL,'WATER',d,11,(d+time '14:20') AT TIME ZONE 'Asia/Ho_Chi_Minh');
   SET LOCAL session_replication_role=origin;
   IF NOT (app_private.work_ai_day_v1(org_id,m,d)->'events' @>
       '[["14:05","crm_meter_readings"],["14:20","crm_meter_readings"]]'::jsonb)
     THEN RAISE EXCEPTION 'Sai người ghi hoặc giờ ghi chỉ số'; END IF;
   RAISE SQLSTATE 'ZX803';
 EXCEPTION WHEN SQLSTATE 'ZX803' THEN NULL;
 END;
 RAISE NOTICE 'Đạt bảng tổng hợp, cờ, kiểm phiên bản và lịch trình';
 IF has_function_privilege('authenticated','public.work_ai_zalo_contacts_v1(uuid,uuid,text,uuid,jsonb)','EXECUTE')
    OR has_function_privilege('anon','public.work_ai_zalo_contacts_v1(uuid,uuid,text,uuid,jsonb)','EXECUTE')
    OR has_table_privilege('authenticated','app_private.work_ai_zalo_rooms','SELECT') THEN
   RAISE EXCEPTION 'Lộ danh bạ riêng của worker';
 END IF;
 -- Đặt mã tạm cho hai phòng DEMO trong cùng tòa. Tất cả thay đổi bị hủy bởi test-env:thu-sql.
 SELECT bld.id,rr.id,free.id INTO STRICT h,rented,empty_room
 FROM public.buildings bld
 JOIN public.rooms rr ON rr.building_id=bld.id AND rr.organization_id=org_id AND rr.deleted_at IS NULL
 JOIN public.rooms free ON free.building_id=bld.id AND free.organization_id=org_id AND free.deleted_at IS NULL
 WHERE bld.organization_id=org_id AND bld.deleted_at IS NULL AND NOT bld.is_virtual AND public.can_access_building(bld.id)
   AND app_private.duty_can_view_v1(m,bld.id) AND NOT app_private.building_excluded_v1(bld.id)
   AND (SELECT count(*) FROM public.contracts ct WHERE ct.room_id=rr.id AND ct.organization_id=org_id
          AND ct.deleted_at IS NULL AND ct.status='ACTIVE' AND ct.start_date<=public.vn_local_date(now()-interval '15 minutes'))=1
   AND NOT EXISTS(SELECT 1 FROM public.contracts ct WHERE ct.room_id=free.id AND ct.organization_id=org_id
          AND ct.deleted_at IS NULL AND ct.status='ACTIVE')
 ORDER BY bld.id,rr.id,free.id LIMIT 1;
 UPDATE public.buildings SET name='999TEST',street_address='999/1 Kiểm Thử, Phường A' WHERE id=h AND organization_id=org_id;
 UPDATE public.rooms SET name=CASE WHEN id=rented THEN 'G01' ELSE '202' END
   WHERE id IN (rented,empty_room) AND organization_id=org_id;
 UPDATE public.building_duties SET manager_user_id=m WHERE building_id=h AND organization_id=org_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu phân công DEMO'; END IF;
 INSERT INTO public.zalo_accounts(organization_id,user_id,name,status,zalo_uid)
   VALUES(org_id,owner_id,'QA nội bộ','connected',worker_uid) RETURNING id INTO a;
 INSERT INTO public.zalo_labels(organization_id,user_id,account_id,label_id,name) VALUES
   (org_id,owner_id,a,81,'999TEST'),(org_id,owner_id,a,82,'999/1 Kiểm Thử'),(org_id,owner_id,a,83,'Nhãn khác');
 INSERT INTO public.zalo_conversations(organization_id,user_id,peer_name,account_id,thread_id,thread_type,label_ids,is_sale_partner)
 SELECT org_id,owner_id,'QA '||i,a,i::text,CASE WHEN i=3 THEN 'group' ELSE 'user' END,
   CASE i WHEN 2 THEN '[82]' WHEN 4 THEN '[81,83]' WHEN 5 THEN '[]' WHEN 9 THEN '[83]' ELSE '[81]' END::jsonb,i=10
 FROM generate_series(1,11) i;
 SELECT id INTO STRICT c FROM public.zalo_conversations WHERE account_id=a AND thread_id='1';
 SELECT id INTO STRICT media_conv FROM public.zalo_conversations WHERE account_id=a AND thread_id='2';
 SELECT jsonb_agg(jsonb_build_object('thread',i::text,'label',CASE i WHEN 2 THEN 82 WHEN 9 THEN 83 ELSE 81 END,
   'tag',CASE i WHEN 2 THEN '999/1 Kiểm Thử' WHEN 9 THEN 'Nhãn khác' ELSE '999TEST' END,
   'room',CASE i WHEN 6 THEN '202' WHEN 7 THEN '404' ELSE 'G01' END,
   'building',CASE WHEN i=8 THEN '998TEST' ELSE '999TEST' END,
   'alias',CASE i WHEN 6 THEN 'QA 202-999TEST' WHEN 7 THEN 'QA 404-999TEST' WHEN 8 THEN 'QA G01-998TEST'
                   WHEN 11 THEN NULL ELSE 'QA G01-999TEST' END)) INTO directory FROM generate_series(1,11) i;
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type)
 SELECT org_id,owner_id,v.id,a,'in','Không thuộc phạm vi','text' FROM public.zalo_conversations v
 WHERE v.account_id=a AND v.id NOT IN (c,media_conv);
 SET LOCAL ROLE authenticated;
 r:=public.work_ai_action_v1(org_id,'assign',jsonb_build_object('account',a,'manager',m,'revision',r->'revision'));
 RESET ROLE;
 IF a=ANY(app_private.work_ai_blocked_account_ids_v1()) IS NOT FALSE THEN RAISE EXCEPTION 'Chủ không đọc được'; END IF;
 SET LOCAL ROLE service_role;
 IF public.work_ai_zalo_contacts_v1(gen_random_uuid(),a,worker_uid,NULL,NULL)<>'{}'::jsonb
   OR public.work_ai_zalo_contacts_v1(org_id,a,'000',NULL,NULL)<>'{}'::jsonb THEN RAISE EXCEPTION 'Sai công ty hoặc sai nick'; END IF;
 batch_binding:=(public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,NULL,NULL)->>'binding')::uuid;
 IF batch_binding IS NULL THEN RAISE EXCEPTION 'Thiếu lượt gán'; END IF;
 b:=public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
 IF b->>'matched' IS DISTINCT FROM '2' OR b->>'added' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'Nhận sai liên hệ %',b; END IF;
 RESET ROLE;
 IF NOT EXISTS(SELECT 1 FROM public.zalo_conversations WHERE id=c AND work_alias='QA G01-999TEST' AND work_building='999TEST')
   OR NOT EXISTS(SELECT 1 FROM public.zalo_conversations WHERE account_id=a AND thread_id='11' AND work_alias IS NULL AND work_building='999TEST')
   OR EXISTS(SELECT 1 FROM app_private.work_ai_zalo_rooms WHERE account=a AND conversation NOT IN (c,media_conv)) THEN
   RAISE EXCEPTION 'Phân loại danh bạ và phạm vi AI lẫn nhau';
 END IF;
 RAISE NOTICE 'Đạt thẻ mã, thẻ địa chỉ, chặn nhóm, nhiều nhãn, không nhãn, phòng trống, sai tòa, thiếu tên và nhãn khác';
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at,created_at)
   SELECT org_id,owner_id,c,a,'in','QA dọn phòng '||i,'text',CASE WHEN i=27 THEN now() END,
     CASE WHEN i=27 THEN now()-interval '10 days' ELSE now() END FROM generate_series(1,27) i;
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at,created_at,hidden_at,status)
   VALUES(org_id,owner_id,c,a,'out','QA quản lý trả lời','text',now(),now(),NULL,'delivered'),
         (org_id,owner_id,c,a,'in','Ẩn','text',now(),now(),now(),'delivered'),
         (org_id,owner_id,c,a,'in','Trước lúc giao','text',now()-interval '1 minute',now(),NULL,'delivered'),
         (org_id,owner_id,c,a,'in','Tương lai','text',NULL,now()+interval '1 minute',NULL,'delivered'),
         (org_id,owner_id,c,a,'in','Thất bại','text',NULL,now(),NULL,'failed'),
         (org_id,owner_id,c,a,'in','   ','text',NULL,now(),NULL,'delivered'),
         (org_id,owner_id,c,a,'in','Tệp','file',NULL,now(),NULL,'delivered');
 PERFORM set_config('request.jwt.claim.sub',m::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',m,'role','authenticated')::text,true);
 -- Giữ quyền chat cấp công ty suốt cả hai lần gán. Khi chuyển nick, phải chặn ngay cả người còn quyền này.
 IF NOT public.zalo_can('view',org_id) THEN
   INSERT INTO public.authorization_scopes(organization_id,scope_type) VALUES(org_id,'ORGANIZATION') ON CONFLICT DO NOTHING;
   INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,scope_mode,reason)
     SELECT org_id,mm.id,'chat_zalo.view','ALLOW','ORGANIZATION','QA ROLLBACK kiểm chuyển nick'
     FROM public.organization_memberships mm WHERE mm.user_id=m AND mm.organization_id=org_id AND mm.status='ACTIVE'
     RETURNING id INTO STRICT chat_grant;
   INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
     SELECT org_id,chat_grant,sc.id FROM public.authorization_scopes sc WHERE sc.organization_id=org_id AND sc.scope_type='ORGANIZATION';
 END IF;
 SET LOCAL ROLE authenticated;
 IF NOT public.zalo_can('view',org_id) OR (public.zalo_set_conversation_flags(c,true)).work_alias IS DISTINCT FROM 'QA G01-999TEST'
   THEN RAISE EXCEPTION 'Quản lý được giao nick chưa đọc được hội thoại'; END IF;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'assign',jsonb_build_object('account',a,'manager',m,'revision',r->'revision'));
   RAISE EXCEPTION 'Nhân viên tự gán';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 b:=public.work_ai_action_v1(org_id,'zalo','{}');
 IF b->>'added'<>'2' OR public.work_ai_action_v1(org_id,'zalo','{}')->>'added'<>'0' THEN RAISE EXCEPTION 'Lô không đúng %',b; END IF;
 RESET ROLE;
 IF (SELECT count(*) FROM app_private.work_ai_seen WHERE account=a)<>27 THEN RAISE EXCEPTION 'Sót hoặc thừa tin'; END IF;
 FOR x IN 1..2 LOOP
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   SET LOCAL ROLE service_role;
   f:=public.work_ai_claim_v1(n);
   IF f IS NULL OR f->>'kind'<>'zalo' OR public.work_ai_claim_v1(n) IS NOT NULL THEN RAISE EXCEPTION 'Không giữ lượt riêng'; END IF;
   SELECT count(*) FILTER(WHERE (j->>'i')::int>0) INTO sources FROM jsonb_array_elements(f#>'{input,messages}') j;
   IF sources NOT IN (2,25) OR NOT EXISTS(SELECT FROM jsonb_array_elements(f#>'{input,messages}') j
       WHERE j->>'i'='0' AND j->>'side'='out' AND j->>'body'='QA quản lý trả lời')
     OR EXISTS(SELECT FROM jsonb_array_elements(f#>'{input,messages}') j
       WHERE j->>'building' IS DISTINCT FROM '999TEST' OR j->>'room' IS DISTINCT FROM 'G01'
       OR j->>'kind' IS DISTINCT FROM 'text' OR j->>'time' IS NULL
       OR NOT (j->>'side'='in' AND j->>'body' LIKE 'QA dọn phòng %'
         OR j->>'side'='out' AND j->>'body'='QA quản lý trả lời' AND j->>'i'='0')) THEN
     RAISE EXCEPTION 'Sai mốc, ngữ cảnh, phòng hoặc tin nguồn';
   END IF;
   sources_total:=sources_total+sources;
   IF public.work_ai_finish_v1((f->>'id')::uuid,gen_random_uuid(),'{}') THEN RAISE EXCEPTION 'Chấp nhận sai lượt'; END IF;
   IF NOT public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,
      '{"provider":"mock","model":"qa","result":{"items":[{"i":1,"title":"QA kiểm tra khoá cửa","why":"Báo hư"},{"i":0,"title":"Chỉ là ngữ cảnh","why":"Ảo"},{"i":98,"title":"Không có tin nguồn","why":"Ảo"}]}}') THEN RAISE EXCEPTION 'Không lưu được'; END IF;
   RESET ROLE;
 END LOOP;
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_board_v1(org_id,d,7);
 IF sources_total<>27 OR public.work_ai_unread_v1(org_id)<>1 OR jsonb_array_length(b->'suggestions')<>1 OR (b->>'owner')::boolean THEN RAISE EXCEPTION 'Trùng gợi ý'; END IF;
 IF b#>>'{suggestions,0,building_id}' IS DISTINCT FROM h::text OR b#>>'{suggestions,0,room}' IS DISTINCT FROM 'G01'
   OR b#>>'{suggestions,0,contact_alias}' IS DISTINCT FROM 'QA G01-999TEST'
   OR b#>>'{suggestions,0,title}' IS DISTINCT FROM '[999TEST · G01] QA kiểm tra khoá cửa'
   OR b#>>'{suggestions,0,source_day}' IS DISTINCT FROM d::text THEN RAISE EXCEPTION 'Sai tòa, phòng hoặc ngày'; END IF;
 suggestion:=(b#>>'{suggestions,0,id}')::uuid;
 -- Chỉ xác nhận gợi ý. Không tạo thêm phiếu, không đổi trạng thái việc, bấm lại không ghi trùng.
 BEGIN
   RESET ROLE;
   SELECT count(*) INTO x FROM public.jobs WHERE organization_id=org_id;
   SET LOCAL ROLE authenticated;
   IF public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion))->>'confirmed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Thiếu xác nhận'; END IF;
   IF public.work_ai_unread_v1(org_id)<>0 THEN RAISE EXCEPTION 'Vẫn còn chờ'; END IF;
   IF public.work_ai_board_v1(org_id,d,7)#>>'{suggestions,0,contact_alias}' IS NOT NULL
      THEN RAISE EXCEPTION 'Tên gợi nhớ còn hiện trong lịch sử'; END IF;
   IF public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion))->>'confirmed' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'Xác nhận lần hai'; END IF;
   BEGIN
     PERFORM public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion));
     RAISE EXCEPTION 'Tạo sau khi xác nhận thủ công';
   EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
   RESET ROLE;
   IF (SELECT count(*) FROM public.jobs WHERE organization_id=org_id)<>x OR NOT EXISTS(
      SELECT 1 FROM app_private.work_ai_suggestions WHERE id=suggestion AND state='confirmed'
        AND actor=m AND job IS NULL AND decided_at IS NOT NULL) THEN RAISE EXCEPTION 'Xác nhận đã tạo thêm việc'; END IF;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RAISE NOTICE 'Đạt xác nhận thủ công, lặp an toàn và chặn tạo lại';
 BEGIN
   b:=public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion));
   IF b->>'job' IS NULL OR public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion))->>'job' IS DISTINCT FROM b->>'job'
     THEN RAISE EXCEPTION 'Quản lý không tạo được việc hoặc tạo lặp'; END IF;
   RESET ROLE;
   IF NOT EXISTS(SELECT FROM public.jobs j WHERE j.id=(b->>'job')::uuid AND j.organization_id=org_id AND j.assignee_id=m
      AND j.building_id=h AND j.source_kind='SELF' AND j.title='[999TEST · G01] QA kiểm tra khoá cửa')
     THEN RAISE EXCEPTION 'Việc tự tạo của quản lý sai người hoặc tòa'; END IF;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion,'building',gen_random_uuid()));
   RAISE EXCEPTION 'Đổi tòa đã đối chiếu';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 BEGIN
   RESET ROLE;
   UPDATE public.zalo_conversations SET label_ids='[]' WHERE id=c AND account_id=a;
   SET LOCAL ROLE authenticated;
   IF public.work_ai_unread_v1(org_id)<>0 OR jsonb_array_length(public.work_ai_board_v1(org_id,d,7)->'suggestions')<>0 THEN
     RAISE EXCEPTION 'Gỡ thẻ nhưng vẫn xem được gợi ý'; END IF;
   FOREACH op IN ARRAY ARRAY['create','confirmed','resolved','ignored'] LOOP
     BEGIN
       PERFORM public.work_ai_action_v1(org_id,op,jsonb_build_object('id',suggestion,'reason','Đã gỡ thẻ'));
       RAISE EXCEPTION 'Thao tác % sau khi gỡ thẻ',op;
     EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
   END LOOP;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 BEGIN
   RESET ROLE;
   UPDATE public.zalo_messages SET hidden_at=now() WHERE id=(SELECT source FROM app_private.work_ai_suggestions WHERE id=suggestion);
   SET LOCAL ROLE authenticated;
   PERFORM public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Xác nhận từ tin ẩn';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(gen_random_uuid(),'confirmed',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Xác nhận qua công ty khác';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'ignored',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Bỏ qua không lý do';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'resolved',jsonb_build_object('id',suggestion));
   RESET ROLE;
   -- Tin đến có thể chỉ có created_at. Tách hai giờ để bắt lỗi lấy giờ tạo gợi ý.
   UPDATE public.zalo_messages SET sent_at=NULL,created_at=now()-interval '25 minutes'
     WHERE id=(SELECT source FROM app_private.work_ai_suggestions WHERE id=suggestion AND org=org_id);
   SET LOCAL ROLE authenticated;
   b:=public.work_ai_board_v1(org_id,d,7)#>'{suggestions,0}';
   IF b->>'state' IS DISTINCT FROM 'resolved'
      OR (b->>'reported_at')::timestamptz IS DISTINCT FROM now()-interval '25 minutes'
      OR (b->>'resolved_at')::timestamptz IS DISTINCT FROM now()
      THEN RAISE EXCEPTION 'Sai giờ khách báo hoặc giờ quản lý giải quyết'; END IF;
   RESET ROLE;
   UPDATE public.zalo_messages SET zalo_raw='{"ts":"1797775200000"}'
     WHERE id=(SELECT source FROM app_private.work_ai_suggestions WHERE id=suggestion AND org=org_id);
   SET LOCAL ROLE authenticated;
   IF (public.work_ai_board_v1(org_id,d,7)#>>'{suggestions,0,reported_at}')::timestamptz
      IS DISTINCT FROM to_timestamp(1797775200) THEN RAISE EXCEPTION 'Không dùng giờ tin gốc của Zalo'; END IF;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'ignored',jsonb_build_object('id',suggestion,'reason','Trùng việc'));
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RESET ROLE;
 -- Tin đến từ hội thoại thứ hai trong cùng phòng. Không đưa tệp gửi đi, tin ẩn hoặc nội dung hội thoại đầu vào lô.
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,media_url,hidden_at)
 SELECT org_id,owner_id,media_conv,a,CASE WHEN i=5 THEN 'out' ELSE 'in' END,'[QA]',kind,
        'https://fixture.invalid/'||i,CASE WHEN i=6 THEN now() END
 FROM unnest(ARRAY['image','voice','video','image','video','voice']) WITH ORDINALITY u(kind,i);
 SET LOCAL ROLE service_role;
 b:=public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
 IF b->>'added' IS DISTINCT FROM '2' OR public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory)->>'added' IS DISTINCT FROM '0'
   THEN RAISE EXCEPTION 'Quét nền sai số lô hoặc đọc lặp'; END IF;
 RESET ROLE;
 IF (SELECT count(*) FROM app_private.work_ai_seen WHERE account=a)<>31 THEN RAISE EXCEPTION 'Sai số tin sau quét media'; END IF;
 FOR x IN 1..2 LOOP
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   SET LOCAL ROLE service_role;
   f:=public.work_ai_claim_v1(n);
   IF f IS NULL OR f->>'kind' IS DISTINCT FROM 'zalo' THEN RAISE EXCEPTION 'Không nhận lô media'; END IF;
   batch:=f#>'{input,messages}';
   media_sources:=jsonb_array_length(batch);
   IF media_sources NOT IN (1,3) OR EXISTS(SELECT FROM jsonb_array_elements(batch) j
     WHERE j->>'kind' NOT IN ('image','voice','video') OR j->>'side' IS DISTINCT FROM 'in'
       OR coalesce(j->>'url','') !~ '^https://fixture[.]invalid/[1-4]$' OR (j->>'i')::int NOT BETWEEN 1 AND media_sources)
     THEN RAISE EXCEPTION 'Sai hình, tin thoại, video hoặc lẫn hội thoại'; END IF;
   kind_list:=kind_list||ARRAY(SELECT j->>'kind' FROM jsonb_array_elements(batch) j);
   -- Phản hồi cũ thiếu kết quả đọc media không được báo đã xử lý thành công.
   BEGIN
     IF public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,'{"result":{"items":[]}}') THEN
       RAISE EXCEPTION 'Đánh dấu thành công khi bỏ qua media'; END IF;
     RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
   EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
   IF media_sources=3 THEN
     try_id:=(f->>'id')::uuid;
     IF NOT public.work_ai_finish_v1(try_id,(f->>'lease')::uuid,
       '{"result":{"unreadable":[1],"items":[{"i":1,"title":"QA nguồn lỗi","why":"Không đọc được"},{"i":2,"title":"QA sửa vòi","why":"Vòi hỏng"}]}}')
       THEN RAISE EXCEPTION 'Không lưu được lô đọc thiếu'; END IF;
   ELSIF NOT public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,'{"result":{"unreadable":[],"items":[]}}')
     THEN RAISE EXCEPTION 'Không lưu được lô media'; END IF;
   RESET ROLE;
 END LOOP;
 IF (SELECT array_agg(k ORDER BY k) FROM unnest(kind_list) k) IS DISTINCT FROM ARRAY['image','image','video','voice']
   OR NOT EXISTS(SELECT FROM app_private.work_ai_queue WHERE id=try_id AND state='done' AND result @> '{"media":3,"unreadable":1,"count":1}')
   OR EXISTS(SELECT FROM app_private.work_ai_suggestions WHERE queued=try_id AND title LIKE '%QA nguồn lỗi')
   THEN RAISE EXCEPTION 'Sai thống kê hoặc gợi ý từ media lỗi'; END IF;
 -- Sau khi thử quét nền, hoàn tác cả khối để kiểm lại nút Thử lại trên đúng lô cũ bên dưới.
 BEGIN
   SELECT id INTO STRICT media_tip FROM app_private.work_ai_suggestions WHERE queued=try_id;
   UPDATE app_private.work_ai_queue SET reviewed_at=now()-interval '4 minutes' WHERE id=try_id;
   IF public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory)->>'added' IS DISTINCT FROM '0'
     THEN RAISE EXCEPTION 'Đọc lại media quá sớm'; END IF;
   UPDATE app_private.work_ai_queue SET reviewed_at=now()-interval '6 minutes' WHERE id=try_id;
   IF app_private.work_ai_enqueue_v1(org_id,d,'zalo',m)<>0
      OR app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||a,owner_id)<>0
      OR app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||gen_random_uuid(),m)<>0
     THEN RAISE EXCEPTION 'Đọc lại media ngoài lượt nền, sai quản lý hoặc nick'; END IF;
   BEGIN
     SET LOCAL ROLE authenticated;
     PERFORM public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',media_tip));
     RESET ROLE;
     IF app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||a,m)<>0
       THEN RAISE EXCEPTION 'Quét lại lô đã xác nhận'; END IF;
     RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
   EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
   BEGIN
     UPDATE app_private.work_ai_queue SET binding=gen_random_uuid() WHERE id=try_id;
     IF app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||a,m)<>0
       THEN RAISE EXCEPTION 'Đọc lại lô thuộc lần gán cũ'; END IF;
     RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
   EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
   SET LOCAL ROLE service_role;
   b:=public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
   RESET ROLE;
   IF b->>'added' IS DISTINCT FROM '1' OR NOT EXISTS(SELECT FROM app_private.work_ai_queue
     WHERE id=try_id AND state='pending' AND attempts=1 AND available_at<=now() AND lease IS NULL)
     THEN RAISE EXCEPTION 'Không đọc lại đúng lô media hoặc đặt lại số lần'; END IF;
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   f:=public.work_ai_claim_v1(n);
   IF (f->>'id')::uuid IS DISTINCT FROM try_id OR NOT public.work_ai_finish_v1(try_id,(f->>'lease')::uuid,
     '{"result":{"unreadable":[1],"items":[{"i":2,"title":"QA sửa vòi thêm lần nữa","why":"Vòi hỏng"}]}}')
     THEN RAISE EXCEPTION 'Không xử lý được lượt đọc lại media'; END IF;
   UPDATE app_private.work_ai_queue SET reviewed_at=now()-interval '6 minutes' WHERE id=try_id AND state='done' AND attempts=2;
   IF NOT FOUND OR app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||a,m)<>0
      OR (SELECT count(*) FROM app_private.work_ai_suggestions WHERE queued=try_id)<>1
     THEN RAISE EXCEPTION 'Lặp lần ba hoặc nhân đôi gợi ý media'; END IF;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RAISE NOTICE 'Đạt tự đọc lại media một lần, giữ số lượt và chặn gợi ý đã xác nhận, sai nick hoặc sai quản lý';
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_board_v1(org_id,d,7);
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(b->'suggestions') s WHERE s->>'title' LIKE '%QA sửa vòi'
   AND s->>'source_kind' IN ('voice','image','video')) THEN RAISE EXCEPTION 'Thiếu loại nguồn media trên bảng'; END IF;
 IF public.work_ai_action_v1(org_id,'retry_zalo',jsonb_build_object('id',try_id))->>'added' IS DISTINCT FROM '1'
   THEN RAISE EXCEPTION 'Không thử lại được lô thiếu'; END IF;
 RESET ROLE;
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
 f:=public.work_ai_claim_v1(n);
 IF (f->>'id')::uuid IS DISTINCT FROM try_id OR NOT public.work_ai_finish_v1(try_id,(f->>'lease')::uuid,
   '{"result":{"unreadable":[],"items":[{"i":1,"title":"QA sửa đèn","why":"Đèn hư"},{"i":2,"title":"QA sửa vòi lần 2","why":"Vòi hỏng"}]}}')
   THEN RAISE EXCEPTION 'Không hoàn tất lượt thử lại'; END IF;
 IF (SELECT count(*) FROM app_private.work_ai_suggestions WHERE queued=try_id)<>2
   OR NOT EXISTS(SELECT FROM app_private.work_ai_suggestions WHERE queued=try_id AND title LIKE '%QA sửa đèn')
   THEN RAISE EXCEPTION 'Thử lại thiếu hoặc nhân đôi gợi ý'; END IF;
 RAISE NOTICE 'Đạt tự quét, tách hội thoại, chia 4 tệp thành 2 lô, không dùng nguồn lỗi, thử lại không nhân đôi';
 -- Đọc lần đầu chưa có lời hẹn. Dùng thời gian nhận thay cho sent_at và tách khỏi tin của các ca trước.
 BEGIN
   UPDATE public.zalo_messages SET hidden_at=now() WHERE account_id=a AND conversation_id=c;
   UPDATE app_private.work_ai_accounts SET changed_at=now()-interval '15 minutes' WHERE account=a;
   INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,created_at)
     VALUES(org_id,owner_id,c,a,'in','Cống bị nghẹt, nước không thoát','text',now()-interval '12 minutes')
     RETURNING id INTO repair_msg;
   b:=public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   f:=public.work_ai_claim_v1(n);
   repair_id:=(f->>'id')::uuid;
   IF b->>'added' IS DISTINCT FROM '1' OR repair_id IS NULL OR jsonb_array_length(f#>'{input,messages}') IS DISTINCT FROM 1
     OR NOT public.work_ai_finish_v1(repair_id,(f->>'lease')::uuid,'{"result":{"items":[]}}')
     THEN RAISE EXCEPTION 'Không mô phỏng được lần đầu bỏ sót sửa chữa'; END IF;
   UPDATE app_private.work_ai_queue SET reviewed_at=now()-interval '6 minutes'
     WHERE id=repair_id AND state='done' AND attempts=1 AND result->>'count'='0' AND source_ids=ARRAY[repair_msg];
   IF NOT FOUND THEN RAISE EXCEPTION 'Không có lô nguồn sửa chữa'; END IF;
   INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at,hidden_at)
   VALUES(org_id,owner_id,media_conv,a,'out','Chiều anh ghé kiểm tra nhé','text',now()-interval '2 minutes',NULL),
         (org_id,owner_id,c,a,'out','Chiều anh ghé kiểm tra nhé','text',now()-interval '13 minutes',NULL),
         (org_id,owner_id,c,a,'out','Chiều anh ghé kiểm tra nhé','text',now()-interval '2 minutes',now());
   IF app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||a,m)<>0
     THEN RAISE EXCEPTION 'Ghép lời hẹn khác hội thoại, trước yêu cầu hoặc đã ẩn'; END IF;
   INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,created_at)
     VALUES(org_id,owner_id,c,a,'out','Chiều anh ghé kiểm tra nhé','text',now()-interval '2 minutes');
   BEGIN
     INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at)
       VALUES(org_id,owner_id,c,a,'out','Đã sửa xong rồi','text',now());
     IF app_private.work_ai_enqueue_v1(org_id,d,'zalo-live:'||a,m)<>0
       THEN RAISE EXCEPTION 'Đọc lại sửa chữa đã xong'; END IF;
     RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
   EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
   IF app_private.work_ai_enqueue_v1(org_id,d+7,'zalo-live:'||a,m)<>0
     THEN RAISE EXCEPTION 'Đọc lại sự cố ngoài bảy ngày'; END IF;
   b:=public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
   IF b->>'added' IS DISTINCT FROM '1' OR public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory)->>'added' IS DISTINCT FROM '0'
     THEN RAISE EXCEPTION 'Không đọc lại sự cố đúng một lần'; END IF;
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   f:=public.work_ai_claim_v1(n);
   IF (f->>'id')::uuid IS DISTINCT FROM repair_id OR NOT EXISTS(SELECT FROM jsonb_array_elements(f#>'{input,messages}') j
      WHERE j->>'i'='0' AND j->>'side'='out' AND j->>'body'='Chiều anh ghé kiểm tra nhé')
     OR NOT public.work_ai_finish_v1(repair_id,(f->>'lease')::uuid,
       '{"result":{"items":[{"i":1,"title":"QA kiểm tra thoát nước","why":"Có lời hẹn sửa"}]}}')
     THEN RAISE EXCEPTION 'Không nhận đúng sự cố và ngữ cảnh hẹn sửa'; END IF;
   IF NOT EXISTS(SELECT FROM app_private.work_ai_suggestions WHERE queued=repair_id AND source=repair_msg AND actor=m
       AND title='[999TEST · G01] QA kiểm tra thoát nước' AND state='new')
     OR NOT EXISTS(SELECT FROM app_private.work_ai_queue WHERE id=repair_id AND state='done' AND attempts=2)
     THEN RAISE EXCEPTION 'Thiếu gợi ý sửa chữa đúng người và nguồn'; END IF;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RAISE NOTICE 'Đạt đọc lại sự cố còn hẹn, chặn hẹn sai hội thoại, quá hạn và đã sửa xong';
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 IF jsonb_array_length(public.work_ai_board_v1(org_id,d,7)->'suggestions')<>0 THEN RAISE EXCEPTION 'Chủ thấy nội dung người khác'; END IF;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'retry_zalo',jsonb_build_object('id',try_id));
   RAISE EXCEPTION 'Chủ bấm thử lại của quản lý';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Chủ xác nhận thay quản lý';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 r:=public.work_ai_action_v1(org_id,'assign',jsonb_build_object('account',a,'manager',owner_id,'revision',r->'revision'));
 BEGIN
   PERFORM set_config('request.jwt.claim.sub',m::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',m,'role','authenticated')::text,true);
   IF public.zalo_can('view',org_id) IS NOT TRUE THEN RAISE EXCEPTION 'Thiếu đối chứng quyền chat'; END IF;
   BEGIN
     PERFORM public.zalo_set_conversation_flags(c,false);
     RAISE EXCEPTION 'Quản lý cũ còn lấy được hội thoại qua RPC ghim';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RESET ROLE;
 BEGIN
   PERFORM set_config('request.jwt.claim.sub',m::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',m,'role','authenticated')::text,true);
   IF public.work_ai_unread_v1(org_id)<>0 OR NOT a=ANY(app_private.work_ai_blocked_account_ids_v1()) OR jsonb_array_length(public.work_ai_board_v1(org_id,d,7)->'suggestions')>0 THEN RAISE EXCEPTION 'Còn xem nick cũ'; END IF;
   BEGIN
     PERFORM public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion));
     RAISE EXCEPTION 'Xác nhận từ gợi ý cũ';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   PERFORM public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Tạo từ gợi ý cũ';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 RAISE NOTICE 'Đạt 27 tin/2 lô, tin ẩn, chống trùng, chuyển nick, chặn sai người, bỏ qua có lý do';
 IF EXISTS(SELECT FROM public.zalo_conversations WHERE account_id=a AND (work_alias IS NOT NULL OR work_building IS NOT NULL))
   THEN RAISE EXCEPTION 'Còn tên gợi nhớ của lượt gán cũ'; END IF;
 -- Mô phỏng thời gian đã qua trước lúc đổi người phụ trách (now() đứng yên trong một giao dịch).
 UPDATE public.zalo_messages SET sent_at=now()-interval '1 minute' WHERE account_id=a;
 UPDATE public.building_duties SET manager_user_id=owner_id WHERE building_id=h AND organization_id=org_id;
 SET LOCAL ROLE service_role;
 BEGIN
   PERFORM public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
   RAISE EXCEPTION 'Chấp nhận lượt đồng bộ cũ';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 batch_binding:=(public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,NULL,NULL)->>'binding')::uuid;
 b:=public.work_ai_zalo_contacts_v1(org_id,a,worker_uid,batch_binding,directory);
 IF b->>'added' IS DISTINCT FROM '0' OR b->>'matched' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'Quét tin từ trước lần gán mới'; END IF;
 RESET ROLE;
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at)
   VALUES(org_id,owner_id,c,a,'in','QA đã giao chủ','text',now());
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_action_v1(org_id,'zalo','{}');
 IF b->>'added'<>'1' THEN RAISE EXCEPTION 'Đọc lại tin đã xử lý'; END IF;
 RESET ROLE;
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
 f:=public.work_ai_claim_v1(n);
 IF jsonb_array_length(f#>'{input,messages}') IS DISTINCT FROM 1 OR f#>>'{input,messages,0,body}' IS DISTINCT FROM 'QA đã giao chủ'
   THEN RAISE EXCEPTION 'Cấp sai tin cho chủ'; END IF;
 PERFORM public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,
   '{"provider":"mock","model":"qa","result":{"items":[{"i":1,"title":"QA kiểm tra quạt tầng 2","why":"Báo hư"}]}}');
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_board_v1(org_id,d,7);
 suggestion:=(b#>>'{suggestions,0,id}')::uuid;
 r:=public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion));
 IF r->>'job' IS NULL OR public.work_ai_action_v1(org_id,'create',jsonb_build_object('id',suggestion))->>'job' IS DISTINCT FROM r->>'job' THEN RAISE EXCEPTION 'Tạo việc không lặp an toàn'; END IF;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Ghi đè tạo nhanh';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 RESET ROLE;
 IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=(r->>'job')::uuid AND organization_id=org_id AND assignee_id=owner_id
    AND building_id=h AND source_kind='SELF' AND title='[999TEST · G01] QA kiểm tra quạt tầng 2') THEN
   RAISE EXCEPTION 'Sai người hoặc nguồn tự tạo'; END IF;
 RAISE NOTICE 'Đạt nhân viên xác nhận tạo, gọi lặp chỉ một việc';
 INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day) VALUES(org_id,m,'day',m,d-1);
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
 f:=public.work_ai_claim_v1(n);
 IF f IS NULL OR f->>'kind'<>'day' OR public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,'{}') THEN RAISE EXCEPTION 'Nhận kết quả rỗng'; END IF;
 UPDATE app_private.work_ai_queue SET available_at=now() WHERE id=(f->>'id')::uuid AND state='pending';
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
 f:=public.work_ai_claim_v1(n);
 IF f IS NULL OR NOT public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,'{"result":{"verdict":"insufficient","note":"Không đủ dữ liệu","action":"Bổ sung ảnh"}}') THEN RAISE EXCEPTION 'Thử lại'; END IF;
 RAISE NOTICE 'Đạt lịch trình, thiếu dữ liệu, thử lại sau lỗi';
 -- Nguồn AI lỗi liên tục: bốn lượt trải ra hơn 5 giờ rồi mới dừng. now() đứng yên trong giao dịch nên so được từng phút.
 INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day) VALUES(org_id,m,'day',m,d-2) RETURNING id INTO p;
 FOREACH gap IN ARRAY ARRAY['5 minutes','1 hour','4 hours','4 hours']::interval[] LOOP
   UPDATE app_private.work_ai_queue SET available_at=now() WHERE id=p;
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   f:=public.work_ai_claim_v1(n);
   IF (f->>'id')::uuid IS DISTINCT FROM p OR public.work_ai_finish_v1(p,(f->>'lease')::uuid,'{"provider":"mock","model":"qa","ms":90000}')
     THEN RAISE EXCEPTION 'Lượt quá giờ không trả về hàng đợi'; END IF;
   SELECT attempts INTO x FROM app_private.work_ai_queue
     WHERE id=p AND available_at=now()+gap AND lease IS NULL AND state=CASE WHEN attempts<4 THEN 'pending' ELSE 'failed' END;
   IF NOT FOUND THEN RAISE EXCEPTION 'Sai lịch thử lại, đúng ra phải chờ %',gap; END IF;
 END LOOP;
 IF x<>4 THEN RAISE EXCEPTION 'Sai số lượt %',x; END IF;
 RAISE NOTICE 'Đạt nguồn AI lỗi liên tục, bốn lượt trải ra hơn 5 giờ';
 SELECT id INTO STRICT h FROM public.buildings WHERE organization_id=org_id AND deleted_at IS NULL AND public.can_access_building(id)
    AND app_private.duty_can_view_v1(m,id) AND NOT app_private.building_excluded_v1(id) LIMIT 1;
 INSERT INTO public.inspection_sessions(organization_id,user_id,building_id,type,session_date,status,checklist)
   VALUES(org_id,owner_id,h,'FULL',d,'passed','[{"key":"nha_xe","done":true}]') RETURNING id INTO sess;
 INSERT INTO public.inspection_photos(organization_id,session_id,slot,storage_path,sha256_hash)
   VALUES(org_id,sess,'nha_xe','qa-image',repeat('a',64)) RETURNING id INTO p;
 PERFORM public.work_ai_action_v1(org_id,'photo',jsonb_build_object('day',d));
 PERFORM public.work_ai_action_v1(org_id,'photo',jsonb_build_object('day',d));
 IF (SELECT count(*) FROM app_private.work_ai_queue WHERE ref=p)<>1 THEN RAISE EXCEPTION 'Ảnh trùng'; END IF;
 UPDATE app_private.work_ai_queue SET queued_at=now()-interval '1 day' WHERE ref=p;
 -- Lượt chưa thử luôn được nhận trước, nên ảnh DEMO khác cùng ngày sẽ chen vào từ vòng hai. Chỉ để lại ảnh vừa tạo.
 UPDATE app_private.work_ai_queue SET state='cancelled' WHERE org=org_id AND ref<>p AND state IN ('pending','running');
 -- Ảnh hết lượt thử: chủ bấm «Thử lại» thì được chấm lại ngay, đủ bốn lượt.
 FOR x IN 1..4 LOOP
   UPDATE app_private.work_ai_queue SET available_at=now() WHERE ref=p;
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
   f:=public.work_ai_claim_v1(n);
   IF public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,'{"provider":"mock","model":"qa","ms":90000}') THEN RAISE EXCEPTION 'Ảnh quá giờ mà báo đạt'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM app_private.work_ai_queue WHERE ref=p AND state='failed' AND attempts=4 AND available_at>now()) THEN RAISE EXCEPTION 'Ảnh hết lượt phải dừng'; END IF;
 PERFORM public.work_ai_action_v1(org_id,'retry',jsonb_build_object('id',f->'id'));
 IF NOT EXISTS(SELECT 1 FROM app_private.work_ai_queue WHERE ref=p AND state='pending' AND attempts=0 AND available_at=now()) THEN RAISE EXCEPTION 'Nút Thử lại không xếp lại ảnh'; END IF;
 RAISE NOTICE 'Đạt ảnh hết lượt, chủ bấm Thử lại thì vào hàng đợi ngay';
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
 f:=public.work_ai_claim_v1(n);
 IF f IS NULL OR f#>>'{input,area}'<>'nha_xe' OR NOT public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,
  '{"result":{"verdict":"redo","note":"Có thùng chắn lối","action":"Dọn vật cản"}}') THEN RAISE EXCEPTION 'Kết quả ảnh'; END IF;
 PERFORM public.work_ai_action_v1(org_id,'wrong',jsonb_build_object('id',f->'id'));
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'redo',jsonb_build_object('id',f->'id'));
   RAISE EXCEPTION 'Tạo dù chủ đã bác';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 PERFORM public.work_ai_action_v1(org_id,'agree',jsonb_build_object('id',f->'id'));
 r:=public.work_ai_action_v1(org_id,'redo',jsonb_build_object('id',f->'id'));
 IF r->>'job' IS NULL OR public.work_ai_action_v1(org_id,'redo',jsonb_build_object('id',f->'id'))->>'job' IS DISTINCT FROM r->>'job' OR
   NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=(r->>'job')::uuid AND building_id=h AND assignee_id=owner_id) THEN RAISE EXCEPTION 'Việc lại sai toà'; END IF;
 IF (SELECT status FROM public.inspection_sessions WHERE id=sess) IS DISTINCT FROM 'passed' THEN RAISE EXCEPTION 'Mất kết quả FULL'; END IF;
 RAISE NOTICE 'Đạt ảnh FULL, chủ bác, đồng ý, đúng toà, không trùng, không đổi kết quả';

 -- Cùng tòa, khác người kiểm tra. Giữ ảnh của chủ làm đối chứng.
 DECLARE
   review_id uuid; other_id uuid:=(f->>'id')::uuid; bad jsonb;
 BEGIN
   INSERT INTO public.inspection_sessions(organization_id,user_id,building_id,type,session_date,status,checklist)
     VALUES(org_id,m,h,'FULL',d,'passed','[{"key":"nha_xe","done":true}]') RETURNING id INTO sess;
   INSERT INTO public.inspection_photos(organization_id,session_id,slot,storage_path,sha256_hash)
     VALUES(org_id,sess,'nha_xe','qa-manager',repeat('b',64)) RETURNING id INTO p;
   PERFORM public.work_ai_action_v1(org_id,'photo',jsonb_build_object('day',d));
   SELECT id INTO STRICT review_id FROM app_private.work_ai_queue WHERE org=org_id AND actor=m AND ref=p AND state='pending';
   SET LOCAL ROLE authenticated;
   BEGIN
     PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',other_id,'vote','wrong'));
     RAISE EXCEPTION 'Chủ dùng vai quản lý trên ảnh của mình';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   PERFORM set_config('request.jwt.claim.sub',m::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',m,'role','authenticated')::text,true);
   BEGIN
     PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',other_id,'note','Ảnh khác'));
     RAISE EXCEPTION 'Quản lý góp ý thay người kiểm tra khác';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   BEGIN
     PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id,'vote','agree'));
     RAISE EXCEPTION 'Cho phản hồi khi chưa có kết quả AI';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   RESET ROLE;
   UPDATE app_private.work_ai_queue SET state='done',reviewed_at=now(),result='{"verdict":"redo","note":"Có vật cản"}'
     WHERE id=review_id;
   BEGIN
     UPDATE app_private.work_ai_queue SET building=gen_random_uuid() WHERE id=review_id;
     SET LOCAL ROLE authenticated;
     PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id,'vote','agree'));
     RAISE EXCEPTION 'Cho phản hồi ngoài tòa được xem';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   SET LOCAL ROLE authenticated;
   BEGIN
     PERFORM public.work_ai_action_v1(gen_random_uuid(),'photo_feedback',jsonb_build_object('id',review_id,'vote','agree'));
     RAISE EXCEPTION 'Cho phản hồi qua công ty khác';
   EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   FOREACH op IN ARRAY ARRAY['agree','wrong','redo'] LOOP
     BEGIN
       PERFORM public.work_ai_action_v1(org_id,op,jsonb_build_object('id',review_id));
       RAISE EXCEPTION 'Quản lý thực hiện được thao tác của chủ %',op;
     EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
   END LOOP;
   FOREACH bad IN ARRAY ARRAY['{"vote":"redo"}'::jsonb,jsonb_build_object('note',repeat('a',501))] LOOP
     BEGIN
       PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id)||bad);
       RAISE EXCEPTION 'Nhận phản hồi không hợp lệ';
     EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
   END LOOP;
   IF public.work_ai_pending_photos_v1(org_id) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Thiếu nhắc quản lý'; END IF;
   PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id,'vote','agree'));
   IF public.work_ai_pending_photos_v1(org_id) IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Vẫn nhắc sau khi phản hồi'; END IF;
   PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id,'note','  Lối đi trống  '));
   SELECT t INTO STRICT b FROM jsonb_array_elements(public.work_ai_board_v1(org_id,d,1)->'reviews') t WHERE t->>'id'=review_id::text;
   IF b->>'manager_feedback' IS DISTINCT FROM 'agree' OR b->>'manager_note' IS DISTINCT FROM 'Lối đi trống'
      OR b->>'feedback' IS NOT NULL OR b->>'redo' IS NOT NULL THEN RAISE EXCEPTION 'Sai phản hồi của quản lý'; END IF;
   PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id,'vote','wrong'));
   PERFORM set_config('request.jwt.claim.sub',owner_id::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
   PERFORM public.work_ai_action_v1(org_id,'agree',jsonb_build_object('id',review_id));
   SELECT t INTO STRICT b FROM jsonb_array_elements(public.work_ai_board_v1(org_id,d,1)->'reviews') t WHERE t->>'id'=review_id::text;
   IF b->>'manager_feedback' IS DISTINCT FROM 'wrong' OR b->>'manager_note' IS DISTINCT FROM 'Lối đi trống'
      OR b->>'feedback' IS DISTINCT FROM 'agree' OR b->>'redo' IS NOT NULL THEN RAISE EXCEPTION 'Chủ không thấy đủ hai phản hồi'; END IF;
   PERFORM set_config('request.jwt.claim.sub',m::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',m,'role','authenticated')::text,true);
   PERFORM public.work_ai_action_v1(org_id,'photo_feedback',jsonb_build_object('id',review_id,'note',''));
   RESET ROLE;
   IF NOT EXISTS(SELECT FROM app_private.work_ai_queue WHERE id=review_id AND manager_note IS NULL
       AND manager_feedback='wrong' AND feedback='agree' AND feedback_by=owner_id AND redo_job IS NULL)
      OR EXISTS(SELECT FROM public.job_sources WHERE organization_id=org_id AND source_type='AI_REDO' AND source_ref_id=review_id)
      OR (SELECT status FROM public.inspection_sessions WHERE id=sess) IS DISTINCT FROM 'passed'
      THEN RAISE EXCEPTION 'Xóa góp ý làm đổi phản hồi, tạo việc hoặc đổi kết quả FULL'; END IF;
   RAISE NOTICE 'Đạt quản lý phản hồi đúng ảnh, giữ riêng góp ý và quyết định của chủ';
 END;
END $test$;
