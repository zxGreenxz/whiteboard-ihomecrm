-- npm run test-env:thu-sql -- scripts/tests/test-hermes-mot-duong-thu-chi-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, sau khi đã áp 20261224204937, 20261224204938 và 20261224204939.
--
-- Kiểm trợ lý Hermes và Copilot theo «một đường thu chi», gọi đúng các RPC mà connector gọi, dưới vai authenticated, với công tắc
-- thu_chi.mot_duong.v1 TẮT rồi BẬT: lập phiếu, chi, huỷ, sửa, bảng kê gửi qua Zalo, phiếu lập từ Copilot, chốt lương còn hoa hồng chưa chi.
-- Tên, số tiền, ảnh đều là dữ liệu giả dựng trong giao dịch. Mỗi cụm ca chạy trong một khối tự lùi; có ca sai thì tệp dừng bằng lỗi ở cuối.
DO $$ BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = 'dddd0000-0000-4000-8000-000000000001' AND is_demo) THEN
    RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF; END $$;
SET LOCAL statement_timeout = '600s';

-- scripts/test-env/hau-ky.mjs thay mã dự án trong các hàm sau khi đồng bộ TEST.
-- Chỉ dựng chuỗi tham chiếu cho tệp giả trong giao dịch, không tải ảnh hay gọi dịch vụ.
CREATE FUNCTION pg_temp.kho_anh() RETURNS text LANGUAGE plpgsql STABLE AS $kho$
DECLARE project_ref text;
BEGIN
  SELECT substring(p.prosrc FROM 'https://([a-z0-9]{20})') INTO project_ref
    FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.append_income_expense_supplement_v1(uuid,text,jsonb,text)');
  IF project_ref IS NULL THEN RAISE EXCEPTION 'Không xác định được dự án của kho ảnh TEST'; END IF;
  RETURN 'https://'||project_ref||'.supabase.co';
END $kho$;

-- ───────────── 01_chung ─────────────
-- Bản Postgres cục bộ chỉ có khung tối thiểu của kho ảnh: bù hai cột và trigger ràng ảnh về công ty mà lượt kèm ảnh cần. Trên TEST đã có sẵn nên bỏ qua.
DO $x$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='storage.objects'::regclass AND attname='archived_at' AND NOT attisdropped) THEN
    ALTER TABLE storage.objects ADD COLUMN archived_at timestamptz, ADD COLUMN is_delete_marker boolean;
    CREATE TRIGGER thu_rang_anh AFTER INSERT ON storage.objects FOR EACH ROW EXECUTE FUNCTION app_private.storage_object_link_maintain();
  END IF; END $x$;
-- Khung thử Migration C trên TEST (luôn ROLLBACK). Gọi ĐÚNG các RPC mà bot gọi (public.hermes_expense_*), dưới vai authenticated, với kết nối
-- Hermes dựng thật trong giao dịch. Công ty DEMO.
SET client_min_messages = notice;
CREATE TEMP TABLE kq(stt serial PRIMARY KEY, nhom text, ca text, dat boolean, ct text);
CREATE TEMP TABLE bot(ten text PRIMARY KEY, uid uuid, sid uuid, conn uuid, binding jsonb, account uuid, instance uuid, generation uuid, sender text);
CREATE TEMP TABLE nho(ten text PRIMARY KEY, v jsonb);

CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT 'dddd0000-0000-4000-8000-000000000001'::uuid $f$;
-- Bật/tắt công tắc: bản giả đọc biến test.mot_duong, bản A thật đọc server_feature_flags.
CREATE FUNCTION pg_temp.bat(p boolean) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('test.mot_duong',CASE WHEN p THEN 'on' ELSE 'off' END,true);
  UPDATE app_private.server_feature_flags SET mode=CASE WHEN p THEN 'ON' ELSE 'OFF' END,commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',
    approval_reference='thu' WHERE feature_key='thu_chi.mot_duong.v1';
  IF app_private.thu_chi_mot_duong_v1(pg_temp.org()) IS DISTINCT FROM p THEN RAISE EXCEPTION 'công tắc không đổi được'; END IF;
