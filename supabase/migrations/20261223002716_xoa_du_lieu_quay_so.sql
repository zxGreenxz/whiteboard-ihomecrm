-- =============================================================================
-- Xoá phần database của trang Quay số may mắn: 4 bảng, 22 hàm, 2 policy kho ảnh.
-- Chủ dự án duyệt 23/12/2026 («Xoá dữ liệu luôn»), sau khi trang đã gỡ khỏi web (PR #717).
--
-- VÌ SAO CẦN: gỡ trang không đóng được RPC. Năm hàm lucky_* vẫn cho khách chưa đăng nhập gọi thẳng, trong đó
-- lucky_save_payout_v1 ghi được số tài khoản nhận thưởng chỉ bằng mã điểm danh.
--
-- PHỤ THUỘC (đo production 23/12/2026): không hàm, view, cron, publication hay khoá ngoại nào ngoài họ lucky_* trỏ vào;
-- không phiếu thu chi nào dẫn tới kho lucky-proofs. Không dùng CASCADE: còn thứ gì phụ thuộc thì DROP ném lỗi và dừng.
--
-- THỨ TỰ: policy trên storage.objects gọi lucky_admin_org_v1 / lucky_event_open_v1 nên gỡ trước hàm; trigger của bảng gọi
-- lucky_set_* nên bảng gỡ trước hàm. Bốn bảng nối vòng bằng khoá ngoại nên gỡ trong MỘT câu.
--
-- KHÔNG LÀM Ở ĐÂY: tệp và bucket lucky-proofs xoá qua Storage API sau khi file này chạy (xoá dòng storage.objects bằng SQL
-- thì byte vẫn nằm lại). Gỡ policy trước nên không ai tải thêm được trong lúc xoá.
--
-- ĐƯỜNG LÙI: backup đầy đủ do lane tạo ngay trước khi áp, cộng bản sao riêng 4 bảng + 43 ảnh ngoài Git. Dựng lại lược đồ
-- từ 20260731070000 … 20260823060000.
-- =============================================================================
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP POLICY IF EXISTS "lucky proofs upload" ON storage.objects;
DROP POLICY IF EXISTS "lucky proofs read by staff" ON storage.objects;

DROP TABLE IF EXISTS public.lucky_round_winners, public.lucky_event_rounds, public.lucky_event_teams, public.lucky_events;

DROP FUNCTION IF EXISTS public.lucky_admin_add_team_v1(uuid, text, integer, integer, numeric, boolean, text);
DROP FUNCTION IF EXISTS public.lucky_admin_assert_event_v1(uuid);
DROP FUNCTION IF EXISTS public.lucky_admin_delete_team_v1(uuid);
DROP FUNCTION IF EXISTS public.lucky_admin_force_draw_v1(uuid);
DROP FUNCTION IF EXISTS public.lucky_admin_get_v1();
DROP FUNCTION IF EXISTS public.lucky_admin_org_v1();
DROP FUNCTION IF EXISTS public.lucky_admin_reset_draw_v1(uuid);
DROP FUNCTION IF EXISTS public.lucky_admin_set_rounds_v1(uuid, jsonb);
DROP FUNCTION IF EXISTS public.lucky_admin_update_team_v1(uuid, jsonb);
DROP FUNCTION IF EXISTS public.lucky_admin_upsert_event_v1(jsonb);
DROP FUNCTION IF EXISTS public.lucky_checkin_v1(text);
DROP FUNCTION IF EXISTS public.lucky_draw_round_v1(uuid, integer);
DROP FUNCTION IF EXISTS public.lucky_draw_v1(uuid);
DROP FUNCTION IF EXISTS public.lucky_event_open_v1(text);
DROP FUNCTION IF EXISTS public.lucky_event_payload_v1(uuid, uuid);
DROP FUNCTION IF EXISTS public.lucky_gen_code();
DROP FUNCTION IF EXISTS public.lucky_gen_slug();
DROP FUNCTION IF EXISTS public.lucky_is_event_admin_v1(uuid);
DROP FUNCTION IF EXISTS public.lucky_public_state_v1(uuid, text, text);
DROP FUNCTION IF EXISTS public.lucky_save_payout_v1(text, jsonb);
DROP FUNCTION IF EXISTS public.lucky_set_event_slug();
DROP FUNCTION IF EXISTS public.lucky_set_team_code();

-- Nghiệm thu: không còn đối tượng lucky nào. Còn là DỪNG cả file.
DO $nghiem_thu$
DECLARE con_lai text;
BEGIN
  SELECT string_agg(x.ten, ', ' ORDER BY x.ten) INTO con_lai FROM (
    SELECT 'quan hệ ' || c.relname AS ten FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname LIKE 'lucky%'
    UNION ALL
    SELECT 'hàm ' || p.oid::regprocedure::text FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'app_private', 'api') AND (p.proname LIKE 'lucky%' OR p.prosrc ILIKE '%lucky\_%')
    UNION ALL
    SELECT 'policy ' || pol.polname FROM pg_catalog.pg_policy pol
     WHERE pol.polname ILIKE '%lucky%'
        OR pg_catalog.pg_get_expr(pol.polqual, pol.polrelid) ILIKE '%lucky%'
        OR pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid) ILIKE '%lucky%'
  ) x;
  IF con_lai IS NOT NULL THEN
    RAISE EXCEPTION 'Còn đối tượng của trang Quay số sau khi xoá: %', con_lai;
  END IF;
END
$nghiem_thu$;

NOTIFY pgrst, 'reload schema';
