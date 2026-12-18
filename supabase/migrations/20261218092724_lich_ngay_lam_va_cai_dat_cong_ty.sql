-- =============================================================================
-- Lịch ngày làm dùng chung + cài đặt công việc của công ty (dự án «việc tự sinh vào Hôm nay», đợt 1).
--
-- 1. LỊCH NGÀY LÀM (ba hàm, không cần JWT, dùng được dưới cron):
--    app_private.org_is_workday_v1(org, ngày)    Chủ nhật hoặc ngày lễ của công ty ⇒ false.
--    app_private.org_next_workday_v1(org, ngày)  ngày làm đầu tiên từ ngày đó trở đi.
--    app_private.staff_on_leave_v1(người, ngày)  có phép ĐÃ DUYỆT ngày đó.
--    Cùng luật với app_private.vn_workdays_for_org_v1 (thân production đọc 18/12/2026, md5
--    68a7c7f31b10a46cd779d8115c35c70d): ngày lễ lọc theo `salary_holidays.organization_id`, KHÔNG theo
--    `user_id` (hai cột lệch nhau là bẫy đã ghi). Không sửa vn_workdays_for_org_v1, vn_workdays và
--    src/lib/v5Calendar.ts.
--    Phép: bảng `salary_attendance_day` (approve_leave / approve_leave_batch / request_paid_leave_range
--    cùng ghi), một dòng mỗi người mỗi ngày, trạng thái `leave_approved`. Không có phép nửa ngày.
--
-- 2. CÀI ĐẶT CÔNG VIỆC CỦA CÔNG TY: bảng `org_work_settings` (một dòng mỗi công ty, chỉ giữ khoá chủ đã
--    đổi) + `org_work_setting_events` (chỉ thêm). Giá trị dùng = mặc định ⊕ khoá đã đổi; mọi công tắc
--    `flags.*` mặc định TẮT. RPC `get_org_work_settings_v1` (thành viên công ty đọc),
--    `set_org_work_settings_v1` (chỉ chủ công ty, kiểm kiểu từng khoá, sai phiên bản ⇒ PT409).
--    Hàm chạy dưới cron đọc qua `app_private.org_work_settings_effective_v1` / `org_work_flag_v1`.
--
-- Không đổi hàm nào đang chạy. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, ACL khẳng định lại.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
BEGIN
  IF to_regclass('public.salary_holidays') IS NULL
    OR to_regclass('public.salary_attendance_day') IS NULL
    OR to_regclass('public.organization_memberships') IS NULL
    OR to_regclass('public.organizations') IS NULL
    OR to_regprocedure('app_private.ie_actor_is_company_owner_v1(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'lich_ngay_lam_requires_missing' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Lịch ngày làm
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.org_is_workday_v1(p_org uuid, p_day date)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT CASE
    WHEN p_day IS NULL THEN NULL
    ELSE EXTRACT(dow FROM p_day) <> 0
      AND NOT EXISTS (
        SELECT 1 FROM public.salary_holidays h
        WHERE h.organization_id = p_org AND h.holiday_date = p_day)
  END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.org_next_workday_v1(p_org uuid, p_day date)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_day date := p_day;
BEGIN
  IF p_day IS NULL THEN
    RETURN NULL;
  END IF;
  -- Một năm là đủ: lịch nào cả năm không có ngày làm là dữ liệu hỏng, trả NULL cho nơi gọi tự xử.
  FOR i IN 0 .. 366 LOOP
    IF app_private.org_is_workday_v1(p_org, v_day) THEN
      RETURN v_day;
    END IF;
    v_day := v_day + 1;
  END LOOP;
  RETURN NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION app_private.staff_on_leave_v1(p_user uuid, p_day date)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.salary_attendance_day a
    WHERE a.user_id = p_user AND a.work_date = p_day AND a.status = 'leave_approved');
$fn$;

