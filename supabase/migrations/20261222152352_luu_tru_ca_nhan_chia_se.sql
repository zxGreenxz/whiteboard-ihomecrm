-- =============================================================================
-- Lưu trữ cá nhân + chia sẻ bằng ID / mật khẩu (chủ nhắn 22/12/2026).
--
-- LÀM GÌ
--   · Mỗi nick có một dòng lưu trữ riêng (tin nhắn + tệp), mở máy nào cũng thấy, không cần mã.
--   · Bấm «Chia sẻ» trên một mục mới sinh ID 3 ký tự + mật khẩu 3 ký tự cho người khác nick.
--
-- AI DÙNG ĐƯỢC
--   Super admin và chủ công ty (không tính công ty DEMO: mật khẩu DEMO công khai, để ngỏ là thành chỗ thả tệp lạ).
--   Mỗi người chỉ thấy mục của chính mình, kể cả super admin.
--
-- MÃ NGẮN ⇒ CHẶN DÒ Ở SERVER
--   Chủ chọn 3 ký tự cho dễ đọc: 32^3 = 32.768 mật khẩu. Vì vậy: 5 lần sai / 15 phút và 20 lần / 24 giờ cho mỗi ID,
--   30 lần / 24 giờ cho mỗi IP, lượt chia sẻ tối đa 30 ngày. Lần sai ghi cho MỌI ID đúng khuôn, để câu trả lời không
--   lộ ID nào có thật.
--   HAI BƯỚC, và đó là chỗ giữ phép đếm: personal_box_open_v1 ghi lượt thử rồi trả một VÉ ngẫu nhiên, KHÔNG nói đúng
--   hay sai; personal_box_shared_v1 đổi vé lấy nội dung. Trả đúng/sai ngay ở bước một thì người dò gọi bằng GET (PostgREST
--   chạy trong giao dịch chỉ đọc) hoặc ép kiểu lỗi qua ?select= để rollback bản ghi lần sai mà vẫn đọc được kết quả.
--   Với hai bước, lượt thử bị rollback thì vé cũng không tồn tại.
--   Mật khẩu lưu đọc được để chủ mục xem lại: băm 32.768 giá trị thì dò ngược được ngay, không thêm an toàn.
--
-- TỆP
--   Bucket riêng tư `personal-box`, đường dẫn <user>/<mục>/<tệp>. Người có mã đọc qua policy storage: header
--   `x-box-session` mang vé do personal_box_open_v1 cấp, chỉ mở đúng tệp của mục đó. Link tải đã ký sống thêm tối đa một giờ
--   sau khi ngừng chia sẻ. Policy RESTRICTIVE chặn cả super admin (storage_objects_super_admin_all) đọc tệp người khác.
--
-- ĐƯỜNG LÙI: DROP các policy personal_box_* trên storage.objects + 6 RPC public.personal_box_*, rồi REVOKE EXECUTE ON FUNCTION
--   app_private.contract_signed_storage_allowed_v1(text, boolean) FROM anon; bảng và tệp để nguyên.
-- Chạy được hai lượt liên tiếp và trên DB rỗng.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS app_private.personal_box_items (
  id               uuid PRIMARY KEY,
  user_id          uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  body             text NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
  -- [{path, name, size, type}] — size/type lấy từ kho, không tin trình duyệt
  files            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(files) = 'array' AND jsonb_array_length(files) <= 10),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  share_code       text UNIQUE CHECK (share_code ~ '^[A-HJ-NP-Z2-9]{3}$'),
  share_password   text CHECK (share_password ~ '^[A-HJ-NP-Z2-9]{3}$'),
  share_expires_at timestamptz,
  CHECK (body <> '' OR jsonb_array_length(files) > 0),
  CHECK (num_nonnulls(share_code, share_password, share_expires_at) IN (0, 3))
);
CREATE INDEX IF NOT EXISTS personal_box_items_nguoi ON app_private.personal_box_items (user_id, created_at DESC);

