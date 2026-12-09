-- Bảng kê phiếu chi Zalo, Đợt 3b (09/12/2026, plan «một tin là xong»): ba phần, giữ nguyên thiết kế Đợt 3a (tự ghi khi khớp, luật dính
-- review_required / preview_code, «ok» do worker ghi nhận, mọi kiểm quyền / khoá kỳ / luật duyệt / hạng mục / sổ).
--   A. Số ảnh 1..6 (kể cả không có ảnh chuyển khoản): app_private.hermes_statement_photos_ok_v1 (thay thân) nhận 1..6 ảnh, sha256 khác nhau
--      từng đôi ⇒ hàm nhận lệnh đúng mẫu / lệnh lỏng (thân không đổi, gọi hàm này) và kế hoạch cùng nhận; 7 ảnh trở lên ⇒ từ chối (0 lệnh).
--      Bước ghi gắn MỌI ảnh vào MỌI phiếu như cũ, photoCount = số ảnh thật. Không có ảnh chuyển khoản ⇒ mô hình gửi totals.paid null ⇒ chưa
--      khớp ⇒ bản xem trước + «ok»; lệnh MỘT ảnh (không thể có ảnh chuyển khoản riêng) ⇒ bước ghi bỏ totals.paid dù mô hình điền (review #612
--      C1) ⇒ luôn bản xem trước + «ok». Điều kiện khớp của Đợt 3a không đổi với ≥ 2 ảnh, không nới.
--   B. Dòng thu hồi tách theo toà: nhiều dòng incomes liền nhau cùng sourceRow, mỗi phần một toà, part 1..n (2 ≤ n ≤ 6); dòng không tách không
--      có part (khuôn cũ chạy như cũ). Đối chiếu số (khoản thu hồi = tổng mọi phần) tính theo dòng GỐC: mỗi phần mang đúng số tiền của nó,
--      totals.count vẫn là số dòng CHI. Khoá idempotency phiếu thu: dòng không tách giữ 'hermes-statement:<lệnh>:<dòng>', phần tách thêm
--      ':<part>'. Dòng CHI tách theo toà CHƯA làm (Cần chủ quyết trong PR).
--   C. Huỷ đợt: thao tác mới expense.statement_cancel (irreversible, luôn xem trước + confirmToken + câu ĐÁP THUẦN của người gửi — connector,
--      review #612 N1), khoá Hermes income_expenses.cancel (cùng khoá với expense.cancel — review #612 Q1), RPC
--      public.hermes_expense_statement_cancel_v1 (vỏ INVOKER SQL-standard, chữ ký chung của khung) → app_private.hermes_statement_cancel_v1
--      (DEFINER). Bước ghi lưu cho mỗi đợt đã ghi: mã đợt batch_code 'BK-XXXXXX' (duy nhất trong công ty, trả trong biên nhận ⇒ tin kết quả nêu
--      cách huỷ), ảnh chụp phiên bản từng phiếu batch_vouchers và written_at. Huỷ đợt CHỈ chọn đợt của chính người gọi, qua đúng kết nối
--      (cùng cuộc trò chuyện), cùng công ty, ghi trong 24 giờ; không mã ⇒ đợt còn hiệu lực gần nhất, có hơn một ⇒ hỏi một câu; tin Trả lời một
--      tin bot không còn mã đợt (staleReply, review #612 N3) ⇒ KHÔNG chọn đợt nào. Mỗi phiếu đi ĐÚNG cửa huỷ của web: phiếu CHI qua
--      public.cancel_income_expense_flex_v1 (đường của expense.cancel: quyền, khoá kỳ / sổ / chốt lợi nhuận, STRICT_MODE, lập tay, CAS phiên
--      bản, bút toán đảo), phiếu THU qua public.cancel_income_voucher_v1 («một cửa huỷ phiếu thu», chủ chốt 01/08: luật #8, khoá kỳ, không
--      STRICT_MODE, bút toán đảo — review #612 N2; expense.cancel từ chối phiếu THU nên không phải «như expense.cancel»); cộng: phiếu đã có
--      người duyệt / chi / sửa / huỷ từ lúc lập đợt ⇒ vướng. Tất cả hoặc không (một giao dịch); vướng ⇒ không huỷ gì, nêu từng phiếu. Biên nhận theo requestId ⇒ gọi lặp phát lại. Đợt đã huỷ: hàm gắn trả statement_cancelled (lệnh gốc không gắn
--      lại được; gọi lại bước ghi bằng grant cũ chỉ phát lại biên nhận gốc, không ghi gì) và evidence_key của lệnh được giải phóng ⇒ gửi lại cùng ảnh là đợt mới.
--   D. Review #609 L2-4: bước ghi bật dấu dính review_required NGAY khi gặp nghi trùng (trước các nhánh trả sớm phía sau).
-- THỨ TỰ ÁP: sau 20261209083407_hermes_statement_auto_write_v1. Không ghi dữ liệu nghiệp vụ (chỉ thêm cột / chỉ mục / ràng buộc trên bảng lệnh
-- và một dòng chính sách thao tác). Ghim md5 thân đang chạy sau 20261209083407 hoặc thân của chính file ⇒ áp lại được (idempotent). SQL mới
-- chạy đúng với connector / worker bản ngay trước (khuôn 2 ảnh, không part, không huỷ đợt): 2 ảnh vẫn hợp lệ, biên nhận chỉ thêm khoá
-- batchCode (connector cũ bỏ qua), mọi khuôn khác giữ nguyên.
-- Lùi: KHÔNG áp lại tệp cũ; viết MỘT migration tiến mới dựng lại thân cần lùi (ghim md5 thân của tệp này) và xoá dòng chính sách
-- expense.statement_cancel. Cột / chỉ mục mới để nguyên (thân cũ không đọc).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['app_private.hermes_statement_photos_ok_v1(jsonb)','b3d99b1a16f5ce9f09c8e922b681251f','5fbe44f2d1bf317126cc25e8dda990fe'],
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','699147405d428cd9979621a8051cecf3','0d6b5fe92971ab67624889fcf79f66fd'],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','839d058bda14220d464de2bba4642f9c','77190efea4a42d392956077f32191150'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','e48bb7e44e27469155abd3fc6ff1bc4b','59ecea12073218587b3c2999c8601184'],
  ARRAY['app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','9a672199347a3affc1b7c9b80a54301a','9a672199347a3affc1b7c9b80a54301a'],
  ARRAY['app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[])','fae36f26d48fd8e66849e3cd6c579dce','fae36f26d48fd8e66849e3cd6c579dce'],
  ARRAY['app_private.hermes_statement_income_types_v1(uuid)','dcffee954b7ec908bf8689754577c2b7','dcffee954b7ec908bf8689754577c2b7'],
  ARRAY['app_private.hermes_statement_income_right_v1(uuid,uuid,uuid,uuid[])','209423439ac48e2f599237ca96011c4e','209423439ac48e2f599237ca96011c4e'],
  ARRAY['app_private.hermes_statement_income_category_ok_v1(uuid,uuid)','3629cdd191c054becd55639258dc3855','3629cdd191c054becd55639258dc3855'],
  ARRAY['public.hermes_zalo_expense_statement_preview_sent_v1(uuid,uuid,uuid,text,text,text,bigint)','7443192e535505a2b43c3d54a79e7fab','7443192e535505a2b43c3d54a79e7fab'],
  ARRAY['public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,text,text)','05728f2e5826a19d928ad886b4c8f44f','05728f2e5826a19d928ad886b4c8f44f'],
  ARRAY['public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb)','9aa0a9dc4caccd548eab563f5e10271c','9aa0a9dc4caccd548eab563f5e10271c'],
  ARRAY['public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','2f3d93445c93ab0ce1e65b639aefaa07','2f3d93445c93ab0ce1e65b639aefaa07'],
  ARRAY['app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','9890c2eb5e36507484a79e466e2b4a0b','9890c2eb5e36507484a79e466e2b4a0b'],
  ARRAY['app_private.hermes_statement_date_said_v1(text,date,text)','2727a55f49dfbd34afe1948f28371336','2727a55f49dfbd34afe1948f28371336']];
  i int; wrapper text;
BEGIN
  IF to_regclass('app_private.hermes_expense_statement_orders') IS NULL OR to_regclass('app_private.hermes_action_receipts') IS NULL
    OR to_regclass('app_private.hermes_action_policies') IS NULL
    OR to_regprocedure('app_private.hermes_expense_resolve_core_v1(uuid,uuid[],text,jsonb)') IS NULL
    OR to_regprocedure('app_private.hermes_private_command_connection_v1(text)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_scope_v1(jsonb,text)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_manual_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_reason_v1(text,text,text)') IS NULL
    OR to_regprocedure('app_private.hermes_action_receipt_begin_v1(jsonb,text,uuid,jsonb)') IS NULL
    OR to_regprocedure('app_private.hermes_action_receipt_finish_v1(jsonb,text,uuid,jsonb,text,text)') IS NULL
    OR to_regprocedure('public.cancel_income_expense_flex_v1(uuid,text,bigint,bigint)') IS NULL
    OR to_regprocedure('public.cancel_income_voucher_v1(uuid,text)') IS NULL
    -- Review #612 Q1: khoá huỷ phiếu của Hermes (đăng ký từ đợt bật Thu chi, expense.cancel) phải có sẵn cho dòng chính sách bên dưới.
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_capabilities c WHERE c.capability='income_expenses.cancel') THEN
    RAISE EXCEPTION 'hermes_statement_batch_cancel_dependency_invalid'; END IF;
  FOR i IN 1..array_length(pins,1) LOOP
    IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid=to_regprocedure(pins[i][1])),'') NOT IN (pins[i][2],pins[i][3])
      THEN RAISE EXCEPTION 'hermes_statement_batch_cancel_body_drift'; END IF;
  END LOOP;
  -- Vỏ bảng kê không đổi (20261209083407): bối cảnh → lõi giải → giải thu hồi → bước ghi.
  SELECT pg_get_functiondef(p.oid) INTO wrapper FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)') AND p.prosqlbody IS NOT NULL AND NOT p.prosecdef;
  IF wrapper IS NULL OR position('hermes_statement_context_v1' IN wrapper)=0 OR position('hermes_statement_income_resolve_v1' IN wrapper)=0
    OR position('problems' IN wrapper)=0 OR position('hermes_statement_write_v1' IN wrapper)=0 THEN RAISE EXCEPTION 'hermes_statement_batch_cancel_body_drift'; END IF;
END $requires$;

-- Đợt của lệnh đã ghi: mã đợt (tin kết quả nêu), ảnh chụp phiên bản từng phiếu ngay sau khi lập, lúc ghi; huỷ đợt: lúc huỷ, requestId và kết
-- quả (phát lại). Chỉ bước ghi và hàm huỷ đợt đổi các cột này; không vai nào đọc thẳng bảng.
ALTER TABLE app_private.hermes_expense_statement_orders
  ADD COLUMN IF NOT EXISTS batch_code text,
  ADD COLUMN IF NOT EXISTS batch_vouchers jsonb,
  ADD COLUMN IF NOT EXISTS written_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_request_id uuid,
  ADD COLUMN IF NOT EXISTS cancel_result jsonb;
