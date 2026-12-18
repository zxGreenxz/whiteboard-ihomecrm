-- =============================================================================
-- Bộ sinh việc (đợt 1, phần D1C) — 2/4: nguồn INSPECTION_DUE (plan 1.5).
--
-- Mỗi toà đến hạn FULL vào một ngày làm sinh MỘT việc loại `kiem_tra_nha` (loại hệ thống của D1B), khoá sổ nguồn
-- `building:<id>:<ngày FULL gần nhất | none>`, giao người phụ trách toà (building_duties), hạn cuối ngày đó. Cùng một kỳ
-- (chưa FULL lại) thì cùng khoá ⇒ chạy lại bao nhiêu lần, bao nhiêu ngày cũng chỉ một việc. Không giới hạn số việc
-- một ngày; toà lâu chưa FULL nhất xếp trước.
--
-- «ĐẾN HẠN» = đúng luật của public.v5_route_candidates bản D1A (20261218092728, md5 881e148f910a33eaf8c5b5ebd4c8f657):
--   nhịp  = toà ở công ty có chu kỳ đội vận hành (mã công ty #620) và người phụ trách thuộc đội ngày đó
--           ⇒ LEAST(6, coverage_v5.full_interval_days hoặc 6); còn lại ⇒ full_interval_days hoặc 7;
--   hạn kỳ = GREATEST(nhịp, org_next_workday_v1(ngày FULL gần nhất + nhịp) − ngày FULL gần nhất) (hạn rơi ngày nghỉ
--           thì sang ngày làm kế tiếp);
--   đến hạn ⇔ là ngày làm ∧ (chưa từng FULL ∨ số ngày từ FULL gần nhất ≥ hạn kỳ).
--   Toà: cùng công ty, chưa xoá mềm, không phải toà ảo, ACTIVE, có phòng (đếm như building_coverage.rooms_total), không
--   loại trừ. KHÔNG thay thân v5_route_candidates (không ghim lại md5): luật chép sang hai helper nhỏ bên dưới, test PGlite
--   so từng toà của tuyến (bucket 0) với danh sách đến hạn trên lưới ngày/lịch nghỉ/nhịp — lệch là đỏ.
--   Toà chưa có người phụ trách (hoặc người đó không còn là thành viên đang làm): nhịp tính như đội vận hành, việc
--   không giao ai, held_reason = 'UNASSIGNED' ⇒ vào hộp chờ quyết của chủ. Người phụ trách nghỉ phép ngày đó: việc vẫn
--   giao người đó nhưng held_reason = 'LEAVE'.
--
-- TỰ XONG (T1.12): trigger AFTER trên inspection_sessions — một phiên FULL của toà chuyển sang 'passed' ⇒ mọi việc
-- INSPECTION_DUE đang mở của toà đó (kỳ có mốc FULL cũ hơn phiên này) thành COMPLETED, sổ nguồn DONE. Đây là xong thật:
-- KHÔNG ghi system_close_reason. Không gọi award_job_bonus / v5_tick_from_job / v5_tick_attendance (ngày công do chính
-- complete_inspection đánh dấu một lần); exclude_from_salary = true để việc máy sinh không bao giờ ra thưởng kể cả khi
-- sau này loại việc được gắn thưởng. Trigger nuốt mọi lỗi (ghi sổ lỗi) — không bao giờ làm hỏng complete_inspection; lượt
-- quét 15 phút làm lại phần lỡ. Không sửa complete_inspection của #623.
--
-- Hàm con app_private.job_autogen_inspection_due_v1(p_org, p_now) do bộ sinh (file 4/4) gọi khi bật flags.inspection_jobs.
-- File này không sinh việc nào.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
BEGIN
  IF to_regclass('public.inspection_sessions') IS NULL
    OR to_regclass('public.building_duties') IS NULL
    OR to_regclass('public.job_sources') IS NULL
    OR to_regclass('public.buildings') IS NULL
    OR to_regclass('public.rooms') IS NULL
    OR to_regclass('public.profiles') IS NULL
    OR to_regprocedure('app_private.job_source_spawn_v1(uuid,text,text,uuid,text,uuid,uuid,uuid,uuid,timestamptz,text,text,text,jsonb)') IS NULL
    OR to_regprocedure('app_private.job_system_type_id_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_is_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_next_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.staff_on_leave_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.staff_day_member_ids_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.building_excluded_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.v5_salary_config_for_org_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.org_timezone_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.job_autogen_log_error_v1(uuid,text,timestamptz,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'nguon_kiem_tra_requires_missing' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.inspection_sessions'::regclass AND NOT a.attisdropped
         AND a.attname IN ('building_id', 'type', 'status', 'session_date', 'organization_id')) <> 5
    OR (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.jobs'::regclass AND NOT a.attisdropped
         AND a.attname IN ('exclude_from_salary', 'completion_description', 'assignee_name', 'held_reason')) <> 4 THEN
    RAISE EXCEPTION 'nguon_kiem_tra_requires_columns' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Luật đến hạn (chép đúng v5_route_candidates bản D1A — xem đầu file)
-- ---------------------------------------------------------------------------
-- Nhịp FULL (ngày). p_user NULL (toà chưa có người phụ trách) ⇒ như người trong đội vận hành.
CREATE OR REPLACE FUNCTION app_private.inspection_full_interval_v1(p_org uuid, p_user uuid, p_day date)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_cfg jsonb := app_private.v5_salary_config_for_org_v1(p_org);
  v_cycle boolean := p_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid
    AND (p_user IS NULL OR p_user IN (SELECT app_private.staff_day_member_ids_v1(p_org, p_day)));
BEGIN
  RETURN CASE WHEN v_cycle THEN LEAST(6, COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::integer, 6))
              ELSE COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::integer, 7) END;
