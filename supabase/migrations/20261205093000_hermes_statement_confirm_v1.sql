-- Bảng kê phiếu chi Zalo, Đợt 3 (05/12/2026): "đường lỏng" có bản xem trước và lời xác nhận «ok» do WORKER ghi nhận.
--   1. Lệnh CHỜ XÁC NHẬN: public.hermes_zalo_expense_statement_draft_v1 (chỉ service_role = worker). Worker gửi khi người gửi đã ghép nhắn
--      riêng một album đúng hai ảnh kèm chữ có ý lập phiếu chi theo bảng kê nhưng không khớp ngữ pháp đóng (chữ gõ trước album, chú thích,
--      hoặc chữ gõ ngay sau). Cùng các kiểm của lệnh đúng mẫu (lease sống, người gửi đã ghép, chính sách hiệu lực, ba quyền, khung thời gian,
--      cặp ảnh); thêm cờ confirm_required và id các tin chữ làm nên lệnh. Chữ của lệnh vào sổ sự kiện như lệnh đúng mẫu (kiểm ngày lập / kỳ).
--   2. Bước ghi (hermes_statement_write_v1): lệnh chờ xác nhận, hoặc lô có dòng NGHI TRÙNG, không ghi mà trả {kind:'preview'} (số phiếu,
--      tổng, ngày lập, toà / phòng / số tiền / nội dung / hạng mục / sổ từng dòng, dòng nghi trùng kèm mã phiếu cũ + ngày lập) và lưu đúng kế
--      hoạch + tập nghi trùng đã xem. Chỉ ghi khi đã có lời xác nhận của CHÍNH bản xem trước đó (cùng kế hoạch, cùng tập nghi trùng, trong 15
--      phút). Kế hoạch hay tập nghi trùng đổi ⇒ bản xem trước mới, lời xác nhận cũ bị xoá. Lô đúng mẫu không nghi trùng vẫn ghi thẳng.
--   3. Lời xác nhận: public.hermes_zalo_expense_statement_consent_v1 (chỉ service_role). Tập đóng ok / oke / okay / đồng ý / xác nhận / ghi đi
--      / lập đi (có / không dấu, hoa / thường, dấu chấm / chấm than cuối), đúng người gửi đã ghép của đúng tài khoản, sau bản xem trước và trong
--      15 phút; là tin kế tiếp của người gửi sau tin bot (không tin nào khác của người gửi kể từ bản xem trước) hoặc tin Trả lời vào tin bot gửi
--      sau bản xem trước. Khoá theo id tin thật (một tin chỉ xác nhận một lần); bản xem trước chỉ giữ lời xác nhận đầu. Không có tham số hay
--      đường nào khác đổi trạng thái xác nhận: model (vai authenticated / hermes_store_executor) không gọi được hai hàm worker, kế hoạch không
--      nhận khoá lạ (hermes_statement_plan_v1).
--   4. Bind: lệnh chờ xác nhận chưa có biên nhận được gắn kế hoạch khác (grant mới, kiểm ngày lập / kỳ lại) thay vì request_conflict.
--   5. Nghi trùng (cửa 60 ngày theo created_at): xét phiếu của MỌI người lập trong công ty ở đúng toà của dòng (toà thuộc buildingIds của
--      người gửi), cùng phòng, sổ, số tiền, nội dung, hạng mục, bỏ phiếu huỷ / xoá. Chỉ nêu mã phiếu và ngày lập.
--   6. hermes_statement_date_said_v1: phủ định ngay trước cụm ("không lập ngày 3/12", "đừng ghi ngày 3/12", "chưa tính vào tháng 11") không
--      tính; "ký" (ký tên) không phải "kỳ"; không ghi năm ⇒ năm gần nhất không ở tương lai, ngày không có trong năm đó (29/02 năm thường) ⇒
--      không tính; ngày / kỳ lùi quá 12 tháng (giờ Việt Nam) ⇒ không tính, bind báo why='too_old'.
--   7. hermes_expense_lock_facts_v1: today='locked' khi lập với ngày hôm nay dính BẤT KỲ khoá nào của bất kỳ dòng nào (khoá lợi nhuận tháng
--      hiện tại của toà, sổ đã chốt tới hôm nay) ⇒ bot không đưa lối ra "lập lại với ngày hôm nay".
-- Ghim md5 thân đang chạy sau 20261204065232 / 20261204065229 hoặc thân của chính file ⇒ áp lại được (idempotent). THỨ TỰ ÁP: sau
-- 20261204065232_hermes_statement_today_policy_v1. Không ghi dữ liệu nghiệp vụ.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','2f3d93445c93ab0ce1e65b639aefaa07','2f3d93445c93ab0ce1e65b639aefaa07'],
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','d423bc15d029ae8d23f75893c2d2ed25','d423bc15d029ae8d23f75893c2d2ed25'],
  ARRAY['app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','9a672199347a3affc1b7c9b80a54301a','9a672199347a3affc1b7c9b80a54301a'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','cae29d321bf5de4199ef07cf48c250fb','ce26da03382daa5d3b95d87400ba9d1d'],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','922a38d5f82dc7e778f1008905c57794','bb842d6890a7c9038020b6cae9580ff4'],
  ARRAY['app_private.hermes_statement_date_said_v1(text,date,text)','2b548dec8e8c738bfa412970be9867d4','05784ff69099ad67829440a2eb347a8e'],
  ARRAY['app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','93734a77511f5796755690ddc8e39f53','9890c2eb5e36507484a79e466e2b4a0b']];
  i int;
