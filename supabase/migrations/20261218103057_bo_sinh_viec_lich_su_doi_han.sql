-- =============================================================================
-- Bộ sinh việc (đợt 1, phần D1C) — 1/4: lịch sử đổi hạn, sổ lỗi bộ sinh, công tắc tin tóm tắt buổi sáng.
-- Plan «việc tự sinh vào Hôm nay»: mục 5.5 (bảng job_deadline_changes), 5.7 (sổ lỗi), 1.6 (dời ngày lễ, hoãn
-- cho người nghỉ), 1.7 (công tắc tin sáng).
--
-- ĐỔI GÌ
--   1. public.job_deadline_changes — mỗi lần đổi hạn một việc là một dòng (seq tăng theo việc). Đúng thiết kế 5.5:
--      kind POSTPONE | OWNER_SET | HOLIDAY_SHIFT | LEAVE_DEFER, status APPLIED | PENDING_OWNER | REJECTED, các cột AI
--      (đợt 5) và quyết định của chủ (đợt 2) để NULL. Đợt 1 chỉ ghi HOLIDAY_SHIFT và LEAVE_DEFER, qua
--      app_private.job_deadline_shift_v1 (không đụng postpone_count; original_deadline đã khoá ở D1B).
--      Đọc: thành viên đọc được việc thì đọc được lịch sử của việc đó (RLS của jobs quyết). Ghi: chỉ máy chủ.
--   2. app_private.job_autogen_errors — lỗi từng nguồn của bộ sinh việc (một nguồn lỗi không làm hỏng nguồn khác).
--   3. Công tắc mới `flags.morning_digest` (mặc định TẮT) trong org_work_settings_defaults_v1 của D1A — thân D1A
--      ghim md5 fb073f6a4b7ba1e76e28fa78fef5a862 (hoặc chính bản này khi chạy lại).
--
-- Không sinh việc nào, không đổi việc nào. Idempotent.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
DECLARE
  v_md5 text;
BEGIN
  IF to_regclass('public.jobs') IS NULL
    OR to_regclass('public.job_sources') IS NULL
    OR to_regclass('public.organizations') IS NULL
    OR to_regprocedure('app_private.org_work_settings_defaults_v1()') IS NULL
    OR to_regprocedure('app_private.org_work_flag_v1(uuid,text)') IS NULL
    OR to_regprocedure('public.my_org_ids()') IS NULL
    OR to_regprocedure('public.is_super_admin()') IS NULL THEN
    RAISE EXCEPTION 'bo_sinh_viec_requires_missing' USING ERRCODE = '55000';
  END IF;
  -- Cột của D1B (20261218092556) phải có trước.
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.jobs'::regclass AND NOT a.attisdropped
         AND a.attname IN ('source_kind', 'original_deadline', 'postpone_count', 'held_reason', 'held_at',
                           'system_close_reason', 'system_closed_at')) <> 7 THEN
    RAISE EXCEPTION 'bo_sinh_viec_requires_d1b_columns' USING ERRCODE = '55000';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p
   WHERE p.oid = 'app_private.org_work_settings_defaults_v1()'::regprocedure;
  -- Bản D1A, hoặc chính thân dưới đây (chạy lại).
  IF v_md5 <> ALL (ARRAY['fb073f6a4b7ba1e76e28fa78fef5a862', '0aa1f391f63b69cffad6b737bcd42409']) THEN
    RAISE EXCEPTION 'org_work_settings_defaults_v1 khác bản D1A đã rà — dừng (md5 %)', v_md5 USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Lịch sử đổi hạn (mục 5.5)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.job_deadline_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 1),
  old_deadline timestamptz NULL,
  new_deadline timestamptz NOT NULL,
  reason_group text NULL CHECK (reason_group IS NULL OR reason_group ~ '^[A-Z][A-Z0-9_]{0,39}$'),
  reason_text text NULL CHECK (reason_text IS NULL OR char_length(reason_text) BETWEEN 1 AND 1000),
  actor_id uuid NULL,
  kind text NOT NULL CHECK (kind IN ('POSTPONE', 'OWNER_SET', 'HOLIDAY_SHIFT', 'LEAVE_DEFER')),
  status text NOT NULL DEFAULT 'APPLIED' CHECK (status IN ('APPLIED', 'PENDING_OWNER', 'REJECTED')),
  -- Đợt 5 (AI xem lý do dời). Đợt 1 để NULL.
  ai_verdict text NULL,
  ai_note text NULL,
  ai_model text NULL,
  ai_prompt_version text NULL,
  ai_at timestamptz NULL,
  -- Đợt 2 (chủ duyệt xin dời lần 4 / xem lý do). Đợt 1 để NULL.
  owner_decision text NULL,
  owner_decided_by uuid NULL,
  owner_decided_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_deadline_changes_job_seq_key UNIQUE (job_id, seq)
);
CREATE INDEX IF NOT EXISTS job_deadline_changes_org_idx
  ON public.job_deadline_changes (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_deadline_changes_pending_idx
  ON public.job_deadline_changes (organization_id) WHERE status = 'PENDING_OWNER';

ALTER TABLE public.job_deadline_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_deadline_changes_org_boundary ON public.job_deadline_changes;
DROP POLICY IF EXISTS job_deadline_changes_select ON public.job_deadline_changes;
CREATE POLICY job_deadline_changes_org_boundary ON public.job_deadline_changes AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT pg_catalog.unnest(public.my_org_ids())))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT pg_catalog.unnest(public.my_org_ids())));
-- Đọc được lịch sử khi đọc được việc (RLS của jobs quyết).
CREATE POLICY job_deadline_changes_select ON public.job_deadline_changes FOR SELECT TO authenticated
  USING ((SELECT public.is_super_admin())
    OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = job_deadline_changes.job_id));