END
$fn$;

-- Số ngày tới hạn FULL của kỳ: hạn rơi Chủ nhật / ngày lễ thì sang ngày làm kế tiếp.
CREATE OR REPLACE FUNCTION app_private.inspection_full_days_v1(p_org uuid, p_last_full date, p_interval integer)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT CASE
    WHEN p_last_full IS NULL THEN p_interval
    ELSE GREATEST(p_interval, COALESCE(
      app_private.org_next_workday_v1(p_org, p_last_full + p_interval) - p_last_full, p_interval))
  END;
$fn$;

-- Toà đến hạn FULL của công ty trong một ngày (ngày nghỉ ⇒ rỗng). Không cần JWT.
CREATE OR REPLACE FUNCTION app_private.inspection_due_buildings_v1(p_org uuid, p_day date)
RETURNS TABLE(building_id uuid, building_name text, manager_user_id uuid, last_full_date date, full_days integer,
              days_since_full integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
#variable_conflict use_column
BEGIN
  IF p_org IS NULL OR p_day IS NULL OR NOT COALESCE(app_private.org_is_workday_v1(p_org, p_day), true) THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH base AS (
    SELECT b.id AS bid,
           b.name::text AS bname,
           (SELECT d.manager_user_id FROM public.building_duties d WHERE d.building_id = b.id) AS duty_manager,
           (SELECT max(s.session_date) FROM public.inspection_sessions s
             WHERE s.building_id = b.id AND s.type = 'FULL' AND s.status = 'passed' AND s.session_date <= p_day) AS last_full
      FROM public.buildings b
     WHERE b.organization_id = p_org
       AND b.deleted_at IS NULL
       AND COALESCE(b.is_virtual, false) = false
       AND b.status::text = 'ACTIVE'
       AND EXISTS (SELECT 1 FROM public.rooms r WHERE r.building_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM public.building_duties d WHERE d.building_id = b.id AND d.excluded)
  ), assigned AS (
    SELECT x.*,
           CASE WHEN x.duty_manager IS NOT NULL AND app_private.org_active_member_v1(p_org, x.duty_manager)
                THEN x.duty_manager END AS mgr
      FROM base x
  ), sized AS (
    SELECT a.*,
           app_private.inspection_full_days_v1(p_org, a.last_full,
             app_private.inspection_full_interval_v1(p_org, a.mgr, p_day)) AS fd
      FROM assigned a
  )
  SELECT z.bid, z.bname, z.mgr, z.last_full, z.fd, (p_day - z.last_full)::integer
    FROM sized z
   WHERE z.last_full IS NULL OR (p_day - z.last_full) >= z.fd
   ORDER BY (p_day - z.last_full) DESC NULLS FIRST, z.bname, z.bid;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Tự xong khi FULL hoàn tất (dùng chung cho trigger và lượt quét)
-- ---------------------------------------------------------------------------
-- Hoàn tất việc INSPECTION_DUE đang mở của một toà (p_building NULL = mọi toà của công ty) khi toà đã có phiên FULL
-- 'passed' sau mốc FULL của kỳ việc đó. Trả số việc vừa xong.
CREATE OR REPLACE FUNCTION app_private.inspection_jobs_complete_v1(p_org uuid, p_building uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT s.id AS sid, j.id AS jid
      FROM public.job_sources s
      JOIN public.jobs j ON j.id = s.job_id
     WHERE s.organization_id = p_org
       AND s.source_type = 'INSPECTION_DUE'
       AND s.state = 'OPEN'
       AND (p_building IS NULL OR s.source_ref_id = p_building)
       AND j.status = 'IN_PROGRESS'
       AND EXISTS (
         SELECT 1 FROM public.inspection_sessions x
          WHERE x.building_id = s.source_ref_id AND x.type = 'FULL' AND x.status = 'passed'
            AND (s.meta->>'last_full' IS NULL OR x.session_date > (s.meta->>'last_full')::date))
     ORDER BY j.id
       FOR UPDATE OF s, j
  LOOP
    -- completion_time do trigger_jobs_stamp_completion_time đóng dấu (giờ máy chủ). Không ghi system_close_reason.
    UPDATE public.jobs
       SET status = 'COMPLETED',
           held_reason = NULL,
           held_at = NULL,
           exclude_from_salary = true,
           completion_description = COALESCE(completion_description, 'Tự xong: toà đã hoàn tất kiểm tra FULL.')
     WHERE id = r.jid AND status <> 'COMPLETED';
    UPDATE public.job_sources SET state = 'DONE' WHERE id = r.sid;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.inspection_session_full_done_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_org uuid;
BEGIN
  IF NEW.type IS DISTINCT FROM 'FULL' OR NEW.status IS DISTINCT FROM 'passed'
    OR (TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM 'passed') THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_org := COALESCE(NEW.organization_id,
                      (SELECT b.organization_id FROM public.buildings b WHERE b.id = NEW.building_id));
    IF v_org IS NOT NULL THEN
      PERFORM app_private.inspection_jobs_complete_v1(v_org, NEW.building_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Không bao giờ làm hỏng complete_inspection. Lượt quét kế tiếp làm lại.
    PERFORM app_private.job_autogen_log_error_v1(v_org, 'INSPECTION_DONE', pg_catalog.now(), SQLSTATE, SQLERRM,
                                                 'session ' || NEW.id::text);
  END;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS z50_inspection_full_done_jobs ON public.inspection_sessions;
CREATE TRIGGER z50_inspection_full_done_jobs
  AFTER INSERT OR UPDATE OF status ON public.inspection_sessions
  FOR EACH ROW EXECUTE FUNCTION app_private.inspection_session_full_done_v1();

-- ---------------------------------------------------------------------------
-- 3. Hàm con của bộ sinh: nguồn INSPECTION_DUE
-- ---------------------------------------------------------------------------
-- Thứ tự: (a) lưới an toàn tự xong; (b) toà không còn sinh việc ⇒ máy đóng SOURCE_GONE; (c) việc UNASSIGNED mà toà đã có
-- người phụ trách ⇒ giao người đó; (d) ngày làm ⇒ sinh việc cho toà đến hạn. Trả số đếm.
CREATE OR REPLACE FUNCTION app_private.job_autogen_inspection_due_v1(p_org uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  v_type uuid;
  v_deadline timestamptz;
  v_mgr uuid;
  v_hold text;
  r record;
  v_spawn record;
  v_due integer := 0;
  v_created integer := 0;
  v_held integer := 0;
  v_done integer := 0;
  v_closed integer := 0;
  v_assigned integer := 0;
BEGIN
  IF p_org IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'job_autogen_inspection_due_args' USING ERRCODE = '22023';
  END IF;

  -- (a)
  v_done := app_private.inspection_jobs_complete_v1(p_org, NULL);

  -- (b) Toà loại trừ / xoá mềm / toà ảo / ngừng hoạt động / sang công ty khác.
  FOR r IN
    SELECT s.id AS sid, j.id AS jid
      FROM public.job_sources s
      JOIN public.jobs j ON j.id = s.job_id
      LEFT JOIN public.buildings b ON b.id = s.source_ref_id
     WHERE s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
       AND j.status = 'IN_PROGRESS'
       AND (b.id IS NULL OR b.organization_id IS DISTINCT FROM p_org OR b.deleted_at IS NOT NULL
            OR COALESCE(b.is_virtual, false) OR b.status::text IS DISTINCT FROM 'ACTIVE'
            OR app_private.building_excluded_v1(b.id))
     ORDER BY j.id
       FOR UPDATE OF s, j SKIP LOCKED
  LOOP
    UPDATE public.jobs
       SET status = 'COMPLETED', held_reason = NULL, held_at = NULL, exclude_from_salary = true,
           system_close_reason = 'SOURCE_GONE', system_closed_at = pg_catalog.now()
     WHERE id = r.jid AND status <> 'COMPLETED';
    UPDATE public.job_sources SET state = 'SYSTEM_CLOSED', close_reason = 'SOURCE_GONE' WHERE id = r.sid;
    v_closed := v_closed + 1;
  END LOOP;

  -- (c) Toà vừa được giao người phụ trách ⇒ giao người đó. Giữ LEAVE theo đúng luật của lượt quét phép: chỉ khi người đó
  --     nghỉ vào NGÀY HẠN của việc (việc quá hạn từ hôm trước không bị giữ vì người đó nghỉ hôm nay).
  FOR r IN
    SELECT j.id AS jid, s.source_ref_id AS bid, j.deadline
      FROM public.job_sources s
      JOIN public.jobs j ON j.id = s.job_id
     WHERE s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
       AND j.status = 'IN_PROGRESS' AND j.held_reason = 'UNASSIGNED' AND j.assignee_id IS NULL
     ORDER BY j.id
       FOR UPDATE OF j SKIP LOCKED
  LOOP
    v_mgr := (SELECT d.manager_user_id FROM public.building_duties d WHERE d.building_id = r.bid AND NOT d.excluded);
    IF v_mgr IS NOT NULL AND app_private.org_active_member_v1(p_org, v_mgr) THEN
      v_hold := CASE WHEN r.deadline IS NOT NULL
                       AND app_private.staff_on_leave_v1(v_mgr, (r.deadline AT TIME ZONE v_tz)::date) THEN 'LEAVE' END;
      UPDATE public.jobs
         SET assignee_id = v_mgr,
             assignee_name = (SELECT p.full_name FROM public.profiles p WHERE p.id = v_mgr),
             held_reason = v_hold,
             held_at = CASE WHEN v_hold IS NOT NULL THEN pg_catalog.now() END
       WHERE id = r.jid;
      v_assigned := v_assigned + 1;
    END IF;
  END LOOP;

  -- (d) Sinh việc. Ngày nghỉ (Chủ nhật, ngày lễ của công ty) không sinh: hạn luôn là ngày làm.
  IF NOT COALESCE(app_private.org_is_workday_v1(p_org, v_day), true) THEN
    RETURN jsonb_build_object('day', v_day, 'workday', false, 'due', 0, 'created', 0, 'held', 0,
                              'completed', v_done, 'closed', v_closed, 'assigned', v_assigned);
  END IF;
  v_type := app_private.job_system_type_id_v1(p_org, 'kiem_tra_nha');
  IF v_type IS NULL THEN
    -- Công ty chưa có loại việc hệ thống (không có chủ, hoặc tên trùng bị bỏ qua ở D1B): nguồn tự dừng.
    RETURN jsonb_build_object('day', v_day, 'workday', true, 'skipped', 'no_job_type', 'completed', v_done,
                              'closed', v_closed, 'assigned', v_assigned);
  END IF;
  v_deadline := (v_day::timestamp + interval '23:59:59.999') AT TIME ZONE v_tz;

  FOR r IN SELECT * FROM app_private.inspection_due_buildings_v1(p_org, v_day) LOOP
    v_due := v_due + 1;
    v_hold := CASE WHEN r.manager_user_id IS NULL THEN 'UNASSIGNED'
                   WHEN app_private.staff_on_leave_v1(r.manager_user_id, v_day) THEN 'LEAVE' END;
    SELECT * INTO v_spawn FROM app_private.job_source_spawn_v1(
      p_org,
      'INSPECTION_DUE',
      'building:' || r.building_id::text || ':' || COALESCE(to_char(r.last_full_date, 'YYYY-MM-DD'), 'none'),
      v_type,
      'Kiểm tra nhà ' || r.building_name,
      r.building_id,
      r.building_id,
      NULL,
      r.manager_user_id,
      v_deadline,
      'NORMAL',
      CASE WHEN r.last_full_date IS NULL THEN 'Toà chưa có lần kiểm tra FULL nào.'
           ELSE 'Đến hạn kiểm tra FULL (lần gần nhất ' || to_char(r.last_full_date, 'DD/MM/YYYY') || ').' END,
      v_hold,
      jsonb_build_object('last_full', r.last_full_date, 'due_day', v_day, 'full_days', r.full_days));
    IF v_spawn.o_created THEN
      v_created := v_created + 1;
      IF v_hold IS NOT NULL THEN
        v_held := v_held + 1;
      END IF;
      IF r.manager_user_id IS NOT NULL THEN
        UPDATE public.jobs SET assignee_name = (SELECT p.full_name FROM public.profiles p WHERE p.id = r.manager_user_id)
         WHERE id = v_spawn.o_job_id AND assignee_name IS NULL;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('day', v_day, 'workday', true, 'due', v_due, 'created', v_created, 'held', v_held,
                            'completed', v_done, 'closed', v_closed, 'assigned', v_assigned);
END
$fn$;

ALTER FUNCTION app_private.inspection_full_interval_v1(uuid, uuid, date) OWNER TO postgres;
ALTER FUNCTION app_private.inspection_full_days_v1(uuid, date, integer) OWNER TO postgres;
ALTER FUNCTION app_private.inspection_due_buildings_v1(uuid, date) OWNER TO postgres;
ALTER FUNCTION app_private.inspection_jobs_complete_v1(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION app_private.inspection_session_full_done_v1() OWNER TO postgres;
ALTER FUNCTION app_private.job_autogen_inspection_due_v1(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.inspection_full_interval_v1(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.inspection_full_days_v1(uuid, date, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.inspection_due_buildings_v1(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.inspection_jobs_complete_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.inspection_session_full_done_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_autogen_inspection_due_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.inspection_sessions'::regclass
                    AND t.tgname = 'z50_inspection_full_done_jobs' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION 'thiếu trigger tự xong việc kiểm tra nhà' USING ERRCODE = '55000';
  END IF;
END $verify$;

COMMIT;
