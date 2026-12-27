-- =============================================================================
-- Bộ sinh việc (đợt 1, phần D1C) — 4/4: khung chạy, tin tóm tắt buổi sáng, lịch pg_cron `job-autogen-15m`
-- (plan 5.7, 1.7).
--
-- app_private.job_autogen_run_v1(p_org, p_now)  một lượt cho một công ty, chỉ khi flags.autogen bật. Thứ tự, mỗi bước
--   một khối bắt lỗi riêng (lỗi ghi app_private.job_autogen_errors, bước sau vẫn chạy):
--     HOLIDAY_SHIFT   dời hạn việc máy sinh rơi ngày nghỉ (ngày lễ nhập sau)                    — luôn chạy
--     INSPECTION_DUE  nguồn kiểm tra nhà đến hạn (file 2/4)                                    — flags.inspection_jobs
--     LEAVE           giữ / trả việc theo phép (file 3/4)                                       — luôn chạy
--     MORNING_DIGEST  tin «Hôm nay bạn có N việc», một tin / người / ngày                        — flags.morning_digest
--   Khoá advisory theo công ty (giao dịch), lấy kiểu THỬ: lượt chồng nhau thì lượt sau bỏ qua công ty đó ('skipped':
--   'busy'), lượt 15 phút sau làm; khoá sổ nguồn chặn trùng. Lượt nền chạy với lock_timeout 200ms (thuộc tính hàm, ngắn
--   hơn deadlock_timeout 1s): gặp dòng người dùng đang khoá (vd complete_inspection → trigger z50_inspection_full_done_jobs
--   khoá jobs rồi job_sources) thì lượt nền chịu thua trước — bước đó lỗi 55P03, ghi sổ lỗi, lượt sau làm; các vòng quét
--   chỉ của lượt nền dùng FOR UPDATE … SKIP LOCKED (bỏ qua dòng đang bị khoá). Đường của người dùng không đổi (review
--   18/12, S6).
--   Trả jsonb số việc sinh / xong / đóng / giữ theo từng bước. `p_now` truyền vào (test không ghim ngày).
-- app_private.job_autogen_tick_v1(p_now)  chạy run_v1 cho mọi công ty chưa đóng đang bật flags.autogen (đọc cài đặt qua
--   helper không cần JWT của D1A); mỗi công ty một khối bắt lỗi; dọn sổ lỗi quá 30 ngày.
-- Lịch pg_cron `job-autogen-15m` (*/15). Mặc định mọi công tắc TẮT ⇒ áp xong không sinh gì, không gửi gì.
--
-- TIN SÁNG (1.7) — đường ít đụng nhất: một dòng public.notifications (chuông) push_state 'QUEUED'; bộ gửi đẩy đang chạy
--   (lifecycle-reminders-15m → edge → notify_claim_push_batch_v2 → send-push) gửi, tự hoãn qua giờ yên. KHÔNG cần deploy
--   edge, KHÔNG đổi cron Vercel. Từ 07:00 tới trước 11:00 giờ công ty, ngày làm; không gửi Chủ nhật, ngày lễ, người đang
--   nghỉ phép; không gửi người không có việc; tôn trọng công tắc E4 (việc) của người nhận (notify_gate_v1). Chống gửi hai
--   lần bằng chỉ mục duy nhất (người, công ty, ngày) — chạy lại / hai lượt chồng nhau vẫn một tin.
--   N = việc đang mở giao cho người đó, không bị giữ, hạn tới hết hôm nay (gồm quá hạn).
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
BEGIN
  IF to_regclass('public.notifications') IS NULL
    OR to_regclass('public.organizations') IS NULL
    OR to_regclass('public.organization_memberships') IS NULL
    OR to_regclass('app_private.job_autogen_errors') IS NULL
    OR to_regprocedure('app_private.job_autogen_log_error_v1(uuid,text,timestamptz,text,text,text)') IS NULL
    OR to_regprocedure('app_private.job_autogen_inspection_due_v1(uuid,timestamptz)') IS NULL
    OR to_regprocedure('app_private.job_leave_sweep_v1(uuid,timestamptz)') IS NULL
    OR to_regprocedure('app_private.job_holiday_shift_v1(uuid,timestamptz)') IS NULL
    OR to_regprocedure('app_private.org_work_flag_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_is_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.staff_on_leave_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.org_timezone_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.notify_gate_v1(uuid,uuid,text,numeric)') IS NULL THEN
    RAISE EXCEPTION 'bo_sinh_viec_chay_requires_missing' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.notifications'::regclass AND NOT a.attisdropped
         AND a.attname IN ('push_state', 'metadata', 'organization_id', 'subject', 'content')) <> 5 THEN
    RAISE EXCEPTION 'bo_sinh_viec_chay_requires_notification_columns' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- Một tin sáng / người / công ty / ngày.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_morning_jobs
  ON public.notifications (user_id, organization_id, ((metadata->>'date')))
  WHERE (metadata->>'event') = 'MORNING_JOBS';