ALTER TABLE public.job_deadline_changes OWNER TO postgres;
REVOKE ALL ON TABLE public.job_deadline_changes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.job_deadline_changes TO authenticated;

COMMENT ON TABLE public.job_deadline_changes IS
  'Lịch sử đổi hạn việc (plan 5.5). Chỉ máy chủ ghi. Đợt 1: HOLIDAY_SHIFT (ngày lễ nhập sau, máy dời) và LEAVE_DEFER '
  '(chủ hoãn lại cho người nghỉ phép) — cả hai không tính vào số lần dời (postpone_count).';

-- ---------------------------------------------------------------------------
-- 2. Sổ lỗi của bộ sinh việc (mục 5.7)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_private.job_autogen_errors (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NULL,
  source text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 40),
  run_at timestamptz NOT NULL,
  sqlstate text NULL,
  message text NULL,
  context text NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS job_autogen_errors_created_idx ON app_private.job_autogen_errors (created_at);
CREATE INDEX IF NOT EXISTS job_autogen_errors_org_idx
  ON app_private.job_autogen_errors (organization_id, created_at DESC);
ALTER TABLE app_private.job_autogen_errors OWNER TO postgres;
REVOKE ALL ON TABLE app_private.job_autogen_errors FROM PUBLIC, anon, authenticated, service_role;