-- Mỗi lần nhập ID + mật khẩu là một dòng. item_id NULL = nhập sai; có item_id = vé mở được mục đó tới expires_at.
CREATE TABLE IF NOT EXISTS app_private.personal_box_attempts (
  token_hash   text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  code         text NOT NULL,
  ip           inet,
  item_id      uuid REFERENCES app_private.personal_box_items (id) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL,
  expires_at   timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS personal_box_attempts_ma ON app_private.personal_box_attempts (code, attempted_at DESC) WHERE item_id IS NULL;
CREATE INDEX IF NOT EXISTS personal_box_attempts_ip ON app_private.personal_box_attempts (ip, attempted_at DESC) WHERE item_id IS NULL;
CREATE INDEX IF NOT EXISTS personal_box_attempts_muc ON app_private.personal_box_attempts (item_id);
CREATE INDEX IF NOT EXISTS personal_box_attempts_gio ON app_private.personal_box_attempts (attempted_at);

REVOKE ALL ON app_private.personal_box_items, app_private.personal_box_attempts
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Hàm phụ.

CREATE OR REPLACE FUNCTION app_private.personal_box_can_use_v1()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT (SELECT auth.uid()) IS NOT NULL
     AND (COALESCE(public.is_super_admin(), false)
          OR EXISTS (
            SELECT 1
              FROM public.organization_memberships m
              JOIN public.organizations o ON o.id = m.organization_id
             WHERE m.user_id = (SELECT auth.uid())
               AND NOT COALESCE(o.is_demo, false)
               AND app_private.ie_actor_is_company_owner_v1(m.organization_id, m.user_id)))
$fn$;

CREATE OR REPLACE FUNCTION app_private.personal_box_json_v1(i app_private.personal_box_items)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $fn$
  SELECT pg_catalog.jsonb_build_object(
    'id', i.id, 'body', i.body, 'files', i.files, 'created_at', i.created_at,
    'share', CASE WHEN i.share_expires_at > pg_catalog.clock_timestamp() THEN pg_catalog.jsonb_build_object(
      'code', i.share_code, 'password', i.share_password, 'expires_at', i.share_expires_at) END)
$fn$;

-- Mục mà vé này mở được (NULL = vé của lần nhập sai, vé bịa, hết hạn, đã ngừng chia sẻ).
CREATE OR REPLACE FUNCTION app_private.personal_box_item_of_ticket_v1(p_ticket text)
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path TO ''
AS $fn$
  SELECT i.id
    FROM app_private.personal_box_attempts a
    JOIN app_private.personal_box_items i ON i.id = a.item_id
   WHERE p_ticket ~ '^pb_[A-Za-z0-9_-]{43}$'
     AND a.token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_ticket, 'UTF8')), 'hex')
     AND a.expires_at > pg_catalog.clock_timestamp()
     AND i.share_expires_at > pg_catalog.clock_timestamp()
$fn$;

-- Tệp này có thuộc mục mà vé trong header mở được không. Policy storage gọi, nên anon/authenticated cần EXECUTE.
CREATE OR REPLACE FUNCTION app_private.personal_box_file_shared_v1(p_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_ticket text;
BEGIN
  BEGIN
    v_ticket := NULLIF(pg_catalog.current_setting('request.headers', true), '')::jsonb ->> 'x-box-session';
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  IF v_ticket IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM app_private.personal_box_items i
     WHERE i.id = app_private.personal_box_item_of_ticket_v1(v_ticket)
       AND i.files @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('path', p_name)));
END
$fn$;

