-- Bảng kê phiếu chi Zalo (04/12/2026), sau lần bot không lập được ~23 phiếu chi và báo sai "kỳ tháng 11 đã chốt":
--   1. Ngày lập phiếu mặc định là HÔM NAY (giờ Việt Nam), tính vào tháng lập; ngày làm dịch vụ in trên chứng từ chỉ ghi vào nội dung. Lệnh bảng
--      kê không còn nhận ngày / kỳ theo từng dòng; một ngày lập (voucherDate) hoặc một kỳ (period) cho CẢ bảng chỉ được bind khi không sau hôm
--      nay và chính tin lệnh người dùng gửi (tin mới nhất của lệnh) nêu đúng ngày / kỳ đó NGAY SAU cụm chỉ ý lập / ghi sổ (danh sách cụm ở
--      app_private.hermes_statement_date_said_v1) — không thì invalid_params kèm dữ kiện (field = đúng trường lỗi, why = not_said / future).
--      Hai hằng table_keys / row_keys của hàm dựng kế hoạch và hàm kiểm "người dùng đã nói" là chỗ đổi quyết định này. Production chưa có lệnh
--      bảng kê nào (đo 04/12/2026) nên đổi khuôn tham số được; chữ ký và kiểu trả về của mọi hàm giữ nguyên.
--   2. Từ chối vì khoá kỳ nêu đủ dữ kiện theo số dòng bảng kê (sourceRow): kiểm trước mọi dòng bằng hàm đọc dữ kiện khoá của
--      20261204065229_hermes_expense_lock_facts_v1 trước khi ghi; hàm ghi web vẫn báo khoá thì đọc lại dữ kiện. MỌI nhánh từ chối / hỏi lại
--      TRƯỚC khi ghi (bind: request_conflict của lô chưa có biên nhận, ngày / kỳ chưa nói hoặc ở tương lai; ghi: lõi giải từ chối, tham số sai,
--      đích không hợp lệ, sổ không giữ, ảnh thiếu, khoá kỳ, hàm ghi web từ chối) đặt needs_resolution ⇒ người dùng gửi lại lệnh kèm cùng hai
--      ảnh là làm mới được lệnh, không kẹt request_conflict; lệnh đã có biên nhận không bao giờ được làm mới (lô đã ghi chỉ ghi một lần).
--   2b. Cửa chặn ghi trùng với phiếu cũ (lô vào lại từ bản xem trước / form web): vì ngày lập nay là hôm nay, không so ngày phiếu / kỳ nữa mà
--      xét phiếu đang hiệu lực của chính người dùng lập trong 60 ngày qua (created_at), cùng toà, phòng, sổ, số tiền, nội dung, hạng mục.
--   3. Công ty chưa có dòng chính sách Hermes dùng chính sách hiệu lực (bật, mọi quyền thao tác đang bật — như 20261014000503 và mẫu
--      20261127172703); có dòng mà thiếu quyền ⇒ tắt; kết nối vẫn phải có đủ ba quyền. Áp cho bốn chỗ: nhận lệnh từ worker, bind, tuỳ chọn /
--      ngữ cảnh kết nối, ngữ cảnh ghi.
--   4. Công ty chưa chọn hạng mục dịch vụ bảng kê: dòng thiết bị điện lạnh nhận hạng mục dùng được có rule_key 'dien_lanh' (đầu tiên theo
--      sort_order, tên, id); không có thì hỏi lại như trước.
-- Ghim md5 thân đang chạy (20261203070952 đo production 04/12/2026) hoặc thân của chính file ⇒ áp lại được. Riêng hàm ngữ cảnh: thân
-- production là 529d2657db57c6e169d433fdbc051ced (20261203070952), 20261204055502 (PR #582) đổi thành 10fbc105a7fbb9d6190b6084251a51cd và file
-- này chỉ nhận thân sau #582 ⇒ THỨ TỰ ÁP: 20261204055228 → 20261204055502 → 20261204065229 → 20261204065232 (áp sai thứ tự ⇒ body_drift,
-- không đổi gì). Không ghi dữ liệu nghiệp vụ. Idempotent.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','ee6d0e9c25e6ffb88c179f4ffc4c5ed3','2f3d93445c93ab0ce1e65b639aefaa07'],
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','ebf8b20dc690d0648283887ce6739890','d423bc15d029ae8d23f75893c2d2ed25'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','2f6030fbae96719f2c52bf0bf686c51e','cae29d321bf5de4199ef07cf48c250fb'],
  ARRAY['app_private.hermes_statement_options_v1(jsonb,text)','3c7725010fae2fe1128a7adb3fcbc44c','6949e94979bca9e9b01802a51002a9c9'],
  ARRAY['app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','10fbc105a7fbb9d6190b6084251a51cd','9a672199347a3affc1b7c9b80a54301a'],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','f7f4674bdc6e8644539bbd80548dd85d','922a38d5f82dc7e778f1008905c57794']];
  i int;
BEGIN
  IF to_regprocedure('app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)') IS NULL
    OR to_regprocedure('app_private.hermes_effective_org_policy_v1(uuid,text[],text[],uuid[])') IS NULL
    OR to_regprocedure('public.ie_dien_lanh_text_v1(text)') IS NULL OR to_regprocedure('public.hermes_name_fold_v1(text)') IS NULL THEN
    RAISE EXCEPTION 'hermes_statement_today_dependency_invalid'; END IF;
  FOR i IN 1..array_length(pins,1) LOOP
    IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid=to_regprocedure(pins[i][1])),'') NOT IN (pins[i][2],pins[i][3])
      THEN RAISE EXCEPTION 'hermes_statement_today_body_drift'; END IF;
  END LOOP;
END $requires$;