BEGIN
  IF to_regclass('app_private.hermes_expense_statement_orders') IS NULL OR to_regclass('app_private.hermes_expense_statement_events') IS NULL
    OR to_regprocedure('app_private.hermes_effective_org_policy_v1(uuid,text[],text[],uuid[])') IS NULL
    OR to_regprocedure('app_private.hermes_statement_photos_ok_v1(jsonb)') IS NULL OR to_regprocedure('public.hermes_name_fold_v1(text)') IS NULL
    OR to_regprocedure('app_private.profit_month_locked_v1(uuid,date)') IS NULL OR to_regprocedure('app_private.cashbook_closed_through_v1(uuid)') IS NULL THEN
    RAISE EXCEPTION 'hermes_statement_confirm_dependency_invalid'; END IF;
  FOR i IN 1..array_length(pins,1) LOOP
    IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid=to_regprocedure(pins[i][1])),'') NOT IN (pins[i][2],pins[i][3])
      THEN RAISE EXCEPTION 'hermes_statement_confirm_body_drift'; END IF;
  END LOOP;
END $requires$;

-- Trạng thái xác nhận của lệnh. Chỉ hai hàm của worker (lệnh chờ xác nhận, lời xác nhận) và bước ghi (bản xem trước) đổi các cột này.
ALTER TABLE app_private.hermes_expense_statement_orders
  ADD COLUMN IF NOT EXISTS confirm_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS command_messages jsonb,
  ADD COLUMN IF NOT EXISTS preview_plan jsonb,
  ADD COLUMN IF NOT EXISTS preview_duplicates jsonb,
  ADD COLUMN IF NOT EXISTS previewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS consent_message text,
  ADD COLUMN IF NOT EXISTS consent_sent_ms bigint,
  ADD COLUMN IF NOT EXISTS consented_at timestamptz,
  ADD COLUMN IF NOT EXISTS consent_plan jsonb,
  ADD COLUMN IF NOT EXISTS consent_duplicates jsonb;

-- Sổ lời xác nhận: một dòng cho mỗi tin «ok» được nhận (khoá theo id tin của nhà cung cấp), giữ đúng bản xem trước lúc đó.
CREATE TABLE IF NOT EXISTS app_private.hermes_expense_statement_consents (
  account_id uuid NOT NULL, message_id text NOT NULL,
  order_id uuid NOT NULL REFERENCES app_private.hermes_expense_statement_orders(order_id),
  sent_ms bigint NOT NULL, reply_text text NOT NULL, reply_ms bigint, previewed_at timestamptz NOT NULL,
  plan jsonb NOT NULL, duplicates jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(account_id,message_id)
);
ALTER TABLE app_private.hermes_expense_statement_consents OWNER TO postgres;
ALTER TABLE app_private.hermes_expense_statement_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.hermes_expense_statement_consents FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