-- Ghi một lỗi. Không bao giờ ném lỗi ra ngoài (bộ sinh đang ở trong khối bắt lỗi).
CREATE OR REPLACE FUNCTION app_private.job_autogen_log_error_v1(
  p_org uuid, p_source text, p_run_at timestamptz, p_sqlstate text, p_message text, p_context text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO app_private.job_autogen_errors (organization_id, source, run_at, sqlstate, message, context)
  VALUES (p_org, left(COALESCE(p_source, '?'), 40), COALESCE(p_run_at, pg_catalog.now()), left(p_sqlstate, 5),
          left(p_message, 1000), left(p_context, 2000));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'job_autogen_log_error_v1: % %', SQLSTATE, SQLERRM;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Đổi hạn phía máy chủ, có lịch sử. Chỉ HOLIDAY_SHIFT và LEAVE_DEFER (đợt 1); POSTPONE / OWNER_SET thuộc đợt 2.
--    Không đổi postpone_count. original_deadline do trigger D1B giữ nguyên.
--    Đặt app.job_deadline_writer cục bộ giao dịch quanh UPDATE: đợt 2 khoá mọi đường đổi hạn khác bằng biến này.
--    Trả true khi hạn đổi thật; hạn mới trùng hạn cũ ⇒ false, không ghi dòng nào.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.job_deadline_shift_v1(
  p_job uuid,
  p_new_deadline timestamptz,
  p_kind text,
  p_actor uuid DEFAULT NULL,
  p_reason_group text DEFAULT NULL,
  p_reason_text text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_job record;
  v_seq integer;
  v_prev text;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('HOLIDAY_SHIFT', 'LEAVE_DEFER') THEN
    RAISE EXCEPTION 'job_deadline_shift_kind_invalid: %', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_new_deadline IS NULL THEN
    RAISE EXCEPTION 'job_deadline_shift_null' USING ERRCODE = '22023';
  END IF;
  SELECT j.id, j.organization_id, j.deadline INTO v_job FROM public.jobs j WHERE j.id = p_job FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_deadline_shift_job_not_found' USING ERRCODE = '22023';
  END IF;
  IF v_job.deadline IS NOT DISTINCT FROM p_new_deadline THEN
    RETURN false;
  END IF;
  -- Dòng việc đã khoá FOR UPDATE ⇒ seq không chạy đua.
  SELECT COALESCE(max(c.seq), 0) + 1 INTO v_seq FROM public.job_deadline_changes c WHERE c.job_id = p_job;
  INSERT INTO public.job_deadline_changes (organization_id, job_id, seq, old_deadline, new_deadline, reason_group,
                                           reason_text, actor_id, kind, status)
  VALUES (v_job.organization_id, p_job, v_seq, v_job.deadline, p_new_deadline, p_reason_group,
          NULLIF(left(btrim(COALESCE(p_reason_text, '')), 1000), ''), p_actor, p_kind, 'APPLIED');

  v_prev := pg_catalog.current_setting('app.job_deadline_writer', true);
  PERFORM pg_catalog.set_config('app.job_deadline_writer', 'job_deadline_shift_v1', true);
  UPDATE public.jobs SET deadline = p_new_deadline WHERE id = p_job;
  PERFORM pg_catalog.set_config('app.job_deadline_writer', COALESCE(v_prev, ''), true);
  RETURN true;
END
$fn$;

-- Cùng giờ địa phương, sang ngày khác (giữ «hạn 17:00» khi dời).
CREATE OR REPLACE FUNCTION app_private.job_deadline_on_day_v1(p_org uuid, p_deadline timestamptz, p_day date)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT CASE WHEN p_day IS NULL THEN NULL ELSE
    (p_day::timestamp
      + COALESCE((p_deadline AT TIME ZONE app_private.org_timezone_v1(p_org))::time, time '23:59:59.999')::interval)
      AT TIME ZONE app_private.org_timezone_v1(p_org) END;
$fn$;

-- ---------------------------------------------------------------------------
-- 4. Công tắc tin tóm tắt buổi sáng và công tắc máy trả việc giữ vì phép (review 18/12, S4) — đều mặc định tắt.
--    Thân D1A + hai khoá `morning_digest`, `leave_auto_return`.
-- ---------------------------------------------------------------------------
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
      'morning_digest', false,
      'leave_auto_return', false,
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

ALTER FUNCTION app_private.job_autogen_log_error_v1(uuid, text, timestamptz, text, text, text) OWNER TO postgres;
ALTER FUNCTION app_private.job_deadline_shift_v1(uuid, timestamptz, text, uuid, text, text) OWNER TO postgres;
ALTER FUNCTION app_private.job_deadline_on_day_v1(uuid, timestamptz, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.job_autogen_log_error_v1(uuid, text, timestamptz, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_deadline_shift_v1(uuid, timestamptz, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_deadline_on_day_v1(uuid, timestamptz, date)
  FROM PUBLIC, anon, authenticated, service_role;
-- Quyền của hàm mặc định như D1A.
REVOKE ALL ON FUNCTION app_private.org_work_settings_defaults_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.org_work_settings_defaults_v1() TO service_role;

DO $verify$
BEGIN
  IF app_private.org_work_settings_defaults_v1()->'flags'->'morning_digest' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'morning_digest phải mặc định tắt' USING ERRCODE = '55000';
  END IF;
  IF app_private.org_work_settings_defaults_v1()->'flags'->'leave_auto_return' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'leave_auto_return phải mặc định tắt' USING ERRCODE = '55000';
  END IF;
  IF has_table_privilege('authenticated', 'public.job_deadline_changes', 'INSERT')
    OR has_table_privilege('authenticated', 'public.job_deadline_changes', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.job_deadline_changes', 'DELETE')
    OR has_table_privilege('authenticated', 'app_private.job_autogen_errors', 'SELECT') THEN
    RAISE EXCEPTION 'job_deadline_changes / job_autogen_errors mở quyền ghi cho client' USING ERRCODE = '55000';
  END IF;
END $verify$;

COMMIT;
