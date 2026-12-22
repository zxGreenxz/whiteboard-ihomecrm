-- Chốt công ty cho 39 bảng còn để trống organization_id, để người dùng thêm dữ liệu không làm main đỏ nữa.
--
-- TRIỆU CHỨNG: gate measure-org-leak đỏ trên main mỗi khi có dòng organization_id NULL ở bảng chưa khai (#683 vá một bảng).
--   Đo production 22/12/2026: 88 bảng public còn cho để trống cột này, 39 bảng trong đó không có trigger điền và không khai.
-- GỐC: đường ghi quên khai công ty không báo lỗi. Policy <bảng>_org_boundary có nhánh "organization_id IS NULL" nên dòng đó
--   qua ranh giới của mọi công ty, và chỉ lộ ra khi gate đếm dòng.
-- ĐƯỜNG GHI QUÊN KHAI (dò hàm SQL mọi schema, web, edge, worker, script): _chung_building (toà ảo đầu tiên của người nhận hoặc
--   giao tiền), propose_reconciliation (đối soát sổ quỹ), handle_new_user (tài khoản mới), màn Loại công việc khi người tạo thuộc
--   nhiều công ty, demo_reset, và hai hàm chưa nơi nào gọi (generate_next_code, log_issue_status_change).
--
-- LÀM GÌ
--   1. 33 bảng, cộng building_utility_accounts và job_types: trigger autofill_org_strict (suy từ bảng cha hoặc từ người thuộc đúng
--      một công ty, không suy được thì báo lỗi), cột NOT NULL, ranh giới bỏ nhánh NULL. Cùng khuôn với 20261011042329.
--      buildings: trigger này chạy sau buildings_t1_nguoi_dung_ten_theo_cong_ty, nên toà ảo do _chung_building tạo vẫn đứng tên
--      người gọi như trước. Chạy trước thì toà đổi sang đứng tên chủ công ty, _chung_building tìm lại theo người gọi không thấy
--      và tạo thêm một toà ở mỗi lần bàn giao tiền của tài khoản demo.
--   2. org_building_owner_v1 không đếm toà ảo "Chung" đó. Trước đây toà này trống công ty nên không được đếm; nay có công ty mà
--      vẫn đếm thì công ty có hai người đứng tên, hàm trả NULL và trang phòng trống mất chủ cài đặt.
--   3. profiles, super_admins, subscription_plans, demo_reset_log, demo_reset_tables: để trống là đúng, khai vào org_null_is_global.
--      Không tự điền công ty cho hồ sơ: hồ sơ theo người, gắn một công ty thì người đó đổi công ty sẽ không đọc được chính mình.
--   Không đụng personal_transactions: sổ này riêng tư theo chủ sổ (thiết kế 05/10/2026), miễn trừ còn hạn tới 05/01/2027.
-- LÙI LẠI: với 35 bảng ở mục 1, ALTER COLUMN organization_id DROP NOT NULL và DROP TRIGGER trg_autofill_org_strict (trừ
--   building_utility_accounts, trigger ở đó là của #683). Người dùng web vẫn không ghi được dòng thiếu công ty cho tới khi
--   ALTER POLICY <bảng>_org_boundary thêm lại "organization_id IS NULL OR" ở đầu USING và WITH CHECK. Nhánh đó làm lộ dòng cho
--   mọi công ty, chỉ mở khi buộc phải. org_building_owner_v1: thân ở 20261125034429. Xoá 5 dòng khai.
--   job_types: tạo lại trigger và hàm từ 20260915153133.
-- CHẠY LẠI: vô hại. Mỗi bước đặt về cùng một trạng thái.

BEGIN;

-- Không giành được khoá trong 2 giây, hoặc máy chủ khựng quá 15 giây, thì dừng và chạy lại sau; không bắt người dùng chờ lâu.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

-- 1. Bảng dữ liệu của công ty: không còn đường nào sinh dòng thiếu công ty.
DO $bang$
DECLARE
  ds constant text[] := ARRAY[
    'account_shared_users', 'ai_copilot_entitlements', 'ai_write_audit', 'asset_categories', 'authorization_audit_events',
    'cashbook_reconciliations', 'code_sequences', 'departments', 'expenses', 'issue_categories', 'issue_comments',
    'issue_phase_history', 'issue_status_history', 'issues', 'notification_logs', 'notification_templates',
    'phase_transitions', 'profit_allocations', 'profit_manager_allocations', 'salary_shield_seed', 'scheduled_jobs',
    'signature_templates', 'sla_configs', 'suppliers', 'task_flows', 'task_phases', 'task_types', 'team_members', 'teams',
    'user_roles', 'building_utility_accounts', 'job_types', 'roles', 'staff_assignments', 'buildings'
  ];
  c_strict constant regprocedure := 'app_private.autofill_org_strict()'::regprocedure;
  c_bien   constant text := '(SELECT public.is_super_admin()) OR organization_id IN (SELECT unnest(public.my_org_ids()))';
  b        text;
  v_oid    regclass;
  v_ranh   text;
  v_trong  bigint;
  v_sot    text[] := '{}';
BEGIN
  FOREACH b IN ARRAY ds LOOP
    v_oid := format('public.%I', b)::regclass;
    v_ranh := b || '_org_boundary';

    -- Từ roles trở đi là bảng mà mọi phép kiểm quyền đều đọc, nên để cuối cho thời gian khoá ngắn. Khoá buildings trước vì
    -- phần lớn truy vấn đang chạy cũng giữ buildings rồi mới đọc hai bảng kia; đi ngược thứ tự đó dễ khoá chéo.
    IF b = 'roles' THEN
      LOCK TABLE public.buildings, public.staff_assignments, public.roles IN ACCESS EXCLUSIVE MODE;
    END IF;

    -- Dừng thay vì đoán công ty. Production 22/12/2026: 0 dòng trống ở cả 35 bảng.
    EXECUTE format('SELECT count(*) FROM public.%I WHERE organization_id IS NULL', b) INTO v_trong;
    IF v_trong > 0 THEN
      RAISE EXCEPTION 'chot_cong_ty: public.% còn % dòng thiếu công ty, phải gán đúng công ty trước', b, v_trong
        USING ERRCODE = '23502';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = v_oid AND tgfoid = c_strict AND NOT tgisinternal) THEN
      EXECUTE format('CREATE TRIGGER trg_autofill_org_strict BEFORE INSERT ON public.%I '
                     'FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict()', b);
    END IF;

    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN organization_id SET NOT NULL', b);

    -- Database dựng lại từ đầu chưa có policy này ở roles, nên thiếu thì tạo.
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = v_oid AND polname = v_ranh) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s) WITH CHECK (%s)', v_ranh, b, c_bien, c_bien);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (%s) WITH CHECK (%s)',
                     v_ranh, b, c_bien, c_bien);
    END IF;
  END LOOP;

  -- Nghiệm thu: đọc lại catalog, không tin các nhánh ở trên.
  FOREACH b IN ARRAY ds LOOP
    v_oid := format('public.%I', b)::regclass;
    IF NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid = v_oid AND attname = 'organization_id')
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = v_oid AND tgfoid = c_strict AND tgenabled = 'O')
       OR NOT EXISTS (SELECT 1 FROM pg_policy
                       WHERE polrelid = v_oid AND polname = b || '_org_boundary' AND NOT polpermissive AND polcmd = '*'
                         AND pg_get_expr(polqual, polrelid) ~ 'my_org_ids' AND pg_get_expr(polwithcheck, polrelid) ~ 'my_org_ids'
                         AND concat(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) !~* 'organization_id IS NULL')
    THEN
      v_sot := v_sot || b;
    END IF;
  END LOOP;
  IF v_sot <> '{}' THEN
    RAISE EXCEPTION 'chot_cong_ty: chưa chốt đủ ở %', v_sot;
  END IF;