REVOKE ALL ON FUNCTION app_private.personal_box_item_of_ticket_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.personal_box_can_use_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.personal_box_json_v1(app_private.personal_box_items) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.personal_box_file_shared_v1(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_private.personal_box_can_use_v1() TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.personal_box_file_shared_v1(text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPC của chủ mục.

CREATE OR REPLACE FUNCTION public.personal_box_items_v1(p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 2000);
BEGIN
  IF NOT app_private.personal_box_can_use_v1() THEN
    RAISE EXCEPTION 'Không có quyền dùng lưu trữ cá nhân' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'total', (SELECT pg_catalog.count(*) FROM app_private.personal_box_items i WHERE i.user_id = v_actor),
    'items', COALESCE((
      SELECT pg_catalog.jsonb_agg(app_private.personal_box_json_v1(q::app_private.personal_box_items) ORDER BY q.created_at, q.id)
        FROM (SELECT i.* FROM app_private.personal_box_items i
               WHERE i.user_id = v_actor ORDER BY i.created_at DESC, i.id DESC LIMIT v_limit) q), '[]'::jsonb));
END
$fn$;

-- Ghi một mục. Gửi lại cùng id (mạng rớt giữa chừng) ghi đè bằng nội dung vừa gửi, không tạo đôi.
CREATE OR REPLACE FUNCTION public.personal_box_add_v1(p_id uuid, p_body text, p_files jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_body  text := pg_catalog.btrim(COALESCE(p_body, ''), E' \t\r\n');
  v_files jsonb := COALESCE(p_files, '[]'::jsonb);
  v_saved jsonb;
  i       app_private.personal_box_items%ROWTYPE;
BEGIN
  IF NOT app_private.personal_box_can_use_v1() THEN
    RAISE EXCEPTION 'Không có quyền dùng lưu trữ cá nhân' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR pg_catalog.length(v_body) > 20000 OR pg_catalog.jsonb_typeof(v_files) <> 'array' THEN
    RAISE EXCEPTION 'Nội dung lưu không hợp lệ' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(v_files) > 10 OR (v_body = '' AND pg_catalog.jsonb_array_length(v_files) = 0) THEN
    RAISE EXCEPTION 'Nội dung lưu không hợp lệ' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'path', o.name,
           'name', pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(f.value ->> 'name'), ''), 'tep'), 255),
           'size', COALESCE((o.metadata ->> 'size')::bigint, 0),
           'type', COALESCE(o.metadata ->> 'mimetype', 'application/octet-stream')) ORDER BY f.ord)
    INTO v_saved
    FROM pg_catalog.jsonb_array_elements(v_files) WITH ORDINALITY AS f(value, ord)
    JOIN storage.objects o ON o.bucket_id = 'personal-box' AND o.name = f.value ->> 'path'
   WHERE pg_catalog.starts_with(o.name, v_actor::text || '/' || p_id::text || '/');
  IF COALESCE(pg_catalog.jsonb_array_length(v_saved), 0) <> pg_catalog.jsonb_array_length(v_files) THEN
    RAISE EXCEPTION 'Tệp chưa tải lên xong' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app_private.personal_box_items (id, user_id, body, files)
  VALUES (p_id, v_actor, v_body, COALESCE(v_saved, '[]'::jsonb))
  ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body, files = EXCLUDED.files
    WHERE personal_box_items.user_id = v_actor
  RETURNING * INTO i;
  IF i.id IS NULL THEN
    RAISE EXCEPTION 'Không ghi được mục này' USING ERRCODE = '42501';
  END IF;
  RETURN app_private.personal_box_json_v1(i);
END
$fn$;

