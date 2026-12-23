-- =====================================================================
-- Chat Zalo: hỏi quyền một lần cho mỗi NICK thay vì từng hội thoại, từng tin. KHÔNG đổi ai thấy gì.
--
-- VÌ SAO (đo ngày 23/12/2026): ba luật work_ai_* gọi app_private.work_ai_can_read_v1(công ty, nick) ở từng dòng, mà câu trả
--   lời chỉ tuỳ vào nick (có 7 nick, 3.713 hội thoại). Một trang 1.000 hội thoại mất 1,0–1,4 giây, mở danh sách phải tải 4 trang.
--   Hỏi trước «những nick tôi KHÔNG được đọc» rồi so mã nick: cùng trang đó còn dưới 0,1 giây.
--
-- KHÔNG ĐỔI: điều kiện được xem. work_ai_can_read_v1 giữ lại để lùi; không luật nào còn gọi nó. CHẠY LẠI: vô hại.
-- ĐIỀU KIỆN: hội thoại, tin và nick đã giao phải cùng công ty với nick. Trigger trg_autofill_org_zalo, zz_zalo_guard_relations và
--   zz_khoa_organization_id giữ điều đó; khối dưới kiểm lại hội thoại và nick (không quét bảng tin nhắn vì bảng lớn).
-- LÙI: ba ALTER POLICY về work_ai_can_read_v1(organization_id, nick) rồi DROP hàm mới.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
DECLARE r record; than text;
BEGIN
  IF to_regclass('app_private.work_ai_accounts') IS NULL THEN
    RAISE EXCEPTION 'Thiếu app_private.work_ai_accounts (20261218163344 chưa chạy)' USING ERRCODE = '55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.zalo_accounts', 'work_ai_account_scope', false, 'app_private.work_ai_can_read_v1(organization_id, id)', 'work_ai_blocked_account_ids_v1'),
    ('public.zalo_conversations', 'work_ai_conversation_scope', false, 'app_private.work_ai_can_read_v1(organization_id, account_id)', 'work_ai_blocked_account_ids_v1'),
    ('public.zalo_messages', 'work_ai_message_scope', false, 'app_private.work_ai_can_read_v1(organization_id, account_id)', 'work_ai_blocked_account_ids_v1')
  ) AS t(bang, ten, cho_phep, cu, dau_moi) LOOP
    SELECT pg_get_expr(p.polqual, p.polrelid) INTO than FROM pg_catalog.pg_policy p
     WHERE p.polrelid = to_regclass(r.bang) AND p.polname = r.ten AND p.polcmd = 'r' AND p.polpermissive = r.cho_phep;
    IF than IS NULL OR (replace(than, 'public.', '') <> replace(r.cu, 'public.', '') AND position(r.dau_moi IN than) = 0) THEN
      RAISE EXCEPTION 'Luật %.% đang chạy khác bản đã rà ngày 23/12/2026', r.bang, r.ten USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.zalo_conversations c JOIN public.zalo_accounts a ON a.id = c.account_id
              WHERE c.organization_id IS DISTINCT FROM a.organization_id)
     OR EXISTS (SELECT 1 FROM app_private.work_ai_accounts w JOIN public.zalo_accounts a ON a.id = w.account
                 WHERE w.org IS DISTINCT FROM a.organization_id) THEN
    RAISE EXCEPTION 'Có hội thoại hoặc nick đã giao khác công ty với nick Zalo — không đổi luật' USING ERRCODE = '55000';
  END IF;
END
$requires$;

CREATE OR REPLACE FUNCTION app_private.work_ai_blocked_account_ids_v1()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  -- Nick Zalo đã giao cho một quản lý mà người đang đăng nhập KHÔNG được đọc. Cùng luật với work_ai_can_read_v1.
  -- COALESCE: chưa đăng nhập hoặc thiếu dữ liệu thì tính là bị chặn.
  SELECT COALESCE(array_agg(w.account), '{}'::uuid[])
    FROM app_private.work_ai_accounts w
   WHERE NOT COALESCE(app_private.org_active_member_v1(w.org, auth.uid())
                      AND (app_private.ie_actor_is_company_owner_v1(w.org, auth.uid())
                           OR w.manager = auth.uid()), false);
$function$;
REVOKE ALL ON FUNCTION app_private.work_ai_blocked_account_ids_v1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_private.work_ai_blocked_account_ids_v1() TO authenticated;

DO $tuong_duong$
DECLARE u uuid; lech integer;
BEGIN
  -- Trước khi đổi luật: hỏi bản cũ và bản mới cho mọi thành viên, mọi nick, cả nick lạ, dòng không có nick và người chưa đăng nhập.
  FOR u IN SELECT DISTINCT m.user_id FROM public.organization_memberships m UNION ALL SELECT NULL LOOP
    PERFORM set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '{}' ELSE json_build_object('sub', u, 'role', 'authenticated')::text END, true),
            set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true);
    SELECT count(*) INTO lech FROM (
      SELECT a.id, a.organization_id FROM public.zalo_accounts a
      UNION ALL SELECT NULL, a.organization_id FROM public.zalo_accounts a
      UNION ALL SELECT gen_random_uuid(), a.organization_id FROM public.zalo_accounts a) x
     WHERE app_private.work_ai_can_read_v1(x.organization_id, x.id)
           IS DISTINCT FROM (NOT COALESCE(x.id = ANY (app_private.work_ai_blocked_account_ids_v1()), false));
    IF lech > 0 THEN RAISE EXCEPTION 'Luật Zalo mới lệch bản cũ ở % nick', lech USING ERRCODE = '55000'; END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
END
$tuong_duong$;

ALTER POLICY work_ai_account_scope ON public.zalo_accounts
  USING (NOT COALESCE(id = ANY ((SELECT app_private.work_ai_blocked_account_ids_v1())::uuid[]), false));
ALTER POLICY work_ai_conversation_scope ON public.zalo_conversations
  USING (NOT COALESCE(account_id = ANY ((SELECT app_private.work_ai_blocked_account_ids_v1())::uuid[]), false));
ALTER POLICY work_ai_message_scope ON public.zalo_messages
  USING (NOT COALESCE(account_id = ANY ((SELECT app_private.work_ai_blocked_account_ids_v1())::uuid[]), false));

DO $check$
DECLARE r record;
BEGIN
  IF has_function_privilege('anon', 'app_private.work_ai_blocked_account_ids_v1()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'app_private.work_ai_blocked_account_ids_v1()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền gọi hàm mới sai';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.zalo_accounts', 'work_ai_account_scope', 'work_ai_blocked_account_ids_v1'),
    ('public.zalo_conversations', 'work_ai_conversation_scope', 'work_ai_blocked_account_ids_v1'),
    ('public.zalo_messages', 'work_ai_message_scope', 'work_ai_blocked_account_ids_v1')
  ) AS t(bang, ten, dau_moi) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = r.bang::regclass AND p.polname = r.ten
                     AND position(r.dau_moi IN pg_get_expr(p.polqual, p.polrelid)) > 0) THEN
      RAISE EXCEPTION 'Luật %.% chưa đổi', r.bang, r.ten;
    END IF;
  END LOOP;
END
$check$;

COMMIT;
