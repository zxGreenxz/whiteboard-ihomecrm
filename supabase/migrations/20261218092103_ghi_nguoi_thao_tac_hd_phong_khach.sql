-- =============================================================================
-- Ghi người thao tác ở hợp đồng, phòng, khách (dự án «Hôm nay», mục 4.3; YC-09.a, YC-32).
--
-- VÌ SAO. `contracts`, `rooms`, `customers` không có cột «người sửa cuối». Muốn biết một
-- quản lý ngồi văn phòng có thao tác trên web không (chấm giờ văn phòng ở đợt 4) thì phải
-- có dấu: ai, bảng nào, dòng nào, thêm hay sửa, lúc nào. Bảng mới chỉ thêm, KHÔNG ghi nội
-- dung dòng.
--
-- BẢNG KHÁCH LÀ `customers`. Đo production (chỉ đọc) 18/12/2026: `tenants` có 0 dòng;
-- `customers` có 755 dòng, 27 dòng tạo và 63 dòng sửa trong 30 ngày, màn Khách hàng sửa qua
-- `useCustomers.ts` (`.from('customers').update`). `tenants` chỉ còn đường ghi trong mã cũ.
--
-- CÁCH GHI. Trigger AFTER INSERT OR UPDATE FOR EACH ROW trên ba bảng:
--   * Chỉ chạy khi request mang JWT (điều kiện WHEN trên GUC mà auth.uid() đọc). Cron, bot,
--     lane, máy chủ không có JWT ⇒ không xếp sự kiện trigger nào, không tốn gì.
--   * Có JWT mà auth.uid() vẫn NULL (service_role) ⇒ bỏ qua.
--   * Mọi lỗi trong trigger bị nuốt: mất một dòng dấu vết rẻ hơn mất một lần lưu hợp đồng.
--     Giá phải trả: khối EXCEPTION mở một subtransaction cho MỖI dòng có JWT. Một lệnh web
--     sửa hơn 64 dòng trong một giao dịch sẽ tràn bộ nhớ đệm subxid của giao dịch đó (chỉ
--     trong lúc nó còn mở). Đo 30 ngày production: thao tác web nhiều nhất 69 phòng/phút;
--     đo TEST 18/12: UPDATE 701 phòng có JWT 902 ms so với 746–792 ms không JWT.
--   * Chống ghi dày: một người, một dòng, một phút (theo phút đồng hồ) chỉ một dòng — chỉ
--     mục duy nhất + ON CONFLICT DO NOTHING. Thêm rồi sửa trong cùng phút giữ dòng INSERT.
--   * `via_trigger` = dòng bị đổi do trigger khác (pg_trigger_depth() > 1), ví dụ lưu hợp
--     đồng làm đổi trạng thái phòng. Vẫn ghi để biết, nhưng tách được khỏi thao tác trực tiếp.
--   * Không thêm cột vào `contracts`, không đụng guard nào của `contracts`.
--
-- ĐỌC. Nhân viên đọc dòng của chính mình; Chủ công ty (hoặc super admin là thành viên) đọc
-- mọi dòng của công ty mình; công ty khác không đọc được. Không ai sửa, xoá (kể cả
-- service_role): trigger chặn UPDATE/DELETE/TRUNCATE. Trên TEST (và production) event
-- trigger org_boundary tự gắn thêm policy RESTRICTIVE `staff_activity_events_org_boundary`
-- (organization_id thuộc my_org_ids()): người đã rời công ty không đọc lại dấu của mình.
--
-- LƯỢNG GHI ƯỚC TÍNH (production, chỉ đọc, 18/12/2026): 30 ngày qua contracts có 48 dòng
-- được sửa + 17 dòng tạo, customers 63 + 27, rooms 226 (186 dòng trong 5 phút hàng loạt).
-- pg_stat từ 15/11: contracts 18 thêm/149 sửa, customers 28/7.054 (phần lớn hàng loạt ngoài
-- giờ làm), rooms 1/440. Dự kiến vài chục dòng mỗi ngày, ngày nhập hàng loạt vài trăm.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, trigger/policy tạo lại có điều kiện.
-- =============================================================================

BEGIN;
-- CREATE TRIGGER trên bảng nóng cần khoá SHARE ROW EXCLUSIVE: chờ ngắn rồi thôi, không chặn
-- người đang lưu hợp đồng lâu.
SET LOCAL lock_timeout = '5s';