REVOKE ALL ON FUNCTION app_private.org_is_workday_v1(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.org_next_workday_v1(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.staff_on_leave_v1(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.org_is_workday_v1(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.org_next_workday_v1(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.staff_on_leave_v1(uuid, date) TO service_role;

-- Thành viên đang hiệu lực của công ty (cùng điều kiện với ie_actor_is_company_owner_v1).
CREATE OR REPLACE FUNCTION app_private.org_active_member_v1(p_org uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT p_org IS NOT NULL AND p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.organization_memberships m
    WHERE m.organization_id = p_org AND m.user_id = p_user AND m.status = 'ACTIVE'
      AND COALESCE(m.valid_from, '-infinity'::timestamptz) <= now()
      AND (m.valid_to IS NULL OR m.valid_to > now()));
$fn$;
REVOKE ALL ON FUNCTION app_private.org_active_member_v1(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.org_active_member_v1(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Cài đặt công việc của công ty
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_work_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id),
  -- Chỉ các khoá chủ đã đổi. Giá trị dùng = mặc định ⊕ settings (xem org_work_settings_effective_v1).
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  -- 0 = chưa đổi lần nào (dòng giữ chỗ do lần ghi đầu tạo trong cùng giao dịch).
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_by uuid NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.org_work_setting_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  actor uuid NULL,
  version bigint NOT NULL,
  patch jsonb NOT NULL,
  before_settings jsonb NOT NULL,
  after_settings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_work_setting_events_org_idx
  ON public.org_work_setting_events (organization_id, created_at DESC);

-- Chỉ ghi qua RPC SECURITY DEFINER. Web không đọc/ghi thẳng.
ALTER TABLE public.org_work_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_work_setting_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_work_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.org_work_setting_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.org_work_settings FROM service_role;
REVOKE ALL ON public.org_work_setting_events FROM service_role;
GRANT SELECT ON public.org_work_settings TO service_role;
GRANT SELECT ON public.org_work_setting_events TO service_role;

-- Mặc định (kế hoạch mục 5.3). Thêm khoá cho đợt sau thì sửa hàm này bằng migration mới.
CREATE OR REPLACE FUNCTION app_private.org_work_settings_defaults_v1()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $fn$
  SELECT jsonb_build_object(
    'flags', jsonb_build_object(
      'autogen', false,
      'inspection_jobs', false,
      'postpone', false,
      'renewal_ask', false,
      'overdue_close', false,
      'turnover', false,
      'decor', false,
      'decor_backlog', false,
      'sale_info', false,
      'cleaning_portal', false,
      'ai_review', false),
    'renewal_ask_day', 10,
    'renewal_ask_overrides', jsonb_build_object('2027-02', '2027-02-15'),
    'postpone_max', 3,
    'postpone_window_days', 5,
    'overdue_close_days', 3,
    'cleaning_days', 1,
    'decor_days', 2,
    'repair_days', 2,
    'decor_mode', NULL,
    'decor_user_id', NULL,
    'decor_capacity_per_person_day', 2,
    'sale_info_same_day', true);
$fn$;

-- Gộp mặc định với khoá đã đổi: khoá thường thay nguyên giá trị, `flags` gộp từng công tắc.
CREATE OR REPLACE FUNCTION app_private.org_work_settings_merge_v1(p_stored jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, app_private
AS $fn$
  SELECT (d || (COALESCE(p_stored, '{}'::jsonb) - 'flags'))
         || jsonb_build_object('flags',
              (d->'flags') || CASE WHEN jsonb_typeof(p_stored->'flags') = 'object'
                                   THEN p_stored->'flags' ELSE '{}'::jsonb END)
  FROM (SELECT app_private.org_work_settings_defaults_v1() AS d) x;
$fn$;

-- Cho hàm chạy dưới cron (không có auth.uid()).
CREATE OR REPLACE FUNCTION app_private.org_work_settings_effective_v1(p_org uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
  SELECT app_private.org_work_settings_merge_v1(
    (SELECT s.settings FROM public.org_work_settings s WHERE s.organization_id = p_org));
$fn$;

CREATE OR REPLACE FUNCTION app_private.org_work_flag_v1(p_org uuid, p_flag text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
  SELECT COALESCE((app_private.org_work_settings_effective_v1(p_org)->'flags'->>p_flag)::boolean, false);
$fn$;

-- Kiểm kiểu từng khoá của bản vá. null ⇒ bỏ khoá đã đổi (về mặc định). Khoá lạ ⇒ từ chối.
CREATE OR REPLACE FUNCTION app_private.org_work_settings_check_patch_v1(p_org uuid, p_patch jsonb)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_key text;
  v_val jsonb;
  v_flag text;
  v_fval jsonb;
  v_month text;
  v_day jsonb;
  v_date date;
  v_int_ranges constant jsonb := jsonb_build_object(
    'renewal_ask_day', jsonb_build_array(1, 28),
    'postpone_max', jsonb_build_array(1, 10),
    'postpone_window_days', jsonb_build_array(1, 30),
    'overdue_close_days', jsonb_build_array(1, 30),
    'cleaning_days', jsonb_build_array(1, 14),
    'decor_days', jsonb_build_array(1, 14),
    'repair_days', jsonb_build_array(1, 30),
    'decor_capacity_per_person_day', jsonb_build_array(1, 10));
  v_flags constant jsonb := app_private.org_work_settings_defaults_v1()->'flags';
BEGIN
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' OR p_patch = '{}'::jsonb THEN
    RAISE EXCEPTION 'Bản sửa cài đặt phải là một đối tượng có ít nhất một khoá'
      USING ERRCODE = '22023', HINT = 'org_settings_invalid';
  END IF;
  FOR v_key, v_val IN SELECT key, value FROM jsonb_each(p_patch) LOOP
    IF jsonb_typeof(v_val) = 'null' AND v_key <> 'flags' THEN
      CONTINUE; -- về mặc định
    END IF;
    IF v_key = 'flags' THEN
      IF jsonb_typeof(v_val) <> 'object' THEN
        RAISE EXCEPTION 'Khoá flags phải là đối tượng' USING ERRCODE = '22023', HINT = 'org_settings_invalid';
      END IF;
      FOR v_flag, v_fval IN SELECT key, value FROM jsonb_each(v_val) LOOP
        IF NOT (v_flags ? v_flag) THEN
          RAISE EXCEPTION 'Công tắc lạ: flags.%', v_flag USING ERRCODE = '22023', HINT = 'org_settings_invalid';
        END IF;
        IF jsonb_typeof(v_fval) NOT IN ('boolean', 'null') THEN
          RAISE EXCEPTION 'flags.% phải là true/false', v_flag USING ERRCODE = '22023', HINT = 'org_settings_invalid';
        END IF;
      END LOOP;
    ELSIF v_int_ranges ? v_key THEN
      IF jsonb_typeof(v_val) <> 'number' OR (v_val #>> '{}')::numeric <> trunc((v_val #>> '{}')::numeric)
        OR (v_val #>> '{}')::numeric < (v_int_ranges->v_key->>0)::numeric
        OR (v_val #>> '{}')::numeric > (v_int_ranges->v_key->>1)::numeric THEN
        RAISE EXCEPTION '% phải là số nguyên từ % đến %', v_key, v_int_ranges->v_key->>0, v_int_ranges->v_key->>1
          USING ERRCODE = '22023', HINT = 'org_settings_invalid';
      END IF;
    ELSIF v_key = 'renewal_ask_overrides' THEN
      IF jsonb_typeof(v_val) <> 'object' THEN
        RAISE EXCEPTION 'renewal_ask_overrides phải là đối tượng tháng → ngày' USING ERRCODE = '22023', HINT = 'org_settings_invalid';
      END IF;
      FOR v_month, v_day IN SELECT key, value FROM jsonb_each(v_val) LOOP
        IF v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' OR jsonb_typeof(v_day) <> 'string'
          OR (v_day #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
          RAISE EXCEPTION 'renewal_ask_overrides.% phải là ngày dạng YYYY-MM-DD', v_month
            USING ERRCODE = '22023', HINT = 'org_settings_invalid';
        END IF;
        BEGIN
          v_date := (v_day #>> '{}')::date;
        EXCEPTION WHEN others THEN
          RAISE EXCEPTION 'renewal_ask_overrides.% không phải ngày có thật', v_month
            USING ERRCODE = '22023', HINT = 'org_settings_invalid';
        END;
        IF to_char(v_date, 'YYYY-MM') <> v_month THEN
          RAISE EXCEPTION 'renewal_ask_overrides.% phải là một ngày trong tháng đó', v_month
            USING ERRCODE = '22023', HINT = 'org_settings_invalid';
        END IF;
      END LOOP;
    ELSIF v_key = 'decor_mode' THEN
      IF jsonb_typeof(v_val) <> 'string' OR (v_val #>> '{}') NOT IN ('SINGLE', 'BUILDING_MANAGER') THEN
        RAISE EXCEPTION 'decor_mode chỉ nhận SINGLE hoặc BUILDING_MANAGER' USING ERRCODE = '22023', HINT = 'org_settings_invalid';
      END IF;
    ELSIF v_key = 'decor_user_id' THEN
      IF jsonb_typeof(v_val) <> 'string'
        OR (v_val #>> '{}') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        OR NOT app_private.org_active_member_v1(p_org, (v_val #>> '{}')::uuid) THEN
        RAISE EXCEPTION 'decor_user_id phải là một thành viên đang làm của công ty' USING ERRCODE = '22023', HINT = 'org_settings_invalid';
      END IF;
    ELSIF v_key = 'sale_info_same_day' THEN
      IF jsonb_typeof(v_val) <> 'boolean' THEN
        RAISE EXCEPTION 'sale_info_same_day phải là true/false' USING ERRCODE = '22023', HINT = 'org_settings_invalid';
      END IF;
    ELSE
      RAISE EXCEPTION 'Khoá cài đặt lạ: %', v_key USING ERRCODE = '22023', HINT = 'org_settings_invalid';
    END IF;
  END LOOP;
END;
$fn$;

REVOKE ALL ON FUNCTION app_private.org_work_settings_defaults_v1() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.org_work_settings_merge_v1(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.org_work_settings_effective_v1(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.org_work_flag_v1(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.org_work_settings_check_patch_v1(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.org_work_settings_defaults_v1() TO service_role;
GRANT EXECUTE ON FUNCTION app_private.org_work_settings_merge_v1(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.org_work_settings_effective_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.org_work_flag_v1(uuid, text) TO service_role;

-- Đọc: thành viên đang làm của công ty (nhân viên cũng cần biết công tắc nào đang bật).
CREATE OR REPLACE FUNCTION public.get_org_work_settings_v1(p_org uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.org_work_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR p_org IS NULL OR NOT app_private.org_active_member_v1(p_org, v_uid) THEN
    RAISE EXCEPTION 'Không có quyền xem cài đặt của công ty này' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM public.org_work_settings s WHERE s.organization_id = p_org;
  RETURN jsonb_build_object(
    'organization_id', p_org,
    'version', COALESCE(v_row.version, 0),
    'settings', app_private.org_work_settings_merge_v1(v_row.settings),
    'overrides', COALESCE(v_row.settings, '{}'::jsonb),
    'updated_at', v_row.updated_at,
    'can_edit', app_private.ie_actor_is_company_owner_v1(p_org, v_uid));
END;
$fn$;

-- Ghi: chỉ chủ công ty. Sai phiên bản ⇒ PT409, không ghi gì.
CREATE OR REPLACE FUNCTION public.set_org_work_settings_v1(p_org uuid, p_patch jsonb, p_expected_version bigint)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.org_work_settings%ROWTYPE;
  v_stored jsonb;
  v_flags jsonb;
  v_key text;
  v_val jsonb;
BEGIN
  IF v_uid IS NULL OR p_org IS NULL OR NOT app_private.ie_actor_is_company_owner_v1(p_org, v_uid) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty được đổi cài đặt công việc' USING ERRCODE = '42501';
  END IF;
  IF p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Thiếu phiên bản đang xem' USING ERRCODE = '22023', HINT = 'org_settings_invalid';
  END IF;
  PERFORM app_private.org_work_settings_check_patch_v1(p_org, p_patch);

  INSERT INTO public.org_work_settings (organization_id) VALUES (p_org) ON CONFLICT (organization_id) DO NOTHING;
  SELECT * INTO STRICT v_row FROM public.org_work_settings s WHERE s.organization_id = p_org FOR UPDATE;
  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Cài đặt vừa được đổi ở nơi khác — tải lại rồi sửa tiếp'
      USING ERRCODE = 'PT409', HINT = 'org_settings_stale',
            DETAIL = format('version %s, expected %s', v_row.version, p_expected_version);
  END IF;

  v_stored := v_row.settings;
  FOR v_key, v_val IN SELECT key, value FROM jsonb_each(p_patch) LOOP
    IF v_key = 'flags' THEN
      v_flags := CASE WHEN jsonb_typeof(v_stored->'flags') = 'object' THEN v_stored->'flags' ELSE '{}'::jsonb END;
      v_flags := (v_flags || jsonb_strip_nulls(v_val))
        - ARRAY(SELECT f.key FROM jsonb_each(v_val) f WHERE jsonb_typeof(f.value) = 'null');
      v_stored := CASE WHEN v_flags = '{}'::jsonb THEN v_stored - 'flags'
                       ELSE v_stored || jsonb_build_object('flags', v_flags) END;
    ELSIF jsonb_typeof(v_val) = 'null' THEN
      v_stored := v_stored - v_key;
    ELSE
      v_stored := v_stored || jsonb_build_object(v_key, v_val);
    END IF;
  END LOOP;

  UPDATE public.org_work_settings s
     SET settings = v_stored, version = v_row.version + 1, updated_by = v_uid, updated_at = now()
   WHERE s.organization_id = p_org;
  INSERT INTO public.org_work_setting_events (organization_id, actor, version, patch, before_settings, after_settings)
  VALUES (p_org, v_uid, v_row.version + 1, p_patch, v_row.settings, v_stored);

  RETURN jsonb_build_object(
    'organization_id', p_org,
    'version', v_row.version + 1,
    'settings', app_private.org_work_settings_merge_v1(v_stored),
    'overrides', v_stored);
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_org_work_settings_v1(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_org_work_settings_v1(uuid, jsonb, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_work_settings_v1(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_org_work_settings_v1(uuid, jsonb, bigint) TO authenticated, service_role;

COMMIT;
