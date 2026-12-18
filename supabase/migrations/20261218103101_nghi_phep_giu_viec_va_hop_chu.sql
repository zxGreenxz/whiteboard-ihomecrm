-- =============================================================================
-- Bộ sinh việc (đợt 1, phần D1C) — 3/4: nghỉ phép giữ việc, ngày lễ dời hạn, hộp chờ quyết của chủ (plan 1.6, 5.8).
--
-- NGHỈ PHÉP (phép nằm ở salary_attendance_day, status 'leave_approved', không có nửa ngày):
--   Giữ việc = held_reason 'LEAVE' + held_at; KHÔNG đổi người nhận, KHÔNG đổi hạn. Giữ: mọi việc còn mở (IN_PROGRESS)
--   của người nghỉ có hạn rơi vào ngày nghỉ (gồm việc máy sinh trong ngày nghỉ, kể cả lượt kiểm tra nhà — nguồn
--   INSPECTION_DUE tự đặt LEAVE khi người phụ trách nghỉ). Việc đang giữ không hiện ở Hôm nay của người nghỉ, nằm ở hộp
--   chờ quyết của chủ.
--   - Trigger AFTER trên salary_attendance_day: một ngày vừa thành 'leave_approved' (approve_leave / approve_leave_batch
--     của super admin) ⇒ giữ việc hạn ngày đó, chỉ khi công ty bật flags.autogen. Một ngày rời 'leave_approved' (sửa
--     trạng thái hoặc xoá dòng; hiện CHƯA có RPC huỷ duyệt phép) ⇒ trả mọi việc đang giữ vì LEAVE có hạn ngày đó (không
--     xét công tắc). Trigger nuốt lỗi (ghi sổ lỗi bộ sinh) — không bao giờ làm hỏng duyệt phép.
--   - Lượt quét của bộ sinh (app_private.job_leave_sweep_v1, gọi mỗi lượt 15 phút): giữ việc hạn hôm nay của người nghỉ
--     hôm nay; trả việc đang giữ vì LEAVE mà người nhận không còn nghỉ vào ngày hạn (lưới an toàn).
--   - MẶC ĐỊNH TẠM, chờ chủ xác nhận (review 18/12, S4), sau công tắc flags.leave_auto_return (mặc định tắt): tới ngày
--     làm đầu tiên người nghỉ đi làm lại mà chủ chưa xử lý việc giữ, lượt quét trả việc về người đó — hạn là hôm nay
--     (giữ giờ), ghi một dòng LEAVE_DEFER (người ghi NULL = máy), không tăng postpone_count.
-- NGÀY LỄ NHẬP SAU (app_private.job_holiday_shift_v1, mỗi lượt): việc máy sinh (SYSTEM) còn mở có hạn từ hôm nay trở đi
--   rơi vào ngày nghỉ của công ty ⇒ dời sang ngày làm kế tiếp (giữ giờ), ghi job_deadline_changes HOLIDAY_SHIFT, không
--   tăng postpone_count.
-- HỘP CHỜ QUYẾT CỦA CHỦ:
--   public.owner_review_queue_v1(p_org)  đọc — trả jsonb mở rộng được; đợt 1 có `held_jobs`.
--   public.owner_handle_held_job_v1(p_job, p_action, p_note, p_expected_updated_at)  ghi — TAKE (chủ nhận việc),
--     DEFER_TO_STAFF (hạn sang ngày làm đầu tiên người đó đi làm lại, ghi LEAVE_DEFER, không tăng postpone_count),
--     CLOSE (COMPLETED + system_close_reason 'OWNER_CLOSED', bắt ghi lý do). Chỉ chủ công ty (ie_actor_is_company_owner_v1).
--     Việc đã được xử lý / updated_at khác bản đang xem ⇒ PT409.
-- Mọi việc chủ đóng / máy đóng: exclude_from_salary = true (không ra thưởng). Không gọi award_job_bonus, v5_tick_*.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
BEGIN
  IF to_regclass('public.salary_attendance_day') IS NULL
    OR to_regclass('public.job_deadline_changes') IS NULL
    OR to_regclass('public.job_sources') IS NULL
    OR to_regclass('public.profiles') IS NULL
    OR to_regprocedure('app_private.job_deadline_shift_v1(uuid,timestamptz,text,uuid,text,text)') IS NULL
    OR to_regprocedure('app_private.job_deadline_on_day_v1(uuid,timestamptz,date)') IS NULL
    OR to_regprocedure('app_private.job_autogen_log_error_v1(uuid,text,timestamptz,text,text,text)') IS NULL
    OR to_regprocedure('app_private.staff_on_leave_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_is_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_next_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.org_work_flag_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_timezone_v1(uuid)') IS NULL
    OR to_regprocedure('public.org_today_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.v5_salary_org_of_user_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.ie_actor_is_company_owner_v1(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'nghi_phep_giu_viec_requires_missing' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Giữ / trả việc theo phép
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.job_leave_hold_v1(p_org uuid, p_user uuid, p_day date)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_n integer;
BEGIN
  IF p_org IS NULL OR p_user IS NULL OR p_day IS NULL THEN
    RETURN 0;
  END IF;
  UPDATE public.jobs j
     SET held_reason = 'LEAVE', held_at = pg_catalog.now()
   WHERE j.organization_id = p_org
     AND j.assignee_id = p_user
     AND j.status = 'IN_PROGRESS'
     AND j.held_reason IS NULL
     AND j.deadline >= (p_day::timestamp AT TIME ZONE v_tz)
     AND j.deadline < ((p_day + 1)::timestamp AT TIME ZONE v_tz);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$fn$;

-- Trả việc đang giữ vì LEAVE có hạn ngày p_day — chỉ khi người đó không còn nghỉ ngày đó.
CREATE OR REPLACE FUNCTION app_private.job_leave_release_v1(p_org uuid, p_user uuid, p_day date)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_n integer;
BEGIN
  IF p_org IS NULL OR p_user IS NULL OR p_day IS NULL OR app_private.staff_on_leave_v1(p_user, p_day) THEN
    RETURN 0;
  END IF;
  UPDATE public.jobs j
     SET held_reason = NULL, held_at = NULL
   WHERE j.organization_id = p_org
     AND j.assignee_id = p_user
     AND j.status = 'IN_PROGRESS'
     AND j.held_reason = 'LEAVE'
     AND j.deadline >= (p_day::timestamp AT TIME ZONE v_tz)
     AND j.deadline < ((p_day + 1)::timestamp AT TIME ZONE v_tz);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$fn$;

-- Lượt quét của bộ sinh: giữ việc hạn hôm nay của người nghỉ hôm nay; trả việc giữ sai (người nhận không nghỉ ngày hạn).
CREATE OR REPLACE FUNCTION app_private.job_leave_sweep_v1(p_org uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  r record;
  v_held integer := 0;
  v_released integer := 0;
  v_returned integer := 0;
BEGIN
  FOR r IN
    SELECT DISTINCT a.user_id
      FROM public.salary_attendance_day a
     WHERE a.work_date = v_day
       AND a.status = 'leave_approved'
       AND (a.organization_id IS NULL OR a.organization_id = p_org)
       AND app_private.org_active_member_v1(p_org, a.user_id)
     ORDER BY a.user_id
  LOOP
    v_held := v_held + app_private.job_leave_hold_v1(p_org, r.user_id, v_day);
  END LOOP;

  FOR r IN
    SELECT j.id
      FROM public.jobs j
     WHERE j.organization_id = p_org
       AND j.status = 'IN_PROGRESS'
       AND j.held_reason = 'LEAVE'
       AND (j.assignee_id IS NULL OR j.deadline IS NULL
            OR NOT app_private.staff_on_leave_v1(j.assignee_id, (j.deadline AT TIME ZONE v_tz)::date))
     ORDER BY j.id
       FOR UPDATE OF j SKIP LOCKED
  LOOP
    UPDATE public.jobs SET held_reason = NULL, held_at = NULL WHERE id = r.id;
    v_released := v_released + 1;
  END LOOP;

  -- Người nghỉ đã đi làm lại (hôm nay là ngày làm, không nghỉ) mà việc hạn trong kỳ nghỉ vẫn đang giữ ⇒ trả về, hạn hôm nay.
  IF app_private.org_work_flag_v1(p_org, 'leave_auto_return')
    AND COALESCE(app_private.org_is_workday_v1(p_org, v_day), true) THEN
    FOR r IN
      SELECT j.id, j.deadline
        FROM public.jobs j
       WHERE j.organization_id = p_org
         AND j.status = 'IN_PROGRESS'
         AND j.held_reason = 'LEAVE'
         AND j.assignee_id IS NOT NULL
         AND j.deadline IS NOT NULL
         AND (j.deadline AT TIME ZONE v_tz)::date < v_day
         AND NOT app_private.staff_on_leave_v1(j.assignee_id, v_day)
         AND app_private.org_active_member_v1(p_org, j.assignee_id)
       ORDER BY j.id
         FOR UPDATE OF j SKIP LOCKED
    LOOP
      PERFORM app_private.job_deadline_shift_v1(
        r.id, app_private.job_deadline_on_day_v1(p_org, r.deadline, v_day), 'LEAVE_DEFER', NULL, 'LEAVE',
        'Máy trả việc về khi người nghỉ đi làm lại ngày ' || pg_catalog.to_char(v_day, 'DD/MM/YYYY') || ' (chủ chưa xử lý).');
      UPDATE public.jobs SET held_reason = NULL, held_at = NULL WHERE id = r.id;
      v_returned := v_returned + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('held', v_held, 'released', v_released, 'returned', v_returned);
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.salary_attendance_leave_jobs_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_old_leave boolean := false;
  v_new_leave boolean := false;
  v_moved boolean := false;
  v_org uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    v_old_leave := OLD.status IS NOT DISTINCT FROM 'leave_approved';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_new_leave := NEW.status IS NOT DISTINCT FROM 'leave_approved';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_moved := OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.work_date IS DISTINCT FROM NEW.work_date;
  END IF;
  IF NOT v_old_leave AND NOT v_new_leave THEN
    RETURN NULL;
  END IF;
  BEGIN
    -- Rời trạng thái đã duyệt (huỷ duyệt, xoá dòng, chuyển sang người/ngày khác) ⇒ trả việc. Không xét công tắc.
    IF v_old_leave AND (NOT v_new_leave OR v_moved) THEN
      v_org := COALESCE(OLD.organization_id, app_private.v5_salary_org_of_user_v1(OLD.user_id));
      PERFORM app_private.job_leave_release_v1(v_org, OLD.user_id, OLD.work_date);
    END IF;
    -- Vừa thành đã duyệt ⇒ giữ việc, chỉ khi công ty bật bộ sinh việc.
    IF v_new_leave AND (NOT v_old_leave OR v_moved) THEN
      v_org := COALESCE(NEW.organization_id, app_private.v5_salary_org_of_user_v1(NEW.user_id));
      IF v_org IS NOT NULL AND app_private.org_work_flag_v1(v_org, 'autogen') THEN
        PERFORM app_private.job_leave_hold_v1(v_org, NEW.user_id, NEW.work_date);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM app_private.job_autogen_log_error_v1(v_org, 'LEAVE_TRIGGER', pg_catalog.now(), SQLSTATE, SQLERRM, TG_OP);
  END;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS z50_leave_hold_jobs ON public.salary_attendance_day;
CREATE TRIGGER z50_leave_hold_jobs
  AFTER INSERT OR UPDATE OF status, user_id, work_date OR DELETE ON public.salary_attendance_day
  FOR EACH ROW EXECUTE FUNCTION app_private.salary_attendance_leave_jobs_v1();

-- ---------------------------------------------------------------------------
-- 2. Ngày lễ nhập sau: dời hạn việc máy sinh
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.job_holiday_shift_v1(p_org uuid, p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  r record;
  v_next date;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT j.id, j.deadline, (j.deadline AT TIME ZONE v_tz)::date AS d
      FROM public.jobs j
     WHERE j.organization_id = p_org
       AND j.status = 'IN_PROGRESS'
       AND j.source_kind = 'SYSTEM'
       AND j.deadline >= (v_day::timestamp AT TIME ZONE v_tz)
       AND j.deadline < ((v_day + 400)::timestamp AT TIME ZONE v_tz)
     ORDER BY j.id
       FOR UPDATE OF j SKIP LOCKED
  LOOP
    IF NOT COALESCE(app_private.org_is_workday_v1(p_org, r.d), true) THEN
      v_next := app_private.org_next_workday_v1(p_org, r.d);
      IF v_next IS NOT NULL AND v_next > r.d THEN
        IF app_private.job_deadline_shift_v1(
             r.id, app_private.job_deadline_on_day_v1(p_org, r.deadline, v_next), 'HOLIDAY_SHIFT', NULL, 'HOLIDAY',
             'Hạn rơi ngày nghỉ ' || to_char(r.d, 'DD/MM/YYYY') || ', máy dời sang ' || to_char(v_next, 'DD/MM/YYYY') || '.') THEN
          v_n := v_n + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN v_n;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Hộp chờ quyết của chủ
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_private.job_hold_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  job_id uuid NOT NULL,
  actor uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('TAKE', 'DEFER_TO_STAFF', 'CLOSE')),
  held_reason text NOT NULL,
  note text NULL CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_hold_actions_job_idx ON app_private.job_hold_actions (job_id, created_at DESC);
ALTER TABLE app_private.job_hold_actions OWNER TO postgres;
REVOKE ALL ON TABLE app_private.job_hold_actions FROM PUBLIC, anon, authenticated, service_role;

-- Ngày làm đầu tiên kể từ p_from mà người đó không nghỉ phép.
CREATE OR REPLACE FUNCTION app_private.staff_return_day_v1(p_org uuid, p_user uuid, p_from date)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_day date := p_from;
BEGIN
  IF p_org IS NULL OR p_user IS NULL OR p_from IS NULL THEN
    RETURN NULL;
  END IF;
  FOR i IN 0 .. 180 LOOP
    IF COALESCE(app_private.org_is_workday_v1(p_org, v_day), true)
      AND NOT app_private.staff_on_leave_v1(p_user, v_day) THEN
      RETURN v_day;
    END IF;
    v_day := v_day + 1;
  END LOOP;
  RETURN NULL;
END
$fn$;

CREATE OR REPLACE FUNCTION public.owner_review_queue_v1(p_org uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_tz text;
  v_today date;
  v_held jsonb;
BEGIN
  IF v_uid IS NULL OR p_org IS NULL
    OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(p_org, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem được hộp chờ quyết.' USING ERRCODE = '42501';
  END IF;
  v_tz := app_private.org_timezone_v1(p_org);
  v_today := public.org_today_v1(p_org);

  SELECT COALESCE(jsonb_agg(x.item ORDER BY x.reason_rank, x.assignee_name NULLS LAST, x.deadline NULLS LAST, x.code), '[]'::jsonb)
    INTO v_held
    FROM (
      SELECT CASE j.held_reason WHEN 'LEAVE' THEN 0 WHEN 'UNASSIGNED' THEN 1 ELSE 2 END AS reason_rank,
             p.full_name AS assignee_name, j.deadline, j.code,
             jsonb_build_object(
               'job_id', j.id,
               'code', j.code,
               'title', j.title,
               'held_reason', j.held_reason,
               'held_at', j.held_at,
               'deadline', j.deadline,
               'original_deadline', j.original_deadline,
               'updated_at', j.updated_at,
               'priority', j.priority,
               'source_kind', j.source_kind,
               'source_type', s.source_type,
               'assignee_id', j.assignee_id,
               'assignee_name', p.full_name,
               'building_id', j.building_id,
               'building_name', b.name,
               'room_name', rm.name,
               'job_type_name', t.name,
               'system_key', t.system_key,
               'leave_day', CASE WHEN j.deadline IS NULL THEN NULL ELSE (j.deadline AT TIME ZONE v_tz)::date END,
               'return_day', CASE WHEN j.held_reason = 'LEAVE' AND j.assignee_id IS NOT NULL THEN
                   app_private.staff_return_day_v1(p_org, j.assignee_id,
                     GREATEST(COALESCE((j.deadline AT TIME ZONE v_tz)::date, v_today), v_today)) END
             ) AS item
        FROM public.jobs j
        LEFT JOIN public.job_sources s ON s.job_id = j.id
        LEFT JOIN public.profiles p ON p.id = j.assignee_id
        LEFT JOIN public.buildings b ON b.id = j.building_id
        LEFT JOIN public.rooms rm ON rm.id = j.room_id
        LEFT JOIN public.job_types t ON t.id = j.job_type_id
       WHERE j.organization_id = p_org
         AND j.status = 'IN_PROGRESS'
         AND j.held_reason IS NOT NULL
    ) x;

  RETURN jsonb_build_object('organization_id', p_org, 'version', 1, 'today', v_today, 'held_jobs', v_held);
END
$fn$;

CREATE OR REPLACE FUNCTION public.owner_handle_held_job_v1(
  p_job uuid,
  p_action text,
  p_note text DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_job record;
  v_after record;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_tz text;
  v_today date;
  v_day date;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xử lý được việc đang giữ.' USING ERRCODE = '42501';
  END IF;
  SELECT j.id, j.organization_id, j.status, j.held_reason, j.held_at, j.assignee_id, j.deadline, j.updated_at
    INTO v_job FROM public.jobs j WHERE j.id = p_job FOR UPDATE;
  IF NOT FOUND OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(v_job.organization_id, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xử lý được việc đang giữ.' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('TAKE', 'DEFER_TO_STAFF', 'CLOSE') THEN
    RAISE EXCEPTION 'Thao tác không hợp lệ.' USING ERRCODE = '22023', HINT = 'held_job_action_invalid';
  END IF;
  IF v_job.status IS DISTINCT FROM 'IN_PROGRESS' OR v_job.held_reason IS NULL THEN
    RAISE EXCEPTION 'Việc này vừa được xử lý ở nơi khác.' USING ERRCODE = 'PT409', HINT = 'held_job_stale';
  END IF;
  IF p_expected_updated_at IS NOT NULL AND v_job.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Việc này vừa đổi ở nơi khác.' USING ERRCODE = 'PT409', HINT = 'held_job_stale';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'Lý do dài quá 500 ký tự.' USING ERRCODE = '22023', HINT = 'held_job_note_too_long';
  END IF;
  v_tz := app_private.org_timezone_v1(v_job.organization_id);
  v_today := public.org_today_v1(v_job.organization_id);

  IF p_action = 'TAKE' THEN
    UPDATE public.jobs
       SET assignee_id = v_uid,
           assignee_name = (SELECT p.full_name FROM public.profiles p WHERE p.id = v_uid),
           held_reason = NULL,
           held_at = NULL
     WHERE id = p_job;
  ELSIF p_action = 'DEFER_TO_STAFF' THEN
    IF v_job.held_reason <> 'LEAVE' OR v_job.assignee_id IS NULL THEN
      RAISE EXCEPTION 'Chỉ hoãn lại được việc của người đang nghỉ phép.' USING ERRCODE = '22023',
        HINT = 'held_job_not_leave';
    END IF;
    v_day := app_private.staff_return_day_v1(v_job.organization_id, v_job.assignee_id,
      GREATEST(COALESCE((v_job.deadline AT TIME ZONE v_tz)::date, v_today), v_today));
    IF v_day IS NULL THEN
      RAISE EXCEPTION 'Không tìm được ngày người này đi làm lại.' USING ERRCODE = '22023', HINT = 'held_job_no_return_day';
    END IF;
    PERFORM app_private.job_deadline_shift_v1(
      p_job, app_private.job_deadline_on_day_v1(v_job.organization_id, v_job.deadline, v_day), 'LEAVE_DEFER', v_uid,
      'LEAVE', COALESCE(v_note, 'Chủ hoãn lại cho người nghỉ phép tới ngày ' || to_char(v_day, 'DD/MM/YYYY') || '.'));
    UPDATE public.jobs SET held_reason = NULL, held_at = NULL WHERE id = p_job;
  ELSE
    IF v_note IS NULL THEN
      RAISE EXCEPTION 'Ghi lý do đóng việc.' USING ERRCODE = '22023', HINT = 'held_job_note_required';
    END IF;
    UPDATE public.jobs
       SET status = 'COMPLETED',
           system_close_reason = 'OWNER_CLOSED',
           system_closed_at = pg_catalog.now(),
           held_reason = NULL,
           held_at = NULL,
           exclude_from_salary = true,
           completion_description = left('Chủ đóng: ' || v_note, 2000)
     WHERE id = p_job;
    UPDATE public.job_sources
       SET state = 'SYSTEM_CLOSED', close_reason = left('OWNER_CLOSED: ' || v_note, 200)
     WHERE job_id = p_job AND state IN ('PLANNED', 'OPEN');
  END IF;

  SELECT j.id, j.status, j.assignee_id, j.deadline, j.updated_at, j.held_reason, j.system_close_reason
    INTO v_after FROM public.jobs j WHERE j.id = p_job;
  INSERT INTO app_private.job_hold_actions (organization_id, job_id, actor, action, held_reason, note, before_state,
                                            after_state)
  VALUES (v_job.organization_id, p_job, v_uid, p_action, v_job.held_reason, v_note,
          jsonb_build_object('assignee_id', v_job.assignee_id, 'deadline', v_job.deadline, 'held_at', v_job.held_at),
          jsonb_build_object('assignee_id', v_after.assignee_id, 'deadline', v_after.deadline, 'status', v_after.status));

  RETURN jsonb_build_object('job_id', p_job, 'action', p_action, 'status', v_after.status,
                            'assignee_id', v_after.assignee_id, 'deadline', v_after.deadline,
                            'updated_at', v_after.updated_at, 'return_day', v_day);
END
$fn$;

ALTER FUNCTION app_private.job_leave_hold_v1(uuid, uuid, date) OWNER TO postgres;
ALTER FUNCTION app_private.job_leave_release_v1(uuid, uuid, date) OWNER TO postgres;
ALTER FUNCTION app_private.job_leave_sweep_v1(uuid, timestamptz) OWNER TO postgres;
ALTER FUNCTION app_private.salary_attendance_leave_jobs_v1() OWNER TO postgres;
ALTER FUNCTION app_private.job_holiday_shift_v1(uuid, timestamptz) OWNER TO postgres;
ALTER FUNCTION app_private.staff_return_day_v1(uuid, uuid, date) OWNER TO postgres;
ALTER FUNCTION public.owner_review_queue_v1(uuid) OWNER TO postgres;
ALTER FUNCTION public.owner_handle_held_job_v1(uuid, text, text, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.job_leave_hold_v1(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_leave_release_v1(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_leave_sweep_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.salary_attendance_leave_jobs_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_holiday_shift_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.staff_return_day_v1(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.owner_review_queue_v1(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.owner_handle_held_job_v1(uuid, text, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_review_queue_v1(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.owner_handle_held_job_v1(uuid, text, text, timestamptz) TO authenticated, service_role;

COMMENT ON FUNCTION public.owner_review_queue_v1(uuid) IS
  'Hộp chờ quyết của chủ (plan 5.8). Chỉ chủ công ty. jsonb {organization_id, version, today, held_jobs[]}; đợt sau thêm khoá.';
COMMENT ON FUNCTION public.owner_handle_held_job_v1(uuid, text, text, timestamptz) IS
  'Chủ xử lý việc đang giữ: TAKE | DEFER_TO_STAFF | CLOSE (bắt ghi lý do). Đã xử lý / updated_at lệch ⇒ PT409.';

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.owner_review_queue_v1(uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.owner_handle_held_job_v1(uuid,text,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'hộp chờ quyết mở cho anon' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.salary_attendance_day'::regclass
                    AND t.tgname = 'z50_leave_hold_jobs' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION 'thiếu trigger giữ việc theo phép' USING ERRCODE = '55000';
  END IF;
END $verify$;

COMMIT;