DO $columns$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='app_private.hermes_expense_statement_orders'::regclass AND conname='hermes_statement_orders_batch_shape') THEN
    ALTER TABLE app_private.hermes_expense_statement_orders ADD CONSTRAINT hermes_statement_orders_batch_shape CHECK (
      (batch_code IS NULL OR batch_code ~ '^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$')
      AND ((batch_code IS NULL) = (written_at IS NULL)) AND ((batch_code IS NULL) = (batch_vouchers IS NULL))
      AND (cancelled_at IS NULL OR (batch_code IS NOT NULL AND cancel_request_id IS NOT NULL AND cancel_result IS NOT NULL)));
  END IF;
END $columns$;
CREATE UNIQUE INDEX IF NOT EXISTS hermes_statement_orders_batch_code_key
  ON app_private.hermes_expense_statement_orders(organization_id,batch_code) WHERE batch_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS hermes_statement_orders_batch_owner_idx
  ON app_private.hermes_expense_statement_orders(organization_id,user_id,connection_id,written_at) WHERE batch_code IS NOT NULL;

-- Chính sách thao tác (review #612 Q1): khoá Hermes của huỷ phiếu income_expenses.cancel như expense.cancel — kết nối / công ty đã tắt quyền
-- huỷ phiếu của bot thì không huỷ được đợt (connector còn đòi kết nối dùng được expense.statement_create); quyền CRM giao vào
-- income_expenses.create như expense.statement_create / expense.cancel (cửa huỷ web vẫn kiểm quyền từng phiếu); irreversible ⇒ luôn xác nhận.
INSERT INTO app_private.hermes_action_policies(action,capability,crm_permission,action_class,confirm,private_only)
  VALUES ('expense.statement_cancel','income_expenses.cancel','income_expenses.create','irreversible','always',true)
  ON CONFLICT (action) DO NOTHING;


-- 1. Ảnh: 1..6, sha256 khác nhau từng đôi (thay thân; hàm nhận lệnh đúng mẫu / lệnh lỏng và kế hoạch dùng chung hàm này).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_photos_ok_v1(photos jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE photo jsonb;
BEGIN
  IF jsonb_typeof(photos) IS DISTINCT FROM 'array' OR jsonb_array_length(photos) NOT BETWEEN 1 AND 6 THEN RETURN false; END IF;
  FOR photo IN SELECT value FROM jsonb_array_elements(photos) LOOP
    IF jsonb_typeof(photo) IS DISTINCT FROM 'object' OR photo-ARRAY['sha256','bytes','mime']<>'{}'::jsonb
      OR COALESCE(photo->>'sha256','') !~ '^[0-9a-f]{64}$'
      OR COALESCE(photo->>'mime','') NOT IN ('image/jpeg','image/png','image/webp')
      OR jsonb_typeof(photo->'bytes') IS DISTINCT FROM 'number' OR COALESCE(photo->>'bytes','') !~ '^[1-9][0-9]{0,6}$'
      THEN RETURN false; END IF;
    IF (photo->>'bytes')::int > 5242880 THEN RETURN false; END IF;
  END LOOP;
  -- Đợt 3b: 1..6 ảnh (bảng kê và ảnh chuyển khoản, có thể không có ảnh chuyển khoản), sha256 khác nhau từng đôi.
  RETURN (SELECT count(DISTINCT value->>'sha256') FROM jsonb_array_elements(photos))=jsonb_array_length(photos);
END $fn$;

-- 2. Kế hoạch (thay thân 20261209083407): 1..6 ảnh, photoRef khác nhau từng đôi; dòng thu hồi tách theo toà (part).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_plan_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE rows jsonb:=p->'items'; incomes jsonb:=p->'incomes'; sums jsonb:=p->'totals'; photos jsonb; row jsonb; photo jsonb; k text;
  last_no int:=0; total numeric:=0; recovered numeric:=0; expense_nos int[]:='{}'; last_part int; part_no int; group_names text[]:='{}';
  table_keys constant text[]:=ARRAY['voucherDate','period'];
  row_keys constant text[]:=ARRAY['sourceRow','buildingName','roomName','amount','content','category','payee','cashbook'];
  income_keys constant text[]:=ARRAY['sourceRow','buildingName','roomName','amount','content','category','part'];
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-(ARRAY['orderId','items','incomes','photos','totals']||table_keys)<>'{}'::jsonb
     OR COALESCE(p->>'orderId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     OR jsonb_typeof(rows) IS DISTINCT FROM 'array' OR jsonb_array_length(rows) NOT BETWEEN 1 AND 30
     OR jsonb_typeof(p->'photos') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'photos') NOT BETWEEN 1 AND 6
     OR jsonb_typeof(sums) IS DISTINCT FROM 'object' OR sums-ARRAY['count','expense','offset','paid']<>'{}'::jsonb
     OR p ? 'period' AND (jsonb_typeof(p->'period') IS DISTINCT FROM 'string' OR p->>'period' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')
     OR p ? 'voucherDate' AND (jsonb_typeof(p->'voucherDate') IS DISTINCT FROM 'string' OR p->>'voucherDate' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$')
     THEN RETURN NULL; END IF;
  IF p ? 'incomes' THEN
    IF jsonb_typeof(incomes) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
    IF jsonb_array_length(incomes) NOT BETWEEN 1 AND 30 OR jsonb_array_length(rows)+jsonb_array_length(incomes)>30 THEN RETURN NULL; END IF;
  END IF;
  IF p ? 'voucherDate' THEN
    BEGIN
      IF to_char((p->>'voucherDate')::date,'YYYY-MM-DD')<>p->>'voucherDate' THEN RETURN NULL; END IF;
    EXCEPTION WHEN OTHERS THEN RETURN NULL;
    END;
  END IF;
  -- Đợt 3a: count bắt buộc; expense / offset / paid là số ĐỌC trên ảnh, đọc không được ⇒ null (bỏ khỏi kế hoạch). Lệch hay thiếu không làm
  -- kế hoạch hỏng: bước ghi so với tổng các dòng, chưa khớp ⇒ bản xem trước nêu chỗ lệch + «ok».
  sums:=jsonb_strip_nulls(sums);
  IF jsonb_typeof(sums->'count') IS DISTINCT FROM 'number' OR COALESCE(sums->>'count','') !~ '^[1-9][0-9]{0,2}$' THEN RETURN NULL; END IF;
  FOREACH k IN ARRAY ARRAY['expense','offset','paid'] LOOP
    IF sums ? k AND (jsonb_typeof(sums->k) IS DISTINCT FROM 'number' OR sums->>k !~ '^-?(0|[1-9][0-9]{0,14})$') THEN RETURN NULL; END IF;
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
    last_no:=(row->>'sourceRow')::int; total:=total+(row->>'amount')::numeric; expense_nos:=expense_nos||last_no;
  END LOOP;
  -- Dòng thu hồi: cùng khuôn ô với dòng chi (không sổ / người nộp), số dòng tăng dần và không trùng số dòng chi.
  -- Đợt 3b: dòng thu hồi TÁCH THEO TOÀ = nhiều dòng liền nhau cùng sourceRow, mỗi phần một toà khác nhau, part 1..n (2 ≤ n ≤ 6) liên tiếp;
  -- dòng không tách không có part (khuôn cũ). Tổng thu hồi cộng mọi phần = tổng các dòng GỐC (mỗi phần mang số tiền của chính nó).
  last_no:=0;
  FOR row IN SELECT value FROM jsonb_array_elements(COALESCE(incomes,'[]'::jsonb)) LOOP
    IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR row-income_keys<>'{}'::jsonb
       OR jsonb_typeof(row->'sourceRow') IS DISTINCT FROM 'number' OR COALESCE(row->>'sourceRow','') !~ '^[1-9][0-9]{0,5}$'
       OR jsonb_typeof(row->'amount') IS DISTINCT FROM 'number' OR COALESCE(row->>'amount','') !~ '^[1-9][0-9]{0,12}$'
       OR jsonb_typeof(row->'content') IS DISTINCT FROM 'string' OR length(btrim(row->>'content')) NOT BETWEEN 1 AND 200
       OR jsonb_typeof(row->'buildingName') IS DISTINCT FROM 'string' OR length(btrim(row->>'buildingName')) NOT BETWEEN 1 AND 120
       THEN RETURN NULL; END IF;
    FOREACH k IN ARRAY ARRAY['roomName','category'] LOOP
      IF row ? k AND (jsonb_typeof(row->k) IS DISTINCT FROM 'string' OR length(btrim(row->>k)) NOT BETWEEN 1 AND 200) THEN RETURN NULL; END IF;
    END LOOP;
    IF row ? 'part' AND (jsonb_typeof(row->'part') IS DISTINCT FROM 'number' OR row->>'part' !~ '^[1-6]$') THEN RETURN NULL; END IF;
    part_no:=(row->>'part')::int;
    IF (row->>'sourceRow')::int=last_no THEN
      IF part_no IS NULL OR last_part IS NULL OR part_no<>last_part+1 OR upper(btrim(row->>'buildingName'))=ANY(group_names) THEN RETURN NULL; END IF;
    ELSE
      IF (row->>'sourceRow')::int<last_no OR (row->>'sourceRow')::int=ANY(expense_nos) OR last_part=1 OR COALESCE(part_no,1)<>1 THEN RETURN NULL; END IF;
      group_names:='{}';
    END IF;
    group_names:=group_names||upper(btrim(row->>'buildingName'));
    last_no:=(row->>'sourceRow')::int; last_part:=part_no; recovered:=recovered+(row->>'amount')::numeric;
  END LOOP;
  IF last_part=1 THEN RETURN NULL; END IF;
  -- Thu hồi lớn hơn chi (thực trả âm theo các dòng, hoặc số thực trả đọc trên ảnh âm) ⇒ bot không lập bảng này, lập trên web; khoản thu hồi
  -- đọc trên ảnh là số âm hoặc 0. Connector đã nói đúng lý do trước khi tới đây; hàm gắn kế hoạch chỉ trả invalid_params.
  IF (sums->>'offset')::numeric>0 OR (sums->>'paid')::numeric<0 OR total<recovered THEN RETURN NULL; END IF;
  photos:='[]'::jsonb;
  FOR photo IN SELECT value FROM jsonb_array_elements(p->'photos') ORDER BY value->>'sha256' LOOP
    IF COALESCE(photo->>'photoRef','') !~ '^zimg_[a-f0-9]{32}$' THEN RETURN NULL; END IF;
    photos:=photos||jsonb_build_array(photo-'photoRef');
  END LOOP;
  IF NOT app_private.hermes_statement_photos_ok_v1(photos)
    OR (SELECT count(DISTINCT value->>'photoRef') FROM jsonb_array_elements(p->'photos'))<>jsonb_array_length(p->'photos') THEN RETURN NULL; END IF;
  RETURN jsonb_set(jsonb_set(p,'{photos}',photos),'{totals}',sums);
END $fn$;

-- 3. Hàm gắn (thay thân 20261209083407): lệnh có đợt đã huỷ ⇒ statement_cancelled.
CREATE OR REPLACE FUNCTION app_private.hermes_store_bind_expense_statement_v1(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE b jsonb:=payload->'binding'; input jsonb:=payload->'params'; plan jsonb; stored boolean;
  o app_private.hermes_expense_statement_orders; c app_private.hermes_connections; applied boolean; needed text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
  policy app_private.hermes_org_policies; said text; today date; field text; why text; rebind boolean:=false;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR payload-ARRAY['binding','requestId','params']<>'{}'::jsonb
    OR COALESCE(payload->>'requestId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
    RETURN jsonb_build_object('outcome','rejected','reason','invalid_params'); END IF;
  -- Đợt 3a: params chỉ {orderId} (sau «ok», hoặc gọi lại) ⇒ kế hoạch ĐÃ LƯU của lệnh; không so lại chữ mô hình gõ.
  stored:=COALESCE(jsonb_typeof(input)='object' AND input-'orderId'='{}'::jsonb AND input->>'orderId'=payload->>'requestId',false);
  IF NOT stored THEN
    plan:=app_private.hermes_statement_plan_v1(input);
    IF plan IS NULL OR plan->>'orderId' IS DISTINCT FROM payload->>'requestId' THEN RETURN jsonb_build_object('outcome','rejected','reason','invalid_params'); END IF;
  END IF;
  BEGIN
    c:=app_private.hermes_private_command_connection_v1(b->>'tokenDigest');
  EXCEPTION WHEN insufficient_privilege THEN RETURN jsonb_build_object('outcome','rejected','reason','not_allowed');
  END;
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=(payload->>'requestId')::uuid FOR UPDATE;
  IF o.order_id IS NOT NULL THEN policy:=app_private.hermes_effective_org_policy_v1(o.organization_id,'{}'::text[],needed,NULL); END IF;
  IF o.order_id IS NULL OR c.id::text IS DISTINCT FROM b->>'connectionId' OR c.epoch::text IS DISTINCT FROM b->>'expectedEpoch'
     OR c.state IS DISTINCT FROM 'ACTIVE' OR c.id IS DISTINCT FROM o.connection_id OR c.user_id IS DISTINCT FROM o.user_id
     OR c.organization_id IS DISTINCT FROM o.organization_id OR c.epoch IS DISTINCT FROM o.connection_epoch
     OR NOT COALESCE(needed<@c.action_capabilities,false)
     OR NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false)
     OR NOT EXISTS (SELECT 1 FROM app_private.hermes_zalo_bindings x WHERE x.id=o.binding_id AND x.state='ACTIVE' AND x.epoch=o.binding_epoch AND x.connection_epoch=c.epoch AND x.connection_id=c.id)
     THEN RETURN jsonb_build_object('outcome','rejected','reason','not_allowed'); END IF;
  -- Đợt 3b: đợt của lệnh đã huỷ (expense.statement_cancel) ⇒ lệnh gốc không ghi lại / phát lại được; gửi lại bảng kê là đợt mới.
  IF o.cancelled_at IS NOT NULL THEN RETURN jsonb_build_object('outcome','rejected','reason','statement_cancelled'); END IF;
  IF stored THEN
    IF o.bound_params IS NULL OR o.bound_input IS NULL THEN
      RETURN jsonb_build_object('outcome','rejected','reason','invalid_params','facts',jsonb_build_object('field','plan','why','missing')); END IF;
    input:=o.bound_input; plan:=o.bound_params;
  END IF;
  IF o.photos IS DISTINCT FROM plan->'photos' THEN RETURN jsonb_build_object('outcome','rejected','reason','evidence_required'); END IF;
  IF o.bound_params IS NOT NULL AND o.bound_params IS DISTINCT FROM plan THEN
    -- Đợt 3a: MỌI lệnh chưa ghi (không biên nhận) nhận kế hoạch khác (người gửi vừa trả lời câu hỏi, mô hình đọc lại): grant mới, kiểm ngày lập /
    -- kỳ lại; bước ghi xét lại từ đầu (ảnh chụp đổi ⇒ mã mới, «ok» cũ không theo). Lô đã có biên nhận không bao giờ được gắn kế hoạch mới.
    IF EXISTS(SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id) THEN
      RETURN jsonb_build_object('outcome','rejected','reason','request_conflict'); END IF;
    rebind:=true;
  END IF;
  SELECT EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id
     AND r.connection_id=c.id AND r.request_id=o.order_id AND r.action='expense.statement_create' AND r.state='applied') INTO applied;
  IF NOT applied AND o.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('outcome','rejected','reason','evidence_required'); END IF;
  IF o.bound_params IS NULL OR rebind THEN
    -- Ngày lập / kỳ chung: không sau hôm nay, không lùi quá 12 tháng (giờ Việt Nam) và chỉ khi tin lệnh mới nhất của lệnh này nói rõ đúng ngày /
    -- kỳ đó sau cụm chỉ ý lập / ghi sổ (app_private.hermes_statement_date_said_v1). Báo đúng trường lỗi; đặt needs_resolution.
    IF plan ? 'voucherDate' OR plan ? 'period' THEN
      today:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
      SELECT e.command_text INTO said FROM app_private.hermes_expense_statement_events e WHERE e.order_id=o.order_id
        ORDER BY e.sent_ms DESC,e.message_id DESC LIMIT 1;
      IF (plan->>'voucherDate')::date>today THEN field:='voucherDate'; why:='future';
      ELSIF plan->>'period'>to_char(today,'YYYY-MM') THEN field:='period'; why:='future';
      ELSIF (plan->>'voucherDate')::date<(today-interval '12 months')::date THEN field:='voucherDate'; why:='too_old';
      ELSIF plan->>'period'<to_char(today-interval '12 months','YYYY-MM') THEN field:='period'; why:='too_old';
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
    -- Lần gắn đầu (lệnh mới / vừa làm mới) xoá các dòng đã hỏi của lần trước; gắn lại giữ chúng (tin kết quả nêu lại). Review #609 N1: dấu dính
    -- review_required cũng chỉ xoá ở lần gắn đầu — bound_params chỉ NULL khi lệnh mới tạo hoặc vừa được tin lệnh MỚI của người gửi làm mới
    -- (hàm nhận lệnh); gắn lại (kế hoạch sửa theo câu trả lời, mô hình đọc lại) giữ nguyên dấu.
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=plan,bound_input=input,
      grant_key=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),asked_rows=CASE WHEN o.bound_params IS NULL THEN NULL ELSE asked_rows END,
      review_required=CASE WHEN o.bound_params IS NULL THEN NULL ELSE review_required END
      WHERE order_id=o.order_id RETURNING * INTO o;
  ELSIF o.bound_input IS DISTINCT FROM input THEN
    -- Cùng kế hoạch, mã ảnh (photoRef) mới hơn ⇒ giữ bản mới để lượt {orderId} sau lấy đúng ảnh.
    UPDATE app_private.hermes_expense_statement_orders SET bound_input=input WHERE order_id=o.order_id RETURNING * INTO o;
  END IF;
  -- params (kế hoạch đầy đủ đã gắn) chỉ trả cho lượt {orderId}: connector bản cũ (trước Đợt 3a) không bao giờ gửi lượt đó và vẫn nhận đúng
  -- khuôn {grant, replay} như trước.
  RETURN jsonb_build_object('grant',o.grant_key,'replay',applied)||CASE WHEN stored THEN jsonb_build_object('params',o.bound_input) ELSE '{}'::jsonb END;
END $fn$;

-- 4. Bước ghi (thay thân 20261209083407): số ảnh thật, phần tách, mã đợt + ảnh chụp phiên bản, dấu dính khi nghi trùng (L2-4).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_write_v1(p_binding jsonb,p_request_id uuid,p_params jsonb,p_upload_id uuid,context jsonb,resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(context->>'organizationId')::uuid; actor uuid:=auth.uid(); action constant text:='expense.statement_create';
  plan jsonb; item jsonb; target jsonb; f jsonb; saved public.income_expenses; stored storage.objects; stage_name text; issuer text;
  verified_refs jsonb:='[]'; vouchers jsonb:='[]'; result jsonb; receipt jsonb; n int; failed_item int; amount numeric; con text;
  source_rows jsonb; lock_facts jsonb; why text; o app_private.hermes_expense_statement_orders; prior record; dups jsonb:='[]';
  shown jsonb; shown_rows jsonb:='[]'; label_key text; label_value text; snapshot jsonb; new_code text; new_line text; voucher_day date;
  has_incomes boolean:=false; income_mode text; n_items int; base jsonb; cashbook_id uuid; income_items jsonb:='[]'; income_rows jsonb:='[]';
  income_vouchers jsonb:='[]'; income_total numeric:=0; lock_items jsonb; usable_names jsonb; asked jsonb;
  matched boolean; expense_total numeric; recovered_total numeric; net numeric; pick_problems jsonb:='[]'; asked_now int[]; gaps jsonb:='[]';
  batch_snapshot jsonb; new_batch text; seen jsonb;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  -- Đợt 3b: đợt đã huỷ ⇒ lệnh gốc không bao giờ ghi lại. Hàm gắn đã chặn; gọi lại bằng grant cũ thì context phát lại biên nhận gốc (không ghi
  -- gì). Chốt phòng thủ này chỉ chạy khi lệnh đã huỷ mà không còn biên nhận (review #612 Nit 6: đột biến bỏ chốt này là tương đương).
  IF EXISTS(SELECT 1 FROM app_private.hermes_expense_statement_orders x WHERE x.order_id=p_request_id AND x.cancelled_at IS NOT NULL) THEN
    RETURN jsonb_build_object('kind','rejected','reason','statement_cancelled'); END IF;
  -- MỌI nhánh từ chối / hỏi lại TRƯỚC khi ghi đặt needs_resolution (lô chưa có phiếu nào) ⇒ lệnh mới kèm cùng hai ảnh làm mới được lệnh.
  -- Bất biến: lệnh đã có biên nhận không bao giờ được làm mới (hàm nhận lệnh kiểm biên nhận), nên lô đã ghi không gắn được kế hoạch mới.
  -- Đợt 3a, review #609 N1 + N2 (người điều phối chốt 09/12/2026): đối chiếu SỐ chỉ cần kế hoạch, không cần bản giải ⇒ làm TRƯỚC mọi nhánh,
  -- kể cả câu hỏi tên. Số liệu KHỚP ⇔ số dòng, tổng chi, khoản thu hồi (= −totals.offset; không có dòng thu hồi ⇒ 0) và thực trả (chi − thu
  -- hồi) ĐỌC trên ảnh đều có và bằng đúng tổng của các dòng; thiếu số nào (mô hình đọc không được ⇒ null) là chưa khớp. Chưa khớp ⇒ gaps nêu
  -- từng chỗ [{key, read, rows}] (câu hỏi tên của lượt này nêu luôn) và BẬT NGAY dấu dính review_required (xem cổng xem trước bên dưới).
  plan:=app_private.hermes_statement_plan_v1(p_params);
  -- Review #612 C1: lệnh MỘT ảnh không thể có ảnh chuyển khoản riêng ⇒ «thực trả» mô hình điền không có chứng từ ⇒ số đọc dùng để so (seen)
  -- bỏ paid (đọc không được) ⇒ chưa khớp ⇒ bản xem trước + «ok» + dấu dính. Kế hoạch (plan: bản ghi bound_params / preview_snapshot, totals
  -- trả về) giữ nguyên tham số; connector đã bỏ paid y hệt (normalizeExpenseStatementInput) nên totals trả về khớp tham số của nó.
  IF plan IS NOT NULL THEN
    seen:=CASE WHEN jsonb_array_length(plan->'photos')<2 THEN (plan->'totals')-'paid' ELSE plan->'totals' END;
    n_items:=jsonb_array_length(plan->'items');
    SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO expense_total FROM jsonb_array_elements(plan->'items') v;
    SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO recovered_total FROM jsonb_array_elements(COALESCE(plan->'incomes','[]'::jsonb)) v;
    net:=expense_total-recovered_total;
    matched:=COALESCE((seen->>'count')::numeric=n_items AND (seen->>'expense')::numeric=expense_total
      AND (seen->>'offset')::numeric=-recovered_total AND (seen->>'paid')::numeric=net,false);
    IF NOT matched THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('key',g.k,'read',seen->g.k,'rows',g.v) ORDER BY g.i),'[]'::jsonb) INTO gaps
        FROM (VALUES (1,'count',n_items::numeric),(2,'expense',expense_total),(3,'offset',-recovered_total),(4,'paid',net)) g(i,k,v)
        WHERE (seen->>g.k)::numeric IS DISTINCT FROM g.v;
      UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id;
    END IF;
  END IF;
  -- Đợt 3a (09/12/2026): vỏ gom MỌI chỗ vướng tên / hạng mục / sổ của cả bảng vào problems (mỗi chỗ kèm item) ⇒ MỘT câu hỏi; các dòng bảng kê
  -- vừa hỏi nhớ ở asked_rows để tin kết quả nêu lại.
  IF resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    IF resolution->>'status'='unresolved' THEN
      -- Giải lại từng dòng không ra chỗ nào (vướng chỉ ở mức cả lô) ⇒ một chỗ như cũ, không kèm problems rỗng. Đúng MỘT chỗ ⇒ khuôn một
      -- chỗ của bản trước Đợt 3a (chỗ đó, kèm item): connector bản trước chỉ nhận khuôn này (cửa sổ phát hành: migration áp trước connector).
      IF jsonb_typeof(resolution->'problems') IS DISTINCT FROM 'array' OR jsonb_array_length(resolution->'problems')=0 THEN
        resolution:=resolution-'problems';
      ELSIF jsonb_array_length(resolution->'problems')=1 THEN
        resolution:=jsonb_build_object('status',resolution->'status')||(resolution->'problems'->0); END IF;
      SELECT array_agg(DISTINCT z.s) INTO asked_now FROM (
        SELECT CASE WHEN y.k<=jsonb_array_length(plan->'items') THEN (plan->'items'->(y.k-1)->>'sourceRow')::int
          ELSE (plan->'incomes'->(y.k-jsonb_array_length(plan->'items')-1)->>'sourceRow')::int END s
        FROM (SELECT (x->>'item')::int k FROM jsonb_array_elements(COALESCE(resolution->'problems',jsonb_build_array(resolution))) x WHERE x ? 'item') y) z WHERE z.s IS NOT NULL;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true,
        asked_rows=ARRAY(SELECT DISTINCT r FROM unnest(COALESCE(asked_rows,'{}'::int[])||COALESCE(asked_now,'{}'::int[])) r ORDER BY r) WHERE order_id=p_request_id;
      -- Review #609 N2: số cũng chưa khớp ⇒ kèm gaps (connector nêu chỗ lệch và báo trước lượt sau là bản xem trước + «ok»). Khớp ⇒ không có
      -- khoá gaps (đúng khuôn của bản trước). Connector bản trước không bao giờ gửi kế hoạch lệch số, trừ ca không có dòng thu hồi mà
      -- totals.offset âm (connector đó chỉ kiểm offset khi có dòng thu hồi).
      RETURN (resolution-'status')||jsonb_build_object('kind','needs_input','reason','name_unresolved')
        ||CASE WHEN jsonb_array_length(gaps)>0 THEN jsonb_build_object('gaps',gaps) ELSE '{}'::jsonb END; END IF;
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason',COALESCE(resolution->>'reason','not_allowed'));
  END IF;
  has_incomes:=COALESCE(plan ? 'incomes',false);
  -- Đợt 4: dòng thu hồi đã giải phải khớp ĐÚNG kế hoạch (cùng số dòng, cùng số dòng bảng kê theo thứ tự); kế hoạch không có dòng thu hồi thì
  -- bản giải không được có.
  IF plan IS NULL OR jsonb_typeof(resolution#>'{resolved,items}') IS DISTINCT FROM 'array'
    OR jsonb_array_length(resolution#>'{resolved,items}')<>jsonb_array_length(plan->'items')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(resolution#>'{resolved,items}') v
      WHERE v->>'voucherDate' IS DISTINCT FROM resolution#>>'{resolved,items,0,voucherDate}')
    OR (COALESCE((resolution->'resolved') ? 'incomes',false) IS DISTINCT FROM has_incomes)
    OR (has_incomes AND (jsonb_typeof(resolution#>'{resolved,incomes}') IS DISTINCT FROM 'array'
      OR jsonb_array_length(resolution#>'{resolved,incomes}')<>jsonb_array_length(plan->'incomes')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(plan->'incomes') WITH ORDINALITY x(v,i)
        WHERE (resolution#>'{resolved,incomes}')->(x.i::int-1)->'sourceRow' IS DISTINCT FROM x.v->'sourceRow'))) THEN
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
    -- Đợt 3a: hạng mục người gửi nêu khác hạng mục đã giải ⇒ gom vào câu hỏi chung (kèm số khoản), không hỏi từng dòng.
    IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
      pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','category','wanted',item->>'category',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',left(target->>'typeName',120))),'more',false,'item',n+1)); CONTINUE; END IF;
    -- Nghi trùng (05/12/2026, Đợt 3): phiếu đang hiệu lực LẬP trong 60 ngày qua (created_at) của MỌI người lập trong công ty, ở đúng toà của
    -- dòng (toà thuộc buildingIds của người gửi), cùng phòng, sổ, số tiền, nội dung, hạng mục. Không chặn: nêu trong bản xem trước, người gửi
    -- trả lời «ok» là vẫn lập. Mã phiếu và ngày lập chỉ nêu khi người gửi là người lập phiếu cũ hoặc được xem phiếu ở phạm vi đó (quyền
    -- income_expenses.view của CRM theo toà / sổ / toàn công ty); không thì chỉ nêu số dòng nghi trùng.
    SELECT ie.code,ie.voucher_date,ie.created_at,ie.user_id,ie.building_id,ie.account_id INTO prior FROM public.income_expenses ie
      WHERE ie.organization_id=org AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
        AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
        AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.account_id=(target->>'cashbookId')::uuid
        AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
        AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
          AND line.amount=(item->>'amount')::numeric)
      ORDER BY ie.created_at DESC,ie.id LIMIT 1;
    IF FOUND THEN
      IF prior.user_id=actor OR EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('income_expenses.view',org) s
          WHERE s.org_wide OR prior.building_id=ANY(s.building_ids) OR prior.account_id=ANY(s.cashbook_ids)) THEN
        dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
          'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD')));
      ELSE
        dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow'));
      END IF;
      -- Đợt 3b (review #609 L2-4): bật dấu dính NGAY khi gặp nghi trùng ⇒ các nhánh trả sớm phía sau (phòng thủ not_allowed /
      -- cashbook_not_held, dòng thu hồi ngoài toà) không bỏ sót dấu.
      UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id;
    END IF;
    -- Dòng của bản xem trước: tên đã giải (không ký tự điều khiển, ≤ 200 ký tự).
    shown:=jsonb_build_object('sourceRow',item->'sourceRow','amount',item->'amount');
    FOREACH label_key IN ARRAY ARRAY['building','room','content','category','cashbook'] LOOP
      label_value:=CASE label_key WHEN 'building' THEN target->>'buildingName'
        WHEN 'room' THEN CASE WHEN target->>'roomId' IS NOT NULL THEN COALESCE(target->>'roomName','') END
        WHEN 'content' THEN item->>'content' WHEN 'category' THEN target->>'typeName' ELSE target->>'cashbookName' END;
      CONTINUE WHEN label_value IS NULL AND label_key='room';
      shown:=shown||jsonb_build_object(label_key,COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(label_value,''),'[[:cntrl:]]+',' ','g'),200)),''),'(chưa đặt tên)'));
    END LOOP;
    shown_rows:=shown_rows||jsonb_build_array(shown);
  END LOOP;
  -- Đợt 3a: n_items, matched, gaps đã tính ở đầu hàm (kế hoạch hợp lệ ⇒ có đủ).
  -- Đợt 4: dòng thu hồi ⇒ phiếu THU vào ĐÚNG sổ (một sổ) và ngày lập / kỳ của các phiếu chi trong bảng.
  -- Đợt 3a: các dòng chi ở nhiều sổ mà có dòng thu hồi ⇒ câu hỏi MỘT sổ cho cả bảng gom cùng các câu hỏi hạng mục (không số khoản); hạng mục
  -- THU của dòng thu hồi xét sau khi có sổ (quyền lập phiếu thu theo sổ).
  IF has_incomes AND (SELECT count(DISTINCT v->>'cashbookId') FROM jsonb_array_elements(resolution#>'{resolved,items}') v)<>1 THEN
      pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','cashbook','wanted','','why','unspecified',
        'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x.name) ORDER BY x.name),'[]'::jsonb) FROM (
          SELECT DISTINCT COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(v->>'cashbookName',''),'[[:cntrl:]]+',' ','g'),120)),''),'(chưa đặt tên)') name
            FROM jsonb_array_elements(resolution#>'{resolved,items}') v ORDER BY 1 LIMIT 8) x),
        'more',(SELECT count(DISTINCT v->>'cashbookId') FROM jsonb_array_elements(resolution#>'{resolved,items}') v)>8));
  ELSIF has_incomes THEN
    base:=resolution#>'{resolved,items,0}'; cashbook_id:=(base->>'cashbookId')::uuid;
    FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
      target:=resolution#>'{resolved,incomes}'->n;
      IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false)
        OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
          AND r.organization_id=org AND r.deleted_at IS NULL)) THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
        RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
      END IF;
    END LOOP;
    -- Thiếu quyền lập phiếu thu ở sổ / toà (theo hàm ghi web) ⇒ không chặn: «ok» chỉ lập phiếu chi, khoản thu hồi lập trên web.
    income_mode:=CASE WHEN COALESCE(app_private.hermes_statement_income_right_v1(org,actor,cashbook_id,
      ARRAY(SELECT DISTINCT (v->>'buildingId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,incomes}') v)),false) THEN 'create' ELSE 'skipped' END;
    FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
      target:=resolution#>'{resolved,incomes}'->n; item:=plan->'incomes'->n;
      income_total:=income_total+(item->>'amount')::numeric;
      IF income_mode='create' THEN
        -- Hỏi hạng mục THU, hoặc hạng mục đã giải không qua hàm kiểm (bản giải lệch tập bước ghi) ⇒ hỏi lại ĐÚNG dòng thu hồi, chỉ với hạng mục
        -- THU dùng được của công ty (review #588 N1): ứng viên của bộ giải lọc qua hàm kiểm, không còn ứng viên thì các hạng mục dùng được.
        IF target ? 'pick' OR target->>'typeId' IS NULL
          OR NOT COALESCE(app_private.hermes_statement_income_category_ok_v1(org,(target->>'typeId')::uuid),false) THEN
          UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
          SELECT COALESCE(jsonb_agg(left(t.name,120) ORDER BY t.sort_order NULLS LAST,t.name,t.id),'[]'::jsonb) INTO usable_names
            FROM public.income_expense_types t WHERE t.organization_id=org AND app_private.hermes_statement_income_category_ok_v1(org,t.id);
          IF target ? 'pick' THEN
            SELECT COALESCE(jsonb_agg(x.c ORDER BY x.i),'[]'::jsonb) INTO asked
              FROM jsonb_array_elements(COALESCE(target#>'{pick,candidates}','[]'::jsonb)) WITH ORDINALITY x(c,i) WHERE usable_names ? (x.c->>'name');
            IF jsonb_array_length(asked)=jsonb_array_length(COALESCE(target#>'{pick,candidates}','[]'::jsonb)) THEN
              pick_problems:=pick_problems||jsonb_build_array((target->'pick')||jsonb_build_object('item',n_items+n+1)); CONTINUE;
            END IF;
          ELSE
            asked:='[]'::jsonb;
          END IF;
          IF jsonb_array_length(asked)=0 THEN
            SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x.v) ORDER BY x.i),'[]'::jsonb) INTO asked
              FROM jsonb_array_elements_text(usable_names) WITH ORDINALITY x(v,i) WHERE x.i<=8;
          END IF;
          pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','category',
            'wanted',COALESCE(target#>>'{pick,wanted}',left(btrim(item->>'category'),200),''),
            'why',COALESCE(target#>>'{pick,why}',CASE WHEN item ? 'category' THEN 'not_visible' ELSE 'unspecified' END),
            'candidates',asked,'more',jsonb_array_length(usable_names)>jsonb_array_length(asked),'item',n_items+n+1)); CONTINUE;
        END IF;
        IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
          pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','category','wanted',item->>'category',
            'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',left(target->>'typeName',120))),'more',false,'item',n_items+n+1)); CONTINUE; END IF;
        -- Nghi trùng như dòng chi, trên phiếu THU đang hiệu lực (cùng toà, phòng, sổ, số tiền, nội dung, hạng mục; 60 ngày theo created_at).
        SELECT ie.code,ie.voucher_date,ie.created_at,ie.user_id,ie.building_id,ie.account_id INTO prior FROM public.income_expenses ie
          WHERE ie.organization_id=org AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
            AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
            AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
            AND ie.account_id=cashbook_id
            AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
            AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
              AND line.amount=(item->>'amount')::numeric)
          ORDER BY ie.created_at DESC,ie.id LIMIT 1;
        IF FOUND THEN
          IF prior.user_id=actor OR EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('income_expenses.view',org) s
              WHERE s.org_wide OR prior.building_id=ANY(s.building_ids) OR prior.account_id=ANY(s.cashbook_ids)) THEN
            dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
              'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD'))||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END);
          ELSE
            dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow')||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END);
          END IF;
          UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id;
        END IF;
        income_items:=income_items||jsonb_build_array(jsonb_build_object('voucherDate',base->'voucherDate','periodStart',base->'periodStart',
          'periodEnd',base->'periodEnd','buildingId',target->'buildingId','buildingName',target->'buildingName','roomId',target->'roomId',
          'typeId',target->'typeId','cashbookId',base->'cashbookId','cashbookName',base->'cashbookName'));
      END IF;
      shown:=jsonb_build_object('sourceRow',item->'sourceRow','amount',item->'amount')||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END;
      FOREACH label_key IN ARRAY ARRAY['building','room','content','category','cashbook'] LOOP
        CONTINUE WHEN label_key='category' AND income_mode<>'create';
        label_value:=CASE label_key WHEN 'building' THEN target->>'buildingName'
          WHEN 'room' THEN CASE WHEN target->>'roomId' IS NOT NULL THEN COALESCE(target->>'roomName','') END
          WHEN 'content' THEN item->>'content' WHEN 'category' THEN target->>'typeName' ELSE base->>'cashbookName' END;
        CONTINUE WHEN label_value IS NULL AND label_key='room';
        shown:=shown||jsonb_build_object(label_key,COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(label_value,''),'[[:cntrl:]]+',' ','g'),200)),''),'(chưa đặt tên)'));
      END LOOP;
      income_rows:=income_rows||jsonb_build_array(shown);
    END LOOP;
  END IF;
  -- Review #609 N1: nghi trùng phiếu đã có hay thiếu quyền lập phiếu thu đã phát hiện ở lượt này ⇒ cũng bật dấu dính (số lệch đã bật ở đầu
  -- hàm), kể cả khi lượt này còn trả câu hỏi hạng mục / sổ hay từ chối vì kỳ đã chốt: lượt sau của lệnh luôn qua bản xem trước + «ok».
  IF jsonb_array_length(dups)>0 OR COALESCE(income_mode,'')='skipped' THEN
    UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id; END IF;
  -- Đợt 3a: mọi câu hỏi hạng mục (dòng chi nêu hạng mục khác bản giải, dòng thu hồi chưa chọn được hạng mục THU) gom thành MỘT needs_input.
  IF jsonb_array_length(pick_problems)>0 THEN
      SELECT array_agg(DISTINCT z.s) INTO asked_now FROM (
        SELECT CASE WHEN y.k<=jsonb_array_length(plan->'items') THEN (plan->'items'->(y.k-1)->>'sourceRow')::int
          ELSE (plan->'incomes'->(y.k-jsonb_array_length(plan->'items')-1)->>'sourceRow')::int END s
        FROM (SELECT (x->>'item')::int k FROM jsonb_array_elements(pick_problems) x WHERE x ? 'item') y) z WHERE z.s IS NOT NULL;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true,
        asked_rows=ARRAY(SELECT DISTINCT r FROM unnest(COALESCE(asked_rows,'{}'::int[])||COALESCE(asked_now,'{}'::int[])) r ORDER BY r) WHERE order_id=p_request_id;
    -- Một chỗ ⇒ khuôn một chỗ như bản trước (connector bản trước không nhận khoá problems); từ hai chỗ ⇒ kèm problems. Số chưa khớp ⇒ kèm
    -- gaps (review #609 N2, như nhánh câu hỏi tên ở đầu hàm).
    RETURN (pick_problems->0)||jsonb_build_object('kind','needs_input','reason','name_unresolved')
      ||CASE WHEN jsonb_array_length(pick_problems)>1 THEN jsonb_build_object('problems',pick_problems) ELSE '{}'::jsonb END
      ||CASE WHEN jsonb_array_length(gaps)>0 THEN jsonb_build_object('gaps',gaps) ELSE '{}'::jsonb END;
  END IF;
  -- Kiểm trước khoá chốt lợi nhuận theo ngày phiếu và sổ quỹ đã chốt cho MỌI dòng sẽ ghi (kể cả dòng thu hồi sẽ thành phiếu thu), nêu theo số
  -- dòng bảng kê (từ chối cứng, kể cả lệnh chờ xác nhận).
  SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) INTO source_rows FROM jsonb_array_elements(plan->'items') WITH ORDINALITY x;
  lock_items:=resolution#>'{resolved,items}';
  IF income_mode='create' THEN
    lock_items:=lock_items||income_items;
    source_rows:=source_rows||(SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) FROM jsonb_array_elements(plan->'incomes') WITH ORDINALITY x);
  END IF;
  lock_facts:=app_private.hermes_expense_lock_facts_v1(lock_items,source_rows,'row',false);
  IF lock_facts IS NOT NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts);
  END IF;
  -- 05/12/2026 (Đợt 3): lệnh chờ xác nhận, hoặc lô có dòng nghi trùng, chỉ ghi khi đã có lời xác nhận của ĐÚNG mã đang hiệu lực, chưa quá
  -- 15 phút. Mỗi lần gọi dựng lại ảnh chụp (kế hoạch, từng dòng đã giải gồm ngày lập kể cả mặc định hôm nay, kỳ, toà / phòng / hạng mục / sổ
  -- theo id, các dòng hiện ra, tập nghi trùng). Ảnh chụp khác bản đã lưu ⇒ mã mới, dòng xác nhận mới, xoá tin xem trước đã ghi nhận và lời
  -- xác nhận (mã cũ hết hiệu lực); như cũ ⇒ giữ mã. Lô đúng mẫu đã gặp nghi trùng chuyển hẳn sang chờ xác nhận.
  -- Đợt 4: ảnh chụp thêm dòng thu hồi đã giải (toà / phòng / hạng mục theo id), các dòng hiện ra và chế độ (lập phiếu thu / thiếu quyền).
  -- Đợt 3a (phương án A, chủ chốt 09/12/2026): bỏ hai luật cũ (lệnh chờ xác nhận, có dòng thu hồi). Tự ghi ngay khi số liệu KHỚP, không dòng nào
  -- nghi trùng và người gửi lập được phiếu thu cho mọi dòng thu hồi; thiếu một điều ⇒ bản xem trước + «ok» như Đợt 3 (lệnh chuyển sang chờ
  -- xác nhận). Mọi cửa trên (lệnh worker cấp, toà / hạng mục / sổ, quyền, khoá kỳ) đã qua ở cả hai đường.
  -- Review #609 N1 (LUẬT DÍNH, người điều phối chốt 09/12/2026): máy chủ đã phát hiện cho lệnh này một lý do bắt phải có người xem (số lệch /
  -- chưa khớp, nghi trùng phiếu đã có, thiếu quyền lập phiếu thu) ⇒ MỌI kế hoạch gửi sau của lệnh, kể cả kế hoạch nay đủ bốn điều, chỉ ghi
  -- sau «ok» của đúng ảnh chụp hiện tại. Dấu = lệnh đã có bản xem trước (preview_code, kể cả bản xem trước dựng trước migration này) hoặc
  -- review_required (bật ở đầu hàm khi số chưa khớp, ở trên khi nghi trùng / thiếu quyền phiếu thu). Chỉ tin lệnh MỚI của người gửi làm mới
  -- lệnh mới xoá dấu: hàm nhận lệnh lỏng (draft_v1) xoá preview_code + bound_params, hàm gắn xoá review_required ở lần gắn đầu sau đó.
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  IF NOT matched OR jsonb_array_length(dups)>0 OR COALESCE(income_mode,'')='skipped' OR o.preview_code IS NOT NULL OR COALESCE(o.review_required,false) THEN
    snapshot:=jsonb_build_object('plan',plan,'rows',shown_rows,'duplicates',dups,'items',(SELECT jsonb_agg(jsonb_build_object('voucherDate',v->'voucherDate',
      'periodStart',v->'periodStart','periodEnd',v->'periodEnd','buildingId',v->'buildingId','roomId',v->'roomId','typeId',v->'typeId',
      'cashbookId',v->'cashbookId') ORDER BY x.i) FROM jsonb_array_elements(resolution#>'{resolved,items}') WITH ORDINALITY x(v,i)));
    IF has_incomes THEN
      snapshot:=snapshot||jsonb_build_object('incomeMode',income_mode,'incomeRows',income_rows,'incomes',(SELECT jsonb_agg(jsonb_build_object(
        'buildingId',v->'buildingId','roomId',v->'roomId','typeId',CASE WHEN income_mode='create' THEN v->'typeId' END) ORDER BY x.i)
        FROM jsonb_array_elements(resolution#>'{resolved,incomes}') WITH ORDINALITY x(v,i)));
    END IF;
    IF o.preview_code IS NULL OR o.preview_line IS NULL OR o.preview_snapshot IS DISTINCT FROM snapshot THEN
      -- Mã: "XT-" + 6 ký tự ngẫu nhiên từ bảng không nhầm lẫn (bỏ 0/O, 1/I/L, 2/Z, 5/S, 8/B, G).
      SELECT 'XT-'||string_agg(substr('ACDEFHJKMNPQRTUVWXY34679',1+get_byte(g.r,s.k)%24,1),'' ORDER BY s.k) INTO new_code
        FROM (SELECT decode(replace(gen_random_uuid()::text,'-',''),'hex') r) g CROSS JOIN generate_series(0,5) s(k);
      voucher_day:=(resolution#>>'{resolved,items,0,voucherDate}')::date;
      -- Dòng xác nhận do máy chủ dựng (mô hình chép NGUYÊN VĂN vào cuối tin xem trước; worker ghi nhận tin có đúng dòng này). Đợt 4: có dòng thu
      -- hồi ⇒ thêm số phiếu thu, tổng thu và số thực trả (lập phiếu thu), hoặc số khoản thu hồi lập trên web (thiếu quyền).
      new_line:='Trả lời "ok" vào tin này để lập '||jsonb_array_length(plan->'items')||' phiếu chi, tổng '
        ||regexp_replace(expense_total::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ'
        ||CASE WHEN income_mode='create' THEN ' và '||jsonb_array_length(plan->'incomes')||' phiếu thu, tổng '
          ||regexp_replace(income_total::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ, thực trả '
          ||regexp_replace(net::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ' ELSE '' END
        ||', ngày lập '||to_char(voucher_day,'DD/MM/YYYY')
        ||CASE WHEN plan ? 'period' THEN ', kỳ '||substr(plan->>'period',6,2)||'/'||substr(plan->>'period',1,4) ELSE '' END
        ||CASE WHEN jsonb_array_length(dups)>0 THEN ', kể cả '||jsonb_array_length(dups)||' dòng nghi trùng' ELSE '' END
        ||CASE WHEN income_mode='skipped' THEN ', '||jsonb_array_length(plan->'incomes')||' khoản thu hồi lập trên web' ELSE '' END||' · mã '||new_code;
      -- Cổng trên không đọc confirm_required nữa, nhưng vẫn đặt: hàm ghi nhận tin xem trước (preview_sent_v1) và hàm ghi nhận «ok» (consent_v1,
      -- 20261205093000) chỉ nhận lệnh có confirm_required — xoá cờ này thì không «ok» nào được ghi nhận.
      UPDATE app_private.hermes_expense_statement_orders SET confirm_required=true,needs_resolution=false,preview_snapshot=snapshot,preview_code=new_code,
        preview_line=new_line,previewed_at=clock_timestamp(),preview_message=NULL,preview_sent_ms=NULL,consent_message=NULL,consent_ms=NULL,
        consented_at=NULL,consent_code=NULL WHERE order_id=o.order_id;
    ELSIF o.consent_code IS DISTINCT FROM o.preview_code OR o.consented_at IS NULL OR o.consented_at<=clock_timestamp()-interval '15 minutes' THEN
      -- Cùng ảnh chụp, chưa có lời xác nhận còn hạn ⇒ cùng mã, cùng dòng. Lời xác nhận quá 15 phút bị xoá cùng tin xem trước đã ghi nhận
      -- (người dùng phải thấy lại bản xem trước và trả lời lại).
      new_line:=o.preview_line;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=false,
        preview_message=CASE WHEN o.consent_code IS NULL THEN preview_message END,
        preview_sent_ms=CASE WHEN o.consent_code IS NULL THEN preview_sent_ms END,
        consent_message=NULL,consent_ms=NULL,consented_at=NULL,consent_code=NULL WHERE order_id=o.order_id;
    END IF;
    IF new_line IS NOT NULL THEN
      RETURN jsonb_build_object('kind','preview','preview',jsonb_build_object('voucherCount',jsonb_array_length(plan->'items'),'totals',plan->'totals',
        'voucherDate',to_char((resolution#>>'{resolved,items,0,voucherDate}')::date,'YYYY-MM-DD'),'rows',shown_rows,'duplicates',dups,'line',new_line)
        ||CASE WHEN has_incomes THEN jsonb_build_object('incomes',income_rows,'incomeTotal',income_total,'incomeMode',income_mode) ELSE '{}'::jsonb END);
    END IF;
  END IF;
  PERFORM 1 FROM public.rooms r WHERE r.id IN (SELECT (v->>'roomId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY r.id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY a.id FOR SHARE NOWAIT;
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
        'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',jsonb_array_length(plan->'photos')));
    END LOOP;
    -- Đợt 4: phiếu THU của dòng thu hồi, cùng giao dịch, qua ĐÚNG hàm ghi web (duyệt / ghi sổ / khoá kỳ / sổ chốt / mã như web), không khách,
    -- không hợp đồng, cùng sổ, cùng ngày lập / kỳ, cùng hai ảnh; khoá idempotency theo số dòng bảng kê (không trùng số dòng chi).
    IF income_mode='create' THEN
      FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
        failed_item:=n_items+n+1; -- dòng thu hồi đánh số tiếp sau các dòng chi ⇒ connector nêu đúng incomes#k
        target:=income_items->n; item:=plan->'incomes'->n; amount:=(item->>'amount')::numeric;
        saved:=public.create_income_expense_v1('INCOME',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
          NULL,NULL,NULL,cashbook_id,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
          jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
            'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
          'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow')||CASE WHEN item ? 'part' THEN ':'||(item->>'part') ELSE '' END);
        SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
          AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
          AND ie.account_id=cashbook_id AND ie.contract_id IS NULL AND ie.tenant_id IS NULL
          AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
        IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers||income_vouchers) v WHERE v->>'voucherId'=saved.id::text)
          THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
        income_vouchers:=income_vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,
          'amount',amount,'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',jsonb_array_length(plan->'photos'))||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END);
      END LOOP;
    END IF;
    -- Đợt 3b: mã đợt (BK- + 6 ký tự của bảng không nhầm lẫn, duy nhất trong công ty) và ảnh chụp phiên bản từng phiếu NGAY sau khi lập:
    -- huỷ đợt chỉ huỷ khi không ai duyệt / chi / sửa / huỷ phiếu nào của đợt từ lúc này (expense.statement_cancel).
    SELECT jsonb_agg(jsonb_build_object('id',ie.id,'type',ie.type,'code',ie.code,'amount',ie.total_amount,
        'approvalVersion',ie.approval_version,'postingVersion',ie.posting_version) ORDER BY x.i) INTO batch_snapshot
      FROM jsonb_array_elements(vouchers||income_vouchers) WITH ORDINALITY x(v,i) JOIN public.income_expenses ie ON ie.id=(x.v->>'voucherId')::uuid;
    LOOP
      SELECT 'BK-'||string_agg(substr('ACDEFHJKMNPQRTUVWXY34679',1+get_byte(g.r,s.k)%24,1),'' ORDER BY s.k) INTO new_batch
        FROM (SELECT decode(replace(gen_random_uuid()::text,'-',''),'hex') r) g CROSS JOIN generate_series(0,5) s(k);
      EXIT WHEN NOT EXISTS(SELECT 1 FROM app_private.hermes_expense_statement_orders x WHERE x.organization_id=org AND x.batch_code=new_batch);
    END LOOP;
    UPDATE app_private.hermes_expense_statement_orders SET batch_code=new_batch,batch_vouchers=batch_snapshot,written_at=clock_timestamp()
      WHERE order_id=p_request_id;
    result:=jsonb_build_object('kind','applied','link','/income-expense','result',jsonb_build_object('uploadId',p_upload_id,'batchCode',new_batch,
      'voucherCount',jsonb_array_length(vouchers),'photoCount',jsonb_array_length(plan->'photos'),'totals',plan->'totals','vouchers',vouchers,
      -- Đợt 3a: tin kết quả do connector dựng nêu sổ quỹ và các dòng vừa hỏi thêm.
      'cashbooks',(SELECT jsonb_agg(DISTINCT COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(v->>'cashbookName',''),'[[:cntrl:]]+',' ','g'),120)),''),
        '(chưa đặt tên)')) FROM jsonb_array_elements(resolution#>'{resolved,items}') v))
      ||CASE WHEN cardinality(o.asked_rows)>0 THEN jsonb_build_object('askedRows',to_jsonb(o.asked_rows)) ELSE '{}'::jsonb END
      ||CASE income_mode WHEN 'create' THEN jsonb_build_object('incomeMode','create','incomeVouchers',income_vouchers)
        WHEN 'skipped' THEN jsonb_build_object('incomeMode','skipped','incomesSkipped',jsonb_array_length(plan->'incomes')) ELSE '{}'::jsonb END);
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
        lock_facts:=app_private.hermes_expense_lock_facts_v1(lock_items,source_rows,'row',position('[PROFIT_LOCKED]' IN SQLERRM)>0);
      END IF;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      IF lock_facts IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts); END IF;
      RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',why,'item',failed_item));
  END;
END $fn$;

-- 5. Câu ngắn cho mã lý do của từng phiếu vướng (bản xem trước / từ chối huỷ đợt).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_cancel_why_v1(p_why text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  RETURN CASE p_why WHEN 'not_found' THEN 'không còn trên CRM' WHEN 'cancelled' THEN 'đã bị huỷ trước đó'
    WHEN 'changed' THEN 'đã có người duyệt, chi hoặc sửa sau khi lập đợt' WHEN 'not_allowed' THEN 'không có quyền huỷ phiếu này'
    WHEN 'period_locked' THEN 'kỳ hoặc sổ quỹ đã chốt' WHEN 'system_voucher' THEN 'phiếu do hệ thống sinh'
    WHEN 'web_only' THEN 'chỉ huỷ được trên web' WHEN 'cashbook_not_held' THEN 'sổ quỹ không còn do anh/chị giữ'
    WHEN 'strict_mode' THEN 'công ty đang bật chế độ kế toán chặt' WHEN 'not_pending' THEN 'không còn ở trạng thái huỷ được'
    ELSE 'CRM từ chối' END;
END $fn$;

-- 6. Bước huỷ đợt (DEFINER, chủ postgres; chỉ vỏ 7 gọi, gắn OID). Mỗi phiếu: khoá NOWAIT trong phạm vi toà của khoá, so ảnh chụp phiên bản
-- lúc lập đợt, rồi ĐÚNG cửa huỷ của web theo loại — phiếu CHI: hermes_expense_manual_v1 + cancel_income_expense_flex_v1 (đường của
-- expense.cancel, CAS phiên bản khi huỷ thật); phiếu THU (dòng thu hồi bot vừa lập): cancel_income_voucher_v1, «một cửa huỷ phiếu thu» của
-- trang Thu chi / Thu tiền (review #612 N2: luật #8, khoá kỳ, không STRICT_MODE; CAS nhờ khoá dòng + so ảnh chụp). Xem trước = chạy thử
-- đúng cửa đó rồi lùi; huỷ thật gọi lại trong cùng giao dịch.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_cancel_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb,p_expected_basis text,ctx jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid; actor uuid:=auth.uid(); conn uuid; action constant text:='expense.statement_cancel';
  wanted text; o app_private.hermes_expense_statement_orders; live int; snap jsonb; v public.income_expenses; out jsonb; why text;
  con text; err_state text; err_msg text; blocked text[]:='{}'; parts jsonb:='[]'; basis text; begun jsonb; result jsonb;
  expense_n int:=0; income_n int:=0; expense_sum numeric:=0; income_sum numeric:=0; reversed int:=0; summary text; reason_text text;
  failed text; codes jsonb:='[]';
BEGIN
  IF p_action IS NULL OR p_action<>action OR p_phase IS NULL OR p_phase NOT IN ('preview','auto','apply') OR p_request_id IS NULL
    OR jsonb_typeof(p_params) IS DISTINCT FROM 'object' OR p_params-ARRAY['batchCode','staleReply']<>'{}'::jsonb
    OR (p_params ? 'batchCode' AND (jsonb_typeof(p_params->'batchCode') IS DISTINCT FROM 'string'
      OR upper(btrim(p_params->>'batchCode')) !~ '^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$'))
    OR (p_params ? 'staleReply' AND (jsonb_typeof(p_params->'staleReply') IS DISTINCT FROM 'boolean'
      OR (p_params->'staleReply'='true'::jsonb AND p_params ? 'batchCode')))
    OR (p_phase='apply' AND (jsonb_typeof(p_resolved) IS DISTINCT FROM 'object' OR p_resolved-ARRAY['orderId','batchCode']<>'{}'::jsonb
      OR COALESCE(p_resolved->>'orderId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      OR COALESCE(p_resolved->>'batchCode','') !~ '^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$' OR p_expected_basis IS NULL)) THEN
    RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
  IF ctx->>'action' IS DISTINCT FROM action OR actor IS NULL THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;
  org:=(ctx->>'organizationId')::uuid; conn:=(ctx->>'connectionId')::uuid;
  -- Review #612 N3: tin Trả lời một tin bot mà worker không còn mã đợt (tin kết quả quá hạn giữ mã, hay tin khác của bot) ⇒ KHÔNG tự chọn
  -- đợt nào (đợt mới nhất có thể là đợt khác); báo lại để người gửi huỷ trên web hoặc Trả lời đúng tin kết quả. Không ghi gì.
  IF p_params->'staleReply'='true'::jsonb THEN RETURN jsonb_build_object('kind','rejected','reason','statement_reply_stale'); END IF;
  PERFORM set_config('lock_timeout','3s',true);
  wanted:=upper(btrim(p_params->>'batchCode'));
  -- Chọn đợt: CHỈ đợt do chính người gọi ghi (user_id), qua đúng kết nối (cùng cuộc trò chuyện Zalo), cùng công ty. Lượt huỷ thật dùng đúng
  -- đợt của bản xem trước (resolved), không chọn lại.
  IF p_phase='apply' THEN
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders x WHERE x.order_id=(p_resolved->>'orderId')::uuid
      AND x.batch_code=p_resolved->>'batchCode' AND x.organization_id=org AND x.user_id=actor AND x.connection_id=conn FOR UPDATE;
  ELSIF wanted IS NOT NULL THEN
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders x WHERE x.batch_code=wanted
      AND x.organization_id=org AND x.user_id=actor AND x.connection_id=conn FOR UPDATE;
  ELSE
    -- Không mã (người gửi không Trả lời tin kết quả): đợt còn hiệu lực ghi trong 24 giờ; hơn một ⇒ hỏi MỘT câu (tối đa 8 đợt mới nhất).
    SELECT count(*) INTO live FROM app_private.hermes_expense_statement_orders x WHERE x.organization_id=org AND x.user_id=actor
      AND x.connection_id=conn AND x.batch_code IS NOT NULL AND x.cancelled_at IS NULL AND x.written_at>now()-interval '24 hours';
    IF live>1 THEN
      RETURN jsonb_build_object('kind','rejected','reason','statement_batch_ambiguous','facts',jsonb_build_object('batches',(
        SELECT string_agg(y.label,'; ' ORDER BY y.written_at DESC) FROM (
          SELECT x.written_at,x.batch_code||' (ghi lúc '||to_char(x.written_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI DD/MM')||', '
              ||jsonb_array_length(x.batch_vouchers)||' phiếu)' label
            FROM app_private.hermes_expense_statement_orders x WHERE x.organization_id=org AND x.user_id=actor AND x.connection_id=conn
              AND x.batch_code IS NOT NULL AND x.cancelled_at IS NULL AND x.written_at>now()-interval '24 hours'
            ORDER BY x.written_at DESC LIMIT 8) y)));
    END IF;
    -- Không còn đợt hiệu lực ⇒ đợt vừa huỷ gần nhất (gọi lặp ⇒ báo đã huỷ, không huỷ thêm).
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders x WHERE x.organization_id=org AND x.user_id=actor AND x.connection_id=conn
      AND x.batch_code IS NOT NULL AND x.written_at>now()-interval '24 hours' ORDER BY (x.cancelled_at IS NULL) DESC,x.written_at DESC LIMIT 1 FOR UPDATE;
  END IF;
  IF o.order_id IS NULL OR o.batch_code IS NULL OR jsonb_typeof(o.batch_vouchers) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('kind','rejected','reason','statement_batch_none'); END IF;
  reason_text:='Huỷ cả đợt bảng kê '||o.batch_code||' qua bot Zalo';
  BEGIN
    IF p_phase='apply' THEN
      begun:=app_private.hermes_action_receipt_begin_v1(p_binding,action,p_request_id,jsonb_build_object('params',p_params,'resolved',p_resolved));
      IF begun->>'state'='replay' THEN RETURN begun->'result'; END IF;
      IF begun->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
      IF begun->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409'; END IF;
      -- Đợt đã huỷ bởi requestId KHÁC (lượt song song / gọi lại bằng requestId mới) ⇒ biên nhận từ chối statement_cancelled, không huỷ thêm
      -- và không ghi thêm biên nhận «applied» thứ hai cho lượt không làm gì (review #612 Nit 3); cùng requestId đã phát lại ở receipt_begin.
      IF o.cancelled_at IS NOT NULL THEN RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,jsonb_build_object('kind','rejected',
        'reason','statement_cancelled','facts',jsonb_build_object('batch',o.batch_code))); END IF;
      IF o.written_at<=now()-interval '24 hours' THEN
        RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,jsonb_build_object('kind','rejected',
          'reason','statement_batch_expired','facts',jsonb_build_object('batch',o.batch_code))); END IF;
    ELSE
      IF o.cancelled_at IS NOT NULL THEN
        RETURN jsonb_build_object('kind','rejected','reason','statement_cancelled','facts',jsonb_build_object('batch',o.batch_code)); END IF;
      IF o.written_at<=now()-interval '24 hours' THEN
        RETURN jsonb_build_object('kind','rejected','reason','statement_batch_expired','facts',jsonb_build_object('batch',o.batch_code)); END IF;
    END IF;
    FOR snap IN SELECT value FROM jsonb_array_elements(o.batch_vouchers) LOOP
      v:=NULL; out:=NULL; why:=NULL;
      SELECT ie.* INTO v FROM public.income_expenses ie WHERE ie.id=(snap->>'id')::uuid AND ie.organization_id=org FOR UPDATE NOWAIT;
      IF v.id IS NULL OR v.deleted_at IS NOT NULL THEN why:='not_found';
      ELSIF v.approval_status='CANCELLED' THEN why:='cancelled';
      ELSIF v.type IS DISTINCT FROM snap->>'type' OR v.total_amount IS DISTINCT FROM (snap->>'amount')::numeric
        OR v.approval_version IS DISTINCT FROM (snap->>'approvalVersion')::bigint OR v.posting_version IS DISTINCT FROM (snap->>'postingVersion')::bigint
        THEN why:='changed';
      ELSIF NOT COALESCE((ctx->'buildingIds') ? v.building_id::text,false) THEN why:='not_allowed';
      -- Phòng thủ (review #612 Nit 6): phiếu CHI bot vừa lập luôn qua (không system_source / repeat_parent_id); giữ cho đúng đường expense.cancel.
      ELSIF v.type='EXPENSE' THEN why:=app_private.hermes_expense_manual_v1(v.id);
      END IF;
      IF why IS NULL AND p_phase<>'apply' THEN
        BEGIN
          IF v.type='INCOME' THEN out:=public.cancel_income_voucher_v1(v.id,reason_text);
          ELSE out:=public.cancel_income_expense_flex_v1(v.id,reason_text,v.approval_version,v.posting_version); END IF;
          RAISE EXCEPTION 'hermes_statement_cancel_dry_run' USING ERRCODE='HD001';
        EXCEPTION
          WHEN SQLSTATE 'HD001' THEN NULL;
          WHEN OTHERS THEN
            IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') THEN RAISE; END IF;
            GET STACKED DIAGNOSTICS con=CONSTRAINT_NAME;
            why:=app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(con,''));
        END;
        IF why IS NULL AND NOT COALESCE((out->>'changed')::boolean,false) THEN why:='cancelled'; END IF;
        IF why IS NULL AND out->>'cancellation_kind'='CANCELLED_AFTER_POSTING' THEN reversed:=reversed+1; END IF;
      END IF;
      parts:=parts||jsonb_build_array(jsonb_build_array(snap->'id',v.approval_version,v.posting_version,v.approval_status,v.posting_status));
      IF snap->>'type'='INCOME' THEN income_n:=income_n+1; income_sum:=income_sum+(snap->>'amount')::numeric;
      ELSE expense_n:=expense_n+1; expense_sum:=expense_sum+(snap->>'amount')::numeric; END IF;
      IF why IS NOT NULL THEN blocked:=blocked||(COALESCE(NULLIF(left(btrim(snap->>'code'),120),''),'(chưa có mã)')||' ('
        ||app_private.hermes_statement_cancel_why_v1(why)||')'); END IF;
    END LOOP;
    summary:=expense_n||' phiếu chi, tổng '||replace(to_char(round(expense_sum),'FM999,999,999,999,999'),',','.')||' đ'
      ||CASE WHEN income_n>0 THEN '; '||income_n||' phiếu thu, tổng '||replace(to_char(round(income_sum),'FM999,999,999,999,999'),',','.')||' đ' ELSE '' END;
    -- basis = trạng thái người gửi đã xem (mã đợt + phiên bản, trạng thái từng phiếu); lệch giữa xem trước và huỷ thật ⇒ state_changed.
    basis:=md5(jsonb_build_array(action,o.order_id,o.batch_code,parts)::text);
    IF p_phase='apply' AND p_expected_basis IS DISTINCT FROM basis THEN RAISE EXCEPTION 'hermes_statement_state_changed' USING ERRCODE='HS001'; END IF;
    IF cardinality(blocked)>0 THEN
      -- Tất cả hoặc không: một phiếu vướng ⇒ không huỷ gì; nêu từng phiếu vướng (lối ra ở câu của connector).
      result:=jsonb_build_object('kind','rejected','reason','statement_cancel_blocked','facts',jsonb_build_object('batch',o.batch_code,
        'summary',summary,'blocked',left(array_to_string(blocked,'; '),1200)));
      IF p_phase='apply' THEN RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,result); END IF;
      RETURN result;
    END IF;
    IF p_phase<>'apply' THEN
      RETURN jsonb_build_object('kind','preview','basis',basis,'resolved',jsonb_build_object('orderId',o.order_id,'batchCode',o.batch_code),
        'confirm','required','warnings',CASE WHEN reversed>0 THEN jsonb_build_array(reversed||' phiếu đã vào sổ: huỷ sẽ tạo bút toán đảo vào sổ, KHÔNG khôi phục được')
          ELSE '[]'::jsonb END,
        'preview',jsonb_build_object('summary','Huỷ cả đợt bảng kê '||o.batch_code||' (ghi lúc '
            ||to_char(o.written_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI DD/MM/YYYY')||'): '||summary
            ||'. Huỷ tất cả hoặc không huỷ phiếu nào; phiếu đã huỷ không khôi phục được.',
          'batchCode',o.batch_code,'expenseVouchers',expense_n,'expenseTotal',expense_sum,'incomeVouchers',income_n,'incomeTotal',income_sum,
          'reversed',reversed));
    END IF;
    -- Huỷ thật: MỌI phiếu trong CÙNG giao dịch, đúng hàm web với CAS phiên bản vừa khoá; lỗi ở bất kỳ phiếu nào ⇒ khối con lùi tất cả.
    FOR snap IN SELECT value FROM jsonb_array_elements(o.batch_vouchers) LOOP
      failed:=COALESCE(NULLIF(left(btrim(snap->>'code'),120),''),'(chưa có mã)');
      SELECT ie.* INTO v FROM public.income_expenses ie WHERE ie.id=(snap->>'id')::uuid AND ie.organization_id=org;
      IF v.type='INCOME' THEN out:=public.cancel_income_voucher_v1(v.id,reason_text);
      ELSE out:=public.cancel_income_expense_flex_v1(v.id,reason_text,v.approval_version,v.posting_version); END IF;
      IF NOT COALESCE((out->>'changed')::boolean,false) THEN RAISE EXCEPTION 'hermes_statement_state_changed' USING ERRCODE='HS001'; END IF;
      IF out->>'cancellation_kind'='CANCELLED_AFTER_POSTING' THEN reversed:=reversed+1; END IF;
      codes:=codes||jsonb_build_array(jsonb_build_object('code',failed,'kind',CASE WHEN snap->>'type'='INCOME' THEN 'income' ELSE 'expense' END,
        'amount',(snap->>'amount')::numeric,'reversed',out->>'cancellation_kind'='CANCELLED_AFTER_POSTING'));
    END LOOP;
    failed:=NULL;
    result:=jsonb_build_object('kind','applied','link','/income-expense','result',jsonb_build_object('batchCode',o.batch_code,
      'expenseVouchers',expense_n,'expenseTotal',expense_sum,'incomeVouchers',income_n,'incomeTotal',income_sum,'reversed',reversed,'vouchers',codes));
    -- Đợt đã huỷ: lệnh gốc không ghi lại được (hàm gắn / bước ghi), dấu vân tay ảnh được giải phóng ⇒ gửi lại cùng ảnh là đợt mới.
    UPDATE app_private.hermes_expense_statement_orders SET cancelled_at=clock_timestamp(),cancel_request_id=p_request_id,cancel_result=result,
      evidence_key='cancelled:'||o.order_id::text WHERE order_id=o.order_id;
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,result);
  EXCEPTION
    WHEN SQLSTATE 'HS001' THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed');
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') OR p_phase<>'apply' THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS err_state=RETURNED_SQLSTATE,err_msg=MESSAGE_TEXT,con=CONSTRAINT_NAME;
      why:=app_private.hermes_expense_reason_v1(err_state,err_msg,NULLIF(con,''));
      IF why='state_changed' THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;
      -- Tất cả hoặc không: khối con đã lùi mọi phiếu vừa huỷ và biên nhận; chốt biên nhận từ chối kèm đúng phiếu vướng + SQLSTATE.
      begun:=app_private.hermes_action_receipt_begin_v1(p_binding,action,p_request_id,jsonb_build_object('params',p_params,'resolved',p_resolved));
      IF begun->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409'; END IF;
      RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,jsonb_build_object('kind','rejected',
        'reason','statement_cancel_blocked','facts',jsonb_build_object('batch',o.batch_code,'summary',COALESCE(summary,'?'),
          'blocked',COALESCE(failed,'?')||' ('||app_private.hermes_statement_cancel_why_v1(why)||')')),err_state,err_msg);
  END;
END $fn$;

-- 7. Vỏ INVOKER SQL-standard (chữ ký chung của khung, như public.hermes_expense_write_v1): phạm vi khoá → bước huỷ đợt. Gắn OID lúc tạo.
CREATE OR REPLACE FUNCTION public.hermes_expense_statement_cancel_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH g AS MATERIALIZED (SELECT app_private.hermes_expense_scope_v1(p_binding,p_action) AS ctx)
  SELECT app_private.hermes_statement_cancel_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis,g.ctx) FROM g;
END;

ALTER FUNCTION app_private.hermes_statement_photos_ok_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_plan_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_store_bind_expense_statement_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_cancel_why_v1(text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_expense_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_photos_ok_v1(jsonb),app_private.hermes_statement_plan_v1(jsonb),
  app_private.hermes_store_bind_expense_statement_v1(jsonb),app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb),
  app_private.hermes_statement_cancel_why_v1(text),app_private.hermes_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb),
  public.hermes_expense_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text)
  FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_store_bind_expense_statement_v1(jsonb) TO hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb),
  app_private.hermes_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb),
  public.hermes_expense_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text) TO authenticated;

DO $check$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['app_private.hermes_statement_photos_ok_v1(jsonb)','5fbe44f2d1bf317126cc25e8dda990fe','i','f',''],
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','0d6b5fe92971ab67624889fcf79f66fd','i','f',''],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','77190efea4a42d392956077f32191150','v','t','authenticated'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','59ecea12073218587b3c2999c8601184','v','t','hermes_store_executor'],
  ARRAY['app_private.hermes_statement_cancel_why_v1(text)','c6601e87ae1f7747be44936c78faab1f','i','f',''],
  ARRAY['app_private.hermes_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)','d819330663a019742a41402079580f71','v','t','authenticated']];
  roles constant text[]:=ARRAY['anon','authenticated','service_role','hermes_store_executor'];
  v_fn pg_catalog.pg_proc; i int; r text; wrapper text;