-- Tin lệnh người dùng có nói rõ ngày lập / kỳ này không — BẢO THỦ: chỉ tính ngày / kỳ đứng NGAY SAU một cụm chỉ ý lập / ghi sổ (danh sách cụm
-- như 20261204065232). 05/12/2026: cụm đứng ngay sau phủ định / hoãn ("không", "ko", "k", "chưa", "đừng", kèm "phải / cần / được / có /
-- muốn") không tính; "ký" (ký tên, dấu sắc) không phải "kỳ"; không ghi năm ⇒ năm gần nhất không ở tương lai (giờ Việt Nam), ngày không có
-- trong năm đó ⇒ không tính (không lùi về năm nhuận); năm ngoài 2000–2099 không tính; ngày / kỳ lùi quá 12 tháng ⇒ false.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_date_said_v1(p_text text,p_date date,p_period text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE today constant date:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date; s text; m text[]; dd int; mm int; yy int; y int;
  said date; said_month text; hit boolean:=false;
  oldest constant date:=((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date-interval '12 months')::date;
  date_re constant text:='\m(?:ngay (?:lap(?: phieu)?|phieu|chi|hach toan|ghi so)|(?:lap(?: phieu)?|ghi(?: so)?|lay) ngay)(?: ?:| la)? (?:ngay )?'
    ||'(?:(?:mung|mong) )?(?:([0-9]{1,2}) ?[/.-] ?([0-9]{1,2})(?: ?[/.-] ?([0-9]{4}|[0-9]{2}))?|([0-9]{1,2}) thang ([0-9]{1,2})(?: nam ([0-9]{4}))?'
    ||'|hom (nay|qua|kia))(?![a-z0-9]|[/.-][0-9])';
  period_re constant text:='\m(?:(?:ky|tinh vao|ghi vao|thuoc) thang(?: ?:| la)? (?:([0-9]{1,2})(?: ?[/.-] ?([0-9]{4}|[0-9]{2})| nam ([0-9]{4}))?'
    ||'|(nay|truoc))|ky ([0-9]{1,2}) ?[/.-] ?([0-9]{4}))(?![a-z0-9]|[/.-][0-9])';
BEGIN
  IF p_text IS NULL OR (p_date IS NULL AND p_period IS NULL) OR p_period !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' THEN RETURN false; END IF;
  IF p_date<oldest OR p_period<to_char(oldest,'YYYY-MM') THEN RETURN false; END IF;
  -- Dạng dựng sẵn, chữ thường (chữ hoa tiếng Việt hạ tại đây, không phụ thuộc locale) TRƯỚC khi bỏ dấu: "ký" và "kỳ", "đừng" và "đúng" chỉ khác dấu.
  s:=lower(translate(normalize(p_text,NFC),'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
    'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'));
  s:=public.hermes_name_fold_v1(replace(replace(s,'ký','ki'),'đừng','khong'));
  s:=regexp_replace(s,'\m(khong|ko|k|chua)((?: (?:phai|can|duoc|co|muon))?) (lap|ghi|lay|ngay|ky|tinh|thuoc)\M','\1\2 x\3','g');
  IF p_date IS NOT NULL THEN
    FOR m IN SELECT x FROM regexp_matches(s,date_re,'g') x LOOP
      said:=NULL;
      IF m[7] IS NOT NULL THEN said:=today-CASE m[7] WHEN 'nay' THEN 0 WHEN 'qua' THEN 1 ELSE 2 END;
      ELSE
        dd:=COALESCE(m[1],m[4])::int; mm:=COALESCE(m[2],m[5])::int; yy:=COALESCE(m[3],m[6])::int;
        IF yy<100 THEN yy:=yy+2000; END IF;
        IF mm BETWEEN 1 AND 12 AND dd BETWEEN 1 AND 31 THEN
          y:=COALESCE(yy,extract(year FROM today)::int-CASE WHEN (mm,dd)>(extract(month FROM today)::int,extract(day FROM today)::int) THEN 1 ELSE 0 END);
          IF y BETWEEN 2000 AND 2099 AND dd<=extract(day FROM make_date(y,mm,1)+interval '1 month'-interval '1 day') THEN said:=make_date(y,mm,dd); END IF;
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
        y:=COALESCE(yy,extract(year FROM today)::int-CASE WHEN mm>extract(month FROM today) THEN 1 ELSE 0 END);
        IF mm BETWEEN 1 AND 12 AND y BETWEEN 2000 AND 2099 THEN said_month:=to_char(make_date(y,mm,1),'YYYY-MM'); END IF;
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

-- Dữ kiện khoá kỳ (20261204065229). 05/12/2026: today='locked' khi lập với ngày hôm nay dính BẤT KỲ khoá nào của bất kỳ khoản / dòng nào
-- trong lô (khoá lợi nhuận tháng hiện tại của toà, sổ quỹ đã chốt tới hôm nay), không chỉ đúng loại khoá của nhóm đầu.
CREATE OR REPLACE FUNCTION app_private.hermes_expense_lock_facts_v1(p_items jsonb,p_numbers jsonb,p_unit text,p_period boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE r jsonb; k int; num int; d date; b uuid; cb uuid; closed date; kind text; month date; key text; first_key text; first jsonb;
  hit int[]:='{}'; other int[]:='{}'; hit_text text; other_text text; label text; name_key text; today_locked boolean:=false;
  today constant date:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 OR p_unit IS NULL OR p_unit NOT IN ('item','row')
    OR (p_numbers IS NOT NULL AND (jsonb_typeof(p_numbers) IS DISTINCT FROM 'array' OR jsonb_array_length(p_numbers)<>jsonb_array_length(p_items)))
    THEN RETURN NULL; END IF;
  FOR k IN 0..jsonb_array_length(p_items)-1 LOOP
    r:=p_items->k; kind:=NULL; closed:=NULL;
    num:=CASE WHEN p_numbers IS NULL THEN k+1 WHEN COALESCE(p_numbers->>k,'') ~ '^[1-9][0-9]{0,5}$' THEN (p_numbers->>k)::int END;
    d:=(r->>'voucherDate')::date; b:=(r->>'buildingId')::uuid; cb:=(r->>'cashbookId')::uuid;
    CONTINUE WHEN num IS NULL OR d IS NULL OR b IS NULL;
    -- Lập với ngày hôm nay có dính khoá nào không (toà / sổ của mọi dòng), để không đưa lối ra "lập lại với ngày hôm nay".
    IF NOT today_locked THEN
      today_locked:=COALESCE(app_private.profit_month_locked_v1(b,today),false)
        OR (cb IS NOT NULL AND COALESCE(app_private.cashbook_closed_through_v1(cb)>=today,false));
    END IF;
    -- Cùng thứ tự với trigger INSERT của phiếu: khoá lợi nhuận theo ngày phiếu báo trước, rồi sổ quỹ.
    IF app_private.profit_month_locked_v1(b,d) THEN kind:='profit'; month:=date_trunc('month',d)::date;
    ELSE
      IF cb IS NOT NULL THEN closed:=app_private.cashbook_closed_through_v1(cb); END IF;
      IF closed IS NOT NULL AND closed>=d THEN kind:='cashbook'; month:=date_trunc('month',d)::date;
      -- Kỳ: đúng phạm vi trigger dòng app_private.guard_ie_item_profit_period_v1 — chỉ dòng nhãn PNL.
      ELSIF p_period AND EXISTS(SELECT 1 FROM public.income_expense_types t WHERE t.id=(r->>'typeId')::uuid
          AND NOT COALESCE(t.internal_transfer,false) AND NOT COALESCE(t.is_deposit,false)) THEN
        month:=app_private.profit_line_locked_month_v1(b,d,(r->>'periodStart')::date,(r->>'periodEnd')::date);
        IF month IS NOT NULL THEN kind:='profit_period'; END IF;
      END IF;
    END IF;
    CONTINUE WHEN kind IS NULL;
    key:=concat_ws('|',kind,month::text,b::text,CASE WHEN kind='cashbook' THEN cb::text END);
    IF first IS NULL THEN
      first_key:=key;
      -- Tên cắt theo ký tự tới ≤ 100 đơn vị UTF-16 (ký tự ngoài BMP như emoji tính 2) ⇒ luôn hợp khuôn FACT_ROOM (1–120 đơn vị) của broker.
      FOREACH name_key IN ARRAY ARRAY['buildingName','cashbookName'] LOOP
        CONTINUE WHEN name_key='cashbookName' AND kind<>'cashbook';
        SELECT btrim(string_agg(x.c,'' ORDER BY x.i)) INTO label FROM (SELECT s.c,s.i,sum(CASE WHEN ascii(s.c)>65535 THEN 2 ELSE 1 END) OVER (ORDER BY s.i) w
          FROM string_to_table(regexp_replace(COALESCE(r->>name_key,''),'[[:cntrl:]]+',' ','g'),NULL) WITH ORDINALITY s(c,i)) x WHERE x.w<=100;
        first:=COALESCE(first,jsonb_build_object('lock',kind,'unit',p_unit,'month',to_char(month,'YYYY-MM')))
          ||jsonb_build_object(CASE name_key WHEN 'buildingName' THEN 'building' ELSE 'cashbook' END,COALESCE(NULLIF(label,''),'(chưa đặt tên)'));
      END LOOP;
      IF kind='cashbook' THEN first:=first||jsonb_build_object('through',to_char(closed,'YYYY-MM-DD')); END IF;
    END IF;
    IF key=first_key THEN hit:=hit||num; ELSE other:=other||num; END IF;
  END LOOP;
  IF first IS NULL THEN RETURN NULL; END IF;
  IF today_locked THEN first:=first||jsonb_build_object('today','locked'); END IF;
  -- Số liền nhau gom thành dải "a-b".
  SELECT string_agg(CASE WHEN lo=hi THEN lo::text ELSE lo::text||'-'||hi::text END,', ' ORDER BY lo) INTO hit_text
    FROM (SELECT min(n) lo,max(n) hi FROM (SELECT n,n-row_number() OVER (ORDER BY n) g FROM unnest(hit) n) s GROUP BY g) t;
  SELECT string_agg(CASE WHEN lo=hi THEN lo::text ELSE lo::text||'-'||hi::text END,', ' ORDER BY lo) INTO other_text
    FROM (SELECT min(n) lo,max(n) hi FROM (SELECT n,n-row_number() OVER (ORDER BY n) g FROM unnest(other) n) s GROUP BY g) t;
  RETURN first||jsonb_build_object('rows',hit_text)||CASE WHEN other_text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('otherRows',other_text) END;
END $fn$;
ALTER FUNCTION app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

-- Lệnh chờ xác nhận do worker cấp. p_message / p_sent_ms: ảnh mới nhất của album (neo của lệnh); p_text: chữ làm nên lệnh (gõ trước, chú
-- thích, gõ sau); p_messages: id + thời điểm các tin chữ đó (1–10, trong khoảng 6 phút trước / 2 phút sau neo). Cặp ảnh đã có lệnh chưa ghi
-- ⇒ làm mới lệnh đó thành lệnh chờ xác nhận (xoá kế hoạch, grant, bản xem trước, lời xác nhận); lệnh đã có biên nhận không bao giờ được làm mới.
CREATE OR REPLACE FUNCTION public.hermes_zalo_expense_statement_draft_v1(
  p_account uuid,p_instance uuid,p_generation uuid,p_sender text,p_message text,p_sent_ms bigint,p_text text,p_photos jsonb,p_messages jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE x app_private.hermes_zalo_bindings; o app_private.hermes_expense_statement_orders; e app_private.hermes_expense_statement_events;
  now_at timestamptz:=clock_timestamp(); evidence text; canonical_photos jsonb; policy app_private.hermes_org_policies; piece jsonb;
  needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'hermes_zalo_denied' USING ERRCODE='42501'; END IF;
  IF COALESCE(p_sender,'') !~ '^[1-9][0-9]{0,39}$' OR COALESCE(p_message,'') !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(btrim(COALESCE(p_text,''))) NOT BETWEEN 1 AND 2000 OR p_sent_ms IS NULL
     OR p_sent_ms NOT BETWEEN floor(extract(epoch FROM now_at-interval '5 minutes')*1000) AND floor(extract(epoch FROM now_at+interval '30 seconds')*1000)
     OR NOT app_private.hermes_statement_photos_ok_v1(p_photos)
     OR jsonb_typeof(p_messages) IS DISTINCT FROM 'array' OR jsonb_array_length(p_messages) NOT BETWEEN 1 AND 10 THEN RETURN NULL; END IF;
  FOR piece IN SELECT value FROM jsonb_array_elements(p_messages) LOOP
    IF jsonb_typeof(piece) IS DISTINCT FROM 'object' OR piece-ARRAY['messageId','sentAt']<>'{}'::jsonb
      OR COALESCE(piece->>'messageId','') !~ '^[A-Za-z0-9_-]{1,128}$' OR piece->>'messageId'=p_message
      OR jsonb_typeof(piece->'sentAt') IS DISTINCT FROM 'number' OR COALESCE(piece->>'sentAt','') !~ '^[1-9][0-9]{0,15}$'
      OR (piece->>'sentAt')::bigint NOT BETWEEN p_sent_ms-360000 AND p_sent_ms+120000 THEN RETURN NULL; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT value->>'messageId') FROM jsonb_array_elements(p_messages))<>jsonb_array_length(p_messages) THEN RETURN NULL; END IF;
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
  PERFORM 1 FROM app_private.hermes_org_policies po WHERE po.organization_id=x.organization_id FOR SHARE;
  policy:=app_private.hermes_effective_org_policy_v1(x.organization_id,'{}'::text[],needed,NULL);
  IF NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_account::text||':'||p_message,0));
  SELECT * INTO e FROM app_private.hermes_expense_statement_events WHERE account_id=p_account AND message_id=p_message;
  IF FOUND THEN
    -- Worker gửi lại đúng lệnh cũ ⇒ cùng lệnh; neo đã dùng cho chữ / ảnh khác ⇒ không cấp gì.
    IF e.sent_ms IS DISTINCT FROM p_sent_ms OR e.command_text IS DISTINCT FROM p_text OR e.photos IS DISTINCT FROM p_photos THEN RETURN NULL; END IF;
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=e.order_id AND organization_id=x.organization_id
      AND user_id=x.user_id AND connection_id=x.connection_id AND connection_epoch=x.connection_epoch AND binding_id=x.id AND binding_epoch=x.epoch;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('orderId',o.order_id);
  END IF;
  SELECT string_agg(p->>'sha256', ':' ORDER BY p->>'sha256'), jsonb_agg(p ORDER BY p->>'sha256')
    INTO evidence, canonical_photos FROM jsonb_array_elements(p_photos) p;
  INSERT INTO app_private.hermes_expense_statement_orders(organization_id,user_id,connection_id,connection_epoch,binding_id,binding_epoch,
    account_id,message_id,sent_ms,command_text,photos,evidence_key,confirm_required,command_messages)
    VALUES (x.organization_id,x.user_id,x.connection_id,x.connection_epoch,x.id,x.epoch,p_account,p_message,p_sent_ms,p_text,canonical_photos,evidence,
      true,p_messages)
    ON CONFLICT DO NOTHING RETURNING * INTO o;
  IF NOT FOUND THEN
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders
      WHERE organization_id=x.organization_id AND user_id=x.user_id AND evidence_key=evidence FOR UPDATE;
    IF NOT FOUND OR o.connection_id<>x.connection_id OR o.connection_epoch<>x.connection_epoch OR o.binding_id<>x.id OR o.binding_epoch<>x.epoch
      OR o.account_id<>p_account OR o.photos IS DISTINCT FROM canonical_photos OR o.message_id=p_message
      OR EXISTS (SELECT 1 FROM app_private.hermes_expense_statement_orders old WHERE old.account_id=p_account AND old.message_id=p_message AND old.order_id<>o.order_id)
      THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO app_private.hermes_expense_statement_events(account_id,message_id,order_id,sent_ms,command_text,photos)
    VALUES(p_account,p_message,o.order_id,p_sent_ms,p_text,p_photos);
  IF o.message_id<>p_message AND NOT EXISTS(
    SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id) THEN
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=NULL,grant_key=NULL,needs_resolution=false,expires_at=now_at+interval '24 hours',
      confirm_required=true,command_messages=p_messages,preview_plan=NULL,preview_duplicates=NULL,previewed_at=NULL,consent_message=NULL,
      consent_sent_ms=NULL,consented_at=NULL,consent_plan=NULL,consent_duplicates=NULL
      WHERE order_id=o.order_id;
  END IF;
  RETURN jsonb_build_object('orderId',o.order_id);
END $fn$;
ALTER FUNCTION public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb) TO service_role;