END $f$;
CREATE FUNCTION pg_temp.kiem(p_nhom text,p_ca text,p_dat boolean,p_ct text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  INSERT INTO pg_temp.kq(nhom,ca,dat,ct) VALUES(p_nhom,p_ca,COALESCE(p_dat,false),p_ct);
  RAISE NOTICE '% [%] %',CASE WHEN COALESCE(p_dat,false) THEN 'ĐẠT' ELSE 'SAI ' END,p_nhom,p_ca||COALESCE(' ⇒ '||left(p_ct,900),'');
END $f$;
CREATE FUNCTION pg_temp.so(p text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM public.accounts WHERE organization_id=pg_temp.org() AND deleted_at IS NULL AND name=p ORDER BY created_at LIMIT 1 $f$;
CREATE FUNCTION pg_temp.so_du(p uuid) RETURNS numeric LANGUAGE sql STABLE AS $f$ SELECT COALESCE(sum(l.signed_amount),0) FROM public.income_expense_posting_lines l WHERE l.account_id=p $f$;
CREATE FUNCTION pg_temp.phieu(p_ma text) RETURNS jsonb LANGUAGE sql VOLATILE AS $f$
  SELECT jsonb_build_object('id',ie.id,'duyet',ie.approval_status,'so',ie.posting_status,'quy',(SELECT name FROM public.accounts WHERE id=ie.account_id),'quyId',ie.account_id,
    'tien',ie.total_amount::bigint,'anh',jsonb_array_length(COALESCE(ie.attachments,'[]')),'huy',ie.cancellation_kind,'ngayBut',(SELECT max(p.posted_on) FROM public.income_expense_postings p WHERE p.voucher_id=ie.id),
    'but',(SELECT count(*) FROM public.income_expense_postings p WHERE p.voucher_id=ie.id),'av',ie.approval_version,'pv',ie.posting_version)
  FROM public.income_expenses ie WHERE ie.organization_id=pg_temp.org() AND ie.code=p_ma AND ie.deleted_at IS NULL ORDER BY ie.created_at DESC LIMIT 1 $f$;
CREATE FUNCTION pg_temp.dem() RETURNS bigint LANGUAGE sql STABLE AS $f$ SELECT count(*) FROM public.income_expenses WHERE organization_id=pg_temp.org() AND deleted_at IS NULL $f$;

-- Dựng một người dùng bot: cấp sổ (CUSTODIAN) trước, rồi phiên + kết nối + mã, rồi tính ràng buộc như connector.
CREATE FUNCTION pg_temp.lap_bot(p_ten text,p_uid uuid,p_so uuid[] DEFAULT '{}') RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_mid uuid; s uuid; a uuid; v_sid uuid:=gen_random_uuid(); v_conn uuid:=gen_random_uuid(); d text:=encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex'); c app_private.hermes_connections; pol record;
BEGIN
  SELECT id INTO STRICT v_mid FROM public.organization_memberships WHERE organization_id=pg_temp.org() AND user_id=p_uid AND status='ACTIVE';
  -- Vai thử chỉ tồn tại trong giao dịch tự lùi của công ty DEMO.
  INSERT INTO public.authorization_scopes(organization_id,scope_type)
    VALUES(pg_temp.org(),'ORGANIZATION') ON CONFLICT DO NOTHING;
  WITH demo_role AS (
    INSERT INTO public.organization_roles(organization_id,name,is_system,status)
      VALUES(pg_temp.org(),'QA thu chi bot '||gen_random_uuid(),false,'ACTIVE') RETURNING id
  ), permissions AS (
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT pg_temp.org(),r.id,k,'ALLOW' FROM demo_role r
      CROSS JOIN unnest(ARRAY['income_expenses.create','income_expenses.view','buildings.view']) k
  ), binding AS (
    INSERT INTO public.role_bindings(organization_id,membership_id,role_id,valid_from)
      SELECT pg_temp.org(),v_mid,r.id,now() FROM demo_role r RETURNING id
  )
  INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
    SELECT pg_temp.org(),b.id,s.id FROM binding b CROSS JOIN public.authorization_scopes s
    WHERE s.organization_id=pg_temp.org() AND s.scope_type='ORGANIZATION';
  FOREACH s IN ARRAY p_so LOOP
    INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from,granted_by,reason) VALUES(pg_temp.org(),s,v_mid,'CUSTODIAN',now()-interval '1 day',p_uid,'thử một đường thu chi');
  END LOOP;
  INSERT INTO app_private.hermes_assistants(organization_id,user_id) VALUES(pg_temp.org(),p_uid) ON CONFLICT(organization_id,user_id) DO NOTHING;
  SELECT id INTO STRICT a FROM app_private.hermes_assistants WHERE organization_id=pg_temp.org() AND user_id=p_uid AND state='ACTIVE';
  INSERT INTO app_private.hermes_sessions(id,assistant_id,organization_id,user_id,provider_session_id,state,envelope,expires_at) VALUES(v_sid,a,pg_temp.org(),p_uid,v_sid,'ACTIVE','{}',now()+interval '1 hour');
  INSERT INTO app_private.hermes_connections(id,assistant_id,organization_id,user_id,state,credential_ref,intent_digest,intent_expires_at,activation_operation_id,permission_mode,scope_mode)
    VALUES(v_conn,a,pg_temp.org(),p_uid,'ACTIVE',v_sid,d,now()+interval '1 hour',gen_random_uuid(),'inherit_crm','unrestricted');
  INSERT INTO app_private.hermes_connection_tokens(token_digest,connection_id,expires_at) VALUES(d,v_conn,now()+interval '1 hour');
  INSERT INTO pg_temp.bot(ten,uid,sid,conn) VALUES(p_ten,p_uid,v_sid,v_conn);
  SELECT * INTO c FROM app_private.hermes_connections WHERE id=v_conn;
  PERFORM pg_temp.vao(p_ten);
  SELECT * INTO pol FROM app_private.hermes_effective_org_policy_v1(pg_temp.org(),c.read_capabilities,c.action_capabilities,c.scope_ids);
  UPDATE pg_temp.bot SET binding=(SELECT jsonb_build_object('connectionId',v_conn,'tokenDigest',d,'expectedEpoch',c.epoch,'expectedPolicyVersion',pol.version,'expectedMembershipId',m->>'membershipId',
      'expectedAuthorizationVersion',(m->>'authorizationVersion')::bigint,'expectedSessionRevision',1) FROM app_private.hermes_member_v1(p_uid,pg_temp.org()) m) WHERE ten=p_ten;
  -- Vai của bot vừa dựng đã tăng phiên bản quyền của cả công ty DEMO.
  UPDATE pg_temp.bot SET binding = binding || jsonb_build_object('expectedAuthorizationVersion',
    (SELECT authorization_version FROM public.organizations WHERE id = pg_temp.org()));
END $f$;
CREATE FUNCTION pg_temp.vao(p_ten text) RETURNS void LANGUAGE plpgsql AS $f$ DECLARE b pg_temp.bot; BEGIN
  SELECT * INTO STRICT b FROM pg_temp.bot WHERE ten=p_ten;
  PERFORM set_config('request.jwt.claim.sub',b.uid::text,true),set_config('request.jwt.claim.role','authenticated',true),
    set_config('request.jwt.claims',jsonb_build_object('sub',b.uid,'role','authenticated','session_id',b.sid,'iss',pg_temp.kho_anh()||'/auth/v1')::text,true);
END $f$;
CREATE FUNCTION pg_temp.may() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN -- worker Zalo (service_role)
  PERFORM set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','service_role',true),set_config('request.jwt.claims','{"role":"service_role"}',true); END $f$;
-- Chạy một câu SELECT trả jsonb dưới vai người dùng của bot; lỗi ⇒ {"loi","msg"}.
CREATE FUNCTION pg_temp.goi(p_ten text,p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE k jsonb; BEGIN
  PERFORM pg_temp.vao(p_ten);
  BEGIN
    PERFORM set_config('role','authenticated',true);
    EXECUTE p_sql INTO k;
    PERFORM set_config('role','postgres',true);
  EXCEPTION WHEN OTHERS THEN k:=jsonb_build_object('loi',SQLSTATE,'msg',SQLERRM); PERFORM set_config('role','postgres',true); END;
  RETURN k;
END $f$;
CREATE FUNCTION pg_temp.xt(p_ten text,p_act text,p_req uuid,p_params jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.hermes_expense_write_v1(%L::jsonb,%L,''preview'',%L::uuid,%L::jsonb)',(SELECT binding FROM pg_temp.bot WHERE ten=p_ten),p_act,p_req,p_params)) $f$;
CREATE FUNCTION pg_temp.ghi(p_ten text,p_act text,p_req uuid,p_params jsonb,p_xt jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.hermes_expense_write_v1(%L::jsonb,%L,''apply'',%L::uuid,%L::jsonb,%L::jsonb,%L)',(SELECT binding FROM pg_temp.bot WHERE ten=p_ten),p_act,p_req,p_params,p_xt->'resolved',p_xt->>'basis')) $f$;
-- Xem trước rồi ghi luôn, trả cả hai.
CREATE FUNCTION pg_temp.lam(p_ten text,p_act text,p_params jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE r uuid:=gen_random_uuid(); x jsonb; g jsonb; BEGIN
  x:=pg_temp.xt(p_ten,p_act,r,p_params); IF x->>'kind'='preview' THEN g:=pg_temp.ghi(p_ten,p_act,r,p_params,x); END IF; RETURN jsonb_build_object('req',r,'xt',x,'g',g); END $f$;
-- Ảnh: mỗi nhãn là một ảnh khác nội dung.
CREATE FUNCTION pg_temp.anh(VARIADIC p_nhan text[]) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
  SELECT jsonb_agg(jsonb_build_object('photoRef','zimg_'||md5(n),'sha256',encode(sha256(convert_to(n,'UTF8')),'hex'),'mime','image/jpeg','bytes',1000+length(n)) ORDER BY i) FROM unnest(p_nhan) WITH ORDINALITY u(n,i) $f$;
CREATE FUNCTION pg_temp.tai(p_ten text,p_req uuid,p_upl uuid,p_photos jsonb) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  INSERT INTO storage.objects(bucket_id,name,owner,owner_id,metadata,user_metadata)
    SELECT 'income-expense-attachments',b.uid||'/hermes-'||p_req||'-'||p_upl||'-'||(p->>'sha256')||'.jpg',b.uid,b.uid::text,jsonb_build_object('size',(p->>'bytes')::int,'mimetype',p->>'mime'),jsonb_build_object('sha256',p->>'sha256')
    FROM pg_temp.bot b,jsonb_array_elements(p_photos) p WHERE b.ten=p_ten ON CONFLICT DO NOTHING; END $f$;
CREATE FUNCTION pg_temp.xt_anh(p_ten text,p_act text,p_req uuid,p_params jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.hermes_expense_create_photos_v1(%L::jsonb,%L,''preview'',%L::uuid,%L::jsonb)',(SELECT binding FROM pg_temp.bot WHERE ten=p_ten),p_act,p_req,p_params)) $f$;
CREATE FUNCTION pg_temp.ghi_anh(p_ten text,p_act text,p_req uuid,p_params jsonb,p_xt jsonb,p_upl uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.hermes_expense_create_photos_v1(%L::jsonb,%L,''apply'',%L::uuid,%L::jsonb,%L::jsonb,%L,%L::uuid)',(SELECT binding FROM pg_temp.bot WHERE ten=p_ten),p_act,p_req,p_params,p_xt->'resolved',p_xt->>'basis',p_upl)) $f$;
CREATE FUNCTION pg_temp.lam_anh(p_ten text,p_act text,p_params jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE r uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); x jsonb; g jsonb; BEGIN
  x:=pg_temp.xt_anh(p_ten,p_act,r,p_params); IF x->>'kind'='preview' THEN PERFORM pg_temp.tai(p_ten,r,u,p_params->'photos'); g:=pg_temp.ghi_anh(p_ten,p_act,r,p_params,x,u); END IF;
  RETURN jsonb_build_object('req',r,'upl',u,'xt',x,'g',g); END $f$;
CREATE FUNCTION pg_temp.khoan(p_nd text,p_tien numeric,p_them jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
  SELECT jsonb_build_object('items',jsonb_build_array(jsonb_build_object('buildingName','DEMO Toà A','amount',p_tien,'content',p_nd,'category','Mua đồ điện nước')||p_them)) $f$;
-- Buộc mọi ràng buộc trễ chạy ngay (COMMIT thật sẽ chạy chúng, ROLLBACK thì không).
CREATE FUNCTION pg_temp.chot(p_nhom text) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; PERFORM pg_temp.kiem(p_nhom,'ràng buộc trễ (lúc COMMIT) đều qua',true);
EXCEPTION WHEN OTHERS THEN PERFORM pg_temp.kiem(p_nhom,'ràng buộc trễ (lúc COMMIT) đều qua',false,SQLSTATE||' '||SQLERRM); END $f$;
CREATE FUNCTION pg_temp.tong() RETURNS void LANGUAGE plpgsql AS $f$ DECLARE r record; BEGIN
  RAISE NOTICE '================ % ca đạt, % ca SAI',(SELECT count(*) FROM pg_temp.kq WHERE dat),(SELECT count(*) FROM pg_temp.kq WHERE NOT dat);
  FOR r IN SELECT * FROM pg_temp.kq WHERE NOT dat ORDER BY stt LOOP RAISE NOTICE 'SAI [%] % ⇒ %',r.nhom,r.ca,left(r.ct,600); END LOOP; END $f$;
-- Dựng tình huống, chạy, rồi lùi cả hai; giữ lại kết quả.
CREATE FUNCTION pg_temp.lui(p_truoc text,p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE k jsonb; BEGIN
  BEGIN IF p_truoc IS NOT NULL THEN EXECUTE p_truoc; END IF; EXECUTE p_sql INTO k; RAISE EXCEPTION 'lùi' USING ERRCODE='ZZ001'; EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL; END;
  RETURN k; END $f$;
-- Coi các phiếu vừa lập là đã COMMIT từ trước (cửa duyệt cũ không cho vừa lập vừa duyệt trong một giao dịch).
CREATE FUNCTION pg_temp.cu() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  SET LOCAL session_replication_role=replica;
  UPDATE public.income_expenses SET birth_txid='3'::xid8 WHERE organization_id=pg_temp.org() AND birth_txid=pg_current_xact_id();
  SET LOCAL session_replication_role=origin; END $f$;
CREATE FUNCTION pg_temp.ma(p_k jsonb,p_i int DEFAULT 0) RETURNS text LANGUAGE sql IMMUTABLE AS $f$ SELECT p_k#>>ARRAY['g','result','vouchers',p_i::text,'code'] $f$;
-- Hàm lập phiếu kiểu cũ hermes_expense_action_v1: connector không còn gọi, chỉ gọi được khi kết nối khai sẵn khoá và phạm vi.
CREATE FUNCTION pg_temp.phieu_cu(p_ten text,p_so uuid,p_tien int) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE b jsonb; cn uuid; t uuid; dm uuid; BEGIN
  SELECT binding,conn INTO b,cn FROM pg_temp.bot WHERE ten=p_ten;
  UPDATE app_private.hermes_capabilities SET enabled=true WHERE capability='income_expenses.create' AND mode='action';
  UPDATE app_private.hermes_connections SET action_capabilities=ARRAY['income_expenses.create'],scope_ids=ARRAY(SELECT id FROM public.authorization_scopes WHERE organization_id=pg_temp.org() AND scope_type='ORGANIZATION') WHERE id=cn;
  SELECT id INTO t FROM public.buildings WHERE organization_id=pg_temp.org() AND name='DEMO Toà A' AND deleted_at IS NULL;
  SELECT id INTO dm FROM public.income_expense_types WHERE organization_id=pg_temp.org() AND name='Mua đồ điện nước' AND lower(type::text)='expense' LIMIT 1;
  RETURN pg_temp.goi(p_ten,format('SELECT public.hermes_expense_action_v1(%L::jsonb,''create'',%L::jsonb)',b,jsonb_build_object('requestId',gen_random_uuid(),'buildingId',t,'roomId',NULL,'cashbookId',p_so,
    'voucherDate',to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD'),'name','Phiếu lối cũ','vendor',NULL,'lines',jsonb_build_array(jsonb_build_object('categoryId',dm,'amount',p_tien,'description',NULL))))); END $f$;


-- ───────────── 01b_zalo ─────────────
-- Khung thử bảng kê: dựng tài khoản bot Zalo, liên kết người nhắn, rồi gọi đúng ba bước thật: worker nhận lệnh (service_role) → gắn kế hoạch → ghi.
CREATE FUNCTION pg_temp.lap_zalo(p_ten text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE b pg_temp.bot; c app_private.hermes_connections; acc uuid:=gen_random_uuid(); conv uuid:=gen_random_uuid(); ch uuid:=gen_random_uuid(); ins uuid:=gen_random_uuid(); gen uuid:=gen_random_uuid(); snd text:='7'||lpad((floor(random()*1e12))::bigint::text,12,'0');
  own text:='8'||lpad((floor(random()*1e12))::bigint::text,12,'0'); lr timestamptz:=now()-interval '1 hour';
BEGIN
  SELECT * INTO b FROM pg_temp.bot WHERE ten=p_ten; SELECT * INTO c FROM app_private.hermes_connections WHERE id=b.conn;
  INSERT INTO public.zalo_accounts(id,user_id,organization_id,kind,name,zalo_uid,status,login_requested_at) VALUES(acc,b.uid,pg_temp.org(),'personal','bot thử',own,'connected',lr);
  INSERT INTO public.zalo_conversations(id,user_id,organization_id,account_id,thread_id,thread_type,peer_name) VALUES(conv,b.uid,pg_temp.org(),acc,snd,'user','người thử');
  INSERT INTO app_private.hermes_zalo_bots(account_id,organization_id,enabled,updated_by) VALUES(acc,pg_temp.org(),true,b.uid);
  INSERT INTO app_private.hermes_zalo_link_challenges(id,user_id,organization_id,assistant_id,connection_id,connection_epoch,account_id,bot_version,challenge_digest,expires_at,state)
    VALUES(ch,b.uid,pg_temp.org(),c.assistant_id,c.id,c.epoch,acc,1,encode(sha256(convert_to(ch::text,'UTF8')),'hex'),clock_timestamp()+interval '10 minutes','REVOKED');
  INSERT INTO app_private.hermes_zalo_bindings(user_id,organization_id,assistant_id,connection_id,connection_epoch,account_id,bot_version,sender_uid,conversation_id,challenge_id,state,activated_at)
    VALUES(b.uid,pg_temp.org(),c.assistant_id,c.id,c.epoch,acc,1,snd,conv,ch,'ACTIVE',now()-interval '30 minutes');
  INSERT INTO app_private.hermes_zalo_ingress_sessions(account_id,organization_id,account_owner_id,instance_id,generation,own_uid,login_requested_at,registered_at) VALUES(acc,pg_temp.org(),b.uid,ins,gen,own,lr,now()-interval '30 minutes');
  INSERT INTO public.zalo_worker_lease(id,instance_id,heartbeat_at) VALUES('singleton',ins,clock_timestamp()+interval '20 minutes')
    ON CONFLICT(id) DO UPDATE SET instance_id=EXCLUDED.instance_id,heartbeat_at=EXCLUDED.heartbeat_at;
  UPDATE pg_temp.bot SET account=acc,instance=ins,generation=gen,sender=snd WHERE ten=p_ten;
END $f$;
-- Người nhắn gửi bảng kê + ảnh ⇒ mã lệnh. Gửi lại cùng ảnh ⇒ worker nhận lại đúng mã lệnh cũ.
CREATE FUNCTION pg_temp.nhan_lenh(p_ten text,p_photos jsonb,p_chu text DEFAULT 'lập phiếu theo bảng kê này') RETURNS uuid LANGUAGE plpgsql AS $f$ DECLARE b pg_temp.bot; k jsonb; BEGIN
  SELECT * INTO b FROM pg_temp.bot WHERE ten=p_ten; PERFORM pg_temp.may();
  UPDATE public.zalo_worker_lease SET instance_id=b.instance,heartbeat_at=clock_timestamp() WHERE id='singleton';
  k:=public.hermes_zalo_expense_statement_draft_v1(b.account,b.instance,b.generation,b.sender,'m'||replace(gen_random_uuid()::text,'-',''),floor(extract(epoch FROM clock_timestamp())*1000)::bigint,p_chu,
    (SELECT jsonb_agg(p-'photoRef') FROM jsonb_array_elements(p_photos) p),'[]'::jsonb);
  RETURN (k->>'orderId')::uuid; END $f$;
CREATE FUNCTION pg_temp.bang_ke(p_order uuid,p_items jsonb,p_photos jsonb,p_incomes jsonb DEFAULT NULL,p_totals jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object('orderId',p_order,'items',p_items,'photos',p_photos,'incomes',p_incomes,'totals',COALESCE(p_totals,(SELECT jsonb_build_object('count',jsonb_array_length(p_items),'expense',c,'offset',-t,'paid',c-t)
    FROM (SELECT (SELECT sum((v->>'amount')::bigint) FROM jsonb_array_elements(p_items) v) c,COALESCE((SELECT sum((v->>'amount')::bigint) FROM jsonb_array_elements(p_incomes) v),0) t) z)))) $f$;
-- Gắn kế hoạch rồi ghi; trả {gan, kq, ms, upl}.
CREATE FUNCTION pg_temp.ghi_bang(p_ten text,p_params jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE b pg_temp.bot; g jsonb; k jsonb; u uuid:=gen_random_uuid(); t0 timestamptz; BEGIN
  SELECT * INTO b FROM pg_temp.bot WHERE ten=p_ten; PERFORM pg_temp.may();
  g:=app_private.hermes_store_bind_expense_statement_v1(jsonb_build_object('binding',b.binding,'requestId',p_params->>'orderId','params',p_params));
  IF g->>'grant' IS NULL THEN RETURN jsonb_build_object('gan',g); END IF;
  PERFORM pg_temp.tai(p_ten,(p_params->>'orderId')::uuid,u,p_params->'photos'); t0:=clock_timestamp();
  k:=pg_temp.goi(p_ten,format('SELECT public.hermes_expense_statement_v1(%L::jsonb,''expense.statement_create'',''auto'',%L::uuid,%L::jsonb,NULL,NULL,%L::uuid,%L)',b.binding,p_params->>'orderId',p_params,u,g->>'grant'));
  RETURN jsonb_build_object('gan',g-'grant'-'params','kq',k,'ms',round(extract(epoch FROM clock_timestamp()-t0)*1000),'upl',u); END $f$;
-- Bot gửi bản xem trước, người nhắn trả lời «ok».
CREATE FUNCTION pg_temp.dong_y(p_ten text,p_line text) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE b pg_temp.bot; m text:='p'||replace(gen_random_uuid()::text,'-',''); t bigint:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint; a jsonb; c jsonb; BEGIN
  SELECT * INTO b FROM pg_temp.bot WHERE ten=p_ten; PERFORM pg_temp.may(); UPDATE public.zalo_worker_lease SET instance_id=b.instance,heartbeat_at=clock_timestamp() WHERE id='singleton';
  a:=public.hermes_zalo_expense_statement_preview_sent_v1(b.account,b.instance,b.generation,b.sender,p_line,m,t);
  c:=public.hermes_zalo_expense_statement_consent_v1(b.account,b.instance,b.generation,b.sender,'c'||replace(gen_random_uuid()::text,'-',''),t+1000,'ok',t+1000,m,'reply');
  RETURN jsonb_build_object('gui',a,'ok',c); END $f$;
CREATE FUNCTION pg_temp.dong(p_so int,p_nd text,p_tien numeric,p_them jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
  SELECT jsonb_build_object('sourceRow',p_so,'buildingName','DEMO Toà A','amount',p_tien,'content',p_nd,'category','Mua đồ điện nước')||p_them $f$;


-- ───────────── 01c_copilot ─────────────
-- Khung thử Copilot: mở cờ trong giao dịch, lập / duyệt / chạy kế hoạch bằng đúng ba RPC mà web gọi.
CREATE FUNCTION pg_temp.mo_copilot() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  SET LOCAL session_replication_role=replica; -- bảng cờ chỉ cho ghi qua RPC chuyển trạng thái
  UPDATE public.copilot_feature_flags SET state='enabled',canary_org=pg_temp.org(),expires_at=now()+interval '1 day' WHERE scope='action'
    AND contract_id IN ('copilot.execution_plan','income_expense.create_draft','income_expense.duyet','income_expense.duyet_vao_so','income_expense.vao_so','income_expense.nop_ho_so','salary.khoa_thang');
  UPDATE app_private.copilot_action_policy SET allowed_roles=ARRAY['superadmin','owner'],max_direct_risk='L5',standing_grants_enabled=false;
  SET LOCAL session_replication_role=origin;
END $f$;
CREATE FUNCTION pg_temp.xem_truoc(p_ten text,p_ham text,p_payload jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.%I(%L::uuid,%L::jsonb)',p_ham,pg_temp.org(),p_payload)) $f$;
CREATE FUNCTION pg_temp.lap_kh(p_ten text,p_steps jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.copilot_plan_create_v1(%L::uuid,%L,%L::jsonb)',pg_temp.org(),'thu-'||gen_random_uuid(),p_steps)) $f$;
-- Người dùng bấm đồng ý (kèm mã xác thực thêm vì kế hoạch mức L5).
CREATE FUNCTION pg_temp.duyet_kh(p_ten text,p_kh jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$ DECLARE t text:=encode(extensions.gen_random_bytes(32),'hex'); BEGIN
  INSERT INTO app_private.copilot_write_confirmations(nonce_digest,user_id,organization_id,tool,payload_hash,permission_key,expires_at)
    SELECT extensions.digest(decode(t,'hex'),'sha256'),uid,pg_temp.org(),'step_up',app_private.copilot_payload_hash_v1(jsonb_build_object('org',pg_temp.org())),'copilot.step_up',clock_timestamp()+interval '5 minutes' FROM pg_temp.bot WHERE ten=p_ten;
  RETURN pg_temp.goi(p_ten,format('SELECT public.copilot_plan_approve_v1(%L::uuid,%L,%L,%s,%L)',p_kh->>'plan_id',p_kh->>'consent_nonce',p_kh->>'plan_digest',p_kh->>'plan_version',t)); END $f$;
CREATE FUNCTION pg_temp.chay_buoc(p_ten text,p_kh jsonb,p_buoc int,p_ban int) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.goi(p_ten,format('SELECT public.copilot_plan_execute_step_v1(%L::uuid,%s,%s,%L::uuid)',p_kh->>'plan_id',p_buoc,p_ban,pg_temp.org())) $f$;
CREATE FUNCTION pg_temp.don_kh() RETURNS void LANGUAGE sql AS $f$ -- mỗi người tối đa ba kế hoạch mở
  UPDATE app_private.copilot_plans SET status='CANCELLED' WHERE organization_id=pg_temp.org() AND status IN ('DRAFT','APPROVED') $f$;
-- Chép một phiếu mẫu thành phiếu mới ở trạng thái cần thử (tắt trigger, chỉ trong giao dịch thử).
CREATE FUNCTION pg_temp.chep(p_mau uuid,p_doi jsonb,p_loai uuid DEFAULT NULL,p_ngay date DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE m uuid:=gen_random_uuid(); c text; ci text; BEGIN
  SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) INTO c FROM pg_attribute WHERE attrelid='public.income_expenses'::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='';
  SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) INTO ci FROM pg_attribute WHERE attrelid='public.income_expense_items'::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='';
  SET LOCAL session_replication_role=replica;
  EXECUTE format('INSERT INTO public.income_expenses(%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.income_expenses,(SELECT to_jsonb(x) FROM public.income_expenses x WHERE x.id=$1)||$2)',c)
    USING p_mau,jsonb_build_object('id',m,'code','THU-'||upper(left(md5(m::text),6)),'client_request_id',NULL,'idempotency_key',NULL)||p_doi;
  EXECUTE format('INSERT INTO public.income_expense_items(%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.income_expense_items,(SELECT to_jsonb(x) FROM public.income_expense_items x WHERE x.income_expense_id=$1 ORDER BY x.created_at LIMIT 1)||$2)',ci)
    USING p_mau,jsonb_strip_nulls(jsonb_build_object('id',gen_random_uuid(),'income_expense_id',m,'income_expense_type_id',p_loai,'start_date',p_ngay,'end_date',p_ngay));
  SET LOCAL session_replication_role=origin;
  RETURN m; END $f$;
CREATE FUNCTION pg_temp.tt(p uuid) RETURNS text LANGUAGE sql VOLATILE AS $f$ SELECT approval_status||'/'||COALESCE(posting_status,'∅')||'/'||COALESCE((SELECT name FROM public.accounts WHERE id=account_id),'trống') FROM public.income_expenses WHERE id=p $f$;
CREATE FUNCTION pg_temp.luong(p_nv uuid,p_ky date) RETURNS text LANGUAGE sql VOLATILE AS $f$ SELECT status FROM public.salary_monthly WHERE staff_id=p_nv AND period_month=p_ky $f$;


-- Chạy một cụm ca rồi lùi mọi thứ nó ghi, chỉ giữ lại kết quả.
CREATE TEMP TABLE tong_ket(cum text, ca text, dat boolean);
CREATE FUNCTION pg_temp.cum(p_cum text, p_sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v jsonb; BEGIN
  BEGIN
    EXECUTE p_sql;
    SELECT jsonb_agg(jsonb_build_object('ca', '[' || nhom || '] ' || ca, 'dat', dat)) INTO v FROM pg_temp.kq;
    RAISE EXCEPTION 'lùi' USING ERRCODE = 'ZZ009';
  EXCEPTION WHEN SQLSTATE 'ZZ009' THEN NULL; END;
  INSERT INTO pg_temp.tong_ket SELECT p_cum, x->>'ca', (x->>'dat')::boolean FROM jsonb_array_elements(v) x;
END $f$;

-- ───────────── 02_lap_phieu ─────────────
SELECT pg_temp.cum('02_lap_phieu', $lui$
-- Bot LẬP phiếu chi: TẮT / BẬT × có ảnh / không ảnh × giữ sổ / không giữ sổ, và các ca lề.
-- giu: nhân viên giữ MỘT sổ, KHÔNG có quyền duyệt. khong: có quyền duyệt nhưng không giữ sổ nào. chu: chủ công ty, giữ nhiều sổ.
DO $t$
DECLARE k jsonb; p jsonb; ma text; n0 bigint; d0 numeric; q uuid:=pg_temp.so('DEMO Quỹ tiền mặt'); qab uuid:=pg_temp.so('DEMO Quỹ Toà A+B'); x jsonb; g jsonb; r uuid; u uuid; nd text;
BEGIN
  PERFORM pg_temp.lap_bot('giu','f9296fe1-955a-406c-87d1-e8138ad014a6',ARRAY[qab]);
  PERFORM pg_temp.lap_bot('khong','9a803710-c530-4a2e-9fb8-373b07ae4f03');
  PERFORM pg_temp.lap_bot('chu','de6f33f3-349f-4bec-bd3d-106192f6715e');

  -- ---------------------------------------------------------------- TẮT
  PERFORM pg_temp.bat(false); nd:='LẬP / TẮT'; d0:=pg_temp.so_du(qab);
  k:=pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua bóng đèn hành lang',120000)); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'giữ sổ, không ảnh ⇒ vào sổ ngay như hôm nay',p->>'duyet'='APPROVED' AND p->>'so'='POSTED' AND p->>'quyId'=qab::text AND k#>>'{g,result,vouchers,0,statusText}' LIKE 'Đã duyệt và CHI%',(k#>>'{g,result,vouchers,0,statusText}')||' '||p::text);
  k:=pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua ổ khoá cổng',130000)||jsonb_build_object('photos',pg_temp.anh('khoa tat'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'giữ sổ, có ảnh ⇒ vào sổ, ảnh gắn sau như hôm nay',p->>'so'='POSTED' AND p->>'anh'='1' AND pg_temp.so_du(qab)-d0=-250000,p::text);
  k:=pg_temp.lam('khong','expense.create',pg_temp.khoan('Mua chổi quét',140000));
  PERFORM pg_temp.kiem(nd,'không giữ sổ ⇒ từ chối cashbook_not_held như hôm nay',k->'xt'=jsonb_build_object('kind','rejected','reason','cashbook_not_held'),(k->'xt')::text);
  k:=pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua máy bơm',6000000)); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'vượt ngưỡng ⇒ chờ duyệt, giữ sổ trên phiếu như hôm nay',p->>'duyet'='UNAPPROVED' AND p->>'quyId'=qab::text AND k#>>'{g,result,vouchers,0,statusText}' LIKE 'Chờ duyệt%',(k#>>'{g,result,vouchers,0,statusText}')||' '||p::text);

  -- ---------------------------------------------------------------- BẬT
  PERFORM pg_temp.bat(true); nd:='LẬP / BẬT'; d0:=pg_temp.so_du(qab);
  k:=pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua dây điện',120000)); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'giữ sổ, KHÔNG ảnh ⇒ Chưa chi, sổ trống, nói thiếu ảnh',p->>'duyet'='UNAPPROVED' AND p->>'so'='UNPOSTED' AND p->>'quyId' IS NULL AND p->>'but'='0' AND k#>>'{g,result,vouchers,0,statusText}'='Đã lưu, chưa chi: thiếu ảnh chứng từ'
    AND k#>'{g,result,vouchers,0,cashbook}' IS NULL AND k#>>'{xt,preview,items,0,willBe}' LIKE 'LƯU, CHƯA CHI%thiếu ảnh chứng từ',(k#>>'{g,result,vouchers,0,statusText}')||' '||p::text);
  k:=pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua khoá phòng',130000)||jsonb_build_object('photos',pg_temp.anh('khoa bat'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'giữ sổ, CÓ ảnh ⇒ Đã chi ngay, đúng sổ, ảnh trên phiếu',p->>'duyet'='APPROVED' AND p->>'so'='POSTED' AND p->>'quyId'=qab::text AND p->>'anh'='1' AND p->>'but'='1' AND k#>>'{g,result,vouchers,0,statusText}'='Đã chi từ sổ DEMO Quỹ Toà A+B'
    AND k#>>'{xt,preview,items,0,willBe}'='CHI NGAY khi ghi — trừ sổ DEMO Quỹ Toà A+B' AND pg_temp.so_du(qab)-d0=-130000,(k#>>'{g,result,vouchers,0,statusText}')||' '||p::text);
  k:=pg_temp.lam('khong','expense.create',pg_temp.khoan('Mua chổi quét',140000)); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'KHÔNG giữ sổ, không ảnh ⇒ lưu Chưa chi, nói đủ hai lý do',p->>'duyet'='UNAPPROVED' AND p->>'quyId' IS NULL AND k#>>'{g,result,vouchers,0,statusText}'='Đã lưu, chưa chi: thiếu ảnh chứng từ; anh/chị không giữ sổ quỹ nào',k#>>'{g,result,vouchers,0,statusText}');
  k:=pg_temp.lam_anh('khong','expense.create',pg_temp.khoan('Mua cây lau nhà',150000)||jsonb_build_object('photos',pg_temp.anh('lau bat'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'KHÔNG giữ sổ, có ảnh ⇒ lưu Chưa chi, ảnh nằm trên phiếu',p->>'duyet'='UNAPPROVED' AND p->>'quyId' IS NULL AND p->>'anh'='1' AND k#>>'{g,result,vouchers,0,statusText}'='Đã lưu, chưa chi: anh/chị không giữ sổ quỹ nào' AND k#>>'{g,result,photoCount}'='1',(k#>>'{g,result,vouchers,0,statusText}')||' '||p::text);
  k:=pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua thang nhôm',160000,'{"cashbook":"DEMO Quỹ tiền mặt"}')||jsonb_build_object('photos',pg_temp.anh('thang'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'nêu sổ người khác giữ ⇒ lưu Chưa chi hoặc hỏi lại, không trừ sổ nào',(k#>>'{xt,kind}'='needs_input') OR (p->>'duyet'='UNAPPROVED' AND p->>'quyId' IS NULL),COALESCE(k#>>'{g,result,vouchers,0,statusText}',(k->'xt')::text));
  k:=pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua sơn tường',170000,jsonb_build_object('voucherDate',to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh'+interval '3 days','YYYY-MM-DD')))||jsonb_build_object('photos',pg_temp.anh('son'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'ngày phiếu ở tương lai ⇒ Chưa chi kèm lý do, hoặc bị từ chối như trước',(k#>>'{g,result,vouchers,0,statusText}'='Đã lưu, chưa chi: ngày phiếu ở tương lai' AND p->>'duyet'='UNAPPROVED') OR k#>>'{xt,kind}'='rejected',COALESCE(k#>>'{g,result,vouchers,0,statusText}',(k->'xt')::text));

  -- vượt ngưỡng: vẫn chi, xem trước nhắc, kết quả nêu cảnh báo
  d0:=pg_temp.so_du(qab);
  k:=pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua máy bơm tăng áp',6000000)||jsonb_build_object('photos',pg_temp.anh('bom'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'từ ngưỡng trở lên ⇒ VẪN chi đủ tiền',p->>'so'='POSTED' AND pg_temp.so_du(qab)-d0=-6000000,p::text);
  PERFORM pg_temp.kiem(nd,'   … xem trước nhắc mức',(k#>'{xt,warnings}')::text LIKE '%từ mức 5.000.000đ trở lên — vẫn chi ngay%',(k#>'{xt,warnings}')::text);
  PERFORM pg_temp.kiem(nd,'   … câu trả lời nêu cảnh báo của lõi Chi',k#>>'{g,result,vouchers,0,statusText}' LIKE 'Đã chi từ sổ%; lưu ý: %',k#>>'{g,result,vouchers,0,statusText}');

  -- phát lại cùng requestId: không lập hai lần, đúng câu trả lời cũ; đầu vào khác ⇒ request_conflict
  r:=gen_random_uuid(); u:=gen_random_uuid(); x:=pg_temp.khoan('Mua vòi nước',180000)||jsonb_build_object('photos',pg_temp.anh('voi'));
  k:=pg_temp.xt_anh('giu','expense.create',r,x); PERFORM pg_temp.tai('giu',r,u,x->'photos'); n0:=pg_temp.dem(); d0:=pg_temp.so_du(qab);
  g:=pg_temp.ghi_anh('giu','expense.create',r,x,k,u);
  PERFORM pg_temp.kiem(nd,'gửi lại cùng requestId ⇒ đúng câu trả lời cũ, một phiếu, trừ sổ một lần',pg_temp.ghi_anh('giu','expense.create',r,x,k,u)=g AND g->>'kind'='applied' AND pg_temp.dem()=n0+1 AND pg_temp.so_du(qab)-d0=-180000,g->>'kind');
  PERFORM pg_temp.kiem(nd,'cùng requestId, ảnh khác ⇒ request_conflict',pg_temp.ghi_anh('giu','expense.create',r,x||jsonb_build_object('photos',pg_temp.anh('voi khac')),k,u)->>'reason'='request_conflict',NULL);

  -- xem trước nói «chi ngay», trước lúc ghi người lập mất sổ ⇒ không âm thầm lưu Chưa chi
  r:=gen_random_uuid(); u:=gen_random_uuid(); x:=pg_temp.khoan('Mua van nước',190000)||jsonb_build_object('photos',pg_temp.anh('van'));
  k:=pg_temp.xt_anh('giu','expense.create',r,x); PERFORM pg_temp.tai('giu',r,u,x->'photos'); n0:=pg_temp.dem();
  g:=pg_temp.lui(format('UPDATE public.cashbook_possession_bindings SET valid_to=now()-interval ''1 second'' WHERE cashbook_id=%L AND reason=''thử một đường thu chi''',qab),
    format('SELECT pg_temp.ghi_anh(''giu'',''expense.create'',%L,%L,%L,%L)',r,x,k,u));
  PERFORM pg_temp.kiem(nd,'mất sổ giữa xem trước và ghi ⇒ state_changed, không lập phiếu nào',g->>'reason'='state_changed' AND pg_temp.dem()=n0,g::text);
  -- công tắc đổi giữa xem trước và ghi
  PERFORM pg_temp.bat(false); g:=pg_temp.ghi_anh('giu','expense.create',r,x,k,u);
  PERFORM pg_temp.kiem(nd,'công tắc tắt giữa xem trước và ghi ⇒ state_changed',g->>'reason'='state_changed' AND pg_temp.dem()=n0,g::text);
  PERFORM pg_temp.bat(true); g:=pg_temp.ghi_anh('giu','expense.create',r,x,k,u);
  PERFORM pg_temp.kiem(nd,'   … bật lại, cùng bản xem trước ⇒ ghi được',g->>'kind'='applied' AND pg_temp.dem()=n0+1,g#>>'{result,vouchers,0,statusText}');

  -- sổ đã chốt
  k:=pg_temp.lui(format('UPDATE public.accounts SET lock_date=(now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')::date WHERE id=%L',qab),
    format('SELECT pg_temp.lam_anh(''giu'',''expense.create'',%L)',pg_temp.khoan('Mua keo dán',90000)||jsonb_build_object('photos',pg_temp.anh('keo'))));
  PERFORM pg_temp.kiem(nd,'sổ đã chốt, có ảnh ⇒ period_locked trước khi ghi',k#>>'{xt,reason}'='period_locked',(k->'xt')::text);
  k:=pg_temp.lui(format('UPDATE public.accounts SET lock_date=(now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')::date WHERE id=%L',qab),
    format('SELECT jsonb_build_object(''g'',x.g,''p'',pg_temp.phieu(x.g#>>''{g,result,vouchers,0,code}'')) FROM (SELECT pg_temp.lam(''giu'',''expense.create'',%L) g) x',pg_temp.khoan('Mua keo dán',90000)));
  PERFORM pg_temp.kiem(nd,'sổ đã chốt, không ảnh ⇒ vẫn lưu Chưa chi (không đụng sổ)',k#>>'{p,duyet}'='UNAPPROVED' AND k#>>'{p,quyId}' IS NULL,COALESCE(k#>>'{g,g,result,vouchers,0,statusText}',k::text));
  k:=pg_temp.lam_anh('chu','expense.create',pg_temp.khoan('Mua thang gấp',160000,'{"cashbook":"DEMO Quỹ Toà C+D"}')||jsonb_build_object('photos',pg_temp.anh('thang gap'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'nêu sổ mình thấy nhưng không giữ ⇒ Chưa chi, nói rõ tên sổ',p->>'duyet'='UNAPPROVED' AND p->>'quyId' IS NULL AND k#>>'{g,result,vouchers,0,statusText}'='Đã lưu, chưa chi: anh/chị không giữ sổ DEMO Quỹ Toà C+D',COALESCE(k#>>'{g,result,vouchers,0,statusText}',(k->'xt')::text));

  -- nhiều khoản một lần: không kèm được ảnh (luật cũ của connector) ⇒ tất cả Chưa chi
  k:=pg_temp.lam('giu','expense.create',jsonb_build_object('items',jsonb_build_array(jsonb_build_object('buildingName','DEMO Toà A','amount',50000,'content','Mua ốc vít','category','Dụng cụ, đồ nghề'),jsonb_build_object('buildingName','DEMO Toà B','amount',60000,'content','Mua giẻ lau','category','Dụng cụ, đồ nghề'))));
  PERFORM pg_temp.kiem(nd,'hai khoản một lần ⇒ hai phiếu Chưa chi',jsonb_array_length(k#>'{g,result,vouchers}')=2 AND (SELECT bool_and(pg_temp.phieu(v->>'code')->>'duyet'='UNAPPROVED' AND pg_temp.phieu(v->>'code')->>'quyId' IS NULL) FROM jsonb_array_elements(k#>'{g,result,vouchers}') v) AND (k#>'{g,result,vouchers}')::text NOT LIKE '%Đã chi%',k#>>'{g,result,vouchers,1,statusText}');
  -- chủ giữ nhiều sổ, không nêu sổ
  k:=pg_temp.lam_anh('chu','expense.create',pg_temp.khoan('Mua nước uống',70000)||jsonb_build_object('photos',pg_temp.anh('nuoc'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'giữ nhiều sổ, không nêu sổ ⇒ dùng sổ mặc định như cách chọn hôm nay, xem trước đã nêu tên sổ',p->>'so'='POSTED' AND (k#>'{xt,preview}')::text LIKE '%'||(p->>'quy')||'%' AND k#>>'{g,result,vouchers,0,statusText}'='Đã chi từ sổ '||(p->>'quy'),left(COALESCE(k#>>'{g,result,vouchers,0,statusText}','')||' '||(k#>'{xt,preview}')::text,500));
  k:=pg_temp.lam_anh('chu','expense.create',pg_temp.khoan('Mua nước uống',71000,'{"cashbook":"DEMO Quỹ tiền mặt"}')||jsonb_build_object('photos',pg_temp.anh('nuoc2'))); p:=pg_temp.phieu(k#>>'{g,result,vouchers,0,code}');
  PERFORM pg_temp.kiem(nd,'giữ nhiều sổ, nêu tên sổ ⇒ chi đúng sổ đó',p->>'so'='POSTED' AND p->>'quyId'=q::text,(k#>>'{g,result,vouchers,0,statusText}')||' '||p::text);
  -- hàm lập phiếu kiểu cũ (connector không còn gọi)
  k:=pg_temp.phieu_cu('giu',qab,33000); p:=pg_temp.phieu(k#>>'{voucher,code}');
  PERFORM pg_temp.kiem(nd,'hàm lập phiếu kiểu cũ ⇒ nhận phiếu Chưa chi sổ trống, vẫn trả kết quả',k->>'outcome'='applied' AND k#>>'{voucher,approvalStatus}'='UNAPPROVED' AND k#>'{voucher,cashbookId}'='null'::jsonb AND p->>'quyId' IS NULL,k::text);
  PERFORM pg_temp.chot(nd);
  PERFORM pg_temp.tong();
END $t$;

$lui$);

-- ───────────── 03_chi ─────────────
SELECT pg_temp.cum('03_chi', $lui$
-- «Duyệt» của bot khi BẬT đổi thành «CHI»; TẮT giữ nguyên.
DO $t$
DECLARE k jsonb; p jsonb; nd text; qab uuid:=pg_temp.so('DEMO Quỹ Toà A+B'); qcd uuid:=pg_temp.so('DEMO Quỹ Toà C+D'); d0 numeric; d1 numeric; r uuid; u uuid; x jsonb; g jsonb;
  m_khong text; m_anh text; m_anh2 text; m_lon text; m_tat text; m_tat2 text; m_tat3 text; m_bs text; n0 bigint; c1 text;
BEGIN
  PERFORM pg_temp.lap_bot('giu','f9296fe1-955a-406c-87d1-e8138ad014a6',ARRAY[qab]);
  PERFORM pg_temp.lap_bot('khong','9a803710-c530-4a2e-9fb8-373b07ae4f03');
  PERFORM pg_temp.lap_bot('chu','de6f33f3-349f-4bec-bd3d-106192f6715e');

  -- ---------------------------------------------------------------- TẮT: đúng như hôm nay
  PERFORM pg_temp.bat(false); nd:='CHI / TẮT';
  m_tat:=pg_temp.ma(pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Sửa cổng lớn',6100000)||jsonb_build_object('photos',pg_temp.anh('cong1'))));
  m_tat2:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Sửa mái tôn',6200000)));
  PERFORM pg_temp.cu();
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat)));
  PERFORM pg_temp.kiem(nd,'người không có quyền duyệt ⇒ bị chặn như hôm nay',k#>>'{xt,loi}'='42501' OR k#>>'{xt,kind}'='rejected',(k->'xt')::text);
  k:=pg_temp.lam('khong','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat2),'post',false)); p:=pg_temp.phieu(m_tat2);
  PERFORM pg_temp.kiem(nd,'post=false, người có quyền duyệt ⇒ «chỉ duyệt» vẫn chạy',k#>>'{g,kind}'='applied' AND p->>'duyet'='APPROVED' AND p->>'so'='UNPOSTED',COALESCE((k->'g')::text,(k->'xt')::text));
  m_tat3:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Sửa trần thạch cao',6250000))); PERFORM pg_temp.cu();
  k:=pg_temp.lam('khong','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat3),'post',false,'cashbook','DEMO Quỹ Toà A+B')); p:=pg_temp.phieu(m_tat3);
  PERFORM pg_temp.kiem(nd,'connector mới gửi thêm tên sổ khi còn TẮT ⇒ vô hại, vẫn «chỉ duyệt»',k#>>'{g,kind}'='applied' AND p->>'duyet'='APPROVED' AND p->>'so'='UNPOSTED',COALESCE((k->'g')::text,(k->'xt')::text));
  k:=pg_temp.lam_anh('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat),'photos',pg_temp.anh('x')));
  PERFORM pg_temp.kiem(nd,'approve kèm ảnh ⇒ không nhận (như trước: chỉ lập phiếu mới kèm ảnh)',k#>>'{xt,reason}'='invalid_params' OR k#>>'{xt,loi}' IN ('42501','22023'),(k->'xt')::text);

  -- ---------------------------------------------------------------- BẬT
  PERFORM pg_temp.bat(true); nd:='CHI / BẬT';
  m_khong:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua bình nước',210000)));
  m_anh:=pg_temp.ma(pg_temp.lam_anh('khong','expense.create',pg_temp.khoan('Mua kệ sắt',220000)||jsonb_build_object('photos',pg_temp.anh('ke'))));
  m_anh2:=pg_temp.ma(pg_temp.lam_anh('khong','expense.create',pg_temp.khoan('Mua bàn làm việc',230000)||jsonb_build_object('photos',pg_temp.anh('ban'))));
  m_lon:=pg_temp.ma(pg_temp.lam_anh('khong','expense.create',pg_temp.khoan('Mua tủ điện',7000000)||jsonb_build_object('photos',pg_temp.anh('tu dien'))));
  PERFORM pg_temp.cu();

  -- một phiếu có ảnh sẵn, người giữ một sổ, KHÔNG có quyền duyệt
  d0:=pg_temp.so_du(qab);
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh))); p:=pg_temp.phieu(m_anh);
  PERFORM pg_temp.kiem(nd,'ảnh sẵn trên phiếu, người giữ MỘT sổ, không có quyền duyệt ⇒ chi được',p->>'so'='POSTED' AND p->>'quyId'=qab::text AND pg_temp.so_du(qab)-d0=-220000 AND k#>>'{g,result,items,0,outcome}'='paid' AND k#>>'{g,result,items,0,statusText}'='Đã chi từ sổ DEMO Quỹ Toà A+B',COALESCE((k->'g')::text,(k->'xt')::text));
  PERFORM pg_temp.kiem(nd,'   … bản xem trước nói rõ sổ và số tiền',k#>>'{xt,preview,summary}'='CHI 1 phiếu từ sổ DEMO Quỹ Toà A+B, tổng 220.000đ.' AND k#>>'{xt,preview,items,0,plan}'='CHI 220.000đ từ sổ DEMO Quỹ Toà A+B' AND k#>>'{xt,confirm}'='required',(k#>'{xt,preview}')::text);
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh)));
  PERFORM pg_temp.kiem(nd,'phiếu đã chi ⇒ từ chối not_pending, không trừ lần hai',k#>>'{xt,reason}'='not_pending' AND pg_temp.so_du(qab)-d0=-220000,(k->'xt')::text);

  -- thiếu ảnh, rồi kèm ảnh tin nhắn
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_khong)));
  PERFORM pg_temp.kiem(nd,'phiếu không ảnh ⇒ evidence_required',k#>>'{xt,reason}'='evidence_required' AND k->>'g' IS NULL,(k->'xt')::text);
  k:=pg_temp.lam_anh('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_khong),'photos',pg_temp.anh('binh','binh2'))); p:=pg_temp.phieu(m_khong);
  PERFORM pg_temp.kiem(nd,'kèm ảnh tin nhắn ⇒ gắn ảnh và chi',p->>'so'='POSTED' AND p->>'anh'='2' AND k#>>'{g,result,items,0,outcome}'='paid' AND k#>>'{g,result,photoCount}'='2',COALESCE((k->'g')::text,(k->'xt')::text));
  PERFORM pg_temp.kiem(nd,'   … xem trước nói kèm mấy ảnh',k#>>'{xt,preview,summary}'='CHI 1 phiếu từ sổ DEMO Quỹ Toà A+B, tổng 210.000đ; kèm 2 ảnh.' AND k#>>'{xt,preview,photoCount}'='2',(k#>'{xt,preview}')::text);

  -- không giữ sổ nào, dù có quyền duyệt
  k:=pg_temp.lam('khong','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh2)));
  PERFORM pg_temp.kiem(nd,'có quyền duyệt nhưng không giữ sổ ⇒ cashbook_not_held',k#>>'{xt,reason}'='cashbook_not_held',(k->'xt')::text);
  -- giữ nhiều sổ
  k:=pg_temp.lam('chu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh2)));
  PERFORM pg_temp.kiem(nd,'giữ NHIỀU sổ, không nêu ⇒ hỏi lại, kèm danh sách sổ đang giữ',k#>>'{xt,kind}'='needs_input' AND k#>>'{xt,field}'='cashbook' AND k#>>'{xt,why}'='unspecified' AND k#>>'{xt,wanted}'='' AND jsonb_array_length(k#>'{xt,candidates}')>=2,(k->'xt')::text);
  k:=pg_temp.lam('chu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh2),'cashbook','quỹ toà c'));
  PERFORM pg_temp.kiem(nd,'nêu sổ mình KHÔNG giữ ⇒ hỏi lại not_visible kèm sổ đang giữ',k#>>'{xt,why}'='not_visible' AND jsonb_array_length(k#>'{xt,candidates}')>=2,(k->'xt')::text);
  k:=pg_temp.lam('chu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh2),'cashbook','demo commission'));
  PERFORM pg_temp.kiem(nd,'tên khớp nhiều sổ ⇒ hỏi lại ambiguous',k#>>'{xt,why}'='ambiguous' AND jsonb_array_length(k#>'{xt,candidates}')=3,(k->'xt')::text);
  k:=pg_temp.lam('chu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_anh2),'cashbook','quỹ tiền mặt')); p:=pg_temp.phieu(m_anh2);
  PERFORM pg_temp.kiem(nd,'nêu đúng tên sổ (thiếu tiền tố) ⇒ chi từ sổ đó',p->>'quy'='DEMO Quỹ tiền mặt' AND p->>'so'='POSTED',COALESCE((k->'g')::text,(k->'xt')::text));

  -- vượt ngưỡng: không còn chặn, cảnh báo ở cả hai lượt
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_lon))); p:=pg_temp.phieu(m_lon);
  PERFORM pg_temp.kiem(nd,'vượt ngưỡng ⇒ vẫn chi; cảnh báo ở xem trước và ở câu trả lời',p->>'so'='POSTED' AND (k#>'{xt,warnings}')::text LIKE '%từ mức 5.000.000đ trở lên%' AND k#>>'{g,result,items,0,statusText}' LIKE '%; lưu ý: %',(k#>'{xt,warnings}')::text||' | '||(k#>>'{g,result,items,0,statusText}'));

  -- post=false không còn nghĩa
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat),'post',false));
  PERFORM pg_temp.kiem(nd,'post=false ⇒ invalid_params (không còn «chỉ duyệt»)',k#>>'{xt,reason}'='invalid_params',(k->'xt')::text);
  -- phiếu cũ: đã duyệt chưa chi (làm ở phần TẮT) và chờ duyệt cũ còn ghi sổ
  k:=pg_temp.lam_anh('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat2),'photos',pg_temp.anh('mai ton'))); p:=pg_temp.phieu(m_tat2);
  PERFORM pg_temp.kiem(nd,'phiếu cũ ĐÃ DUYỆT, chưa chi ⇒ chi được',p->>'so'='POSTED' AND p->>'quyId'=qab::text,COALESCE((k->'g')::text,(k->'xt')::text));
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_tat))); p:=pg_temp.phieu(m_tat);
  PERFORM pg_temp.kiem(nd,'phiếu cũ CHỜ DUYỆT, có ảnh ⇒ chi được',p->>'so'='POSTED' AND p->>'quyId'=qab::text,COALESCE((k->'g')::text,(k->'xt')::text));

  -- nhiều phiếu, một ảnh tin nhắn; phiếu không chi được bị bỏ qua và nói rõ
  m_khong:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua chổi',31000)));
  m_anh:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua xô',32000)));
  PERFORM pg_temp.cu(); d0:=pg_temp.so_du(qab); r:=gen_random_uuid(); u:=gen_random_uuid();
  x:=jsonb_build_object('voucherCodes',jsonb_build_array(m_khong,m_anh,m_lon),'photos',pg_temp.anh('chung mot anh'));
  k:=pg_temp.xt_anh('giu','expense.approve',r,x); PERFORM pg_temp.tai('giu',r,u,x->'photos'); g:=pg_temp.ghi_anh('giu','expense.approve',r,x,k,u);
  PERFORM pg_temp.kiem(nd,'ba phiếu chung một ảnh, một phiếu đã chi ⇒ chi hai, bỏ qua một, nói rõ',g#>>'{result,items,0,outcome}'='paid' AND g#>>'{result,items,1,outcome}'='paid' AND g#>>'{result,items,2,outcome}'='rejected' AND g#>>'{result,items,2,reason}'='not_pending' AND pg_temp.so_du(qab)-d0=-63000,COALESCE(g::text,k::text));
  PERFORM pg_temp.kiem(nd,'   … xem trước đếm đúng',k#>>'{preview,summary}'='CHI 2 phiếu từ sổ DEMO Quỹ Toà A+B, tổng 63.000đ; kèm 1 ảnh; không chi 1 phiếu.',k#>>'{preview,summary}');
  PERFORM pg_temp.kiem(nd,'   … gửi lại cùng requestId ⇒ đúng câu cũ, không trừ lần hai',pg_temp.ghi_anh('giu','expense.approve',r,x,k,u)=g AND pg_temp.so_du(qab)-d0=-63000,NULL);

  -- phiếu đổi giữa xem trước và ghi
  m_khong:=pg_temp.ma(pg_temp.lam_anh('khong','expense.create',pg_temp.khoan('Mua thảm',33000)||jsonb_build_object('photos',pg_temp.anh('tham'))));
  PERFORM pg_temp.cu(); r:=gen_random_uuid(); x:=jsonb_build_object('voucherCodes',jsonb_build_array(m_khong)); d0:=pg_temp.so_du(qab);
  k:=pg_temp.xt('giu','expense.approve',r,x);
  PERFORM pg_temp.lam('khong','expense.edit',jsonb_build_object('voucherCode',m_khong,'amount',39000,'reason','Gõ nhầm số tiền'));
  g:=pg_temp.ghi('giu','expense.approve',r,x,k); p:=pg_temp.phieu(m_khong);
  PERFORM pg_temp.kiem(nd,'phiếu bị sửa giữa xem trước và ghi ⇒ state_changed, không chi',(g->>'reason'='state_changed' OR g#>>'{result,items,0,outcome}'='state_changed') AND p->>'so'='UNPOSTED' AND p->>'tien'='39000' AND pg_temp.so_du(qab)=d0,g::text||' '||p::text);

  -- ảnh chỉ nằm ở phần bổ sung (gắn ảnh nhiều phiếu qua Zalo)
  m_bs:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua rèm cửa',34000))); PERFORM pg_temp.cu(); p:=pg_temp.phieu(m_bs);
  INSERT INTO storage.objects(bucket_id,name,owner,owner_id,metadata) VALUES('income-expense-attachments','f9296fe1-955a-406c-87d1-e8138ad014a6/bosung-rem.jpg','f9296fe1-955a-406c-87d1-e8138ad014a6','f9296fe1-955a-406c-87d1-e8138ad014a6','{"size":1200,"mimetype":"image/jpeg"}');
  BEGIN
    k:=pg_temp.goi('giu',format('SELECT to_jsonb(public.append_income_expense_supplement_v1(%L::uuid,%L,%L::jsonb,%L))',p->>'id','Ảnh gửi sau',jsonb_build_array(pg_temp.kho_anh()||'/storage/v1/object/public/income-expense-attachments/f9296fe1-955a-406c-87d1-e8138ad014a6/bosung-rem.jpg'),'thu-bosung-0001'));
  EXCEPTION WHEN OTHERS THEN k:=jsonb_build_object('loi',SQLSTATE,'msg',SQLERRM); END;
  RAISE NOTICE '   (bổ sung ảnh: %)',left(k::text,300);
  k:=pg_temp.lam('giu','expense.approve',jsonb_build_object('voucherCodes',jsonb_build_array(m_bs))); p:=pg_temp.phieu(m_bs);
  PERFORM pg_temp.kiem(nd,'ảnh chỉ có ở phần bổ sung ⇒ đưa lên phiếu làm chứng từ rồi chi',p->>'so'='POSTED' AND p->>'anh'='1',COALESCE(NULLIF(k->'g','null'::jsonb),k->'xt')::text);

  -- sổ đã chốt hôm nay
  m_bs:=pg_temp.ma(pg_temp.lam_anh('khong','expense.create',pg_temp.khoan('Mua khăn',35000)||jsonb_build_object('photos',pg_temp.anh('khan')))); PERFORM pg_temp.cu();
  k:=pg_temp.lui(format('UPDATE public.accounts SET lock_date=(now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')::date WHERE id=%L',qab),format('SELECT pg_temp.lam(''giu'',''expense.approve'',%L)',jsonb_build_object('voucherCodes',jsonb_build_array(m_bs))));
  PERFORM pg_temp.kiem(nd,'sổ đã chốt ⇒ period_locked',k#>>'{xt,reason}'='period_locked',(k->'xt')::text);
  PERFORM pg_temp.chot(nd);
  PERFORM pg_temp.tong();
END $t$;

$lui$);

-- ───────────── 04_huy_sua ─────────────
SELECT pg_temp.cum('04_huy_sua', $lui$
-- Bot HUỶ và SỬA phiếu chi; danh sách khoá báo cho connector.
DO $t$
DECLARE k jsonb; p jsonb; nd text; qab uuid:=pg_temp.so('DEMO Quỹ Toà A+B'); d0 numeric; m1 text; m2 text; m3 text; r uuid; g jsonb; x jsonb; ld text:='Ghi nhầm khoản này'; gia boolean:=to_regclass('app_private.gia_canh_bao') IS NOT NULL;
BEGIN
  PERFORM pg_temp.lap_bot('giu','f9296fe1-955a-406c-87d1-e8138ad014a6',ARRAY[qab]);
  PERFORM pg_temp.lap_bot('khong','9a803710-c530-4a2e-9fb8-373b07ae4f03');
  PERFORM pg_temp.lap_bot('chu','de6f33f3-349f-4bec-bd3d-106192f6715e');

  PERFORM pg_temp.bat(false); nd:='HUỶ / TẮT'; d0:=pg_temp.so_du(qab);
  m1:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua đinh',41000))); m2:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua máy khoan',6300000))); PERFORM pg_temp.cu();
  k:=pg_temp.lam('giu','expense.cancel',jsonb_build_object('voucherCode',m1,'reason',ld)); p:=pg_temp.phieu(m1);
  PERFORM pg_temp.kiem(nd,'phiếu đã vào sổ ⇒ bút toán đảo, câu chữ như hôm nay',p->>'duyet'='CANCELLED' AND k#>>'{g,result,statusText}'='Đã huỷ; đã tạo bút toán đảo vào sổ DEMO Quỹ Toà A+B' AND k#>>'{xt,preview,willBe}' LIKE 'ĐÃ VÀO SỔ%' AND pg_temp.so_du(qab)=d0,(k->'g')::text);
  k:=pg_temp.lam('giu','expense.cancel',jsonb_build_object('voucherCode',m2,'reason',ld));
  PERFORM pg_temp.kiem(nd,'phiếu chờ duyệt ⇒ câu chữ như hôm nay',k#>>'{g,result,statusText}'='Đã huỷ (chưa vào sổ nên sổ quỹ không đổi)' AND k#>>'{xt,preview,willBe}' LIKE 'CHƯA VÀO SỔ%',(k->'g')::text);

  PERFORM pg_temp.bat(true); nd:='HUỶ / BẬT'; d0:=pg_temp.so_du(qab);
  m1:=pg_temp.ma(pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua búa',42000)||jsonb_build_object('photos',pg_temp.anh('bua'))));
  m2:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua cưa',43000)));
  m3:=pg_temp.ma(pg_temp.lam_anh('giu','expense.create',pg_temp.khoan('Mua kìm',44000)||jsonb_build_object('photos',pg_temp.anh('kim')))); PERFORM pg_temp.cu();
  k:=pg_temp.lam('giu','expense.cancel',jsonb_build_object('voucherCode',m2,'reason',ld)); p:=pg_temp.phieu(m2);
  PERFORM pg_temp.kiem(nd,'phiếu Chưa chi ⇒ Đã huỷ, sổ không đổi',p->>'duyet'='CANCELLED' AND p->>'huy'='CANCELLED_UNPOSTED' AND k#>>'{g,result,statusText}'='Đã huỷ (phiếu chưa chi nên sổ quỹ không đổi)' AND k#>>'{g,result,cancellationKind}'='CANCELLED_UNPOSTED' AND k#>>'{xt,preview,willBe}'='CHƯA CHI ⇒ phiếu chuyển sang Đã huỷ, sổ quỹ không đổi',COALESCE((k->'g')::text,(k->'xt')::text));
  r:=gen_random_uuid(); x:=jsonb_build_object('voucherCode',m1,'reason',ld); k:=pg_temp.xt('giu','expense.cancel',r,x);
  PERFORM pg_temp.kiem(nd,'phiếu Đã chi ⇒ xem trước nói trả lại tiền về sổ nào; việc phụ nằm trong cảnh báo, không lặp câu trả tiền, không ký tự xuống dòng',k#>>'{preview,willBe}'='ĐÃ CHI từ sổ DEMO Quỹ Toà A+B ⇒ huỷ sẽ trả lại 42.000đ vào sổ đó, KHÔNG khôi phục được'
    AND CASE WHEN gia THEN (k->'warnings')::text LIKE '%Tiền trả lại đúng sổ đã ghi. Dòng hai%' AND (SELECT bool_and(w !~ '[[:cntrl:]]') FROM jsonb_array_elements_text(k->'warnings') w) ELSE k->'warnings'='[]'::jsonb END,(k->'preview'->>'willBe')||' '||(k->'warnings')::text);
  PERFORM pg_temp.kiem(nd,'   … xem trước không đụng tiền',pg_temp.phieu(m1)->>'so'='POSTED' AND pg_temp.so_du(qab)-d0=-86000,NULL);
  g:=pg_temp.ghi('giu','expense.cancel',r,x,k); p:=pg_temp.phieu(m1);
  PERFORM pg_temp.kiem(nd,'   … ghi: tiền về đúng sổ, đúng một bút toán đảo',p->>'duyet'='CANCELLED' AND p->>'huy'='CANCELLED_AFTER_POSTING' AND pg_temp.so_du(qab)-d0=-44000 AND g#>>'{result,statusText}'='Đã huỷ; tiền trả lại sổ DEMO Quỹ Toà A+B' AND p->>'but'='2',g::text||' '||p::text);
  PERFORM pg_temp.kiem(nd,'   … gửi lại cùng requestId ⇒ đúng câu cũ, không hoàn lần hai',pg_temp.ghi('giu','expense.cancel',r,x,k)=g AND pg_temp.so_du(qab)-d0=-44000,NULL);
  k:=pg_temp.lam('giu','expense.cancel',x);
  PERFORM pg_temp.kiem(nd,'phiếu đã huỷ ⇒ not_pending',k#>>'{xt,reason}'='not_pending',(k->'xt')::text);
  k:=pg_temp.lam('khong','expense.cancel',jsonb_build_object('voucherCode',m3,'reason',ld));
  PERFORM pg_temp.kiem(nd,'người KHÔNG giữ sổ đó, không phải chủ ⇒ cashbook_not_held (hoặc không có quyền)',k#>>'{xt,reason}' IN ('cashbook_not_held','not_allowed') OR k#>>'{xt,loi}'='42501',(k->'xt')::text);
  -- Bản A thật chỉ trả pending cho phiếu bàn giao, loại bot không bao giờ được huỷ ⇒ ca này chỉ dựng được bằng bản giả.
  IF gia THEN PERFORM set_config('test.huy_cho','on',true); k:=pg_temp.lam('giu','expense.cancel',jsonb_build_object('voucherCode',m3,'reason',ld)); PERFORM set_config('test.huy_cho','off',true);
    PERFORM pg_temp.kiem(nd,'cửa Huỷ chỉ gửi yêu cầu chờ bên kia ⇒ web_only, không nói đã huỷ',k#>>'{xt,reason}'='web_only',(k->'xt')::text); END IF;
  PERFORM set_config('test.huy_kem','on',true);
  k:=pg_temp.lam('chu','expense.cancel',jsonb_build_object('voucherCode',m3,'reason',ld)); p:=pg_temp.phieu(m3); PERFORM set_config('test.huy_kem','off',true);
  PERFORM pg_temp.kiem(nd,'CHỦ công ty huỷ phiếu chi từ sổ người khác giữ ⇒ được, tiền về sổ đó',k#>>'{g,kind}'='applied' AND p->>'duyet'='CANCELLED' AND pg_temp.so_du(qab)=d0,COALESCE((k->'g')::text,(k->'xt')::text));
  IF gia THEN PERFORM pg_temp.kiem(nd,'   … phiếu huỷ theo được nêu ở xem trước',(k#>'{xt,warnings}')::text LIKE '%Huỷ theo phiếu PT-KEM%',(k#>'{xt,warnings}')::text); END IF;
  m3:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua thước dây',44500))); PERFORM pg_temp.cu();
  k:=pg_temp.lam('giu','expense.cancel',jsonb_build_object('voucherCode',m3,'reason','ngắn')); p:=pg_temp.phieu(m3);
  PERFORM pg_temp.kiem(nd,'lý do dưới 8 ký tự ⇒ không huỷ, không báo lỗi lạ',p->>'duyet'='UNAPPROVED' AND k->>'g' IS NULL AND k#>>'{xt,kind}' IS DISTINCT FROM 'preview',(k->'xt')::text);
  k:=pg_temp.lam('giu','expense.cancel',jsonb_build_object('voucherCode',m3,'reason',ld));
  PERFORM pg_temp.kiem(nd,'   … cùng phiếu, lý do đủ dài ⇒ huỷ được',pg_temp.phieu(m3)->>'duyet'='CANCELLED',COALESCE((k->'g')::text,(k->'xt')::text));

  nd:='SỬA / BẬT';
  m1:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua sơn chống thấm',45000))); PERFORM pg_temp.cu();
  k:=pg_temp.lam('giu','expense.edit',jsonb_build_object('voucherCode',m1,'amount',46000,'cashbook','DEMO Quỹ Toà A+B','reason','Gõ nhầm số tiền')); p:=pg_temp.phieu(m1);
  PERFORM pg_temp.kiem(nd,'sửa tiền phiếu Chưa chi, có nêu sổ ⇒ đổi tiền, sổ vẫn trống, nói rõ',p->>'tien'='46000' AND p->>'quyId' IS NULL AND p->>'duyet'='UNAPPROVED' AND k#>>'{g,result,statusText}'='Đã sửa; phiếu vẫn chưa chi' AND (k#>'{xt,warnings}')::text LIKE '%nêu sổ khi chi phiếu%',COALESCE((k->'g')::text,(k->'xt')::text)||' '||(k#>'{xt,warnings}')::text);
  k:=pg_temp.lam('giu','expense.edit',jsonb_build_object('voucherCode',m1,'cashbook','DEMO Quỹ Toà A+B'));
  PERFORM pg_temp.kiem(nd,'chỉ đổi sổ ⇒ không có gì để sửa, không gắn sổ',pg_temp.phieu(m1)->>'quyId' IS NULL AND k#>>'{xt,kind}' IS DISTINCT FROM 'preview',(k->'xt')::text);
  nd:='SỬA / TẮT'; PERFORM pg_temp.bat(false);
  m2:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Mua máy hàn',6400000))); PERFORM pg_temp.cu();
  k:=pg_temp.lam('giu','expense.edit',jsonb_build_object('voucherCode',m2,'amount',6500000,'reason','Gõ nhầm số tiền')); p:=pg_temp.phieu(m2);
  PERFORM pg_temp.kiem(nd,'sửa phiếu chờ duyệt ⇒ giữ sổ, câu chữ như hôm nay',p->>'tien'='6500000' AND p->>'quyId'=qab::text AND k#>>'{g,result,statusText}'='Đã sửa; phiếu vẫn chờ duyệt',COALESCE((k->'g')::text,(k->'xt')::text));

  nd:='QUYỀN';
  k:=pg_temp.goi('giu',format('SELECT public.hermes_action_capabilities_v1(%L)',pg_temp.org()));
  PERFORM pg_temp.kiem(nd,'TẮT: người không có quyền duyệt ⇒ khoá duyệt tắt như hôm nay',k#>>'{permissions,income_expenses.approve_vouchers,allowed}'='false',(k#>'{permissions,income_expenses.approve_vouchers}')::text);
  PERFORM pg_temp.bat(true);
  k:=pg_temp.goi('giu',format('SELECT public.hermes_action_capabilities_v1(%L)',pg_temp.org()));
  PERFORM pg_temp.kiem(nd,'BẬT: khoá đó mở theo quyền xem phiếu',k#>>'{permissions,income_expenses.approve_vouchers,allowed}'='true' AND jsonb_array_length(k#>'{permissions,income_expenses.approve_vouchers,buildingIds}')=4,(k#>'{permissions,income_expenses.approve_vouchers}')::text);
  PERFORM pg_temp.chot('HUỶ / SỬA');
  PERFORM pg_temp.tong();
END $t$;

$lui$);

-- ───────────── 05_bang_ke ─────────────
SELECT pg_temp.cum('05_bang_ke', $lui$
-- Bảng kê gửi qua Zalo: nhiều dòng chung ảnh, gửi lại không ghi hai lần, dò trùng thấy phiếu sổ trống, huỷ cả đợt, đo thời gian.
DO $t$
DECLARE k jsonb; k2 jsonb; p jsonb; nd text; qab uuid:=pg_temp.so('DEMO Quỹ Toà A+B'); d0 numeric; n0 bigint; o uuid; o2 uuid; ph jsonb; pr jsonb; m1 text; r uuid; x jsonb; g jsonb; rows jsonb; bat boolean; i int; thu text;
BEGIN
  PERFORM pg_temp.lap_bot('giu','f9296fe1-955a-406c-87d1-e8138ad014a6',ARRAY[qab]); PERFORM pg_temp.lap_zalo('giu');

  FOREACH bat IN ARRAY ARRAY[false,true] LOOP
    PERFORM pg_temp.bat(bat); nd:='BẢNG KÊ / '||CASE WHEN bat THEN 'BẬT' ELSE 'TẮT' END;
    ph:=pg_temp.anh('bang ke '||bat,'chuyen khoan '||bat); d0:=pg_temp.so_du(qab); n0:=pg_temp.dem();
    o:=pg_temp.nhan_lenh('giu',ph); PERFORM pg_temp.kiem(nd,'worker nhận lệnh',o IS NOT NULL,o::text); CONTINUE WHEN o IS NULL;
    pr:=pg_temp.bang_ke(o,jsonb_build_array(pg_temp.dong(1,'Bóng đèn tầng 1 '||bat,51000),pg_temp.dong(2,'Bóng đèn tầng 2 '||bat,52000),pg_temp.dong(3,'Dây điện '||bat,53000,'{"buildingName":"DEMO Toà B"}')),ph);
    k:=pg_temp.ghi_bang('giu',pr);
    PERFORM pg_temp.kiem(nd,'ba dòng chung hai ảnh ⇒ ba phiếu ĐÃ CHI, trừ sổ đủ',k#>>'{kq,kind}'='applied' AND pg_temp.dem()=n0+3 AND pg_temp.so_du(qab)-d0=-156000 AND (SELECT bool_and(v->>'postingStatus'='POSTED' AND pg_temp.phieu(v->>'code')->>'anh'='2') FROM jsonb_array_elements(k#>'{kq,result,vouchers}') v),k::text);
    -- gửi lại: cùng ảnh ở tin mới, cùng lệnh
    o2:=pg_temp.nhan_lenh('giu',ph,'lập lại bảng kê này giúp mình'); k2:=pg_temp.ghi_bang('giu',pr);
    PERFORM pg_temp.kiem(nd,'gửi lại CÙNG ảnh ⇒ cùng lệnh, phát lại đúng kết quả, không thêm phiếu, không trừ sổ',o2=o AND k2->'kq'=k->'kq' AND k2#>>'{gan,replay}'='true' AND pg_temp.dem()=n0+3 AND pg_temp.so_du(qab)-d0=-156000,(k2->'gan')::text);
    -- chụp lại ảnh khác, cùng nội dung bảng ⇒ nghi trùng, phải hỏi
    ph:=pg_temp.anh('chup lai '||bat,'chuyen khoan '||bat); o2:=pg_temp.nhan_lenh('giu',ph); k2:=pg_temp.ghi_bang('giu',(pr-'photos'-'orderId')||jsonb_build_object('photos',ph,'orderId',o2));
    PERFORM pg_temp.kiem(nd,'chụp lại ảnh khác, cùng bảng ⇒ chỉ xem trước, nêu ba dòng nghi trùng',k2#>>'{kq,kind}'='preview' AND jsonb_array_length(k2#>'{kq,preview,duplicates}')=3 AND pg_temp.dem()=n0+3,(k2#>'{kq,preview,duplicates}')::text);
    PERFORM set_config('thu.ma_dot_'||bat,k#>>'{kq,result,batchCode}',true);
  END LOOP;
  nd:='BẢNG KÊ / BẬT';

  -- dò trùng thấy phiếu Chưa chi sổ trống
  m1:=pg_temp.ma(pg_temp.lam('giu','expense.create',pg_temp.khoan('Thay ổ cắm phòng khách',61000))); p:=pg_temp.phieu(m1);
  ph:=pg_temp.anh('bang trung','ck trung'); o:=pg_temp.nhan_lenh('giu',ph); n0:=pg_temp.dem(); d0:=pg_temp.so_du(qab);
  pr:=pg_temp.bang_ke(o,jsonb_build_array(pg_temp.dong(1,'Thay ổ cắm phòng khách',61000),pg_temp.dong(2,'Mua công tắc',62000)),ph); k:=pg_temp.ghi_bang('giu',pr);
  PERFORM pg_temp.kiem(nd,'đã có phiếu Chưa chi (sổ trống) trùng nội dung ⇒ dò ra, hỏi trước khi ghi',p->>'quyId' IS NULL AND k#>>'{kq,kind}'='preview' AND jsonb_array_length(k#>'{kq,preview,duplicates}')=1 AND k#>>'{kq,preview,duplicates,0,code}'=m1 AND pg_temp.dem()=n0,(k#>'{kq,preview,duplicates}')::text);
  k2:=pg_temp.dong_y('giu',k#>>'{kq,preview,line}'); k:=pg_temp.ghi_bang('giu',pr);
  PERFORM pg_temp.kiem(nd,'   … trả lời «ok» ⇒ ghi, ra Đã chi',k#>>'{kq,kind}'='applied' AND pg_temp.dem()=n0+2 AND pg_temp.so_du(qab)-d0=-123000,(k2::text)||' '||left(k::text,500));

  -- vượt mức: cảnh báo trong kết quả
  ph:=pg_temp.anh('bang lon','ck lon'); o:=pg_temp.nhan_lenh('giu',ph); k:=pg_temp.ghi_bang('giu',pg_temp.bang_ke(o,jsonb_build_array(pg_temp.dong(1,'Thay máy bơm tổng',8000000),pg_temp.dong(2,'Công lắp máy bơm',300000)),ph));
  PERFORM pg_temp.kiem(nd,'dòng vượt mức ⇒ vẫn chi, kết quả mang cảnh báo kèm mã phiếu',k#>>'{kq,kind}'='applied' AND jsonb_array_length(k#>'{kq,result,warnings}')=1 AND k#>>'{kq,result,warnings,0,codes,0}'=k#>>'{kq,result,vouchers,0,code}',(k#>'{kq,result,warnings}')::text);

  -- mất sổ, sổ đã chốt: bảng kê vẫn từ chối cả đợt như trước
  ph:=pg_temp.anh('bang chot','ck chot'); o:=pg_temp.nhan_lenh('giu',ph); pr:=pg_temp.bang_ke(o,jsonb_build_array(pg_temp.dong(1,'Mua vòi sen',63000)),ph); n0:=pg_temp.dem();
  k:=pg_temp.lui(format('UPDATE public.accounts SET lock_date=(now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')::date WHERE id=%L',qab),format('SELECT pg_temp.ghi_bang(''giu'',%L)',pr));
  PERFORM pg_temp.kiem(nd,'sổ đã chốt ⇒ period_locked cho cả bảng, không phiếu nào',k#>>'{kq,reason}'='period_locked' AND pg_temp.dem()=n0,k::text);
  k:=pg_temp.lui(format('UPDATE public.cashbook_possession_bindings SET valid_to=now()-interval ''1 second'' WHERE cashbook_id=%L AND reason=''thử một đường thu chi''',qab),format('SELECT pg_temp.ghi_bang(''giu'',%L)',pr));
  PERFORM pg_temp.kiem(nd,'người gửi không giữ sổ ⇒ bảng kê từ chối cả đợt như trước',k#>>'{kq,kind}' IN ('rejected','needs_input') AND pg_temp.dem()=n0,k::text);

  -- dòng thu hồi: phiếu THU không đổi luật
  thu:='thu chi khác';
  ph:=pg_temp.anh('bang thu','ck thu'); o:=pg_temp.nhan_lenh('giu',ph); d0:=pg_temp.so_du(qab);
  k:=pg_temp.ghi_bang('giu',pg_temp.bang_ke(o,jsonb_build_array(pg_temp.dong(1,'Thay máy lạnh phòng A',900000,'{"category":"Sửa điện"}')),ph,jsonb_build_array(jsonb_build_object('sourceRow',2,'buildingName','DEMO Toà A','amount',200000,'content','Thợ mua lại xác máy','category',thu))));
  RAISE NOTICE '   (dòng thu hồi, hạng mục «%»: %)',thu,left(k::text,900);
  IF k#>>'{kq,kind}'='preview' THEN k2:=pg_temp.dong_y('giu',k#>>'{kq,preview,line}');
    k:=pg_temp.ghi_bang('giu',pg_temp.bang_ke(o,jsonb_build_array(pg_temp.dong(1,'Thay máy lạnh phòng A',900000,'{"category":"Sửa điện"}')),ph,jsonb_build_array(jsonb_build_object('sourceRow',2,'buildingName','DEMO Toà A','amount',200000,'content','Thợ mua lại xác máy','category',thu)))); END IF;
  PERFORM pg_temp.kiem(nd,'dòng thu hồi ⇒ một phiếu CHI Đã chi và một phiếu THU đã vào sổ, sổ chỉ giảm phần chênh',k#>>'{kq,kind}'='applied' AND pg_temp.so_du(qab)-d0=-700000
    AND EXISTS(SELECT 1 FROM public.income_expenses ie WHERE ie.organization_id=pg_temp.org() AND ie.type='INCOME' AND ie.approval_status='APPROVED' AND ie.posting_status='POSTED' AND ie.account_id=qab AND ie.total_amount=200000 AND ie.created_at>=now()-interval '1 second'),left(k::text,900));

  -- huỷ cả đợt: hai đợt đầu (một lập lúc TẮT, một lập lúc BẬT) đều huỷ được khi BẬT
  FOREACH bat IN ARRAY ARRAY[true,false] LOOP
    d0:=pg_temp.so_du(qab); r:=gen_random_uuid(); x:=jsonb_build_object('batchCode',current_setting('thu.ma_dot_'||bat));
    k:=pg_temp.goi('giu',format('SELECT public.hermes_expense_statement_cancel_v1(%L::jsonb,''expense.statement_cancel'',''preview'',%L::uuid,%L::jsonb)',(SELECT binding FROM pg_temp.bot WHERE ten='giu'),r,x));
    g:=pg_temp.goi('giu',format('SELECT public.hermes_expense_statement_cancel_v1(%L::jsonb,''expense.statement_cancel'',''apply'',%L::uuid,%L::jsonb,%L::jsonb,%L)',(SELECT binding FROM pg_temp.bot WHERE ten='giu'),r,x,k->'resolved',k->>'basis'));
    PERFORM pg_temp.kiem(nd,'huỷ cả đợt lập lúc '||CASE WHEN bat THEN 'BẬT' ELSE 'TẮT' END||' ⇒ ba phiếu Đã huỷ, tiền về sổ',g->>'kind'='applied' AND pg_temp.so_du(qab)-d0=156000,left(k::text,900)||' ||| '||left(g::text,700));
    PERFORM pg_temp.kiem(nd,'   … gửi lại lệnh huỷ ⇒ không hoàn lần hai',pg_temp.goi('giu',format('SELECT public.hermes_expense_statement_cancel_v1(%L::jsonb,''expense.statement_cancel'',''apply'',%L::uuid,%L::jsonb,%L::jsonb,%L)',(SELECT binding FROM pg_temp.bot WHERE ten='giu'),r,x,k->'resolved',k->>'basis'))=g AND pg_temp.so_du(qab)-d0=156000,NULL);
  END LOOP;

  -- thời gian: 30 dòng
  FOREACH bat IN ARRAY ARRAY[false,true] LOOP
    PERFORM pg_temp.bat(bat); ph:=pg_temp.anh('ba muoi '||bat,'ck ba muoi '||bat); o:=pg_temp.nhan_lenh('giu',ph);
    SELECT jsonb_agg(pg_temp.dong(s,'Vật tư số '||s||' '||bat,10000+s) ORDER BY s) INTO rows FROM generate_series(1,30) s;
    k:=pg_temp.ghi_bang('giu',pg_temp.bang_ke(o,rows,ph));
    PERFORM pg_temp.kiem('THỜI GIAN',CASE WHEN bat THEN 'BẬT' ELSE 'TẮT' END||': bảng kê 30 dòng, 2 ảnh',k#>>'{kq,kind}'='applied' AND jsonb_array_length(k#>'{kq,result,vouchers}')=30,(k->>'ms')||' ms; kết quả '||octet_length((k->'kq')::text)||' byte');
  END LOOP;
  PERFORM pg_temp.chot('BẢNG KÊ');
  PERFORM pg_temp.tong();
END $t$;

$lui$);

-- ───────────── 06_copilot_luong ─────────────
SELECT pg_temp.cum('06_copilot_luong', $lui$
-- Copilot: phiếu chi chỉ chi ở trang Thu chi; chốt lương dừng khi còn hoa hồng chưa chi. TẮT giữ nguyên.
DO $t$
DECLARE k jsonb; g jsonb; x jsonb; nd text; bat boolean; o uuid:=pg_temp.org(); qtm uuid:=pg_temp.so('DEMO Quỹ tiền mặt'); qab uuid:=pg_temp.so('DEMO Quỹ Toà A+B'); so_luong uuid; mau uuid; hh uuid; ky date:=date_trunc('month',now())::date;
  chu uuid:='de6f33f3-349f-4bec-bd3d-106192f6715e'; ql uuid:='fb0651bb-1cbd-4016-b0bf-3611dae49a63'; ho uuid; cho uuid; da_duyet uuid; da_chi uuid; thu uuid; thu_duyet uuid; ao uuid; h1 uuid; h2 uuid; h3 uuid; loi text:='chi_tren_trang_thu_chi: Phiếu chi chỉ còn nút Chi. Mở trang Thu chi, chọn phiếu rồi bấm Chi.';
  s jsonb; nv jsonb;
BEGIN
  PERFORM pg_temp.lap_bot('chu',chu); PERFORM pg_temp.mo_copilot();
  SELECT account_id INTO so_luong FROM app_private.salary_commission_books WHERE organization_id=o;
  SELECT id INTO mau FROM public.income_expenses WHERE organization_id=o AND deleted_at IS NULL AND type='EXPENSE' AND approval_status='UNAPPROVED' AND posting_status='UNPOSTED' AND user_id=chu AND system_source IS NULL ORDER BY created_at DESC LIMIT 1;
  SELECT id INTO hh FROM public.income_expense_types t WHERE organization_id=o AND lower(t.type::text)='expense' AND (upper(COALESCE(t.category,''))='HOA HỒNG' OR t.name ~* 'hoa h[ồô]ng|hhmg') ORDER BY t.name LIMIT 1;
  RAISE NOTICE 'mẫu % | hạng mục hoa hồng % | sổ hoa hồng %',pg_temp.tt(mau),hh,so_luong;

  FOREACH bat IN ARRAY ARRAY[false,true] LOOP
    PERFORM pg_temp.bat(bat); nd:='COPILOT / '||CASE WHEN bat THEN 'BẬT' ELSE 'TẮT' END; PERFORM pg_temp.don_kh();
    cho:=pg_temp.chep(mau,'{"name":"thử chờ","total_amount":120000}'); da_duyet:=pg_temp.chep(mau,'{"name":"thử đã duyệt","approval_status":"APPROVED","review_state":"RESOLVED"}');
    da_chi:=pg_temp.chep(mau,jsonb_build_object('name','thử đã chi','approval_status','APPROVED','posting_status','POSTED','account_id',qtm,'review_state','RESOLVED'));
    ao:=pg_temp.chep(mau,jsonb_build_object('name','thử hoa hồng qua lương','account_id',so_luong,'posting_mode','NON_CASH','posting_status','NOT_APPLICABLE'));
    thu:=pg_temp.chep(mau,'{"name":"thử thu chờ","type":"INCOME"}'); thu_duyet:=pg_temp.chep(mau,'{"name":"thử thu đã duyệt","type":"INCOME","approval_status":"APPROVED","review_state":"RESOLVED"}');

    k:=pg_temp.xem_truoc('chu','copilot_preview_ie_duyet_v1',jsonb_build_object('income_expense_id',cho));
    PERFORM pg_temp.kiem(nd,'xem trước «duyệt» phiếu chi chờ ⇒ '||CASE WHEN bat THEN 'từ chối, chỉ sang trang Thu chi' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg'=loi AND k->>'loi'='55000' ELSE k#>>'{preview,hau_qua}' LIKE 'Se duyet phieu%' END,k::text);
    k:=pg_temp.xem_truoc('chu','copilot_preview_ie_duyet_vao_so_v1',jsonb_build_object('income_expense_id',cho,'cashbook_id',qtm,'posted_on',current_date));
    PERFORM pg_temp.kiem(nd,'xem trước «duyệt và vào sổ» phiếu chi ⇒ '||CASE WHEN bat THEN 'từ chối' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg'=loi ELSE k ? 'canonical' END,left(k::text,300));
    k:=pg_temp.xem_truoc('chu','copilot_preview_ie_vao_so_v1',jsonb_build_object('income_expense_id',da_duyet,'cashbook_id',qtm,'posted_on',current_date));
    PERFORM pg_temp.kiem(nd,'xem trước «vào sổ» phiếu chi đã duyệt ⇒ '||CASE WHEN bat THEN 'từ chối' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg'=loi ELSE k ? 'canonical' END,left(k::text,300));
    k:=pg_temp.xem_truoc('chu','copilot_preview_ie_duyet_v1',jsonb_build_object('income_expense_id',thu));
    x:=pg_temp.xem_truoc('chu','copilot_preview_ie_vao_so_v1',jsonb_build_object('income_expense_id',thu_duyet,'cashbook_id',qtm,'posted_on',current_date));
    PERFORM pg_temp.kiem(nd,'phiếu THU: duyệt, vào sổ ⇒ như hôm nay',k ? 'canonical' AND x ? 'canonical',left(k::text,150)||' | '||left(x::text,150));
    k:=pg_temp.xem_truoc('chu','copilot_preview_ie_duyet_v1',jsonb_build_object('income_expense_id',da_chi)); x:=pg_temp.xem_truoc('chu','copilot_preview_ie_duyet_v1',jsonb_build_object('income_expense_id',ao));
    PERFORM pg_temp.kiem(nd,'phiếu đã chi, phiếu hoa hồng trả qua lương (không có nút Chi) ⇒ như hôm nay',k#>>'{preview,canh_bao}' LIKE 'Phieu DA duyet%' AND x ? 'canonical',left(k::text,150)||' | '||left(x::text,150));

    -- kế hoạch nhiều bước
    s:=jsonb_build_array(jsonb_build_object('hanh_dong','income_expense.create_draft','du_lieu',jsonb_build_object('loai','CHI','so_tien',90000,'ten_phieu','thử nháp '||bat,'toa_nha','DEMO Toà A','hang_muc','Mua đồ điện nước')));
    k:=pg_temp.lap_kh('chu',s); g:=pg_temp.duyet_kh('chu',k); x:=pg_temp.chay_buoc('chu',k,1,(g->>'plan_version')::int); ho:=(x#>>'{step,outcome,entity_id}')::uuid;
    PERFORM pg_temp.kiem(nd,'kế hoạch «lập nháp phiếu chi» chạy được, ra phiếu chưa chi, sổ trống',x->>'plan_status'='DONE' AND pg_temp.tt(ho)='UNAPPROVED/UNPOSTED/trống',COALESCE(x::text,'')||' '||COALESCE(pg_temp.tt(ho),'')||' '||left(k::text,200));
    k:=pg_temp.lap_kh('chu',s||jsonb_build_array(jsonb_build_object('hanh_dong','income_expense.nop_ho_so','du_lieu','{"$ref_step":1}'::jsonb)));
    PERFORM pg_temp.kiem(nd,'kế hoạch «lập nháp rồi nộp duyệt» phiếu chi ⇒ '||CASE WHEN bat THEN 'từ chối ngay lúc lập kế hoạch' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg'=loi ELSE k->>'ok'='true' END,left(k::text,260));
    k:=pg_temp.lap_kh('chu',jsonb_build_array(jsonb_build_object('hanh_dong','income_expense.create_draft','du_lieu',jsonb_build_object('loai','THU','so_tien',90000,'ten_phieu','thử nháp thu '||bat,'toa_nha','DEMO Toà A','hang_muc','thu chi khác')),jsonb_build_object('hanh_dong','income_expense.nop_ho_so','du_lieu','{"$ref_step":1}'::jsonb)));
    PERFORM pg_temp.kiem(nd,'   … cùng kế hoạch đó với phiếu THU ⇒ như hôm nay',k->>'ok'='true',left(k::text,200)); PERFORM pg_temp.don_kh();
    k:=pg_temp.lap_kh('chu',jsonb_build_array(jsonb_build_object('hanh_dong','income_expense.nop_ho_so','du_lieu',jsonb_build_object('voucher_id',ho))));
    PERFORM pg_temp.kiem(nd,'nộp duyệt phiếu chi có sẵn ⇒ '||CASE WHEN bat THEN 'từ chối' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg'=loi ELSE k->>'ok'='true' END,left(k::text,200));
    k:=pg_temp.lap_kh('chu',jsonb_build_array(jsonb_build_object('hanh_dong','income_expense.duyet','du_lieu',jsonb_build_object('income_expense_id',cho))));
    PERFORM pg_temp.kiem(nd,'kế hoạch có bước «duyệt» phiếu chi ⇒ '||CASE WHEN bat THEN 'từ chối, câu mang mã để web dịch' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg'='step_preview_failed:1:'||loi ELSE k->>'ok'='true' END,left(k::text,260));
    IF NOT bat THEN -- kế hoạch đồng ý lúc TẮT, công tắc BẬT trước khi chạy
      g:=pg_temp.duyet_kh('chu',k); PERFORM pg_temp.bat(true); x:=pg_temp.chay_buoc('chu',k,1,(g->>'plan_version')::int);
      PERFORM pg_temp.kiem('COPILOT / BẬT','kế hoạch «duyệt» đã đồng ý từ lúc TẮT ⇒ bước hỏng với mã rõ, phiếu không đổi',x#>>'{step,status}'='FAILED' AND x->>'error_code'='chi_tren_trang_thu_chi' AND pg_temp.tt(cho)='UNAPPROVED/UNPOSTED/trống',x::text||' '||pg_temp.tt(cho));
      PERFORM pg_temp.bat(false); PERFORM pg_temp.don_kh();
      k:=pg_temp.lap_kh('chu',jsonb_build_array(jsonb_build_object('hanh_dong','income_expense.nop_ho_so','du_lieu',jsonb_build_object('voucher_id',ho)))); g:=pg_temp.duyet_kh('chu',k); PERFORM pg_temp.bat(true); x:=pg_temp.chay_buoc('chu',k,1,(g->>'plan_version')::int);
      PERFORM pg_temp.kiem('COPILOT / BẬT','kế hoạch «nộp duyệt» đã đồng ý từ lúc TẮT ⇒ bước hỏng với mã rõ, không sinh yêu cầu duyệt',x->>'error_code'='chi_tren_trang_thu_chi' AND NOT EXISTS(SELECT 1 FROM public.approval_requests a WHERE a.subject_id=ho),x::text);
      PERFORM pg_temp.bat(false); END IF;
    PERFORM pg_temp.don_kh();
  END LOOP;

  -- ---------------------------------------------------------------- chốt lương
  UPDATE public.profit_monthly SET status='LOCKED' WHERE organization_id=o AND period_month=ky AND status<>'LOCKED';
  FOREACH bat IN ARRAY ARRAY[false,true] LOOP
    PERFORM pg_temp.bat(bat); nd:='CHỐT LƯƠNG / '||CASE WHEN bat THEN 'BẬT' ELSE 'TẮT' END; PERFORM pg_temp.don_kh();
    h1:=pg_temp.chep(mau,'{"name":"hoa hồng chưa chi","total_amount":321000}',hh,ky+4); h2:=pg_temp.chep(mau,jsonb_build_object('name','hoa hồng sổ thật chưa chi','total_amount',322000,'account_id',qab),hh,ky+4);
    h3:=pg_temp.chep(mau,jsonb_build_object('name','hoa hồng qua lương','total_amount',323000,'account_id',so_luong,'posting_mode','NON_CASH','posting_status','NOT_APPLICABLE'),hh,ky+4);
    nv:=jsonb_build_object('staff_id',ql,'base_salary',5000000,'gross_total',5321000,'take_home',5321000,'commission_total',321000,'commission_voucher_ids',jsonb_build_array(h1));
    k:=pg_temp.xem_truoc('chu','copilot_preview_salary_khoa_thang_v1',jsonb_build_object('period_month',ky,'managers',jsonb_build_array(nv)));
    PERFORM pg_temp.kiem(nd,'hoa hồng chưa chọn sổ, chưa chi ⇒ '||CASE WHEN bat THEN 'dừng ở bản xem trước, nêu mã phiếu' ELSE 'bản xem trước như hôm nay' END,
      CASE WHEN bat THEN k->>'loi'='55000' AND k->>'msg' LIKE 'hoa_hong_chua_chi: Hoa hồng chưa chi từ sổ quỹ%THU-%(chưa chọn sổ)%' ELSE k#>>'{preview,hau_qua}' LIKE '%duyet kem 1 phieu hoa hong%' END,COALESCE(k->>'msg',k#>>'{preview,hau_qua}'));
    k:=pg_temp.xem_truoc('chu','copilot_preview_salary_khoa_thang_v1',jsonb_build_object('period_month',ky,'managers',jsonb_build_array(nv||jsonb_build_object('commission_voucher_ids',jsonb_build_array(h2)))));
    PERFORM pg_temp.kiem(nd,'hoa hồng ở sổ thật, chưa chi ⇒ '||CASE WHEN bat THEN 'dừng, nêu tên sổ' ELSE 'như hôm nay' END,CASE WHEN bat THEN k->>'msg' LIKE 'hoa_hong_chua_chi:%(sổ DEMO Quỹ Toà A+B)%' ELSE k ? 'canonical' END,COALESCE(k->>'msg',k#>>'{preview,hau_qua}'));
    k:=pg_temp.xem_truoc('chu','copilot_preview_salary_khoa_thang_v1',jsonb_build_object('period_month',ky,'managers',jsonb_build_array(nv||jsonb_build_object('commission_voucher_ids',jsonb_build_array(h3)))));
    PERFORM pg_temp.kiem(nd,'hoa hồng trả qua lương ⇒ qua'||CASE WHEN bat THEN ', chữ «tinh kem» thay «duyet kem»' ELSE '' END,k#>>'{preview,hau_qua}' LIKE '%'||CASE WHEN bat THEN 'tinh' ELSE 'duyet' END||' kem 1 phieu hoa hong%',COALESCE(k->>'msg',k#>>'{preview,hau_qua}'));
    -- chạy thật qua kế hoạch
    k:=pg_temp.lap_kh('chu',jsonb_build_array(jsonb_build_object('hanh_dong','salary.khoa_thang','du_lieu',jsonb_build_object('period_month',ky,'managers',jsonb_build_array(nv||jsonb_build_object('commission_voucher_ids',jsonb_build_array(h3),'commission_total',323000,'gross_total',5323000,'take_home',5323000))))));
    g:=pg_temp.duyet_kh('chu',k); x:=pg_temp.lui(NULL,format('SELECT to_jsonb(t) FROM (SELECT z.r,pg_temp.luong(%L,%L) sm,pg_temp.tt(%L) hh FROM (SELECT pg_temp.chay_buoc(''chu'',%L::jsonb,1,%s) r OFFSET 0) z) t',ql,ky,h3,k,g->>'plan_version'));
    PERFORM pg_temp.kiem(nd,'chốt lương thật với hoa hồng trả qua lương ⇒ chốt được',x#>>'{r,plan_status}'='DONE' AND x->>'sm'='LOCKED' AND x->>'hh' LIKE 'APPROVED/NOT_APPLICABLE/%',x::text||' '||left(COALESCE(k->>'msg',''),200));
    IF bat THEN -- phiếu đổi cách trả sau bản xem trước
      x:=pg_temp.lui(format('SET LOCAL session_replication_role=replica; UPDATE public.income_expenses SET account_id=NULL,posting_mode=''CASHBOOK'',posting_status=''UNPOSTED'' WHERE id=%L; SET LOCAL session_replication_role=origin',h3),format('SELECT pg_temp.chay_buoc(''chu'',%L::jsonb,1,%s)',k,g->>'plan_version'));
      PERFORM pg_temp.kiem(nd,'phiếu bị chuyển khỏi trả qua lương sau khi đồng ý ⇒ bước hỏng, không chốt, không duyệt hộ',x->>'error_code'='hoa_hong_chua_chi' AND NOT EXISTS(SELECT 1 FROM public.salary_monthly WHERE staff_id=ql AND period_month=ky AND status='LOCKED'),x::text);
    END IF;
  END LOOP;
  PERFORM pg_temp.tong();
END $t$;

$lui$);

DO $$ DECLARE v_sai text; v_tong int; BEGIN
  SELECT count(*), string_agg(cum || ' ' || ca, E'\n') FILTER (WHERE NOT dat) INTO v_tong, v_sai FROM pg_temp.tong_ket;
  IF v_sai IS NOT NULL OR (SELECT count(DISTINCT cum) FROM pg_temp.tong_ket) <> 5 THEN RAISE EXCEPTION E'Còn ca sai:\n%', COALESCE(v_sai, 'có cụm không chạy'); END IF;
  RAISE NOTICE 'ĐẠT CẢ % ca', v_tong;
END $$;