CREATE OR REPLACE FUNCTION public.personal_box_delete_v1(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
BEGIN
  IF NOT app_private.personal_box_can_use_v1() THEN
    RAISE EXCEPTION 'Không có quyền dùng lưu trữ cá nhân' USING ERRCODE = '42501';
  END IF;
  DELETE FROM app_private.personal_box_items x WHERE x.id = p_id AND x.user_id = auth.uid();
  RETURN pg_catalog.jsonb_build_object('status', 'OK');
END
$fn$;

-- p_days = 1..30: cấp ID + mật khẩu MỚI (mã cũ và người đang xem bằng mã cũ mất hiệu lực). NULL: ngừng chia sẻ.
CREATE OR REPLACE FUNCTION public.personal_box_share_v1(p_id uuid, p_days integer)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  c_abc   CONSTANT text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- 32 ký tự, bỏ I O 0 1: byte % 32 không lệch
  v_bytes bytea;
  v_code  text;
  v_pass  text;
  n       integer;
  i       app_private.personal_box_items%ROWTYPE;
BEGIN
  IF NOT app_private.personal_box_can_use_v1() THEN
    RAISE EXCEPTION 'Không có quyền dùng lưu trữ cá nhân' USING ERRCODE = '42501';
  END IF;
  IF p_days IS NOT NULL AND p_days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Thời hạn chia sẻ từ 1 đến 30 ngày' USING ERRCODE = '22023';
  END IF;
  -- một lượt cấp mã tại một thời điểm: hai lượt song song không cùng lấy một ID
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('personal_box_share', 0));
  SELECT * INTO i FROM app_private.personal_box_items x WHERE x.id = p_id AND x.user_id = auth.uid() FOR UPDATE;
  IF i.id IS NULL THEN
    RAISE EXCEPTION 'Không tìm thấy mục này' USING ERRCODE = '42501';
  END IF;
  DELETE FROM app_private.personal_box_attempts a WHERE a.item_id = i.id;

  IF p_days IS NOT NULL THEN
    -- mã của lượt đã hết hạn trả lại kho mã
    UPDATE app_private.personal_box_items x SET share_code = NULL, share_password = NULL, share_expires_at = NULL
     WHERE x.share_expires_at <= pg_catalog.clock_timestamp();
    FOR n IN 1..50 LOOP
      v_bytes := extensions.gen_random_bytes(6);
      SELECT pg_catalog.string_agg(pg_catalog.substr(c_abc, 1 + (pg_catalog.get_byte(v_bytes, k) % 32), 1), '' ORDER BY k) FILTER (WHERE k < 3),
             pg_catalog.string_agg(pg_catalog.substr(c_abc, 1 + (pg_catalog.get_byte(v_bytes, k) % 32), 1), '' ORDER BY k) FILTER (WHERE k >= 3)
        INTO v_code, v_pass FROM pg_catalog.generate_series(0, 5) AS k;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM app_private.personal_box_items x WHERE x.share_code = v_code)
            AND NOT EXISTS (SELECT 1 FROM app_private.personal_box_attempts a
                             WHERE a.code = v_code AND a.item_id IS NULL
                               AND a.attempted_at > pg_catalog.clock_timestamp() - interval '1 day');
      v_code := NULL;
    END LOOP;
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'Chưa cấp được ID, hãy bấm lại' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE app_private.personal_box_items x
     SET share_code = v_code,
         share_password = CASE WHEN p_days IS NOT NULL THEN v_pass END,
         share_expires_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(days => p_days)
   WHERE x.id = i.id
  RETURNING * INTO i;
  RETURN app_private.personal_box_json_v1(i);
END
$fn$;

-- ---------------------------------------------------------------------------
-- Mở bằng ID + mật khẩu (không cần nick).

-- Bước 1: ghi lượt thử, trả vé. Mọi nhánh sau phép tra mục phải GIỐNG HỆT NHAU giữa đúng và sai: không RETURN, không ghi
-- khác bảng, không RAISE khác câu. Kết quả chỉ đọc được ở bước 2, sau khi lượt thử đã commit.
CREATE OR REPLACE FUNCTION public.personal_box_open_v1(p_code text, p_password text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_code   text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_code, '')));
  v_pass   text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_password, '')));
  v_ip     inet := app_private.ip_dang_tin();
  v_now    timestamptz;
  v_short  integer; v_day integer; v_ip_day integer;
  v_item   uuid;
  v_ticket text;