-- Lời xác nhận «ok» do worker ghi nhận. p_reply_ms: lúc bot bắt đầu gửi tin được Trả lời (NULL nếu không phải tin Trả lời); p_previous_ms: tin
-- gần nhất khác của người gửi (NULL nếu không có); p_outbound_ms: tin bot gửi gần nhất. Chọn lệnh chờ xác nhận có bản xem trước MỚI NHẤT của
-- đúng ràng buộc, chưa có biên nhận, không đang cần làm rõ, kế hoạch đang gắn đúng là kế hoạch đã xem. Trả {orderId} hoặc NULL.
CREATE OR REPLACE FUNCTION public.hermes_zalo_expense_statement_consent_v1(
  p_account uuid,p_instance uuid,p_generation uuid,p_sender text,p_message text,p_sent_ms bigint,p_text text,p_reply_ms bigint,p_previous_ms bigint,p_outbound_ms bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE x app_private.hermes_zalo_bindings; o app_private.hermes_expense_statement_orders; k app_private.hermes_expense_statement_consents;
  now_at timestamptz:=clock_timestamp(); word text; preview_ms bigint; policy app_private.hermes_org_policies;
  needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'hermes_zalo_denied' USING ERRCODE='42501'; END IF;
  IF COALESCE(p_sender,'') !~ '^[1-9][0-9]{0,39}$' OR COALESCE(p_message,'') !~ '^[A-Za-z0-9_-]{1,128}$' OR p_sent_ms IS NULL
     OR p_sent_ms NOT BETWEEN floor(extract(epoch FROM now_at-interval '5 minutes')*1000) AND floor(extract(epoch FROM now_at+interval '30 seconds')*1000)
     OR p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND 40 OR p_text ~ '[[:cntrl:]]'
     OR (p_reply_ms IS NULL AND p_outbound_ms IS NULL) THEN RETURN NULL; END IF;
  -- Tập ĐÓNG, cùng tập với worker (STATEMENT_CONFIRM_WORDS): có / không dấu, hoa / thường, dấu chấm / chấm than ở cuối; thêm chữ khác ⇒ không phải.
  word:=public.hermes_name_fold_v1(lower(translate(normalize(p_text,NFC),'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
    'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ')));
  word:=btrim(regexp_replace(word,'[.!]+$',''));
  IF word IS NULL OR word NOT IN ('ok','oke','okay','dong y','xac nhan','ghi di','lap di') THEN RETURN NULL; END IF;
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
  PERFORM 1 FROM app_private.hermes_org_policies po WHERE po.organization_id=x.organization_id FOR SHARE;
  policy:=app_private.hermes_effective_org_policy_v1(x.organization_id,'{}'::text[],needed,NULL);
  IF NOT COALESCE(policy.enabled AND needed<@policy.action_capabilities,false) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_account::text||':'||p_message,0));
  -- Một tin chỉ xác nhận một lần: gửi lại đúng tin cũ trả lại đúng kết quả cũ.
  SELECT * INTO k FROM app_private.hermes_expense_statement_consents WHERE account_id=p_account AND message_id=p_message;
  IF FOUND THEN
    IF k.sent_ms IS DISTINCT FROM p_sent_ms OR k.reply_text IS DISTINCT FROM p_text THEN RETURN NULL; END IF;
    PERFORM 1 FROM app_private.hermes_action_receipts r JOIN app_private.hermes_expense_statement_orders q ON q.order_id=k.order_id
      WHERE r.organization_id=q.organization_id AND r.user_id=q.user_id AND r.request_id=q.order_id;
    IF FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('orderId',k.order_id);
  END IF;
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders q
    WHERE q.organization_id=x.organization_id AND q.user_id=x.user_id AND q.account_id=p_account AND q.binding_id=x.id AND q.binding_epoch=x.epoch
      AND q.connection_id=x.connection_id AND q.connection_epoch=x.connection_epoch AND q.confirm_required AND q.previewed_at IS NOT NULL
    ORDER BY q.previewed_at DESC,q.order_id LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR o.needs_resolution OR o.expires_at<=now_at OR o.preview_plan IS NULL OR o.preview_duplicates IS NULL
    OR o.bound_params IS DISTINCT FROM o.preview_plan OR EXISTS(SELECT 1 FROM app_private.hermes_action_receipts r
      WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id) THEN RETURN NULL; END IF;
  preview_ms:=floor(extract(epoch FROM o.previewed_at)*1000);
  -- Sau bản xem trước, trong 15 phút; tin Trả lời vào tin bot gửi sau bản xem trước, hoặc tin kế tiếp của người gửi sau tin bot.
  IF p_sent_ms<=preview_ms OR p_sent_ms>preview_ms+900000 THEN RETURN NULL; END IF;
  IF p_reply_ms IS NOT NULL THEN
    IF p_reply_ms<preview_ms-5000 OR p_reply_ms>p_sent_ms THEN RETURN NULL; END IF;
  ELSIF p_outbound_ms<preview_ms-5000 OR p_outbound_ms>p_sent_ms OR COALESCE(p_previous_ms,-1)>=preview_ms THEN RETURN NULL;
  END IF;
  INSERT INTO app_private.hermes_expense_statement_consents(account_id,message_id,order_id,sent_ms,reply_text,reply_ms,previewed_at,plan,duplicates)
    VALUES(p_account,p_message,o.order_id,p_sent_ms,p_text,p_reply_ms,o.previewed_at,o.preview_plan,o.preview_duplicates);
  -- Bản xem trước chỉ giữ lời xác nhận đầu; «ok» lặp lại không đổi gì (bước ghi chỉ ghi một lần nhờ biên nhận).
  IF o.consent_message IS NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET consent_message=p_message,consent_sent_ms=p_sent_ms,consented_at=now_at,
      consent_plan=o.preview_plan,consent_duplicates=o.preview_duplicates WHERE order_id=o.order_id;
  END IF;
  RETURN jsonb_build_object('orderId',o.order_id);
