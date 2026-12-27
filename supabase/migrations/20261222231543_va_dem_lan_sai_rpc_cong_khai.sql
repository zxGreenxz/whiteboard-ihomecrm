-- =============================================================================
-- Vá đường bỏ qua phép đếm lần nhập sai ở ba RPC công khai mở bằng mã / PIN.
--
-- LỖI (tái hiện trên project TEST 23/12/2026)
--   Ba hàm vừa ghi lần sai vừa trả đúng/sai trong CÙNG một giao dịch, nên người dò chỉ cần làm giao dịch đó không ghi được:
--   · get_public_latest_invoice_by_code: gọi GET (PostgREST mở giao dịch chỉ đọc) ⇒ mã đúng trả 200 kèm hoá đơn, mã sai trả
--     405 vì INSERT bị từ chối. Không lần nào được đếm.
--   · landlord_portal_login_v1, camera_share_login_v1: gọi POST kèm ?select= ép kiểu trường status sang số ⇒ câu lỗi in ra
--     "OK" hoặc "INVALID", còn bản ghi lần sai rollback theo lỗi. PIN 6 số dò hết được.
--
-- CÁCH VÁ: HAI BƯỚC (cùng khuôn personal_box_open_v1, 20261222152352)
--   Bước một ghi lượt thử rồi trả một VÉ ngẫu nhiên, KHÔNG nói đúng hay sai. Bước hai đổi vé lấy kết quả. Lượt thử bị rollback
--   thì vé cũng không tồn tại, nên không còn cách nào biết kết quả mà không bị đếm. Không thêm RPC công khai:
--   · hoá đơn: gọi lại chính get_public_latest_invoice_by_code, đưa vé vào chỗ mã;
--   · PIN chủ nhà: vé là phiên, đổi ở landlord_portal_v1 (NULL = PIN sai);
--   · camera: vé là phiên, đổi ở camera_share_authorize_v1 (NULL = mật khẩu sai).
--   SỬA CÁC HÀM NÀY THÌ GIỮ: từ sau phép tra mã, đúng và sai phải chạy CÙNG các câu lệnh, trả CÙNG một hình; mọi thứ trả ở
--   bước một chỉ được tính từ các lượt ĐÃ commit trước đó (attempts_left là «còn bấy nhiêu nếu lần này sai»). Khoá cũng vậy:
--   lượt đúng và lượt sai phải lấy cùng các khoá mà lượt khác có thể đang giữ, không thì thời gian chờ nói thay câu trả lời.
--   Còn lại: PIN và camera, lượt đúng chậm hơn khoảng 0,15 ms (đo tại chỗ, ghi thêm một dòng phiên); qua mạng không dùng được.
--
-- THỨ TỰ PHÁT HÀNH: web đọc được cả câu trả lời cũ lẫn mới lên trước, rồi mới áp file này. Tab mở từ trước đó phải tải lại.
-- ĐƯỜNG LÙI: chạy lại định nghĩa cũ của ba hàm (20260808140000, 20261024072823, 20261110070438); web hiện hành vẫn đọc được.
--   Bảng public_invoice_tickets để nguyên.
-- Chạy được hai lượt liên tiếp và trên DB rỗng.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Vé tra hoá đơn. contract_id NULL = mã sai. Dòng sống một giờ, không cần khoá ngoại.
CREATE TABLE IF NOT EXISTS app_private.public_invoice_tickets (
  token_hash  text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  contract_id uuid,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS public_invoice_tickets_gio ON app_private.public_invoice_tickets (created_at);
REVOKE ALL ON app_private.public_invoice_tickets FROM PUBLIC, anon, authenticated, service_role;

-- Mỗi giao dịch một lượt thử: nhiều lượt trong cùng giao dịch thấy phép đếm của nhau, rồi rollback sạch.
CREATE OR REPLACE FUNCTION app_private.mot_luot_thu_moi_giao_dich_v1()
RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path TO ''
AS $fn$
BEGIN
  IF pg_catalog.current_setting('ihome.luot_thu_ma', true) = '1' THEN
    RAISE EXCEPTION 'Mỗi lượt gọi chỉ thử một lần' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('ihome.luot_thu_ma', '1', true);
END
$fn$;
REVOKE ALL ON FUNCTION app_private.mot_luot_thu_moi_giao_dich_v1() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. Hoá đơn công khai. p_code là mã hợp đồng (bước một) hoặc vé `iv_…` (bước hai).

CREATE OR REPLACE FUNCTION public.get_public_latest_invoice_by_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_id      uuid;
  v_ip      inet;
  v_cua_so  timestamptz;
  v_so_lan  integer;
  v_ve      text;
  NGUONG    constant integer := 60;      -- mã sai tối đa mỗi cửa sổ, mỗi IP
BEGIN
  IF p_code IS NULL OR p_code = '' THEN
    RETURN NULL;
  END IF;
  PERFORM app_private.mot_luot_thu_moi_giao_dich_v1();

  -- BƯỚC HAI. NULL = mã sai, vé bịa, vé quá 10 phút, hoặc hợp đồng không còn hoá đơn để xem (không phân biệt).
  IF p_code ~ '^iv_[A-Za-z0-9_-]{43}$' THEN
    SELECT t.contract_id INTO v_id
      FROM app_private.public_invoice_tickets t
     WHERE t.token_hash = encode(sha256(convert_to(p_code, 'UTF8')), 'hex')
       AND t.created_at > clock_timestamp() - interval '10 minutes';
    IF v_id IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN public.get_public_latest_invoice_by_contract(v_id);
  END IF;

  -- BƯỚC MỘT.
  v_ip := app_private.ip_dang_tin();
  -- một nhà mạng cấp cả dải IPv6 /64 cho một máy: đếm theo dải, không thì đổi địa chỉ là đếm lại từ đầu
  IF family(v_ip) = 6 THEN
    v_ip := network(set_masklen(v_ip, 64))::inet;
  END IF;
  v_cua_so := date_trunc('hour', now())
              + (floor(extract(minute FROM now()) / 10) * interval '10 minutes');

  -- Kiểm ngưỡng TRƯỚC khi tra mã. PT429 → PostgREST trả HTTP 429 (xem 20260808140000).
  SELECT so_lan INTO v_so_lan
    FROM app_private.public_code_probe
   WHERE ip = v_ip AND cua_so = v_cua_so;
  IF coalesce(v_so_lan, 0) >= NGUONG THEN
    RAISE EXCEPTION 'rate_limited'
      USING HINT = 'Quá nhiều mã hợp đồng sai từ địa chỉ này. Thử lại sau ít phút.',
            ERRCODE = 'PT429';
  END IF;

  SELECT id INTO v_id
    FROM public.contracts
   WHERE public_code = p_code
     AND deleted_at IS NULL;

  -- Từ đây đúng và sai chạy cùng các câu lệnh. Chỉ mã SAI bị đếm: người xem hoá đơn của chính mình luôn gọi đúng mã.
  -- Mã ĐÚNG vẫn ghi vào dòng đếm (cộng 0) để cùng chờ khoá dòng đó: chỉ mã sai mới khoá thì người dò bắn song song nhiều lượt
  -- tự huỷ, lượt nào không phải chờ là mã đúng.
  v_ve := 'iv_' || rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  INSERT INTO app_private.public_invoice_tickets (token_hash, contract_id)
  VALUES (encode(sha256(convert_to(v_ve, 'UTF8')), 'hex'), v_id);
  INSERT INTO app_private.public_code_probe (ip, cua_so, so_lan)
  SELECT v_ip, v_cua_so, (v_id IS NULL)::integer WHERE v_ip IS NOT NULL
  ON CONFLICT (ip, cua_so)
  DO UPDATE SET so_lan = app_private.public_code_probe.so_lan + EXCLUDED.so_lan;
  -- dọn theo lô: một lượt gọi không bao giờ phải xoá hết đống vé của người khác
  DELETE FROM app_private.public_invoice_tickets
   WHERE token_hash IN (SELECT t.token_hash FROM app_private.public_invoice_tickets t
                         WHERE t.created_at < now() - interval '1 hour'
                         ORDER BY t.created_at LIMIT 100 FOR UPDATE SKIP LOCKED);
  DELETE FROM app_private.public_code_probe WHERE cua_so < now() - interval '2 hours';
  RETURN jsonb_build_object('status', 'TICKET', 'ticket', v_ve);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. PIN của chủ nhà. Phiên trả về chỉ có hiệu lực khi PIN đúng; đọc kết quả ở landlord_portal_v1.

CREATE OR REPLACE FUNCTION public.landlord_portal_login_v1(p_slug text, p_pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_slug  text := lower(btrim(COALESCE(p_slug, '')));
  v_fail  integer;
  v_first timestamptz;
  v_ngay  integer;
  v_dau   timestamptz;
  v_mo    timestamptz;
  v_user  uuid;
  v_token text;
BEGIN
  PERFORM app_private.mot_luot_thu_moi_giao_dich_v1();
  IF NOT EXISTS (SELECT 1 FROM app_private.landlord_portals p WHERE p.slug = v_slug) THEN
    RETURN jsonb_build_object('status', 'NOT_FOUND');
  END IF;

  -- một lượt đăng nhập của một link tại một thời điểm: đếm lần sai không bị hai lượt song song vượt qua
  PERFORM pg_advisory_xact_lock(hashtextextended('landlord_portal_login:' || v_slug, 0));

  SELECT count(*) FILTER (WHERE f.failed_at > clock_timestamp() - interval '15 minutes')::integer,
         min(f.failed_at) FILTER (WHERE f.failed_at > clock_timestamp() - interval '15 minutes'),
         count(*)::integer, min(f.failed_at)
    INTO v_fail, v_first, v_ngay, v_dau
    FROM app_private.landlord_portal_login_failures f
   WHERE f.portal_slug = v_slug AND f.failed_at > clock_timestamp() - interval '24 hours';
  IF v_fail >= 10 OR v_ngay >= 30 THEN
    v_mo := GREATEST(CASE WHEN v_fail >= 10 THEN v_first + interval '15 minutes' END,
                     CASE WHEN v_ngay >= 30 THEN v_dau + interval '24 hours' END);
    RETURN jsonb_build_object('status', 'LOCKED',
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_mo - clock_timestamp())))::integer));
  END IF;

  IF p_pin IS NOT NULL AND p_pin ~ '^[0-9]{6}$' THEN
    SELECT u.id INTO v_user
      FROM app_private.landlord_portal_users u
     WHERE u.portal_slug = v_slug
       AND u.revoked_at IS NULL
       AND u.pin_hash = extensions.crypt(p_pin, u.pin_hash)
     ORDER BY u.created_at
     LIMIT 1;
  END IF;

  -- Từ đây đúng và sai chạy cùng các câu lệnh.
  v_token := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  INSERT INTO app_private.landlord_portal_login_failures (portal_slug)
  SELECT v_slug WHERE v_user IS NULL;
  INSERT INTO app_private.landlord_portal_sessions (token_hash, user_id, expires_at)
  SELECT encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_user, clock_timestamp() + interval '180 days'
   WHERE v_user IS NOT NULL;
  UPDATE app_private.landlord_portal_users u SET last_login_at = clock_timestamp() WHERE u.id = v_user;
  DELETE FROM app_private.landlord_portal_login_failures f
   WHERE f.portal_slug = v_slug AND f.failed_at < clock_timestamp() - interval '2 days';
  RETURN jsonb_build_object('status', 'TICKET', 'session', v_token,
    'attempts_left', GREATEST(0, LEAST(9 - v_fail, 29 - v_ngay)));