-- ---------------------------------------------------------------------------
-- 1. Tin tóm tắt buổi sáng
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.job_morning_digest_v1(p_org uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_local constant timestamp := p_now AT TIME ZONE app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  v_end timestamptz;
  r record;
  v_in boolean;
  v_push boolean;
  v_id uuid;
  v_sent integer := 0;
  v_skipped integer := 0;
BEGIN
  IF v_local::time < time '07:00' OR v_local::time >= time '11:00' THEN
    RETURN jsonb_build_object('skipped', 'outside_window');
  END IF;
  IF NOT COALESCE(app_private.org_is_workday_v1(p_org, v_day), true) THEN
    RETURN jsonb_build_object('skipped', 'day_off');
  END IF;
  v_end := ((v_day + 1)::timestamp AT TIME ZONE v_tz);

  FOR r IN
    SELECT j.assignee_id AS user_id,
           count(*)::integer AS total,
           count(*) FILTER (WHERE j.deadline >= (v_day::timestamp AT TIME ZONE v_tz))::integer AS due_today
      FROM public.jobs j
     WHERE j.organization_id = p_org
       AND j.status = 'IN_PROGRESS'
       AND j.held_reason IS NULL
       AND j.assignee_id IS NOT NULL
       AND j.deadline IS NOT NULL
       AND j.deadline < v_end
     GROUP BY j.assignee_id
     ORDER BY j.assignee_id
  LOOP
    IF NOT app_private.org_active_member_v1(p_org, r.user_id) OR app_private.staff_on_leave_v1(r.user_id, v_day)
      OR EXISTS (SELECT 1 FROM public.notifications n
                  WHERE n.user_id = r.user_id AND n.organization_id = p_org
                    AND n.metadata->>'event' = 'MORNING_JOBS' AND n.metadata->>'date' = to_char(v_day, 'YYYY-MM-DD')) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    BEGIN
      SELECT g.g_in_app, g.g_push INTO v_in, v_push FROM app_private.notify_gate_v1(r.user_id, p_org, 'E4', NULL) g;
    EXCEPTION WHEN OTHERS THEN
      v_in := true;
      v_push := true;
    END;
    IF NOT COALESCE(v_in, true) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    v_id := NULL;
    INSERT INTO public.notifications (organization_id, user_id, type, channel, status, subject, content, metadata,
                                      push_state)
    VALUES (p_org, r.user_id, 'ACTION_REQUIRED', 'IN_APP', 'PENDING',
            'Hôm nay bạn có ' || r.total || ' việc',
            CASE WHEN r.total = r.due_today THEN r.total || ' việc đến hạn hôm nay. Mở Hôm nay để xem.'
                 WHEN r.due_today = 0 THEN r.total || ' việc đã quá hạn. Mở Hôm nay để xem.'
                 ELSE r.due_today || ' việc đến hạn hôm nay, ' || (r.total - r.due_today)
                      || ' việc đã quá hạn. Mở Hôm nay để xem.' END,
            jsonb_build_object('event', 'MORNING_JOBS', 'date', to_char(v_day, 'YYYY-MM-DD'), 'url', '/my-day',
                               'count', r.total, 'due_today', r.due_today, 'overdue', r.total - r.due_today),
            CASE WHEN COALESCE(v_push, true) THEN 'QUEUED' END)
    ON CONFLICT (user_id, organization_id, ((metadata->>'date'))) WHERE (metadata->>'event') = 'MORNING_JOBS'
    DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      v_sent := v_sent + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('sent', v_sent, 'skipped', v_skipped);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Một lượt cho một công ty
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.job_autogen_run_v1(p_org uuid, p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '200ms'
AS $fn$
DECLARE
  v_out jsonb;
  v_step jsonb;
  v_state text;
  v_msg text;
  v_ctx text;
BEGIN
  IF p_org IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'job_autogen_run_args' USING ERRCODE = '22023';
  END IF;
  IF NOT app_private.org_work_flag_v1(p_org, 'autogen') THEN
    RETURN jsonb_build_object('organization_id', p_org, 'enabled', false);
  END IF;
  -- Một lượt / công ty tại một thời điểm: lượt khác đang chạy ⇒ bỏ qua công ty này, lượt sau làm (không đợi).
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('job_autogen_v1:' || p_org::text, 0)) THEN
    RETURN jsonb_build_object('organization_id', p_org, 'enabled', true, 'skipped', 'busy');
  END IF;
  v_out := jsonb_build_object('organization_id', p_org, 'enabled', true,
    'day', (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date);

  BEGIN
    v_out := v_out || jsonb_build_object('HOLIDAY_SHIFT',
      jsonb_build_object('shifted', app_private.job_holiday_shift_v1(p_org, p_now)));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(p_org, 'HOLIDAY_SHIFT', p_now, v_state, v_msg, v_ctx);
    v_out := v_out || jsonb_build_object('HOLIDAY_SHIFT', jsonb_build_object('error', v_state));
  END;

  IF app_private.org_work_flag_v1(p_org, 'inspection_jobs') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('INSPECTION_DUE', app_private.job_autogen_inspection_due_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'INSPECTION_DUE', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('INSPECTION_DUE', jsonb_build_object('error', v_state));
    END;
  END IF;

  BEGIN
    v_out := v_out || jsonb_build_object('LEAVE', app_private.job_leave_sweep_v1(p_org, p_now));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(p_org, 'LEAVE', p_now, v_state, v_msg, v_ctx);
    v_out := v_out || jsonb_build_object('LEAVE', jsonb_build_object('error', v_state));
  END;

  IF app_private.org_work_flag_v1(p_org, 'morning_digest') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('MORNING_DIGEST', app_private.job_morning_digest_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'MORNING_DIGEST', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('MORNING_DIGEST', jsonb_build_object('error', v_state));
    END;
  END IF;

  RETURN v_out;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Lượt của lịch: mọi công ty đang bật
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.job_autogen_tick_v1(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  o record;
  v_runs integer := 0;
  v_failed integer := 0;
  v_state text;
  v_msg text;
  v_ctx text;
BEGIN
  FOR o IN
    SELECT org.id FROM public.organizations org
     WHERE org.status IS DISTINCT FROM 'CLOSED'
       AND app_private.org_work_flag_v1(org.id, 'autogen')
     ORDER BY org.id
  LOOP
    BEGIN
      PERFORM app_private.job_autogen_run_v1(o.id, p_now);
      v_runs := v_runs + 1;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(o.id, 'RUN', p_now, v_state, v_msg, v_ctx);
      v_failed := v_failed + 1;
    END;
  END LOOP;
  DELETE FROM app_private.job_autogen_errors e WHERE e.created_at < p_now - interval '30 days';
  RETURN jsonb_build_object('runs', v_runs, 'failed', v_failed);
END
$fn$;

ALTER FUNCTION app_private.job_morning_digest_v1(uuid, timestamptz) OWNER TO postgres;
ALTER FUNCTION app_private.job_autogen_run_v1(uuid, timestamptz) OWNER TO postgres;
ALTER FUNCTION app_private.job_autogen_tick_v1(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.job_morning_digest_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_autogen_run_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_autogen_tick_v1(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- Lịch: pg_cron sẵn có (khuôn task-reminders-15m). DB diễn tập không có cron thì bỏ qua; cron.schedule theo tên là ghi đè.
DO $cronblock$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'Không có schema cron — bỏ qua đăng ký lịch job-autogen-15m.';
    RETURN;
  END IF;
  PERFORM cron.schedule('job-autogen-15m', '*/15 * * * *', 'SELECT app_private.job_autogen_tick_v1();');
END
$cronblock$;

DO $verify$
DECLARE
  f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_private.job_morning_digest_v1(uuid,timestamptz)',
      'app_private.job_autogen_run_v1(uuid,timestamptz)', 'app_private.job_autogen_tick_v1(timestamptz)']::regprocedure[] LOOP
    IF COALESCE((SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = f), '')
         ~ '(^|[{,])(=|authenticated=|anon=|service_role=)' THEN
      RAISE EXCEPTION 'bo_sinh_viec_acl_open: %', f USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify$;

COMMIT;
