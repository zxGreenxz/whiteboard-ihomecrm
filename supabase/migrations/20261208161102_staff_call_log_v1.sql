-- Nhật ký cuộc gọi từ máy nhân viên (app «iHome Gateway», cùng cổng nhận `gps-checkin-ingest`).
--
-- MÔ HÌNH. Máy đã ghép điểm danh gửi thêm sự kiện `call.log`: giờ bắt đầu, loại (đến/đi/nhỡ/
-- từ chối/…), thời lượng và số điện thoại của từng cuộc gọi trong nhật ký máy. Không ghi âm,
-- không tên danh bạ. Máy chỉ gửi khi công ty BẬT (bảng `staff_call_log_settings`, mặc định tắt)
-- VÀ người cầm máy tự bật + cấp quyền trong app. Máy chủ không tin gói: tổ chức và người lấy từ
-- dòng máy đã ghép, như `gps_checkin_ingest_v1`.
--
-- BỐ TRÍ BẢNG. Hai bảng trong `app_private`, bật RLS, không policy, thu hết quyền — cùng tiền lệ
-- `gps_checkin_*`. Mọi đọc/ghi đi qua hàm dưới đây, hàm nào cũng tự kiểm quyền.
--
-- QUYỀN XEM. Theo đúng cổng của Điểm danh: xem một người qua `staff_day_can_view_v1`; xem cả
-- công ty khi `staff_day_viewer_org_v1` cho qua (Chủ công ty/super admin thành viên); người khác
-- chỉ thấy của chính mình. Dữ liệu đọc ra luôn lọc theo `organization_id` của dòng.
--
-- CÀI ĐẶT GỬI XUỐNG MÁY. `gps_checkin_device_settings_v1` dựng lại từ thân đang chạy trên
-- production (md5 2d5f6f42d8b1092252ea5e9e37392964, trùng thân ở 20261109042309), chỉ thêm khoá
-- `callLog: {enabled}`. Chữ ký, kiểu trả về, STABLE, SECURITY DEFINER, search_path giữ nguyên.
-- App iPhone và app Android cũ bỏ qua khoá lạ trong `settings` (đã đọc mã hai app).
--
-- KHỐI `device` (location.ping/device.state) có thể mang thêm `callLog`: hàm nhận hiện hành chỉ
-- gộp `state || device`, không lọc khoá, nên không phải sửa.
--
-- CHƯA LÀM (đợt sau): khớp số với khách, dọn theo hạn lưu, ghi âm.
--
-- Không DROP. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, ACL khẳng định lại.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
DECLARE
  v_md5 text;