BEGIN
  FOR i IN 1..array_length(pins,1) LOOP
    SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid=pins[i][1]::regprocedure;
    IF md5(replace(v_fn.prosrc,chr(13),''))<>pins[i][2] OR v_fn.provolatile<>pins[i][3] OR v_fn.prosecdef<>(pins[i][4]='t')
      OR replace(COALESCE(array_to_string(v_fn.proconfig,','),''),'"','')<>'search_path=pg_catalog' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres' THEN
      RAISE EXCEPTION 'hermes_statement_batch_cancel_catalog_invalid'; END IF;
    FOREACH r IN ARRAY roles LOOP
      IF has_function_privilege(r,pins[i][1],'EXECUTE')<>(r=pins[i][5]) THEN RAISE EXCEPTION 'hermes_statement_batch_cancel_acl_invalid'; END IF;
    END LOOP;
  END LOOP;
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='public.hermes_expense_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text)'::regprocedure;
  wrapper:=pg_get_functiondef(v_fn.oid);
  IF v_fn.prosqlbody IS NULL OR v_fn.prosecdef OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
    OR position('hermes_expense_scope_v1' IN wrapper)=0 OR position('hermes_statement_cancel_v1' IN wrapper)=0
    OR NOT EXISTS(SELECT 1 FROM pg_depend WHERE classid='pg_proc'::regclass AND objid=v_fn.oid
      AND refobjid='app_private.hermes_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)'::regprocedure)
    OR NOT EXISTS(SELECT 1 FROM pg_depend WHERE classid='pg_proc'::regclass AND objid=v_fn.oid
      AND refobjid='app_private.hermes_expense_scope_v1(jsonb,text)'::regprocedure) THEN
    RAISE EXCEPTION 'hermes_statement_batch_cancel_catalog_invalid'; END IF;
  FOREACH r IN ARRAY roles LOOP
    IF has_function_privilege(r,'public.hermes_expense_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text)','EXECUTE')<>(r='authenticated')
      OR has_table_privilege(r,'app_private.hermes_expense_statement_orders','SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'hermes_statement_batch_cancel_acl_invalid'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM app_private.hermes_action_policies WHERE (action,capability,crm_permission,action_class,confirm,private_only)=
      ('expense.statement_cancel','income_expenses.cancel','income_expenses.create','irreversible','always',true))<>1
    OR (SELECT count(*) FROM pg_attribute WHERE attrelid='app_private.hermes_expense_statement_orders'::regclass AND NOT attisdropped
      AND attname IN ('batch_code','batch_vouchers','written_at','cancelled_at','cancel_request_id','cancel_result'))<>6
    OR to_regclass('app_private.hermes_statement_orders_batch_code_key') IS NULL
    OR has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'hermes_statement_batch_cancel_catalog_invalid'; END IF;
END $check$;
COMMIT;
NOTIFY pgrst,'reload schema';