END
$bang$;

-- job_types: trigger cũ để trống khi người tạo thuộc nhiều công ty. autofill_org_strict ở trên đã thay phần việc của nó.
DROP TRIGGER IF EXISTS job_types_set_organization_id ON public.job_types;
DROP FUNCTION IF EXISTS public.set_organization_id_from_membership();

-- 2. Toà ảo "Chung" đứng tên người bàn giao tiền, không nói lên ai đứng tên công ty. Phần còn lại giữ nguyên thân cũ.
CREATE OR REPLACE FUNCTION app_private.org_building_owner_v1(p_org uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app_private AS $fn$
  SELECT CASE WHEN count(DISTINCT b.user_id)=1 THEN (array_agg(DISTINCT b.user_id))[1] END
  FROM public.buildings b
  WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT (b.is_virtual AND b.name='Chung')
$fn$;

COMMENT ON FUNCTION app_private.org_building_owner_v1(uuid) IS
  'Người đứng tên chung của mọi toà sống trong công ty, không tính toà ảo "Chung" do _chung_building tạo; NULL nếu chưa có toà hoặc lẫn nhiều người. Là chủ cài đặt chung (public_room_settings, hotline, chính sách sale) của trang Sale công ty và người đứng tên mặc định của toà mới.';

REVOKE ALL ON FUNCTION app_private.org_building_owner_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3. Bảng mà để trống là đúng: khai kèm số đo. Sổ khai do 20260809020000 tạo; database dựng lại từ đầu thì chưa có.
CREATE TABLE IF NOT EXISTS app_private.org_null_is_global (
  table_name  text PRIMARY KEY,
  reason      text NOT NULL,
  decided_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app_private.org_null_is_global (table_name, reason, decided_by) VALUES
  ('profiles',
   'Hồ sơ là của người, không của công ty: tạo ra trước khi người đó vào công ty nào, và một người có thể ở hai công ty hoặc đổi công ty. Quyền đọc theo người: chính họ, người cùng phân công hoặc cùng đội, super admin. Đo production 22/12/2026: 0/12 hồ sơ trống.',
   'phien-22-12-2026'),
  ('super_admins',
   'Quyền quản trị cả hệ thống, không thuộc công ty nào. Chỉ super admin đọc và ghi. Đo production 22/12/2026: 1 dòng, không đường ghi nào trong web, edge hay hàm SQL.',
   'phien-22-12-2026'),
  ('subscription_plans',
   'Danh mục gói cước của nền tảng: mọi công ty cùng đọc, chỉ super admin ghi. Đo production 22/12/2026: 0 dòng.',
   'phien-22-12-2026'),
  ('demo_reset_log',
   'Nhật ký đặt lại dữ liệu mẫu, cùng loại với cron_runs. Không policy nào cho người dùng đọc. Đo production 22/12/2026: 8 dòng, demo_reset() ghi không kèm công ty.',
   'phien-22-12-2026'),
  ('demo_reset_tables',
   'Danh sách bảng mà demo_reset() khôi phục, là cấu hình của hàm. Không policy nào cho người dùng đọc. Đo production 22/12/2026: 51 dòng.',
   'phien-22-12-2026')
ON CONFLICT (table_name) DO UPDATE SET reason = EXCLUDED.reason, decided_by = EXCLUDED.decided_by;

COMMIT;