-- Tin lệnh người dùng có nói rõ ngày lập / kỳ này không — BẢO THỦ: chỉ tính ngày / kỳ đứng NGAY SAU một cụm chỉ ý lập / ghi sổ.
--   Ngày lập: "ngày lập", "ngày lập phiếu", "ngày phiếu", "ngày chi", "ngày hạch toán", "ngày ghi sổ", "lập ngày", "lập phiếu ngày", "ghi ngày",
--     "ghi sổ ngày", "lấy ngày" (sau cụm được có ":" / "là", "ngày", "mùng / mồng"), rồi "05/12", "5-12-2026", "5.12.26", "5 tháng 12
--     [năm 2026]" hoặc "hôm nay / hôm qua / hôm kia".
--   Kỳ: "kỳ tháng", "tính vào tháng", "ghi vào tháng", "thuộc tháng" rồi "12", "12/2026", "12 năm 2026", "này", "trước"; hoặc "kỳ 12/2026".
--   Không ghi năm ⇒ năm gần nhất không ở tương lai (giờ Việt Nam). Mọi cụm trong tin phải chỉ CÙNG một ngày / một kỳ. Ngày làm dịch vụ ("vệ
--   sinh máy lạnh ngày 5/12"), số / mã phòng ("phòng 5/12", "P.T12"), "ký 12 phiếu", số tiền, mã phiếu không đứng sau cụm nên không tính;
--   ngày in trên ảnh không phải tin lệnh. Có / không dấu, hoa / thường như nhau (chữ hoa tiếng Việt hạ tại đây, không phụ thuộc locale).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_date_said_v1(p_text text,p_date date,p_period text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE today constant date:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date; s text; m text[]; dd int; mm int; yy int; y int;
  said date; said_month text; hit boolean:=false;
  date_re constant text:='\m(?:ngay (?:lap(?: phieu)?|phieu|chi|hach toan|ghi so)|(?:lap(?: phieu)?|ghi(?: so)?|lay) ngay)(?: ?:| la)? (?:ngay )?'
    ||'(?:(?:mung|mong) )?(?:([0-9]{1,2}) ?[/.-] ?([0-9]{1,2})(?: ?[/.-] ?([0-9]{4}|[0-9]{2}))?|([0-9]{1,2}) thang ([0-9]{1,2})(?: nam ([0-9]{4}))?'
    ||'|hom (nay|qua|kia))(?![a-z0-9]|[/.-][0-9])';
  period_re constant text:='\m(?:(?:ky|tinh vao|ghi vao|thuoc) thang(?: ?:| la)? (?:([0-9]{1,2})(?: ?[/.-] ?([0-9]{4}|[0-9]{2})| nam ([0-9]{4}))?'
    ||'|(nay|truoc))|ky ([0-9]{1,2}) ?[/.-] ?([0-9]{4}))(?![a-z0-9]|[/.-][0-9])';
BEGIN
  IF p_text IS NULL OR (p_date IS NULL AND p_period IS NULL) OR p_period !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' THEN RETURN false; END IF;
  s:=public.hermes_name_fold_v1(translate(p_text,'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
    'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'));
  IF p_date IS NOT NULL THEN
    FOR m IN SELECT x FROM regexp_matches(s,date_re,'g') x LOOP
      said:=NULL;
      IF m[7] IS NOT NULL THEN said:=today-CASE m[7] WHEN 'nay' THEN 0 WHEN 'qua' THEN 1 ELSE 2 END;
      ELSE
        dd:=COALESCE(m[1],m[4])::int; mm:=COALESCE(m[2],m[5])::int; yy:=COALESCE(m[3],m[6])::int;
        IF yy<100 THEN yy:=yy+2000; END IF;
        IF mm BETWEEN 1 AND 12 AND dd>=1 THEN
          FOR y IN SELECT g FROM generate_series(COALESCE(yy,extract(year FROM today)::int),COALESCE(yy,extract(year FROM today)::int-4),-1) g LOOP
            IF dd<=extract(day FROM make_date(y,mm,1)+interval '1 month'-interval '1 day') AND (yy IS NOT NULL OR make_date(y,mm,dd)<=today) THEN
              said:=make_date(y,mm,dd); EXIT; END IF;
          END LOOP;
        END IF;
      END IF;
      IF said IS DISTINCT FROM p_date THEN RETURN false; END IF;
      hit:=true;
    END LOOP;
    IF NOT hit THEN RETURN false; END IF;
  END IF;
  IF p_period IS NOT NULL THEN
    hit:=false;
    FOR m IN SELECT x FROM regexp_matches(s,period_re,'g') x LOOP
      said_month:=NULL;
      IF m[4] IS NOT NULL THEN said_month:=to_char(today-CASE m[4] WHEN 'nay' THEN interval '0' ELSE interval '1 month' END,'YYYY-MM');
      ELSE
        mm:=COALESCE(m[1],m[5])::int; yy:=COALESCE(m[2],m[3],m[6])::int;
        IF yy<100 THEN yy:=yy+2000; END IF;
        IF mm BETWEEN 1 AND 12 THEN
          said_month:=to_char(make_date(COALESCE(yy,extract(year FROM today)::int-CASE WHEN mm>extract(month FROM today) THEN 1 ELSE 0 END),mm,1),'YYYY-MM');
        END IF;
      END IF;
      IF said_month IS DISTINCT FROM p_period THEN RETURN false; END IF;
      hit:=true;
    END LOOP;
    IF NOT hit THEN RETURN false; END IF;
  END IF;
  RETURN true;
END $fn$;
ALTER FUNCTION app_private.hermes_statement_date_said_v1(text,date,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_date_said_v1(text,date,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

CREATE OR REPLACE FUNCTION public.hermes_zalo_expense_statement_order_v1(
  p_account uuid,p_instance uuid,p_generation uuid,p_sender text,p_message text,p_sent_ms bigint,p_confirmation text,p_photos jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE x app_private.hermes_zalo_bindings; o app_private.hermes_expense_statement_orders; e app_private.hermes_expense_statement_events;
  now_at timestamptz:=clock_timestamp(); evidence text; canonical_photos jsonb; policy app_private.hermes_org_policies;
  needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'hermes_zalo_denied' USING ERRCODE='42501'; END IF;
  IF COALESCE(p_sender,'') !~ '^[1-9][0-9]{0,39}$' OR COALESCE(p_message,'') !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(btrim(COALESCE(p_confirmation,''))) NOT BETWEEN 1 AND 1600 OR p_sent_ms IS NULL
     OR p_sent_ms NOT BETWEEN floor(extract(epoch FROM now_at-interval '5 minutes')*1000) AND floor(extract(epoch FROM now_at+interval '30 seconds')*1000)
     OR NOT app_private.hermes_statement_photos_ok_v1(p_photos) THEN RETURN NULL; END IF;
  SELECT b.* INTO x FROM app_private.hermes_zalo_bindings b
    JOIN app_private.hermes_connections c ON c.id=b.connection_id AND c.epoch=b.connection_epoch AND c.state='ACTIVE'
      AND c.organization_id=b.organization_id AND c.user_id=b.user_id AND c.assistant_id=b.assistant_id
    JOIN public.zalo_accounts a ON a.id=b.account_id AND a.organization_id=b.organization_id AND a.kind='personal' AND a.status='connected'
    JOIN app_private.hermes_zalo_bots bot ON bot.account_id=a.id AND bot.organization_id=a.organization_id AND bot.enabled AND bot.version=b.bot_version
    JOIN app_private.hermes_zalo_ingress_sessions i ON i.account_id=a.id AND i.organization_id=a.organization_id AND i.own_uid=a.zalo_uid
      AND i.account_owner_id=a.user_id AND i.login_requested_at IS NOT DISTINCT FROM a.login_requested_at
    JOIN public.zalo_worker_lease lease ON lease.id='singleton' AND lease.instance_id=i.instance_id AND lease.heartbeat_at>now_at-interval '30 seconds'
    WHERE b.state='ACTIVE' AND a.id=p_account AND b.sender_uid=p_sender AND p_sender<>i.own_uid
      AND i.instance_id=p_instance AND i.generation=p_generation AND p_sent_ms >= floor(extract(epoch FROM greatest(i.registered_at,b.activated_at))*1000)
      AND needed <@ c.action_capabilities
    FOR SHARE OF b,c;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Chính sách hiệu lực của công ty (không có dòng ⇒ bật, mọi quyền thao tác đang bật); giữ dòng chính sách nếu có như trước.
  PERFORM 1 FROM app_private.hermes_org_policies po WHERE po.organization_id=x.organization_id FOR SHARE;
  policy:=app_private.hermes_effective_org_policy_v1(x.organization_id,'{}'::text[],needed,NULL);
  IF NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false) THEN RETURN NULL; END IF;
  -- Serialize even a secondary delivery ID, before reserving a new pair of files.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_account::text||':'||p_message,0));
  SELECT * INTO e FROM app_private.hermes_expense_statement_events WHERE account_id=p_account AND message_id=p_message;
  IF FOUND THEN
    IF e.sent_ms IS DISTINCT FROM p_sent_ms OR e.command_text IS DISTINCT FROM p_confirmation OR e.photos IS DISTINCT FROM p_photos THEN RETURN NULL; END IF;
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=e.order_id AND organization_id=x.organization_id
      AND user_id=x.user_id AND connection_id=x.connection_id AND connection_epoch=x.connection_epoch AND binding_id=x.id AND binding_epoch=x.epoch;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('orderId',o.order_id);
  END IF;
  SELECT string_agg(p->>'sha256', ':' ORDER BY p->>'sha256'), jsonb_agg(p ORDER BY p->>'sha256')
    INTO evidence, canonical_photos FROM jsonb_array_elements(p_photos) p;
  INSERT INTO app_private.hermes_expense_statement_orders(organization_id,user_id,connection_id,connection_epoch,binding_id,binding_epoch,
    account_id,message_id,sent_ms,command_text,photos,evidence_key)
    VALUES (x.organization_id,x.user_id,x.connection_id,x.connection_epoch,x.id,x.epoch,p_account,p_message,p_sent_ms,p_confirmation,canonical_photos,evidence)
    ON CONFLICT DO NOTHING RETURNING * INTO o;
  IF NOT FOUND THEN
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders
      WHERE organization_id=x.organization_id AND user_id=x.user_id AND evidence_key=evidence FOR UPDATE;
    IF NOT FOUND OR o.connection_id<>x.connection_id OR o.connection_epoch<>x.connection_epoch OR o.binding_id<>x.id OR o.binding_epoch<>x.epoch
      OR o.account_id<>p_account OR o.photos IS DISTINCT FROM canonical_photos OR (o.message_id=p_message AND (o.sent_ms<>p_sent_ms OR o.command_text<>p_confirmation))
      OR EXISTS (SELECT 1 FROM app_private.hermes_expense_statement_orders old WHERE old.account_id=p_account AND old.message_id=p_message AND old.order_id<>o.order_id)
      THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO app_private.hermes_expense_statement_events(account_id,message_id,order_id,sent_ms,command_text,photos)
    VALUES(p_account,p_message,o.order_id,p_sent_ms,p_confirmation,p_photos);
  IF o.message_id<>p_message AND (o.needs_resolution OR o.expires_at<=now_at) AND NOT EXISTS(
    SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id) THEN
    -- A fresh, trusted command with the same pair can correct an unresolved, rejected or expired batch.
    -- Re-delivery of an old message never renews or changes the plan.
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=NULL,grant_key=NULL,needs_resolution=false,
      expires_at=now_at+interval '24 hours' WHERE order_id=o.order_id;
  END IF;
  RETURN jsonb_build_object('orderId',o.order_id);
END $fn$;

-- The order contains the media identity from the worker. Transient cache references stay
-- out of the financial identity so a redelivery of the same bytes can recover a receipt.
-- table_keys: ngày lập / kỳ chung cho cả bảng (chỉ khi tin lệnh nói rõ, kiểm ở bind); row_keys: trường của từng dòng (không có ngày / kỳ).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_plan_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE rows jsonb:=p->'items'; sums jsonb:=p->'totals'; photos jsonb; row jsonb; photo jsonb; k text;
  last_no int:=0; total numeric:=0;
  table_keys constant text[]:=ARRAY['voucherDate','period'];
  row_keys constant text[]:=ARRAY['sourceRow','buildingName','roomName','amount','content','category','payee','cashbook'];
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-(ARRAY['orderId','items','photos','totals']||table_keys)<>'{}'::jsonb
     OR COALESCE(p->>'orderId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     OR jsonb_typeof(rows) IS DISTINCT FROM 'array' OR jsonb_array_length(rows) NOT BETWEEN 1 AND 30
     OR jsonb_typeof(p->'photos') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'photos')<>2
     OR jsonb_typeof(sums) IS DISTINCT FROM 'object' OR sums-ARRAY['count','expense','offset','paid']<>'{}'::jsonb
     OR p ? 'period' AND (jsonb_typeof(p->'period') IS DISTINCT FROM 'string' OR p->>'period' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')
     OR p ? 'voucherDate' AND (jsonb_typeof(p->'voucherDate') IS DISTINCT FROM 'string' OR p->>'voucherDate' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$')
     THEN RETURN NULL; END IF;
  IF p ? 'voucherDate' THEN
    BEGIN
      IF to_char((p->>'voucherDate')::date,'YYYY-MM-DD')<>p->>'voucherDate' THEN RETURN NULL; END IF;
    EXCEPTION WHEN OTHERS THEN RETURN NULL;
    END;
  END IF;
  FOREACH k IN ARRAY ARRAY['count','expense','offset','paid'] LOOP
    IF jsonb_typeof(sums->k) IS DISTINCT FROM 'number' OR COALESCE(sums->>k,'') !~ '^-?(0|[1-9][0-9]{0,14})$' THEN RETURN NULL; END IF;
  END LOOP;
  FOR row IN SELECT value FROM jsonb_array_elements(rows) LOOP
    IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR row-row_keys<>'{}'::jsonb
       OR jsonb_typeof(row->'sourceRow') IS DISTINCT FROM 'number' OR COALESCE(row->>'sourceRow','') !~ '^[1-9][0-9]{0,5}$'
       OR jsonb_typeof(row->'amount') IS DISTINCT FROM 'number' OR COALESCE(row->>'amount','') !~ '^[1-9][0-9]{0,12}$'
       OR jsonb_typeof(row->'content') IS DISTINCT FROM 'string' OR length(btrim(row->>'content')) NOT BETWEEN 1 AND 200
       OR jsonb_typeof(row->'buildingName') IS DISTINCT FROM 'string' OR length(btrim(row->>'buildingName')) NOT BETWEEN 1 AND 120
       THEN RETURN NULL; END IF;
    FOREACH k IN ARRAY ARRAY['roomName','category','payee','cashbook'] LOOP
      IF row ? k AND (jsonb_typeof(row->k) IS DISTINCT FROM 'string' OR length(btrim(row->>k)) NOT BETWEEN 1 AND 200) THEN RETURN NULL; END IF;
    END LOOP;
    IF (row->>'sourceRow')::int<=last_no THEN RETURN NULL; END IF;
    last_no:=(row->>'sourceRow')::int; total:=total+(row->>'amount')::numeric;
  END LOOP;
  IF (sums->>'count')::numeric<>jsonb_array_length(rows) OR (sums->>'expense')::numeric<>total
     OR (sums->>'offset')::numeric>0 OR (sums->>'paid')::numeric<0 OR (sums->>'paid')::numeric<>total+(sums->>'offset')::numeric
     THEN RETURN NULL; END IF;
  photos:='[]'::jsonb;
  FOR photo IN SELECT value FROM jsonb_array_elements(p->'photos') ORDER BY value->>'sha256' LOOP
    IF COALESCE(photo->>'photoRef','') !~ '^zimg_[a-f0-9]{32}$' THEN RETURN NULL; END IF;
    photos:=photos||jsonb_build_array(photo-'photoRef');
  END LOOP;
  IF NOT app_private.hermes_statement_photos_ok_v1(photos) OR p#>>'{photos,0,photoRef}'=p#>>'{photos,1,photoRef}' THEN RETURN NULL; END IF;
  RETURN jsonb_set(p,'{photos}',photos);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_store_bind_expense_statement_v1(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE b jsonb:=payload->'binding'; plan jsonb:=app_private.hermes_statement_plan_v1(payload->'params');
  o app_private.hermes_expense_statement_orders; c app_private.hermes_connections; applied boolean; needed text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
  policy app_private.hermes_org_policies; said text; today date; field text; why text;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR payload-ARRAY['binding','requestId','params']<>'{}'::jsonb
    OR plan IS NULL OR plan->>'orderId' IS DISTINCT FROM payload->>'requestId' THEN RETURN jsonb_build_object('outcome','rejected','reason','invalid_params'); END IF;
  BEGIN
    c:=app_private.hermes_private_command_connection_v1(b->>'tokenDigest');
  EXCEPTION WHEN insufficient_privilege THEN RETURN jsonb_build_object('outcome','rejected','reason','not_allowed');
  END;
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=(plan->>'orderId')::uuid FOR UPDATE;
  IF o.order_id IS NOT NULL THEN policy:=app_private.hermes_effective_org_policy_v1(o.organization_id,'{}'::text[],needed,NULL); END IF;
  IF o.order_id IS NULL OR c.id::text IS DISTINCT FROM b->>'connectionId' OR c.epoch::text IS DISTINCT FROM b->>'expectedEpoch'
     OR c.state IS DISTINCT FROM 'ACTIVE' OR c.id IS DISTINCT FROM o.connection_id OR c.user_id IS DISTINCT FROM o.user_id
     OR c.organization_id IS DISTINCT FROM o.organization_id OR c.epoch IS DISTINCT FROM o.connection_epoch
     OR NOT COALESCE(needed<@c.action_capabilities,false)
     OR NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false)
     OR NOT EXISTS (SELECT 1 FROM app_private.hermes_zalo_bindings x WHERE x.id=o.binding_id AND x.state='ACTIVE' AND x.epoch=o.binding_epoch AND x.connection_epoch=c.epoch AND x.connection_id=c.id)
     THEN RETURN jsonb_build_object('outcome','rejected','reason','not_allowed'); END IF;
  IF o.photos IS DISTINCT FROM plan->'photos' THEN RETURN jsonb_build_object('outcome','rejected','reason','evidence_required'); END IF;
  IF o.bound_params IS NOT NULL AND o.bound_params IS DISTINCT FROM plan THEN
    -- Lô chưa ghi (không có biên nhận) ⇒ cần làm rõ: lệnh mới kèm cùng hai ảnh làm mới được lệnh. Lô đã có biên nhận không bao giờ được gắn kế
    -- hoạch mới (hàm nhận lệnh không làm mới lệnh đã có biên nhận dù cờ đang bật).
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=o.order_id AND NOT EXISTS(
      SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id);
    RETURN jsonb_build_object('outcome','rejected','reason','request_conflict');
  END IF;
  SELECT EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id
     AND r.connection_id=c.id AND r.request_id=o.order_id AND r.action='expense.statement_create' AND r.state='applied') INTO applied;
  IF NOT applied AND o.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('outcome','rejected','reason','evidence_required'); END IF;
  IF o.bound_params IS NULL THEN
    -- Ngày lập / kỳ chung: không sau hôm nay (giờ Việt Nam) và chỉ khi tin lệnh mới nhất của lệnh này nói rõ đúng ngày / kỳ đó sau cụm chỉ ý
    -- lập / ghi sổ (app_private.hermes_statement_date_said_v1; không lấy ngày in trên ảnh chứng từ). Báo đúng trường lỗi; lô chưa ghi gì nên
    -- đặt needs_resolution: lệnh mới kèm cùng hai ảnh làm mới được lệnh.
    IF plan ? 'voucherDate' OR plan ? 'period' THEN
      today:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
      SELECT e.command_text INTO said FROM app_private.hermes_expense_statement_events e WHERE e.order_id=o.order_id
        ORDER BY e.sent_ms DESC,e.message_id DESC LIMIT 1;
      IF (plan->>'voucherDate')::date>today THEN field:='voucherDate'; why:='future';
      ELSIF plan->>'period'>to_char(today,'YYYY-MM') THEN field:='period'; why:='future';
      ELSIF plan ? 'voucherDate' AND NOT COALESCE(app_private.hermes_statement_date_said_v1(said,(plan->>'voucherDate')::date,NULL),false) THEN
        field:='voucherDate'; why:='not_said';
      ELSIF plan ? 'period' AND NOT COALESCE(app_private.hermes_statement_date_said_v1(said,NULL,plan->>'period'),false) THEN
        field:='period'; why:='not_said';
      END IF;
      IF field IS NOT NULL THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=o.order_id;
        RETURN jsonb_build_object('outcome','rejected','reason','invalid_params','facts',jsonb_build_object('field',field,'why',why));
      END IF;
    END IF;
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=plan, grant_key=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')
      WHERE order_id=o.order_id RETURNING * INTO o;
  END IF;
  RETURN jsonb_build_object('grant',o.grant_key,'replay',applied);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_options_v1(base jsonb,kind text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(base->>'organizationId')::uuid; key constant text:='income_expenses.statement_create';
  needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
  caps jsonb; paths text[]; common_ids uuid[]; selected uuid; choices jsonb; category_choices jsonb; scope_ids uuid[]; offered text;
  policy app_private.hermes_org_policies;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid()::text IS DISTINCT FROM base->>'userId' OR org IS NULL THEN
    RAISE EXCEPTION 'hermes_not_permitted' USING ERRCODE='42501'; END IF;
  IF kind='org' THEN
    PERFORM app_private.require_perm_v1(org,'users.edit','quản lý quyền trợ lý Hermes');
    SELECT x.category_id INTO selected FROM app_private.hermes_statement_service_categories x WHERE x.organization_id=org;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'label',t.name) ORDER BY t.name,t.id),'[]') INTO category_choices
      FROM public.income_expense_types t WHERE t.organization_id=org AND app_private.hermes_expense_category_ok_v1(org,t.id);
    IF jsonb_array_length(category_choices)>1000 THEN RAISE EXCEPTION 'hermes_too_many_categories' USING ERRCODE='22023'; END IF;
    base:=base||jsonb_build_object('statementServiceCategory',jsonb_build_object('categoryId',selected,'choices',category_choices));
    paths:=ARRAY['choices','action'];
    IF NOT EXISTS (SELECT 1 FROM app_private.hermes_capabilities h WHERE h.capability=key AND h.enabled AND h.mode='action') THEN RETURN base; END IF;
  ELSIF kind IN ('connection','context') THEN
    -- Chính sách hiệu lực: công ty chưa có dòng chính sách ⇒ bật, mọi phạm vi; có dòng mà thiếu quyền ⇒ tắt.
    policy:=app_private.hermes_effective_org_policy_v1(org,'{}'::text[],needed,NULL);
    IF NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false) OR (kind='connection' AND base->'enabled' IS DISTINCT FROM 'true'::jsonb) THEN RETURN base; END IF;
    scope_ids:=policy.scope_ids;
    caps:=public.hermes_action_capabilities_v1(org);
    IF caps->>'authorizationVersion' IS DISTINCT FROM base->>'authorizationVersion' OR caps->>'policyVersion' IS DISTINCT FROM base->>'policyVersion'
      THEN RAISE EXCEPTION 'hermes_context_changed' USING ERRCODE='PT409'; END IF;
    IF EXISTS(SELECT 1 FROM unnest(needed) k WHERE caps->'permissions'->k->'allowed' IS DISTINCT FROM 'true'::jsonb) THEN RETURN base; END IF;
    SELECT ARRAY(SELECT b::uuid FROM jsonb_array_elements_text(caps->'permissions'->key->'buildingIds') b
      WHERE (caps#>'{permissions,income_expenses.create,buildingIds}') ? b AND (caps#>'{permissions,income_expenses.add_photo,buildingIds}') ? b) INTO common_ids;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('scopeId',s.id,'scopeType',s.scope_type,
      'label',CASE s.scope_type WHEN 'ORGANIZATION' THEN 'Toàn tổ chức' WHEN 'BUILDING' THEN 'Toà: '||COALESCE(b.name,'(chưa đặt tên)') ELSE 'Khu vực: '||COALESCE(a.name,'(chưa đặt tên)') END,
      'buildingId',s.building_id,'areaId',s.area_id,'cashbookId',NULL) ORDER BY s.id),'[]') INTO choices
      FROM public.authorization_scopes s LEFT JOIN public.buildings b ON b.id=s.building_id AND b.organization_id=org AND b.deleted_at IS NULL
      LEFT JOIN public.areas a ON a.id=s.area_id AND a.organization_id=org AND a.deleted_at IS NULL
      WHERE s.organization_id=org AND s.id=ANY(scope_ids) AND s.cashbook_id IS NULL AND (kind<>'context' OR base->'scopeIds' ? s.id::text)
        AND ((s.scope_type='ORGANIZATION' AND s.building_id IS NULL AND s.area_id IS NULL AND cardinality(common_ids)>0)
          OR (s.scope_type='BUILDING' AND b.id=ANY(common_ids) AND s.area_id IS NULL)
          OR (s.scope_type='AREA' AND a.id IS NOT NULL AND s.building_id IS NULL AND EXISTS(SELECT 1 FROM public.area_buildings ab
              WHERE ab.organization_id=org AND ab.area_id=a.id AND ab.building_id=ANY(common_ids))));
    IF jsonb_array_length(choices)=0 THEN RETURN base; END IF;
    IF kind='context' THEN
      IF NOT COALESCE(base#>'{restrictions,action}' ?& needed,false) OR NOT COALESCE(base#>'{companyCeilings,action}' ?& needed,false) THEN RETURN base; END IF;
      paths:=ARRAY['effective','action'];
    ELSE
      SELECT COALESCE(jsonb_agg(x.value ORDER BY x.value->>'scopeId'),'[]') INTO choices FROM (
        SELECT DISTINCT ON (value->>'scopeId') value FROM jsonb_array_elements((base->'scopes')||choices) ORDER BY value->>'scopeId') x;
      IF jsonb_array_length(choices)>256 THEN RAISE EXCEPTION 'hermes_too_many_scopes' USING ERRCODE='22023'; END IF;
      base:=jsonb_set(base,'{scopes}',choices); paths:=ARRAY['action'];
    END IF;
  ELSE RAISE EXCEPTION 'hermes_statement_invalid' USING ERRCODE='22023'; END IF;
  FOREACH offered IN ARRAY needed LOOP
    IF NOT (base#>paths ? offered) AND EXISTS(SELECT 1 FROM app_private.hermes_capabilities h WHERE h.capability=offered AND h.enabled AND h.mode='action') THEN
      base:=jsonb_set(base,paths,(base#>paths)||to_jsonb(offered),false);
    END IF;
  END LOOP;
  RETURN base;
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_context_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb,p_expected_basis text,p_upload_id uuid,p_grant text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE plan jsonb:=app_private.hermes_statement_plan_v1(p_params); o app_private.hermes_expense_statement_orders;
  ctx jsonb; creation jsonb; photo_scope jsonb; org uuid; prior jsonb; input_rows jsonb:='[]'; item jsonb; policy app_private.hermes_org_policies;
  service_category text; ids jsonb; needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF p_action IS DISTINCT FROM 'expense.statement_create' OR p_phase IS DISTINCT FROM 'auto' OR p_resolved IS NOT NULL OR p_expected_basis IS NOT NULL
    OR p_upload_id IS NULL OR plan IS NULL OR p_request_id::text IS DISTINCT FROM plan->>'orderId' OR COALESCE(p_grant,'') !~ '^[0-9a-f]{64}$'
    THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params'); END IF;
  PERFORM set_config('lock_timeout','3s',true);
  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  creation:=app_private.hermes_expense_scope_v1(p_binding,'expense.create');
  photo_scope:=app_private.hermes_action_guard_v1(p_binding,'expense.attach_photos');
  org:=(ctx->>'organizationId')::uuid;
  policy:=app_private.hermes_effective_org_policy_v1(org,'{}'::text[],needed,NULL);
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR o.organization_id<>org OR o.user_id IS DISTINCT FROM auth.uid() OR o.connection_id::text IS DISTINCT FROM p_binding->>'connectionId'
    OR o.connection_epoch::text IS DISTINCT FROM p_binding->>'expectedEpoch' OR o.grant_key IS DISTINCT FROM p_grant
    OR o.photos IS DISTINCT FROM plan->'photos' OR NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false)
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_zalo_bindings x WHERE x.id=o.binding_id AND x.state='ACTIVE'
      AND x.epoch=o.binding_epoch AND x.connection_id=o.connection_id AND x.connection_epoch=o.connection_epoch FOR SHARE)
    THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  IF o.bound_params IS DISTINCT FROM plan THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=org AND r.user_id=auth.uid() AND r.request_id=p_request_id) THEN
    prior:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,plan);
    IF prior->>'state'='replay' THEN RETURN prior->'result'; END IF;
    IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409';
  END IF;
  IF o.expires_at <=clock_timestamp() THEN RETURN jsonb_build_object('kind','rejected','reason','evidence_required'); END IF;
  SELECT COALESCE(jsonb_agg(x),'[]') INTO ids FROM jsonb_array_elements_text(ctx->'buildingIds') x
    WHERE (creation->'buildingIds') ? x AND (photo_scope->'buildingIds') ? x;
  SELECT t.name INTO service_category FROM app_private.hermes_statement_service_categories x
    JOIN public.income_expense_types t ON t.id=x.category_id AND t.organization_id=x.organization_id
    WHERE x.organization_id=org AND app_private.hermes_expense_category_ok_v1(org,t.id);
  -- 04/12/2026: công ty chưa chọn hạng mục dịch vụ ⇒ hạng mục dùng được có luật Điện lạnh (rule_key 'dien_lanh').
  IF service_category IS NULL THEN
    SELECT t.name INTO service_category FROM public.income_expense_types t
      WHERE t.organization_id=org AND t.rule_key='dien_lanh' AND app_private.hermes_expense_category_ok_v1(org,t.id)
      ORDER BY t.sort_order NULLS LAST,t.name,t.id LIMIT 1;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(plan->'items') LOOP
    -- 04/12/2026: cùng định nghĩa "thiết bị điện lạnh" với gợi ý hạng mục (máy lạnh / điều hoà / máy giặt / tủ lạnh / tủ đông / tủ mát,
    -- sạc / bơm / nạp gas; trừ mua / bán / thanh lý chính thiết bị và tiền điện / nước của thiết bị) — không còn đòi sửa / bảo trì / vệ sinh.
    IF (NOT item ? 'category' OR public.hermes_name_fold_v1(item->>'category')='dien may')
      AND public.ie_dien_lanh_text_v1(item->>'content') THEN
      IF service_category IS NULL THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=o.order_id;
        RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category',
          'wanted',COALESCE(item->>'category',item->>'content'),'why','not_visible','candidates','[]'::jsonb,'more',false); END IF;
      item:=item||jsonb_build_object('category',service_category);
    END IF;
    -- Ngày lập / kỳ: một giá trị cho cả bảng (đã kiểm "người dùng đã nói" ở bind); không có ⇒ lõi giải dùng hôm nay (giờ Việt Nam).
    IF plan ? 'voucherDate' THEN item:=item||jsonb_build_object('voucherDate',plan->'voucherDate'); END IF;
    IF plan ? 'period' THEN item:=item||jsonb_build_object('period',plan->'period'); END IF;
    input_rows:=input_rows||jsonb_build_array(item);
  END LOOP;
  RETURN jsonb_build_object('kind','ready','organizationId',org,'buildingIds',ids,'items',input_rows);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_write_v1(p_binding jsonb,p_request_id uuid,p_params jsonb,p_upload_id uuid,context jsonb,resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(context->>'organizationId')::uuid; actor uuid:=auth.uid(); action constant text:='expense.statement_create';
  plan jsonb; item jsonb; target jsonb; f jsonb; saved public.income_expenses; stored storage.objects; stage_name text; issuer text;
  verified_refs jsonb:='[]'; vouchers jsonb:='[]'; result jsonb; receipt jsonb; n int; failed_item int; amount numeric; con text; previous_code text;
  source_rows jsonb; lock_facts jsonb; why text;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  -- 05/12/2026: MỌI nhánh từ chối / hỏi lại TRƯỚC khi ghi đặt needs_resolution (lô chưa có phiếu nào) ⇒ lệnh mới kèm cùng hai ảnh làm mới được
  -- lệnh. Bất biến: lệnh đã có biên nhận không bao giờ được làm mới (hàm nhận lệnh kiểm biên nhận), nên lô đã ghi không gắn được kế hoạch mới.
  IF resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    IF resolution->>'status'='unresolved' THEN
      RETURN (resolution-'status')||jsonb_build_object('kind','needs_input','reason','name_unresolved'); END IF;
    RETURN jsonb_build_object('kind','rejected','reason',COALESCE(resolution->>'reason','not_allowed'));
  END IF;
  plan:=app_private.hermes_statement_plan_v1(p_params);
  IF plan IS NULL OR jsonb_typeof(resolution#>'{resolved,items}') IS DISTINCT FROM 'array'
    OR jsonb_array_length(resolution#>'{resolved,items}')<>jsonb_array_length(plan->'items') THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','invalid_params');
  END IF;
  FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
    target:=resolution#>'{resolved,items}'->n; item:=context->'items'->n;
    IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false) OR target->>'typeId' IS NULL
      OR NOT COALESCE(app_private.hermes_expense_category_ok_v1(org,(target->>'typeId')::uuid),false)
      OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
        AND r.organization_id=org AND r.deleted_at IS NULL))
      OR target->>'cashbookId' IS NULL OR target->>'voucherDate' IS NULL OR target->>'periodStart' IS NULL OR target->>'periodEnd' IS NULL THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
    END IF;
    IF NOT COALESCE(app_private.hermes_expense_cashbook_ok_v1(org,actor,(target->>'cashbookId')::uuid),false) THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','cashbook_not_held');
    END IF;
    IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category','wanted',item->>'category',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',target->>'typeName')),'more',false); END IF;
    -- Re-entry from a legacy preview / web form has no statement receipt. Check each
    -- row against earlier active vouchers before inserting any of this batch's rows.
    -- 05/12/2026: ngày lập nay mặc định là hôm nay (không còn là ngày in trên chứng từ) nên ngày phiếu / kỳ của lần ghi trước khác lần này;
    -- không so ngày phiếu / kỳ nữa mà xét phiếu đang hiệu lực của chính người dùng LẬP trong 60 ngày qua (created_at), cùng toà, phòng, sổ,
    -- số tiền, nội dung, hạng mục.
    SELECT ie.code INTO previous_code FROM public.income_expenses ie
      WHERE ie.organization_id=org AND ie.user_id=actor AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
        AND ie.created_at>=now()-interval '60 days'
        AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.account_id=(target->>'cashbookId')::uuid
        AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
        AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
          AND line.amount=(item->>'amount')::numeric)
      ORDER BY ie.created_at DESC,ie.id LIMIT 1;
    IF FOUND THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','voucher','wanted',item->>'content',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',previous_code)),'more',false);
    END IF;
  END LOOP;
  -- 04/12/2026: kiểm trước khoá chốt lợi nhuận theo ngày phiếu và sổ quỹ đã chốt cho MỌI dòng, nêu theo số dòng bảng kê. Lô bị từ chối ⇒
  -- needs_resolution: lệnh mới kèm cùng hai ảnh làm mới được lệnh.
  SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) INTO source_rows FROM jsonb_array_elements(plan->'items') WITH ORDINALITY x;
  lock_facts:=app_private.hermes_expense_lock_facts_v1(resolution#>'{resolved,items}',source_rows,'row',false);
  IF lock_facts IS NOT NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts);
  END IF;
  PERFORM 1 FROM public.rooms r WHERE r.id IN (SELECT (v->>'roomId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,items}') v) ORDER BY r.id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,items}') v) ORDER BY a.id FOR SHARE NOWAIT;
  issuer:=auth.jwt()->>'iss';
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN RAISE EXCEPTION 'hermes_storage_origin_invalid' USING ERRCODE='22023'; END IF;
  BEGIN
    FOR f IN SELECT value FROM jsonb_array_elements(plan->'photos') LOOP
      stage_name:=actor::text||'/hermes-'||p_request_id::text||'-'||p_upload_id::text||'-'||(f->>'sha256')||
        CASE f->>'mime' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' ELSE '.webp' END;
      SELECT obj.* INTO stored FROM storage.objects obj WHERE obj.bucket_id='income-expense-attachments' AND obj.name=stage_name FOR UPDATE NOWAIT;
      IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text OR stored.archived_at IS NOT NULL
        OR COALESCE(stored.is_delete_marker,false) OR stored.metadata->>'mimetype' IS DISTINCT FROM f->>'mime'
        OR stored.metadata->>'size' IS DISTINCT FROM f->>'bytes' OR stored.user_metadata->>'sha256' IS DISTINCT FROM f->>'sha256'
        THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      UPDATE app_private.storage_object_links l SET organization_id=org,derivation='HERMES_VOUCHER_PHOTO'
        WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name AND l.owner_user_id=actor AND l.organization_id IS NULL;
      PERFORM 1 FROM app_private.storage_object_links l WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name
        AND l.owner_user_id=actor AND l.organization_id=org FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      verified_refs:=verified_refs||jsonb_build_array(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||stage_name);
    END LOOP;
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,action,p_request_id,plan);
    IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
    IF receipt->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409'; END IF;
    FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
      failed_item:=n+1;
      target:=resolution#>'{resolved,items}'->n; item:=plan->'items'->n; amount:=(item->>'amount')::numeric;
      saved:=public.create_income_expense_v1('EXPENSE',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
        item->>'payee',NULL,NULL,(target->>'cashbookId')::uuid,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
        jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
          'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
        'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow'));
      SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
        AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
      IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers) v WHERE v->>'voucherId'=saved.id::text)
        THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
      vouchers:=vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,'amount',amount,
        'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',2));
    END LOOP;
    result:=jsonb_build_object('kind','applied','link','/income-expense','result',jsonb_build_object('uploadId',p_upload_id,
      'voucherCount',jsonb_array_length(vouchers),'photoCount',2,'totals',plan->'totals','vouchers',vouchers));
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,result);
  EXCEPTION WHEN SQLSTATE 'HP001' THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','evidence_required');
    WHEN SQLSTATE 'HS002' THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='PT409';
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS con=CONSTRAINT_NAME;
      why:=app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(con,''));
      -- Hàm ghi web vẫn báo kỳ đã chốt ⇒ đọc lại dữ kiện khoá của cả bảng (kỳ của phiếu được duyệt chỉ xét khi lỗi là khoá lợi nhuận).
      IF why='period_locked' THEN
        lock_facts:=app_private.hermes_expense_lock_facts_v1(resolution#>'{resolved,items}',source_rows,'row',position('[PROFIT_LOCKED]' IN SQLERRM)>0);
      END IF;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      IF lock_facts IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts); END IF;
      RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',why,'item',failed_item));
  END;