END
$function$;

-- ---------------------------------------------------------------------------
-- 3. Mật khẩu lượt chia sẻ camera. Phiên trả về chỉ có hiệu lực khi mật khẩu đúng; đọc kết quả ở camera_share_authorize_v1.
--    INVALID (ID lạ / sai khuôn) và ENDED trả ngay được: chúng chỉ phụ thuộc ID, không nói gì về mật khẩu.

CREATE OR REPLACE FUNCTION public.camera_share_login_v1(p_code text, p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_code  text := upper(regexp_replace(COALESCE(p_code, ''), '[[:space:]-]', '', 'g'));
  v_pass  text := lower(btrim(COALESCE(p_password, '')));
  s       app_private.camera_shares%ROWTYPE;
  v_fail  integer;
  v_first timestamptz;
  v_ok    boolean := false;
  v_token text;
BEGIN
  PERFORM app_private.mot_luot_thu_moi_giao_dich_v1();
  IF v_code !~ '^[A-HJ-NP-Z2-9]{8}$' THEN
    RETURN jsonb_build_object('status', 'INVALID', 'attempts_left', 4);
  END IF;

  -- một lượt đăng nhập của một ID tại một thời điểm: đếm lần sai không bị hai lượt song song vượt qua
  PERFORM pg_advisory_xact_lock(hashtextextended('camera_share_login:' || v_code, 0));

  SELECT * INTO s FROM app_private.camera_shares x WHERE x.code = v_code;
  IF s.id IS NULL THEN
    RETURN jsonb_build_object('status', 'INVALID', 'attempts_left', 4);
  END IF;
  IF s.revoked_at IS NOT NULL OR s.expires_at <= clock_timestamp()
     OR NOT EXISTS (SELECT 1 FROM public.camera_recorders r WHERE r.id = s.recorder_id AND r.enabled) THEN
    RETURN jsonb_build_object('status', 'ENDED');
  END IF;

  SELECT count(*)::integer, min(f.failed_at)
    INTO v_fail, v_first
    FROM app_private.camera_share_login_failures f
   WHERE f.code = v_code AND f.failed_at > clock_timestamp() - interval '15 minutes';
  IF v_fail >= 5 THEN
    RETURN jsonb_build_object('status', 'LOCKED',
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_first + interval '15 minutes' - clock_timestamp())))::integer));
  END IF;

  IF s.password_hash IS NOT NULL AND v_pass ~ '^[a-z0-9]{8}$' THEN
    v_ok := s.password_hash = extensions.crypt(v_pass, s.password_hash);
  END IF;

  -- Từ đây đúng và sai chạy cùng các câu lệnh.
  v_token := 'cs_' || rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  INSERT INTO app_private.camera_share_login_failures (code) SELECT v_code WHERE NOT v_ok;
  INSERT INTO app_private.camera_share_sessions (token_hash, share_id)
  SELECT encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), s.id WHERE v_ok;
  -- giữ 5 phiên mới nhất của lượt (khách đổi máy / mở lại trình duyệt), phiên cũ hơn bị loại
  DELETE FROM app_private.camera_share_sessions x
   WHERE v_ok AND x.share_id = s.id
     AND x.token_hash NOT IN (SELECT y.token_hash FROM app_private.camera_share_sessions y
                               WHERE y.share_id = s.id ORDER BY y.created_at DESC, y.token_hash LIMIT 5);
  UPDATE app_private.camera_shares x
     SET last_login_at = clock_timestamp(), login_count = x.login_count + 1
   WHERE v_ok AND x.id = s.id;
  DELETE FROM app_private.camera_share_login_failures f WHERE v_ok AND f.code = v_code;
  RETURN jsonb_build_object('status', 'TICKET', 'session', v_token, 'attempts_left', GREATEST(0, 4 - v_fail));
END
$function$;

DO $sau$
BEGIN
  IF NOT has_function_privilege('anon', 'public.get_public_latest_invoice_by_code(text)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.landlord_portal_login_v1(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.camera_share_login_v1(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Khách mất quyền gọi RPC công khai' USING ERRCODE = 'XX000';
  END IF;
  IF has_function_privilege('anon', 'app_private.mot_luot_thu_moi_giao_dich_v1()', 'EXECUTE')
     OR has_table_privilege('anon', 'app_private.public_invoice_tickets', 'SELECT')
     OR has_table_privilege('authenticated', 'app_private.public_invoice_tickets', 'SELECT') THEN
    RAISE EXCEPTION 'Bảng vé hoặc hàm phụ đang mở ra ngoài' USING ERRCODE = 'XX000';
  END IF;
END
$sau$;

COMMIT;
NOTIFY pgrst, 'reload schema';