END $fn$;
ALTER FUNCTION public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,bigint,bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,bigint,bigint) TO service_role;

CREATE OR REPLACE FUNCTION app_private.hermes_store_bind_expense_statement_v1(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE b jsonb:=payload->'binding'; plan jsonb:=app_private.hermes_statement_plan_v1(payload->'params');
  o app_private.hermes_expense_statement_orders; c app_private.hermes_connections; applied boolean; needed text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
  policy app_private.hermes_org_policies; said text; today date; field text; why text; rebind boolean:=false;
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
    -- 05/12/2026: lệnh chờ xác nhận chưa ghi (không biên nhận) nhận kế hoạch khác: grant mới, kiểm ngày lập / kỳ lại; bước ghi dựng bản xem
    -- trước mới (lời xác nhận gắn với kế hoạch đã xem nên không ghi được kế hoạch khác).
    IF o.confirm_required AND NOT EXISTS(
      SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id) THEN
      rebind:=true;
    ELSE
      -- Lô chưa ghi (không có biên nhận) ⇒ cần làm rõ: lệnh mới kèm cùng hai ảnh làm mới được lệnh. Lô đã có biên nhận không bao giờ được gắn
      -- kế hoạch mới (hàm nhận lệnh không làm mới lệnh đã có biên nhận dù cờ đang bật).
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=o.order_id AND NOT EXISTS(
        SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id);
      RETURN jsonb_build_object('outcome','rejected','reason','request_conflict');
    END IF;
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
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=plan, grant_key=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')
      WHERE order_id=o.order_id RETURNING * INTO o;
  END IF;
  RETURN jsonb_build_object('grant',o.grant_key,'replay',applied);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_write_v1(p_binding jsonb,p_request_id uuid,p_params jsonb,p_upload_id uuid,context jsonb,resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(context->>'organizationId')::uuid; actor uuid:=auth.uid(); action constant text:='expense.statement_create';
  plan jsonb; item jsonb; target jsonb; f jsonb; saved public.income_expenses; stored storage.objects; stage_name text; issuer text;
  verified_refs jsonb:='[]'; vouchers jsonb:='[]'; result jsonb; receipt jsonb; n int; failed_item int; amount numeric; con text;
  source_rows jsonb; lock_facts jsonb; why text; o app_private.hermes_expense_statement_orders; prior record; dups jsonb:='[]';
  shown jsonb; shown_rows jsonb:='[]'; label_key text; label_value text; fresh boolean;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  -- MỌI nhánh từ chối / hỏi lại TRƯỚC khi ghi đặt needs_resolution (lô chưa có phiếu nào) ⇒ lệnh mới kèm cùng hai ảnh làm mới được lệnh.
  -- Bất biến: lệnh đã có biên nhận không bao giờ được làm mới (hàm nhận lệnh kiểm biên nhận), nên lô đã ghi không gắn được kế hoạch mới.
  IF resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    IF resolution->>'status'='unresolved' THEN
      RETURN (resolution-'status')||jsonb_build_object('kind','needs_input','reason','name_unresolved'); END IF;
    RETURN jsonb_build_object('kind','rejected','reason',COALESCE(resolution->>'reason','not_allowed'));
  END IF;
  plan:=app_private.hermes_statement_plan_v1(p_params);
  IF plan IS NULL OR jsonb_typeof(resolution#>'{resolved,items}') IS DISTINCT FROM 'array'
    OR jsonb_array_length(resolution#>'{resolved,items}')<>jsonb_array_length(plan->'items')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(resolution#>'{resolved,items}') v
      WHERE v->>'voucherDate' IS DISTINCT FROM resolution#>>'{resolved,items,0,voucherDate}') THEN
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
    -- Nghi trùng (05/12/2026, Đợt 3): phiếu đang hiệu lực LẬP trong 60 ngày qua (created_at) của MỌI người lập trong công ty, ở đúng toà của
    -- dòng (toà thuộc buildingIds của người gửi), cùng phòng, sổ, số tiền, nội dung, hạng mục. Không chặn: nêu trong bản xem trước (mã phiếu,
    -- ngày lập), người gửi trả lời «ok» là vẫn lập.
    SELECT ie.code,ie.voucher_date,ie.created_at INTO prior FROM public.income_expenses ie
      WHERE ie.organization_id=org AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
        AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
        AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.account_id=(target->>'cashbookId')::uuid
        AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
        AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
          AND line.amount=(item->>'amount')::numeric)
      ORDER BY ie.created_at DESC,ie.id LIMIT 1;
    IF FOUND THEN
      dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
        'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD')));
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
  -- Kiểm trước khoá chốt lợi nhuận theo ngày phiếu và sổ quỹ đã chốt cho MỌI dòng, nêu theo số dòng bảng kê (từ chối cứng, kể cả lệnh chờ xác nhận).
  SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) INTO source_rows FROM jsonb_array_elements(plan->'items') WITH ORDINALITY x;
  lock_facts:=app_private.hermes_expense_lock_facts_v1(resolution#>'{resolved,items}',source_rows,'row',false);
  IF lock_facts IS NOT NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts);
  END IF;
  -- 05/12/2026 (Đợt 3): lệnh chờ xác nhận, hoặc lô có dòng nghi trùng, chỉ ghi khi đã có lời xác nhận của CHÍNH bản xem trước này (cùng kế
  -- hoạch, cùng tập nghi trùng, trong 15 phút). Không thì lưu bản xem trước (giữ mốc nếu không đổi và chưa quá 15 phút) và trả nó; kế hoạch
  -- hay tập nghi trùng đổi ⇒ mốc mới, xoá lời xác nhận cũ. Lô đúng mẫu đã gặp nghi trùng chuyển hẳn sang chờ xác nhận.
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  IF o.confirm_required OR jsonb_array_length(dups)>0 THEN
    IF o.consented_at IS NULL OR o.consented_at<=clock_timestamp()-interval '15 minutes' OR o.consent_plan IS DISTINCT FROM plan
      OR o.consent_duplicates IS DISTINCT FROM dups OR o.preview_plan IS DISTINCT FROM plan OR o.preview_duplicates IS DISTINCT FROM dups THEN
      fresh:=COALESCE(o.consented_at IS NULL AND o.preview_plan IS NOT DISTINCT FROM plan AND o.preview_duplicates IS NOT DISTINCT FROM dups
        AND o.previewed_at>clock_timestamp()-interval '15 minutes',false);
      IF NOT fresh THEN
        UPDATE app_private.hermes_expense_statement_orders SET confirm_required=true,needs_resolution=false,preview_plan=plan,preview_duplicates=dups,
          previewed_at=clock_timestamp(),consent_message=NULL,consent_sent_ms=NULL,consented_at=NULL,consent_plan=NULL,consent_duplicates=NULL
          WHERE order_id=o.order_id;
      ELSE
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=false WHERE order_id=o.order_id;
      END IF;
      RETURN jsonb_build_object('kind','preview','preview',jsonb_build_object('voucherCount',jsonb_array_length(plan->'items'),'totals',plan->'totals',
        'voucherDate',to_char((resolution#>>'{resolved,items,0,voucherDate}')::date,'YYYY-MM-DD'),'rows',shown_rows,'duplicates',dups));
    END IF;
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
  ARRAY['public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb)','5f7b053b0195bee4218063f111104301','v','service_role'],
  ARRAY['public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,bigint,bigint)','90bb44765018f1e2fb7b8750d5e13c28','v','service_role'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','ce26da03382daa5d3b95d87400ba9d1d','v','hermes_store_executor'],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','bb842d6890a7c9038020b6cae9580ff4','v','authenticated'],
  ARRAY['app_private.hermes_statement_date_said_v1(text,date,text)','05784ff69099ad67829440a2eb347a8e','s','']];
  roles constant text[]:=ARRAY['anon','authenticated','service_role','hermes_store_executor'];
  v_fn pg_catalog.pg_proc; i int; r text;
BEGIN
  FOR i IN 1..array_length(pins,1) LOOP
    SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid=pins[i][1]::regprocedure;
    IF md5(replace(v_fn.prosrc,chr(13),''))<>pins[i][2] OR v_fn.provolatile<>pins[i][3]
      OR COALESCE(array_to_string(v_fn.proconfig,','),'')<>'search_path=pg_catalog' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
      OR v_fn.prosecdef<>(pins[i][1] NOT LIKE 'app_private.hermes_statement_date_said_v1%') THEN
      RAISE EXCEPTION 'hermes_statement_confirm_catalog_invalid'; END IF;
    FOREACH r IN ARRAY roles LOOP
      IF has_function_privilege(r,pins[i][1],'EXECUTE')<>(r=pins[i][4]) THEN RAISE EXCEPTION 'hermes_statement_confirm_acl_invalid'; END IF;
    END LOOP;
  END LOOP;
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)'::regprocedure;
  IF md5(replace(v_fn.prosrc,chr(13),''))<>'9890c2eb5e36507484a79e466e2b4a0b' OR NOT v_fn.prosecdef OR v_fn.provolatile<>'s'
    OR COALESCE(array_to_string(v_fn.proconfig,','),'')<>'search_path=pg_catalog, public, app_private' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres' THEN
    RAISE EXCEPTION 'hermes_statement_confirm_catalog_invalid'; END IF;
  FOREACH r IN ARRAY roles LOOP
    IF has_function_privilege(r,'app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','EXECUTE')
      OR has_table_privilege(r,'app_private.hermes_expense_statement_consents','SELECT,INSERT,UPDATE,DELETE')
      OR has_table_privilege(r,'app_private.hermes_expense_statement_orders','SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'hermes_statement_confirm_acl_invalid'; END IF;
  END LOOP;
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'hermes_statement_confirm_catalog_invalid'; END IF;
END $check$;
COMMIT;
NOTIFY pgrst,'reload schema';