BEGIN
  IF to_regclass('app_private.gps_checkin_devices') IS NULL
    OR to_regclass('app_private.gps_checkin_settings') IS NULL
    OR to_regprocedure('app_private.gps_checkin_device_settings_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.gps_checkin_applies_v1(uuid,uuid,timestamp with time zone)') IS NULL
    OR to_regprocedure('app_private.staff_day_can_view_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.staff_day_viewer_org_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.staff_day_user_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.staff_day_member_ids_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.v5_salary_org_of_user_v1(uuid)') IS NULL
    OR to_regprocedure('public.phone_digits(text)') IS NULL
    OR to_regprocedure('public.vn_local_date(timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'staff_call_log_requires_missing';
  END IF;

  -- Thân hàm cài đặt phải là bản production trước đợt này hoặc chính bản của file này; thân khác
  -- nghĩa là có migration khác vừa thay hàm, chép đè sẽ gỡ mất thay đổi đó.
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5
  FROM pg_proc p
  WHERE p.oid = 'app_private.gps_checkin_device_settings_v1(uuid,uuid)'::regprocedure;
  IF v_md5 NOT IN ('2d5f6f42d8b1092252ea5e9e37392964', 'a322e49e12ad3e7dae125bbd3df09d3d') THEN
    RAISE EXCEPTION 'staff_call_log_device_settings_drifted: %', v_md5;
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Bảng.
-- ---------------------------------------------------------------------------
-- Một dòng mỗi công ty; không có dòng nghĩa là đang tắt.
CREATE TABLE IF NOT EXISTS app_private.staff_call_log_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS app_private.staff_call_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_ref uuid NOT NULL REFERENCES app_private.gps_checkin_devices(id) ON DELETE CASCADE,
  external_id text NOT NULL CHECK (external_id ~ '^[0-9a-f]{64}$'),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  started_at timestamptz NOT NULL,
  call_type text NOT NULL CHECK (call_type IN (
    'incoming', 'outgoing', 'missed', 'rejected', 'blocked', 'voicemail', 'answered_elsewhere', 'other'
  )),
  duration_sec integer NOT NULL CHECK (duration_sec BETWEEN 0 AND 86400),
  -- Số đúng như máy báo (ASCII in được, 1–64 ký tự); máy giấu số thì NULL.
  phone_number text CHECK (phone_number IS NULL OR phone_number ~ '^[ -~]{1,64}$'),
  -- Số đã chuẩn hoá bằng `public.phone_digits` (chỉ chữ số, 84… → 0…) để sau này khớp khách.
  phone_digits text CHECK (phone_digits IS NULL OR phone_digits ~ '^[0-9]{1,64}$'),
  recorded_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT staff_call_logs_external_uq UNIQUE (device_ref, external_id)
);

CREATE INDEX IF NOT EXISTS staff_call_logs_user_started_idx
  ON app_private.staff_call_logs (organization_id, user_id, started_at DESC);

CREATE INDEX IF NOT EXISTS staff_call_logs_device_received_idx
  ON app_private.staff_call_logs (device_ref, received_at);

ALTER TABLE app_private.staff_call_log_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.staff_call_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app_private.staff_call_log_settings FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE app_private.staff_call_logs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE app_private.staff_call_logs_id_seq FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE app_private.staff_call_log_settings IS
  'Cong tac thu nhat ky cuoc goi tu may nhan vien, mot dong moi cong ty; khong co dong la dang tat.';
COMMENT ON TABLE app_private.staff_call_logs IS
  'Nhat ky cuoc goi may nhan vien gui ve (so, gio, loai, thoi luong); khong ghi am, khong ten danh ba.';