END $fn$;

DO $check$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','2f3d93445c93ab0ce1e65b639aefaa07','v','service_role'],
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','d423bc15d029ae8d23f75893c2d2ed25','i',''],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','cae29d321bf5de4199ef07cf48c250fb','v','hermes_store_executor'],
  ARRAY['app_private.hermes_statement_options_v1(jsonb,text)','6949e94979bca9e9b01802a51002a9c9','v',''],
  ARRAY['app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','9a672199347a3affc1b7c9b80a54301a','v','authenticated'],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','922a38d5f82dc7e778f1008905c57794','v','authenticated'],
  ARRAY['app_private.hermes_statement_date_said_v1(text,date,text)','2b548dec8e8c738bfa412970be9867d4','s','']];
  roles constant text[]:=ARRAY['anon','authenticated','service_role','hermes_store_executor'];
  v_fn pg_catalog.pg_proc; i int; r text;
BEGIN
  FOR i IN 1..array_length(pins,1) LOOP
    SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid=pins[i][1]::regprocedure;
    IF md5(replace(v_fn.prosrc,chr(13),''))<>pins[i][2] OR v_fn.provolatile<>pins[i][3]
      OR COALESCE(array_to_string(v_fn.proconfig,','),'')<>'search_path=pg_catalog' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
      OR v_fn.prosecdef<>(pins[i][1] NOT LIKE 'app_private.hermes_statement_plan_v1%' AND pins[i][1] NOT LIKE 'app_private.hermes_statement_date_said_v1%') THEN
      RAISE EXCEPTION 'hermes_statement_today_catalog_invalid'; END IF;
    FOREACH r IN ARRAY roles LOOP
      IF has_function_privilege(r,pins[i][1],'EXECUTE')<>(r=pins[i][4]) THEN RAISE EXCEPTION 'hermes_statement_today_acl_invalid'; END IF;
    END LOOP;
  END LOOP;
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'hermes_statement_today_catalog_invalid'; END IF;
END $check$;
COMMIT;