BEGIN
  -- Một giao dịch chỉ được thử một lần: nhiều lượt trong cùng giao dịch thấy phép đếm của nhau rồi rollback sạch.
  IF pg_catalog.current_setting('ihome.personal_box_open', true) = '1' THEN
    RAISE EXCEPTION 'Mỗi lượt gọi chỉ thử một lần' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('ihome.personal_box_open', '1', true);
  -- cùng nick với người chia sẻ: không cần mật khẩu
  IF auth.uid() IS NOT NULL THEN
    SELECT x.id INTO v_item FROM app_private.personal_box_items x
     WHERE x.share_code = v_code AND x.user_id = auth.uid() AND x.share_expires_at > pg_catalog.clock_timestamp();
  END IF;

  IF v_item IS NULL THEN
    IF v_code !~ '^[A-HJ-NP-Z2-9]{3}$' OR v_pass !~ '^[A-HJ-NP-Z2-9]{3}$' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'INVALID');
    END IF;
    -- một nhà mạng cấp cả dải IPv6 /64 cho một máy: đếm theo dải
    IF pg_catalog.family(v_ip) = 6 THEN
      v_ip := pg_catalog.network(pg_catalog.set_masklen(v_ip, 64))::inet;
    END IF;
    -- khoá theo ID rồi theo IP: các lượt thử song song không cùng lọt qua phép đếm
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('personal_box_open:' || v_code, 0));
    IF v_ip IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('personal_box_open_ip:' || v_ip::text, 0));
    END IF;
    v_now := pg_catalog.clock_timestamp();
    SELECT pg_catalog.count(*) FILTER (WHERE a.attempted_at > v_now - interval '15 minutes'), pg_catalog.count(*)
      INTO v_short, v_day
      FROM app_private.personal_box_attempts a
     WHERE a.item_id IS NULL AND a.code = v_code AND a.attempted_at > v_now - interval '1 day';
    SELECT pg_catalog.count(*) INTO v_ip_day
      FROM app_private.personal_box_attempts a
     WHERE a.item_id IS NULL AND a.ip = v_ip AND a.attempted_at > v_now - interval '1 day';
    IF v_day >= 20 OR v_ip_day >= 30 THEN
      RETURN pg_catalog.jsonb_build_object('status', 'LOCKED', 'wait', 'DAY');
    ELSIF v_short >= 5 THEN
      RETURN pg_catalog.jsonb_build_object('status', 'LOCKED', 'wait', 'SHORT');
    END IF;
    SELECT x.id INTO v_item FROM app_private.personal_box_items x
     WHERE x.share_code = v_code AND x.share_password = v_pass AND x.share_expires_at > v_now;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_ticket := 'pb_' || pg_catalog.rtrim(pg_catalog.translate(pg_catalog.encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  INSERT INTO app_private.personal_box_attempts (token_hash, code, ip, item_id, attempted_at, expires_at)
  VALUES (pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_ticket, 'UTF8')), 'hex'), v_code, v_ip, v_item, v_now, v_now + interval '12 hours');
  DELETE FROM app_private.personal_box_attempts a WHERE a.attempted_at < v_now - interval '2 days';
  RETURN pg_catalog.jsonb_build_object('status', 'TICKET', 'ticket', v_ticket);
END
$fn$;