DO $requires$
DECLARE
  v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['contracts', 'rooms', 'customers'] LOOP
    IF to_regclass('public.' || v_t) IS NULL
       OR (SELECT count(*) FROM pg_attribute a
            WHERE a.attrelid = ('public.' || v_t)::regclass AND NOT a.attisdropped
              AND ((a.attname = 'id' AND a.atttypid = 'uuid'::regtype)
                OR (a.attname = 'organization_id' AND a.atttypid = 'uuid'::regtype))) <> 2 THEN
      RAISE EXCEPTION 'staff_activity_requires_missing: public.% thieu id/organization_id uuid', v_t
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF to_regprocedure('auth.uid()') IS NULL
     OR to_regprocedure('app_private.ie_actor_is_company_owner_v1(uuid,uuid)') IS NULL
     OR to_regprocedure('public.is_super_admin()') IS NULL
     OR to_regprocedure('public.sandbox_org_ids()') IS NULL
     OR to_regclass('public.organization_memberships') IS NULL THEN
    RAISE EXCEPTION 'staff_activity_requires_missing: ham/bang quyen' USING ERRCODE = '55000';
  END IF;
END
$requires$;

-- ---------------------------------------------------------------------------
-- 1. Bảng chỉ thêm. Không khoá ngoại tới organizations/người dùng: ghi dấu không được chờ
--    khoá của bảng khác, và dấu vẫn giữ khi người dùng bị xoá.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.staff_activity_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  table_name text NOT NULL CHECK (table_name IN ('contracts', 'rooms', 'customers')),
  row_id uuid NOT NULL,
  op text NOT NULL CHECK (op IN ('INSERT', 'UPDATE')),
  via_trigger boolean NOT NULL DEFAULT false,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  -- Phút đồng hồ (epoch / 60) của occurred_at: khoá chống ghi dày.
  minute_bucket bigint NOT NULL
);

COMMENT ON TABLE public.staff_activity_events IS
  'Dau thao tac cua nhan vien tren contracts/rooms/customers (ai, bang, dong, INSERT/UPDATE, luc nao). Chi them, khong ghi noi dung dong. Mot nguoi-mot dong-mot phut chi mot dong.';

CREATE UNIQUE INDEX IF NOT EXISTS staff_activity_events_once_per_minute
  ON public.staff_activity_events (actor_id, table_name, row_id, minute_bucket);
CREATE INDEX IF NOT EXISTS staff_activity_events_org_actor_time
  ON public.staff_activity_events (organization_id, actor_id, occurred_at);

ALTER TABLE public.staff_activity_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_activity_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.staff_activity_events_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.staff_activity_events TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Công ty mà người gọi được đọc mọi dòng: vai Chủ công ty của công ty đó, hoặc super
--    admin là thành viên đang hoạt động (cùng vị ngữ với app_private.staff_day_viewer_org_v1).
--    Hàm public vì `authenticated` không có USAGE trên schema app_private (đo 18/12), nên
--    policy không gọi thẳng hàm app_private được. Gói một lần mỗi câu (initplan).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_activity_reader_org_ids_v1()
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
  SELECT COALESCE(array_agg(DISTINCT m.organization_id), '{}'::uuid[])
    FROM public.organization_memberships m
   WHERE m.user_id = (SELECT auth.uid())
     AND m.status = 'ACTIVE'
     AND (app_private.ie_actor_is_company_owner_v1(m.organization_id, m.user_id)
          OR public.is_super_admin());
$fn$;

COMMENT ON FUNCTION public.staff_activity_reader_org_ids_v1() IS
  'Cong ty ma nguoi goi doc duoc moi dong staff_activity_events: Chu cong ty, hoac super admin thanh vien. Dung trong policy.';

REVOKE ALL ON FUNCTION public.staff_activity_reader_org_ids_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.staff_activity_reader_org_ids_v1() TO authenticated;

DO $policies$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'staff_activity_events'
                  AND policyname = 'staff_activity_events_read') THEN
    CREATE POLICY staff_activity_events_read ON public.staff_activity_events
      FOR SELECT TO authenticated
      USING (
        actor_id = (SELECT auth.uid())
        OR organization_id IN (SELECT unnest(public.staff_activity_reader_org_ids_v1()))
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'staff_activity_events'
                  AND policyname = 'staff_activity_events_hide_sandbox_admin') THEN
    CREATE POLICY staff_activity_events_hide_sandbox_admin ON public.staff_activity_events
      AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT COALESCE(public.is_super_admin() AND organization_id = ANY (public.sandbox_org_ids()), false))
      WITH CHECK (NOT COALESCE(public.is_super_admin() AND organization_id = ANY (public.sandbox_org_ids()), false));
  END IF;
END
$policies$;

