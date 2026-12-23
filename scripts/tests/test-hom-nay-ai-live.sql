-- TEST trong ROLLBACK. Chỉ dùng vai DEMO và tin nhắn mô phỏng, không gọi dịch vụ AI.
DO $test$
DECLARE
 org_id constant uuid:='dddd0000-0000-4000-8000-000000000001';
 owner_id uuid; m uuid; h uuid; sess uuid; a uuid; c uuid; p uuid; d date:=public.org_today_v1(org_id);
 b jsonb; f jsonb; r jsonb; n uuid; suggestion uuid; x integer; gap interval;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau WHERE ref='hzulujxgonszuleqticb') THEN RAISE EXCEPTION 'Chỉ TEST'; END IF;
 SELECT u.id INTO STRICT owner_id FROM auth.users u JOIN public.organization_memberships mm ON mm.user_id=u.id
  WHERE u.email='demo.chunha@username.ihomecrm.local' AND mm.organization_id=org_id AND mm.status='ACTIVE';
 SELECT user_id INTO STRICT m FROM public.organization_memberships WHERE organization_id=org_id AND status='ACTIVE'
   AND NOT app_private.ie_actor_is_company_owner_v1(org_id,user_id) LIMIT 1;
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
 RAISE NOTICE 'Đạt bảng tổng hợp, cờ, kiểm phiên bản và lịch trình';
 INSERT INTO public.zalo_accounts(organization_id,user_id,name) VALUES(org_id,owner_id,'QA nội bộ') RETURNING id INTO a;
 INSERT INTO public.zalo_conversations(organization_id,user_id,peer_name,account_id) VALUES(org_id,owner_id,'QA',a) RETURNING id INTO c;
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at)
   SELECT org_id,owner_id,c,a,'in','QA dọn phòng '||i,'text',now() FROM generate_series(1,27) i;
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at,hidden_at)
  VALUES(org_id,owner_id,c,a,'in','Ẩn','text',now(),now());
 SET LOCAL ROLE authenticated;
 r:=public.work_ai_action_v1(org_id,'assign',jsonb_build_object('account',a,'manager',m,'revision',r->'revision'));
 RESET ROLE;
 IF a=ANY(app_private.work_ai_blocked_account_ids_v1()) IS NOT FALSE THEN RAISE EXCEPTION 'Chủ không đọc được'; END IF;
 PERFORM set_config('request.jwt.claim.sub',m::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',m,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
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
   IF public.work_ai_finish_v1((f->>'id')::uuid,gen_random_uuid(),'{}') THEN RAISE EXCEPTION 'Chấp nhận sai lượt'; END IF;
   IF NOT public.work_ai_finish_v1((f->>'id')::uuid,(f->>'lease')::uuid,
      '{"provider":"mock","model":"qa","result":{"items":[{"i":1,"title":"QA kiểm tra khoá cửa","why":"Báo hư"},{"i":98,"title":"Không có tin nguồn","why":"Ảo"}]}}') THEN RAISE EXCEPTION 'Không lưu được'; END IF;
   RESET ROLE;
 END LOOP;
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_board_v1(org_id,d,7);
 IF public.work_ai_unread_v1(org_id)<>1 OR jsonb_array_length(b->'suggestions')<>1 OR (b->>'owner')::boolean THEN RAISE EXCEPTION 'Trùng gợi ý'; END IF;
 suggestion:=(b#>>'{suggestions,0,id}')::uuid;
 -- Chỉ xác nhận gợi ý. Không tạo thêm phiếu, không đổi trạng thái việc, bấm lại không ghi trùng.
 BEGIN
   RESET ROLE;
   SELECT count(*) INTO x FROM public.jobs WHERE organization_id=org_id;
   SET LOCAL ROLE authenticated;
   IF public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion))->>'confirmed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Thiếu xác nhận'; END IF;
   IF public.work_ai_unread_v1(org_id)<>0 THEN RAISE EXCEPTION 'Vẫn còn chờ'; END IF;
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
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'ignored',jsonb_build_object('id',suggestion,'reason','Trùng việc'));
   RAISE EXCEPTION 'Quay lại' USING ERRCODE='Z0010';
 EXCEPTION WHEN SQLSTATE 'Z0010' THEN NULL; END;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 IF jsonb_array_length(public.work_ai_board_v1(org_id,d,7)->'suggestions')<>0 THEN RAISE EXCEPTION 'Chủ thấy nội dung người khác'; END IF;
 BEGIN
   PERFORM public.work_ai_action_v1(org_id,'confirmed',jsonb_build_object('id',suggestion));
   RAISE EXCEPTION 'Chủ xác nhận thay quản lý';
 EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
 r:=public.work_ai_action_v1(org_id,'assign',jsonb_build_object('account',a,'manager',owner_id,'revision',r->'revision'));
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
 INSERT INTO public.zalo_messages(organization_id,user_id,conversation_id,account_id,direction,body,msg_type,sent_at)
   VALUES(org_id,owner_id,c,a,'in','QA đã giao chủ','text',now());
 SET LOCAL ROLE authenticated;
 b:=public.work_ai_action_v1(org_id,'zalo','{}');
 IF b->>'added'<>'1' THEN RAISE EXCEPTION 'Đọc lại tin đã xử lý'; END IF;
 RESET ROLE;
 INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '2 min') RETURNING nonce INTO n;
 f:=public.work_ai_claim_v1(n);
 IF jsonb_array_length(f#>'{input,messages}')<>1 THEN RAISE EXCEPTION 'Cấp sai tin cho chủ'; END IF;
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
 IF NOT EXISTS(SELECT 1 FROM public.jobs WHERE id=(r->>'job')::uuid AND organization_id=org_id AND assignee_id=owner_id AND source_kind='SELF') THEN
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
    AND NOT app_private.building_excluded_v1(id) LIMIT 1;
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
END $test$;