-- Bước 2: đổi vé lấy nội dung. NULL = nhập sai, hết hạn hoặc đã ngừng chia sẻ (không phân biệt).
CREATE OR REPLACE FUNCTION public.personal_box_shared_v1(p_ticket text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT pg_catalog.jsonb_build_object('id', i.id, 'body', i.body, 'files', i.files, 'created_at', i.created_at, 'expires_at', i.share_expires_at)
    FROM app_private.personal_box_items i
   WHERE i.id = app_private.personal_box_item_of_ticket_v1(p_ticket)
$fn$;

REVOKE ALL ON FUNCTION public.personal_box_items_v1(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.personal_box_add_v1(uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.personal_box_delete_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.personal_box_share_v1(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.personal_box_open_v1(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.personal_box_shared_v1(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.personal_box_items_v1(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.personal_box_add_v1(uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.personal_box_delete_v1(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.personal_box_share_v1(uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.personal_box_open_v1(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.personal_box_shared_v1(text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Kho tệp riêng tư, tối đa 50 MB mỗi tệp.
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('personal-box', 'personal-box', false, 52428800)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit;

DROP POLICY IF EXISTS personal_box_insert ON storage.objects;
CREATE POLICY personal_box_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'personal-box' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
              AND (SELECT app_private.personal_box_can_use_v1()));
DROP POLICY IF EXISTS personal_box_select ON storage.objects;
CREATE POLICY personal_box_select ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'personal-box' AND ((storage.foldername(name))[1] = (SELECT auth.uid())::text
                                         OR app_private.personal_box_file_shared_v1(name)));
DROP POLICY IF EXISTS personal_box_delete ON storage.objects;
CREATE POLICY personal_box_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'personal-box' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

-- Hàng rào RESTRICTIVE: storage_objects_super_admin_all cho super admin mọi bucket, nên phải chặn riêng ở đây.
DROP POLICY IF EXISTS personal_box_fence_select ON storage.objects;
CREATE POLICY personal_box_fence_select ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
  USING (bucket_id <> 'personal-box' OR (storage.foldername(name))[1] = (SELECT auth.uid())::text
         OR app_private.personal_box_file_shared_v1(name));
DROP POLICY IF EXISTS personal_box_fence_insert ON storage.objects;
CREATE POLICY personal_box_fence_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (bucket_id <> 'personal-box' OR (storage.foldername(name))[1] = (SELECT auth.uid())::text);
DROP POLICY IF EXISTS personal_box_fence_update ON storage.objects;
CREATE POLICY personal_box_fence_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (bucket_id <> 'personal-box') WITH CHECK (bucket_id <> 'personal-box');
DROP POLICY IF EXISTS personal_box_fence_delete ON storage.objects;
CREATE POLICY personal_box_fence_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
  USING (bucket_id <> 'personal-box' OR (storage.foldername(name))[1] = (SELECT auth.uid())::text);

-- Từ 20260928024559, policy contract_signed_documents_*_fence áp cho MỌI vai nhưng anon không được EXECUTE hàm của nó ⇒
-- anon đọc/ghi bucket nào cũng 403 «permission denied for function». Cấp EXECUTE để anon đọc được tệp chia sẻ (với anon hàm
-- luôn trả false; hàm ở app_private nên không gọi được qua API), đồng thời giữ nguyên hiện trạng cho phần còn lại bằng hai
-- policy RESTRICTIVE: anon chỉ đọc được personal-box, và không ghi được bucket nào.
DROP POLICY IF EXISTS personal_box_anon_select_only ON storage.objects;
CREATE POLICY personal_box_anon_select_only ON storage.objects AS RESTRICTIVE FOR SELECT TO anon
  USING (bucket_id = 'personal-box');
DROP POLICY IF EXISTS personal_box_anon_no_insert ON storage.objects;
CREATE POLICY personal_box_anon_no_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO anon
  WITH CHECK (false);
DO $quyen$
BEGIN
  IF to_regprocedure('app_private.contract_signed_storage_allowed_v1(text,boolean)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION app_private.contract_signed_storage_allowed_v1(text, boolean) TO anon;
  END IF;
END
$quyen$;

DO $sau$
DECLARE
  v_thay text;
BEGIN
  IF has_function_privilege('anon', 'public.personal_box_items_v1(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.personal_box_add_v1(uuid,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.personal_box_share_v1(uuid,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.personal_box_delete_v1(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.personal_box_open_v1(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.personal_box_shared_v1(text)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'app_private.personal_box_items', 'SELECT') THEN
    RAISE EXCEPTION 'Quyền lưu trữ cá nhân sai' USING ERRCODE = 'XX000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'personal-box' AND NOT public) THEN
    RAISE EXCEPTION 'Kho personal-box phải riêng tư' USING ERRCODE = 'XX000';
  END IF;
  -- đọc bằng chính vai anon, không có vé: không thấy tệp nào ở bất kỳ kho nào (DB diễn tập không cấp storage cho anon thì bỏ qua)
  IF has_schema_privilege('anon', 'storage', 'USAGE') AND has_table_privilege('anon', 'storage.objects', 'SELECT') THEN
    PERFORM set_config('request.headers', '', true), set_config('request.jwt.claims', '{"role":"anon"}', true),
            set_config('request.jwt.claim.sub', '', true);
    SET LOCAL ROLE anon;
    SELECT string_agg(DISTINCT o.bucket_id, ', ') INTO v_thay FROM storage.objects o;
    RESET ROLE;
    IF v_thay IS NOT NULL THEN
      RAISE EXCEPTION 'Khách chưa đăng nhập đọc được kho: %', v_thay USING ERRCODE = 'XX000';
    END IF;
  END IF;
END
$sau$;

COMMIT;
NOTIFY pgrst, 'reload schema';