-- ---------------------------------------------------------------------------
-- 2. Công tắc của công ty.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.staff_call_log_enabled_v1(p_org uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
  SELECT COALESCE((
    SELECT s.enabled
    FROM app_private.staff_call_log_settings s
    WHERE s.organization_id = p_org
  ), false);
$fn$;

COMMENT ON FUNCTION app_private.staff_call_log_enabled_v1(uuid) IS
  'Cong ty co dang bat thu nhat ky cuoc goi khong; nguoi goi da kiem quyen.';

-- ---------------------------------------------------------------------------
-- 3. Cài đặt gửi xuống máy: thân production + khoá `callLog`.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.gps_checkin_device_settings_v1(p_org uuid, p_user uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
  WITH cfg AS (
    SELECT s.*
    FROM app_private.gps_checkin_settings s
    WHERE s.organization_id = p_org
    ORDER BY s.version DESC
    LIMIT 1
  ),
  today AS (SELECT public.vn_local_date(now()) AS d)
  SELECT jsonb_build_object(
    'version', COALESCE(c.version, 0),
    'enabled', COALESCE(c.enabled, false),
    'applies', app_private.gps_checkin_applies_v1(p_org, p_user, now()),
    'intervalMin', COALESCE(c.interval_min, 30),
    'toleranceMin', COALESCE(c.late_tolerance_min, 10),
    'windows', COALESCE((SELECT jsonb_agg(jsonb_build_array(w->>'from', w->>'to'))
                         FROM jsonb_array_elements(c.windows) w), '[]'::jsonb),
    'skipSunday', COALESCE(c.skip_sunday, true),
    'offDates', COALESCE((
      SELECT jsonb_agg(off_day ORDER BY off_day)
      FROM (
        SELECT h.holiday_date AS off_day
        FROM public.salary_holidays h, today
        WHERE h.organization_id = p_org
          AND COALESCE(c.skip_holidays, true)
          AND h.holiday_date BETWEEN today.d AND today.d + 14
        UNION
        SELECT sad.work_date
        FROM public.salary_attendance_day sad, today
        WHERE sad.user_id = p_user
          AND sad.status = 'leave_approved'
          AND COALESCE(c.skip_approved_leave, true)
          AND sad.work_date BETWEEN today.d AND today.d + 14
      ) off_days
    ), '[]'::jsonb),
    'tz', 'Asia/Ho_Chi_Minh',
    'serverNow', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    -- Nhật ký cuộc gọi (20261208161102): app thấy thiếu khoá này thì coi như máy chủ chưa hỗ trợ.
    'callLog', jsonb_build_object('enabled', app_private.staff_call_log_enabled_v1(p_org))
  )
  FROM (SELECT 1) one
  LEFT JOIN cfg c ON true;
$fn$;

COMMENT ON FUNCTION app_private.gps_checkin_device_settings_v1(uuid, uuid) IS
  'Cai dat gui xuong may theo tung nguoi; nguoi goi da xac thuc thiet bi.';

-- ---------------------------------------------------------------------------
-- 4. Cổng nhận `call.log` (chỉ edge gps-checkin-ingest gọi, bằng service_role).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_call_log_ingest_v1(p_digest text, p_event jsonb, p_payload_hash text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_dev app_private.gps_checkin_devices%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_ext text := p_event->>'id';
  v_call jsonb := p_event->'call';
  v_type text;
  v_duration numeric;
  v_number text;
  v_started timestamptz;
  v_recorded timestamptz;
  v_outcome text;
  v_inserted bigint;
  v_stored_hash text;
BEGIN
  IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_dev
  FROM app_private.gps_checkin_devices d
  WHERE d.credential_digest = p_digest
  FOR UPDATE;

  IF NOT FOUND OR v_dev.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;
  IF (p_event->>'deviceId')::uuid IS DISTINCT FROM v_dev.device_id THEN
    RAISE EXCEPTION 'device_mismatch' USING ERRCODE = 'PT409';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_memberships m
    WHERE m.user_id = v_dev.user_id AND m.organization_id = v_dev.organization_id AND m.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;

  -- Edge đã kiểm đúng bộ khoá; ở đây kiểm lại phần nội dung trước khi lưu.
  IF p_event->>'event' IS DISTINCT FROM 'call.log' THEN
    RAISE EXCEPTION 'invalid_event_type' USING ERRCODE = '22023';
  END IF;
  IF v_ext IS NULL OR v_ext !~ '^[0-9a-f]{64}$'
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(v_call) IS DISTINCT FROM 'object'
    OR NOT (v_call ?& ARRAY['startedAt', 'type', 'durationSec', 'number'])
    OR (SELECT count(*) FROM jsonb_object_keys(v_call)) <> 4
    OR jsonb_typeof(v_call->'durationSec') IS DISTINCT FROM 'number'
    OR jsonb_typeof(v_call->'number') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'call_log_invalid' USING ERRCODE = '22023';
  END IF;

  v_type := v_call->>'type';
  v_duration := (v_call->>'durationSec')::numeric;
  v_number := v_call->>'number';
  IF v_type IS NULL
    OR v_type NOT IN ('incoming', 'outgoing', 'missed', 'rejected', 'blocked', 'voicemail', 'answered_elsewhere', 'other')
    OR v_duration <> trunc(v_duration) OR v_duration < 0 OR v_duration > 86400
    OR (v_number IS NOT NULL AND v_number !~ '^[ -~]{1,64}$') THEN
    RAISE EXCEPTION 'call_log_invalid' USING ERRCODE = '22023';
  END IF;

  v_started := (v_call->>'startedAt')::timestamptz;
  v_recorded := (p_event->>'recordedAt')::timestamptz;
  IF v_started IS NULL OR v_recorded IS NULL OR v_started > v_now + INTERVAL '15 minutes' THEN
    RAISE EXCEPTION 'call_log_invalid_time' USING ERRCODE = '22023';
  END IF;

  UPDATE app_private.gps_checkin_devices
  SET last_seen_at = v_now
  WHERE id = v_dev.id;

  IF NOT app_private.staff_call_log_enabled_v1(v_dev.organization_id) THEN
    -- Công ty đang tắt: không lưu gì về cuộc gọi.
    v_outcome := 'ignored_disabled';
  ELSIF v_started < v_now - INTERVAL '14 days' THEN
    v_outcome := 'ignored_too_old';
  ELSE
    -- Trần chắn máy lỗi lặp hoặc token bị lộ, vẫn đủ cho app gửi bù hàng đợi sau khi mất mạng.
    IF (SELECT count(*) FROM app_private.staff_call_logs c
        WHERE c.device_ref = v_dev.id AND c.received_at > v_now - INTERVAL '1 minute') >= 120 THEN
      RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'PT429';
    END IF;

    INSERT INTO app_private.staff_call_logs (
      organization_id, user_id, device_ref, external_id, payload_hash, started_at, call_type,
      duration_sec, phone_number, phone_digits, recorded_at, received_at
    ) VALUES (
      v_dev.organization_id, v_dev.user_id, v_dev.id, v_ext, p_payload_hash, v_started, v_type,
      v_duration::integer, v_number, public.phone_digits(v_number), v_recorded, v_now
    )
    ON CONFLICT ON CONSTRAINT staff_call_logs_external_uq DO NOTHING
    RETURNING id INTO v_inserted;

    IF v_inserted IS NOT NULL THEN
      v_outcome := 'accepted';
    ELSE
      SELECT c.payload_hash INTO v_stored_hash
      FROM app_private.staff_call_logs c
      WHERE c.device_ref = v_dev.id AND c.external_id = v_ext;
      IF v_stored_hash IS DISTINCT FROM p_payload_hash THEN
        RAISE EXCEPTION 'idempotency_conflict' USING ERRCODE = 'PT409';
      END IF;
      v_outcome := 'duplicate';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status', v_outcome,
    'externalId', v_ext,
    'acceptedAt', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'settings', app_private.gps_checkin_device_settings_v1(v_dev.organization_id, v_dev.user_id)
  );
END;
$fn$;

COMMENT ON FUNCTION public.staff_call_log_ingest_v1(text, jsonb, text) IS
  'Nhan nhat ky cuoc goi tu may da ghep. Chi service_role (edge gps-checkin-ingest).';

-- ---------------------------------------------------------------------------
-- 5. Màn của chủ: đọc và đặt công tắc.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_call_log_settings_get_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_org uuid;
  v_row app_private.staff_call_log_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  v_org := app_private.staff_day_viewer_org_v1(NULL);

  SELECT * INTO v_row
  FROM app_private.staff_call_log_settings s
  WHERE s.organization_id = v_org;

  RETURN jsonb_build_object(
    'organization_id', v_org,
    'enabled', COALESCE(v_row.enabled, false),
    'configured', v_row.organization_id IS NOT NULL,
    'updated_at', v_row.updated_at,
    'updated_by', CASE WHEN v_row.updated_by IS NOT NULL THEN app_private.staff_day_user_v1(v_row.updated_by) END
  );
END;
$fn$;

COMMENT ON FUNCTION public.staff_call_log_settings_get_v1() IS
  'Cong tac thu nhat ky cuoc goi cua cong ty. Chi Chu cong ty/super admin thanh vien.';

CREATE OR REPLACE FUNCTION public.staff_call_log_settings_set_v1(p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_org uuid;
  v_prev boolean;
  v_found boolean;
  v_updated timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  v_org := app_private.staff_day_viewer_org_v1(NULL);

  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'call_log_settings_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT s.enabled INTO v_prev
  FROM app_private.staff_call_log_settings s
  WHERE s.organization_id = v_org
  FOR UPDATE;
  v_found := FOUND;

  IF NOT v_found OR v_prev IS DISTINCT FROM p_enabled THEN
    INSERT INTO app_private.staff_call_log_settings AS s (organization_id, enabled, updated_by, updated_at)
    VALUES (v_org, p_enabled, v_uid, clock_timestamp())
    ON CONFLICT (organization_id) DO UPDATE
      SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  END IF;

  SELECT s.updated_at INTO v_updated
  FROM app_private.staff_call_log_settings s
  WHERE s.organization_id = v_org;

  RETURN jsonb_build_object(
    'organization_id', v_org,
    'enabled', p_enabled,
    'changed', COALESCE(v_prev, false) IS DISTINCT FROM p_enabled,
    'updated_at', v_updated
  );
END;
$fn$;

COMMENT ON FUNCTION public.staff_call_log_settings_set_v1(boolean) IS
  'Bat/tat thu nhat ky cuoc goi cho ca cong ty. Chi Chu cong ty/super admin thanh vien.';

-- ---------------------------------------------------------------------------
-- 6. Đọc nhật ký: cả công ty (chủ/super admin), một người (qua cổng xem theo người), chính mình.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_call_logs_v1(p_from date, p_to date, p_user uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_limit constant integer := 2000;
  v_org uuid;
  v_manage boolean := false;
  v_scope text;
  v_members uuid[] := ARRAY[]::uuid[];
  v_t0 timestamptz;
  v_t1 timestamptz;
  v_calls jsonb;
  v_call_count integer;
  v_people jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 30 THEN
    RAISE EXCEPTION 'call_log_range_invalid' USING ERRCODE = '22023';
  END IF;
  v_t0 := p_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
  v_t1 := (p_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';

  IF p_user IS NOT NULL AND p_user <> v_uid THEN
    -- Một người khác: đúng cổng của màn «xem theo người».
    IF NOT app_private.staff_day_can_view_v1(p_user) THEN
      RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
    END IF;
    v_org := app_private.v5_salary_org_of_user_v1(p_user);
    v_scope := 'user';
    v_members := ARRAY[p_user];
    BEGIN
      PERFORM app_private.staff_day_viewer_org_v1(v_org);
      v_manage := true;
    EXCEPTION WHEN insufficient_privilege THEN
      v_manage := false;
    END;
  ELSE
    BEGIN
      v_org := app_private.staff_day_viewer_org_v1(NULL);
      v_manage := true;
    EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
      -- Không phải chủ/super admin: chỉ xem của chính mình. Chủ/super admin thuộc nhiều tổ chức cùng có
      -- luật lương v5 (P0001) cũng rơi vào đây mà không báo lỗi: họ nhận phạm vi «của tôi», không thấy
      -- công tắc, và nếu chưa ghép máy thì organization_id NULL, enabled false nên màn báo «Công ty chưa
      -- bật». Đo production 09/12/2026 (chỉ đếm): 0 tài khoản chủ/super admin ở ca này.
      v_org := NULL;
      v_manage := false;
    END;

    IF v_manage AND p_user IS NULL THEN
      v_scope := 'team';
      SELECT COALESCE(array_agg(DISTINCT x.user_id), ARRAY[]::uuid[]) INTO v_members
      FROM (
        SELECT ids.user_id FROM app_private.staff_day_member_ids_v1(v_org, public.vn_local_date(now())) AS ids(user_id)
        UNION
        SELECT d.user_id FROM app_private.gps_checkin_devices d
        WHERE d.organization_id = v_org AND d.revoked_at IS NULL
        UNION
        SELECT c.user_id FROM app_private.staff_call_logs c
        WHERE c.organization_id = v_org AND c.started_at >= v_t0 AND c.started_at < v_t1
      ) x
      WHERE EXISTS (
        SELECT 1 FROM public.organization_memberships m
        WHERE m.user_id = x.user_id AND m.organization_id = v_org AND m.status = 'ACTIVE'
      );
    ELSE
      v_scope := 'self';
      v_members := ARRAY[v_uid];
      IF v_org IS NULL THEN
        -- Nhật ký lưu theo tổ chức của máy đã ghép; chưa có máy thì theo tổ chức lương.
        SELECT d.organization_id INTO v_org
        FROM app_private.gps_checkin_devices d
        WHERE d.user_id = v_uid
        ORDER BY (d.revoked_at IS NULL) DESC, d.paired_at DESC
        LIMIT 1;
      END IF;
      IF v_org IS NULL THEN
        BEGIN
          v_org := app_private.v5_salary_org_of_user_v1(v_uid);
        EXCEPTION WHEN raise_exception THEN
          v_org := NULL;
        END;
      END IF;
      -- Dữ liệu của chính mình nhưng chỉ trong tổ chức mình còn là thành viên.
      IF v_org IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.organization_memberships m
        WHERE m.user_id = v_uid AND m.organization_id = v_org AND m.status = 'ACTIVE'
      ) THEN
        v_org := NULL;
      END IF;
    END IF;
  END IF;

  WITH picked AS (
    SELECT c.id, c.user_id, c.started_at, c.call_type, c.duration_sec, c.phone_number
    FROM app_private.staff_call_logs c
    WHERE c.organization_id = v_org
      AND c.user_id = ANY (v_members)
      AND c.started_at >= v_t0
      AND c.started_at < v_t1
    ORDER BY c.started_at DESC, c.id DESC
    LIMIT v_limit + 1
  ),
  numbered AS (
    SELECT p.*, row_number() OVER (ORDER BY p.started_at DESC, p.id DESC) AS n
    FROM picked p
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'id', x.id,
      'user_id', x.user_id,
      'started_at', x.started_at,
      'type', x.call_type,
      'duration_sec', x.duration_sec,
      'number', x.phone_number
    ) ORDER BY x.n) FILTER (WHERE x.n <= v_limit), '[]'::jsonb),
    count(*)::integer
  INTO v_calls, v_call_count
  FROM numbered x;

  SELECT COALESCE(jsonb_agg(person.doc ORDER BY person.doc->>'name', person.doc->>'id'), '[]'::jsonb)
  INTO v_people
  FROM (
    SELECT jsonb_build_object(
      'id', u.user_id,
      'name', COALESCE(who.doc->>'name', 'Nhân viên'),
      'role_title', who.doc->>'role_title',
      'paired', d.id IS NOT NULL,
      'call_log', CASE WHEN d.state->>'callLog' IN ('on', 'off', 'denied') THEN d.state->>'callLog' END,
      'app_version', d.state->>'appVersion',
      'last_seen_at', d.last_seen_at,
      'counts', jsonb_build_object(
        'incoming', COALESCE(s.incoming, 0),
        'outgoing', COALESCE(s.outgoing, 0),
        'missed', COALESCE(s.missed, 0),
        'rejected', COALESCE(s.rejected, 0),
        'blocked', COALESCE(s.blocked, 0),
        'voicemail', COALESCE(s.voicemail, 0),
        'answered_elsewhere', COALESCE(s.answered_elsewhere, 0),
        'other', COALESCE(s.other, 0),
        'total', COALESCE(s.total, 0)
      ),
      'talk_seconds', COALESCE(s.talk_seconds, 0)
    ) AS doc
    FROM unnest(v_members) AS u(user_id)
    CROSS JOIN LATERAL (SELECT app_private.staff_day_user_v1(u.user_id) AS doc) who
    LEFT JOIN LATERAL (
      SELECT dv.id, dv.state, dv.last_seen_at
      FROM app_private.gps_checkin_devices dv
      WHERE dv.organization_id = v_org AND dv.user_id = u.user_id AND dv.revoked_at IS NULL
      ORDER BY dv.paired_at DESC
      LIMIT 1
    ) d ON true
    LEFT JOIN LATERAL (
      SELECT
        count(*) FILTER (WHERE c.call_type = 'incoming') AS incoming,
        count(*) FILTER (WHERE c.call_type = 'outgoing') AS outgoing,
        count(*) FILTER (WHERE c.call_type = 'missed') AS missed,
        count(*) FILTER (WHERE c.call_type = 'rejected') AS rejected,
        count(*) FILTER (WHERE c.call_type = 'blocked') AS blocked,
        count(*) FILTER (WHERE c.call_type = 'voicemail') AS voicemail,
        count(*) FILTER (WHERE c.call_type = 'answered_elsewhere') AS answered_elsewhere,
        count(*) FILTER (WHERE c.call_type = 'other') AS other,
        count(*) AS total,
        -- Thời gian đàm thoại trên máy này: chỉ cuộc đến đã nghe và cuộc gọi đi.
        sum(c.duration_sec) FILTER (WHERE c.call_type IN ('incoming', 'outgoing')) AS talk_seconds
      FROM app_private.staff_call_logs c
      WHERE c.organization_id = v_org
        AND c.user_id = u.user_id
        AND c.started_at >= v_t0
        AND c.started_at < v_t1
    ) s ON true
  ) person;

  RETURN jsonb_build_object(
    'as_of', now(),
    'scope', v_scope,
    'organization_id', v_org,
    'enabled', v_org IS NOT NULL AND app_private.staff_call_log_enabled_v1(v_org),
    'can_manage', v_manage,
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'tz', 'Asia/Ho_Chi_Minh'),
    'members', v_people,
    'calls', v_calls,
    'limit', v_limit,
    'truncated', v_call_count > v_limit
  );
END;
$fn$;

COMMENT ON FUNCTION public.staff_call_logs_v1(date, date, uuid) IS
  'Nhat ky cuoc goi theo khoang ngay gio VN (toi da 31 ngay): ca cong ty cho Chu cong ty/super admin, mot nguoi qua cong xem theo nguoi, con lai chi cua chinh minh.';

-- ---------------------------------------------------------------------------
-- 7. Quyền gọi.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_private.staff_call_log_enabled_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.gps_checkin_device_settings_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.staff_call_log_ingest_v1(text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_call_log_settings_get_v1() FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.staff_call_log_settings_set_v1(boolean) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.staff_call_logs_v1(date, date, uuid) FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.staff_call_log_ingest_v1(text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.staff_call_log_settings_get_v1() TO authenticated;
GRANT EXECUTE ON FUNCTION public.staff_call_log_settings_set_v1(boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.staff_call_logs_v1(date, date, uuid) TO authenticated;

DO $check$
DECLARE
  v_sig text;
  v_role text;
  v_table text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.staff_call_log_settings_get_v1()',
    'public.staff_call_log_settings_set_v1(boolean)',
    'public.staff_call_logs_v1(date,date,uuid)'
  ] LOOP
    IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE')
      OR has_function_privilege('anon', v_sig, 'EXECUTE')
      OR has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'staff_call_log_acl_public_failed: %', v_sig;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('service_role', 'public.staff_call_log_ingest_v1(text,jsonb,text)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.staff_call_log_ingest_v1(text,jsonb,text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.staff_call_log_ingest_v1(text,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'staff_call_log_acl_ingest_failed';
  END IF;

  -- PUBLIC không còn EXECUTE trên hàm nào của đợt này (ACL trống nghĩa là còn quyền mặc định của PUBLIC).
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
    WHERE p.oid IN (
        'app_private.staff_call_log_enabled_v1(uuid)'::regprocedure,
        'app_private.gps_checkin_device_settings_v1(uuid,uuid)'::regprocedure,
        'public.staff_call_log_ingest_v1(text,jsonb,text)'::regprocedure,
        'public.staff_call_log_settings_get_v1()'::regprocedure,
        'public.staff_call_log_settings_set_v1(boolean)'::regprocedure,
        'public.staff_call_logs_v1(date,date,uuid)'::regprocedure
      )
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'staff_call_log_acl_default_failed';
  END IF;

  -- Mọi hàm của đợt này là definer, ghim search_path, cùng chủ với bảng chúng đọc/ghi.
  IF (
    SELECT count(*)
    FROM pg_proc p
    WHERE p.oid IN (
        'app_private.staff_call_log_enabled_v1(uuid)'::regprocedure,
        'app_private.gps_checkin_device_settings_v1(uuid,uuid)'::regprocedure,
        'public.staff_call_log_ingest_v1(text,jsonb,text)'::regprocedure,
        'public.staff_call_log_settings_get_v1()'::regprocedure,
        'public.staff_call_log_settings_set_v1(boolean)'::regprocedure,
        'public.staff_call_logs_v1(date,date,uuid)'::regprocedure
      )
      AND p.prosecdef
      AND p.proowner = (SELECT c.relowner FROM pg_class c WHERE c.oid = 'app_private.staff_call_logs'::regclass)
      AND EXISTS (SELECT 1 FROM unnest(p.proconfig) AS cfg WHERE cfg LIKE 'search_path=pg_catalog,%')
  ) <> 6 THEN
    RAISE EXCEPTION 'staff_call_log_function_failed';
  END IF;

  -- Hàm lấy khoá dòng phải VOLATILE; hàm đọc giữ STABLE.
  IF (SELECT p.provolatile FROM pg_proc p WHERE p.oid = 'public.staff_call_log_ingest_v1(text,jsonb,text)'::regprocedure) <> 'v'
    OR (SELECT p.provolatile FROM pg_proc p WHERE p.oid = 'public.staff_call_log_settings_set_v1(boolean)'::regprocedure) <> 'v'
    OR (SELECT p.provolatile FROM pg_proc p WHERE p.oid = 'public.staff_call_logs_v1(date,date,uuid)'::regprocedure) <> 's'
    OR (SELECT p.provolatile FROM pg_proc p WHERE p.oid = 'app_private.gps_checkin_device_settings_v1(uuid,uuid)'::regprocedure) <> 's' THEN
    RAISE EXCEPTION 'staff_call_log_volatility_failed';
  END IF;

  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_role, 'app_private.staff_call_log_enabled_v1(uuid)', 'EXECUTE')
      OR has_function_privilege(v_role, 'app_private.gps_checkin_device_settings_v1(uuid,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'staff_call_log_acl_private_failed: %', v_role;
    END IF;
    FOREACH v_table IN ARRAY ARRAY['app_private.staff_call_log_settings', 'app_private.staff_call_logs'] LOOP
      IF has_any_column_privilege(v_role, v_table, 'SELECT')
        OR has_any_column_privilege(v_role, v_table, 'INSERT')
        OR has_any_column_privilege(v_role, v_table, 'UPDATE')
        OR has_table_privilege(v_role, v_table, 'DELETE') THEN
        RAISE EXCEPTION 'staff_call_log_acl_table_failed: % %', v_role, v_table;
      END IF;
    END LOOP;
  END LOOP;

  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'app_private.staff_call_logs'::regclass)
    OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'app_private.staff_call_log_settings'::regclass) THEN
    RAISE EXCEPTION 'staff_call_log_rls_failed';
  END IF;
END $check$;

COMMIT;
NOTIFY pgrst, 'reload schema';