-- ---------------------------------------------------------------------------
-- 3. Chỉ thêm: chặn sửa, xoá, xoá sạch với mọi vai (kể cả service_role).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.staff_activity_append_only_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $fn$
BEGIN
  RAISE EXCEPTION 'staff_activity_append_only: % bi chan, dau thao tac chi duoc them', TG_OP
    USING ERRCODE = '55000';
END;
$fn$;

REVOKE ALL ON FUNCTION app_private.staff_activity_append_only_v1() FROM PUBLIC, anon, authenticated, service_role;

DO $append_only$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.staff_activity_events'::regclass
                  AND tgname = 'a00_append_only' AND NOT tgisinternal) THEN
    CREATE TRIGGER a00_append_only BEFORE UPDATE OR DELETE ON public.staff_activity_events
      FOR EACH ROW EXECUTE FUNCTION app_private.staff_activity_append_only_v1();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.staff_activity_events'::regclass
                  AND tgname = 'a00_append_only_truncate' AND NOT tgisinternal) THEN
    CREATE TRIGGER a00_append_only_truncate BEFORE TRUNCATE ON public.staff_activity_events
      FOR EACH STATEMENT EXECUTE FUNCTION app_private.staff_activity_append_only_v1();
  END IF;
END
$append_only$;

-- ---------------------------------------------------------------------------
-- 4. Trigger ghi dấu. SECURITY DEFINER vì người thao tác không có quyền INSERT vào bảng dấu.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.staff_activity_capture_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_uid uuid;
  v_at timestamptz := now();
BEGIN
  BEGIN
    v_uid := auth.uid();
    IF v_uid IS NOT NULL AND NEW.organization_id IS NOT NULL AND NEW.id IS NOT NULL THEN
      INSERT INTO public.staff_activity_events
        (organization_id, actor_id, table_name, row_id, op, via_trigger, occurred_at, minute_bucket)
      VALUES
        (NEW.organization_id, v_uid, TG_TABLE_NAME, NEW.id, TG_OP, pg_trigger_depth() > 1, v_at,
         floor(extract(epoch FROM v_at) / 60)::bigint)
      ON CONFLICT (actor_id, table_name, row_id, minute_bucket) DO NOTHING;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Không bao giờ làm hỏng thao tác gốc.
    NULL;
  END;
  RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION app_private.staff_activity_capture_v1() IS
  'AFTER INSERT/UPDATE tren contracts/rooms/customers: ghi mot dong staff_activity_events khi co auth.uid(); nuot moi loi.';

REVOKE ALL ON FUNCTION app_private.staff_activity_capture_v1() FROM PUBLIC, anon, authenticated, service_role;

-- WHEN: đúng hai GUC mà auth.uid() đọc. Không có JWT thì PostgreSQL không xếp sự kiện nào.
DO $triggers$
DECLARE
  v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['contracts', 'rooms', 'customers'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = ('public.' || v_t)::regclass
                    AND tgname = 'zz_staff_activity_capture' AND NOT tgisinternal) THEN
      EXECUTE format(
        'CREATE TRIGGER zz_staff_activity_capture AFTER INSERT OR UPDATE ON public.%I
           FOR EACH ROW
           WHEN (COALESCE(current_setting(''request.jwt.claim.sub'', true), '''') <> ''''
                 OR COALESCE(current_setting(''request.jwt.claims'', true), '''') <> '''')
           EXECUTE FUNCTION app_private.staff_activity_capture_v1()', v_t);
    END IF;
  END LOOP;
END
$triggers$;

-- ---------------------------------------------------------------------------
-- 5. Tự kiểm sau khi tạo.
-- ---------------------------------------------------------------------------
DO $tu_kiem$
BEGIN
  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgname = 'zz_staff_activity_capture' AND NOT t.tgisinternal AND t.tgenabled = 'O'
         AND t.tgfoid = 'app_private.staff_activity_capture_v1()'::regprocedure
         AND t.tgrelid IN ('public.contracts'::regclass, 'public.rooms'::regclass, 'public.customers'::regclass)) <> 3 THEN
    RAISE EXCEPTION 'staff_activity: thieu trigger ghi dau tren ba bang' USING ERRCODE = '55000';
  END IF;
  IF has_table_privilege('authenticated', 'public.staff_activity_events', 'INSERT')
     OR has_table_privilege('authenticated', 'public.staff_activity_events', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.staff_activity_events', 'DELETE')
     OR has_table_privilege('anon', 'public.staff_activity_events', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.staff_activity_events', 'SELECT')
     OR has_function_privilege('authenticated', 'app_private.staff_activity_capture_v1()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.staff_activity_reader_org_ids_v1()', 'EXECUTE') THEN
    RAISE EXCEPTION 'staff_activity: quyen sau khi tao khong dung' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
