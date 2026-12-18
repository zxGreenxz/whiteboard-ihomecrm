-- =============================================================================
-- Đợt 2, phần 2a.2 «Dời việc» — plan «việc tự sinh vào Hôm nay», mục 5.5 và bảng «Luật và ca biên» của đợt 2.
--
-- ĐỔI GÌ
--   1. job_deadline_changes (D1C) thêm owner_note và ràng owner_decision ∈ {ACCEPTED, REJECTED} — đi cặp với
--      owner_decided_at. Không đổi cột cũ, không DROP. Cột AI để NULL (đợt 5).
--   2. Cửa hẹp app_private.job_deadline_writer_xids (khuôn ie_flex_writer_xids của #622): chỉ ba RPC dưới đây mở được
--      cửa cho đúng việc, trong đúng giao dịch, quanh đúng một lệnh UPDATE hạn (app_private.job_deadline_write_v1).
--   3. RPC (SECURITY DEFINER, kiểm công ty của người gọi):
--        postpone_job_v1(p_job, p_to, p_reason_group, p_reason, p_expected_updated_at) — người nhận việc dời việc:
--          công tắc flags.postpone phải bật; lý do bắt buộc; việc Gấp (URGENT) và việc kiem_tra_nha không dời được;
--          ngày đích sau hạn hiện tại, không quá postpone_window_days (mặc định 5) ngày lịch tính từ ngày của hạn hiện
--          tại, không phải ngày đã qua, là ngày làm của công ty (không Chủ nhật, không ngày lễ) và người đó không nghỉ
--          phép; giữ giờ của hạn (job_deadline_on_day_v1). Đã dời đủ postpone_max lần (mặc định 3) ⇒ lần sau thành
--          yêu cầu PENDING_OWNER, hạn chưa đổi. Sai phiên bản ⇒ PT409.
--        decide_job_postpone_v1(p_change, p_accept, p_note) — chủ công ty: duyệt xin dời lần thứ tư (chấp nhận thì áp
--          hạn, +1 lần dời) hoặc chấm lý do của lần dời đã áp (chỉ ghi owner_decision, hạn giữ nguyên).
--        set_job_deadline_owner_v1(p_job, p_deadline, p_reason, p_expected_updated_at) — chủ công ty đổi hạn ngoài
--          luật, có lịch sử (OWNER_SET), không tính vào số lần dời.
--        owner_postpone_queue_v1(p_org, p_days) — hộp «Duyệt lý do dời» bản chưa có AI (chỉ chủ đọc): xin dời lần
--          thứ tư đang chờ, lý do «chờ chấm», và các lần dời gần đây.
--   4. Trigger trên jobs, CHỈ chạy khi công ty bật flags.postpone (mặc định tắt ⇒ mọi đường như hôm nay):
--        z20_jobs_deadline_guard_api / _sys  BEFORE UPDATE OF deadline, MỌI vai: đổi hạn phải qua cửa hẹp của ba RPC
--          trên, hoặc qua job_deadline_shift_v1 của D1C (dời ngày lễ, hoãn cho người nghỉ — biến phiên
--          app.job_deadline_writer, chỉ tin khi lệnh chạy bằng vai máy chủ). Cho đặt hạn lần đầu (hạn cũ NULL).
--          Hạn gửi lại trùng phút với hạn cũ (bản web cũ: TaskEditDialog luôn gửi lại hạn, cắt tới phút) coi như không
--          đổi: giữ nguyên hạn cũ, không chặn việc sửa tiêu đề / người nhận. Không chặn INSERT.
--          Hermes (hermes_task_action_write_v1, SECURITY INVOKER) sửa hạn qua deadlineDate cũng bị chặn ở đây: lệnh lỗi
--          P0001, Hermes trả write_failed → lý do `crm_refused` (đọc hermes_action_reason_v1 18/12), hạn không đổi.
--          Không sửa thân Hermes (xem hồ sơ tiến độ D2A-MC: câu riêng «Hạn việc chỉ đổi bằng nút Dời trên app» cần thêm
--          mã lý do ở broker, ngoài phạm vi phần máy chủ này).
--        z20_jobs_delete_guard  BEFORE DELETE, chỉ vai API: không xoá việc máy giao (SYSTEM), chủ giao (OWNER) và việc
--          đã tới hạn (ngày của hạn ≤ hôm nay theo giờ công ty). Việc tự tạo chưa tới hạn vẫn xoá được (9.1 dòng 14).
--
-- Khoá cài đặt của đợt 2 (postpone_max 3, postpone_window_days 5, flags.postpone) đã có sẵn trong D1A
-- (org_work_settings_defaults_v1 và org_work_settings_check_patch_v1) — khối tự kiểm cuối file đòi đủ.
--
-- Câu lỗi tiếng Việt lời thường; HINT bắt đầu bằng `job_rule:` để web hiện đúng câu của máy chủ (friendlyError).
-- Không đổi thân hàm nào đang chạy. Không DROP bảng/cột. Không ghi bảng tiền. Idempotent.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
DECLARE
  v_src text;
BEGIN
  IF to_regclass('public.jobs') IS NULL
    OR to_regclass('public.job_types') IS NULL
    OR to_regclass('public.job_deadline_changes') IS NULL
    OR to_regclass('public.organizations') IS NULL
    OR to_regprocedure('app_private.job_deadline_shift_v1(uuid,timestamptz,text,uuid,text,text)') IS NULL
    OR to_regprocedure('app_private.job_deadline_on_day_v1(uuid,timestamptz,date)') IS NULL
    OR to_regprocedure('app_private.org_is_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.staff_on_leave_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_work_settings_effective_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.org_work_settings_defaults_v1()') IS NULL
    OR to_regprocedure('app_private.org_work_flag_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.ie_actor_is_company_owner_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.org_timezone_v1(uuid)') IS NULL
    OR to_regprocedure('public.org_today_v1(uuid)') IS NULL
    OR to_regprocedure('public.complete_job_v1(uuid,jsonb,double precision,double precision,double precision,text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'doi_viec_requires_missing' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.job_deadline_changes'::regclass AND NOT a.attisdropped
         AND a.attname IN ('organization_id', 'job_id', 'seq', 'old_deadline', 'new_deadline', 'reason_group', 'reason_text',
                           'actor_id', 'kind', 'status', 'owner_decision', 'owner_decided_by', 'owner_decided_at',
                           'ai_verdict', 'ai_note', 'created_at')) <> 16
    OR (SELECT count(*) FROM pg_catalog.pg_attribute a
         WHERE a.attrelid = 'public.jobs'::regclass AND NOT a.attisdropped
           AND a.attname IN ('source_kind', 'original_deadline', 'postpone_count', 'priority', 'deadline')) <> 5 THEN
    RAISE EXCEPTION 'doi_viec_requires_columns' USING ERRCODE = '55000';
  END IF;
  -- Trigger hạn tin biến phiên mà job_deadline_shift_v1 (D1C) đặt quanh lệnh UPDATE của nó.
  SELECT p.prosrc INTO v_src FROM pg_catalog.pg_proc p
   WHERE p.oid = 'app_private.job_deadline_shift_v1(uuid,timestamptz,text,uuid,text,text)'::regprocedure;
  IF position('''app.job_deadline_writer'', ''job_deadline_shift_v1''' IN v_src) = 0 THEN
    RAISE EXCEPTION 'job_deadline_shift_v1 không còn đặt app.job_deadline_writer — dừng' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Lịch sử đổi hạn: quyết định của chủ
-- ---------------------------------------------------------------------------
ALTER TABLE public.job_deadline_changes ADD COLUMN IF NOT EXISTS owner_note text NULL;
ALTER TABLE public.job_deadline_changes DROP CONSTRAINT IF EXISTS job_deadline_changes_owner_note_check;
ALTER TABLE public.job_deadline_changes ADD CONSTRAINT job_deadline_changes_owner_note_check
  CHECK (owner_note IS NULL OR char_length(owner_note) BETWEEN 1 AND 500);
ALTER TABLE public.job_deadline_changes DROP CONSTRAINT IF EXISTS job_deadline_changes_owner_decision_check;
ALTER TABLE public.job_deadline_changes ADD CONSTRAINT job_deadline_changes_owner_decision_check
  CHECK (owner_decision IS NULL OR owner_decision IN ('ACCEPTED', 'REJECTED'));
ALTER TABLE public.job_deadline_changes DROP CONSTRAINT IF EXISTS job_deadline_changes_owner_pair_check;
ALTER TABLE public.job_deadline_changes ADD CONSTRAINT job_deadline_changes_owner_pair_check
  CHECK ((owner_decision IS NULL) = (owner_decided_at IS NULL));
-- Một việc chỉ có một yêu cầu đang chờ chủ.
CREATE UNIQUE INDEX IF NOT EXISTS job_deadline_changes_one_pending_idx
  ON public.job_deadline_changes (job_id) WHERE status = 'PENDING_OWNER';

COMMENT ON COLUMN public.job_deadline_changes.owner_decision IS
  'Chủ quyết (đợt 2): ACCEPTED | REJECTED. Với xin dời lần thứ tư: chấp nhận thì hạn đổi, status APPLIED; không thì '
  'status REJECTED. Với lần dời đã áp: chấm lý do, hạn giữ nguyên. NULL = chưa chấm.';

-- ---------------------------------------------------------------------------
-- 2. Cửa hẹp đổi hạn
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_private.job_deadline_writer_xids (
  transaction_id xid8 NOT NULL,
  backend_pid integer NOT NULL,
  job_id uuid NOT NULL,
  writer text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (transaction_id, backend_pid, job_id),
  CONSTRAINT job_deadline_writer_xids_writer_chk
    CHECK (writer IN ('postpone_job_v1', 'decide_job_postpone_v1', 'set_job_deadline_owner_v1'))
);
ALTER TABLE app_private.job_deadline_writer_xids OWNER TO postgres;
ALTER TABLE app_private.job_deadline_writer_xids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.job_deadline_writer_xids FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE app_private.job_deadline_writer_xids IS
  'Cửa đổi hạn việc trong ĐÚNG giao dịch hiện tại (khuôn ie_flex_writer_xids). Chỉ job_deadline_write_v1 mở rồi đóng '
  'quanh một lệnh UPDATE; giao dịch lùi thì dòng cũng mất.';

-- Mở cửa, đổi hạn (và +1 lần dời nếu là lần dời), đóng cửa — một lời gọi, không để cửa mở sau lệnh UPDATE.
CREATE OR REPLACE FUNCTION app_private.job_deadline_write_v1(
  p_job uuid, p_deadline timestamptz, p_writer text, p_count_postpone boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF p_job IS NULL OR p_deadline IS NULL OR p_writer IS NULL OR p_count_postpone IS NULL THEN
    RAISE EXCEPTION 'job_deadline_write_v1: thiếu tham số' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app_private.job_deadline_writer_xids (transaction_id, backend_pid, job_id, writer)
  VALUES (pg_catalog.pg_current_xact_id(), pg_catalog.pg_backend_pid(), p_job, p_writer)
  ON CONFLICT (transaction_id, backend_pid, job_id) DO UPDATE SET writer = excluded.writer, opened_at = now();
  UPDATE public.jobs
     SET deadline = p_deadline,
         postpone_count = postpone_count + CASE WHEN p_count_postpone THEN 1 ELSE 0 END
   WHERE id = p_job;
  DELETE FROM app_private.job_deadline_writer_xids w
   WHERE w.transaction_id = pg_catalog.pg_current_xact_id() AND w.backend_pid = pg_catalog.pg_backend_pid()
     AND w.job_id = p_job;
END
$fn$;
ALTER FUNCTION app_private.job_deadline_write_v1(uuid, timestamptz, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.job_deadline_write_v1(uuid, timestamptz, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Trigger chặn đổi hạn đường khác (chỉ khi flags.postpone bật)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.jobs_deadline_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF NEW.deadline IS NOT DISTINCT FROM OLD.deadline OR OLD.deadline IS NULL THEN
    RETURN NEW; -- không đổi, hoặc đặt hạn lần đầu
  END IF;
  IF OLD.organization_id IS NULL OR NOT app_private.org_work_flag_v1(OLD.organization_id, 'postpone') THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM app_private.job_deadline_writer_xids w
              WHERE w.transaction_id = pg_catalog.pg_current_xact_id() AND w.backend_pid = pg_catalog.pg_backend_pid()
                AND w.job_id = OLD.id) THEN
    RETURN NEW;
  END IF;
  -- Dời ngày lễ / hoãn cho người nghỉ của D1C. Biến phiên chỉ được tin khi lệnh chạy bằng vai máy chủ.
  IF TG_ARGV[0] = 'system'
     AND COALESCE(pg_catalog.current_setting('app.job_deadline_writer', true), '') = 'job_deadline_shift_v1' THEN
    RETURN NEW;
  END IF;
  -- Bản web cũ gửi lại hạn đã cắt tới phút khi sửa việc: cùng phút ⇒ coi như không đổi.
  IF NEW.deadline IS NOT NULL
     AND pg_catalog.date_trunc('minute', NEW.deadline) = pg_catalog.date_trunc('minute', OLD.deadline) THEN
    NEW.deadline := OLD.deadline;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Hạn việc chỉ đổi bằng nút Dời trên app.' USING ERRCODE = 'P0001',
    HINT = 'job_rule:deadline_postpone_only';
END
$fn$;
ALTER FUNCTION app_private.jobs_deadline_guard_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.jobs_deadline_guard_v1() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS z20_jobs_deadline_guard_api ON public.jobs;
DROP TRIGGER IF EXISTS z20_jobs_deadline_guard_sys ON public.jobs;
CREATE TRIGGER z20_jobs_deadline_guard_api BEFORE UPDATE OF deadline ON public.jobs FOR EACH ROW
  WHEN (current_user IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_deadline_guard_v1('api');
CREATE TRIGGER z20_jobs_deadline_guard_sys BEFORE UPDATE OF deadline ON public.jobs FOR EACH ROW
  WHEN (current_user NOT IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_deadline_guard_v1('system');

-- ---------------------------------------------------------------------------
-- 4. Trigger chặn xoá việc máy giao / chủ giao / đã tới hạn (chỉ khi flags.postpone bật, chỉ vai API)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.jobs_delete_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF OLD.organization_id IS NULL OR NOT app_private.org_work_flag_v1(OLD.organization_id, 'postpone') THEN
    RETURN OLD;
  END IF;
  IF OLD.source_kind IN ('SYSTEM', 'OWNER') THEN
    RAISE EXCEPTION 'Việc máy giao hoặc chủ giao không xoá được. Làm xong thì bấm Xong; không làm được thì Dời hoặc báo chủ.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:delete_assigned';
  END IF;
  IF OLD.deadline IS NOT NULL
     AND (OLD.deadline AT TIME ZONE app_private.org_timezone_v1(OLD.organization_id))::date
         <= public.org_today_v1(OLD.organization_id) THEN
    RAISE EXCEPTION 'Việc đã tới hạn không xoá được. Làm xong thì bấm Xong, chưa làm được thì Dời.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:delete_due';
  END IF;
  RETURN OLD;
END
$fn$;
ALTER FUNCTION app_private.jobs_delete_guard_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.jobs_delete_guard_v1() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS z20_jobs_delete_guard ON public.jobs;
CREATE TRIGGER z20_jobs_delete_guard BEFORE DELETE ON public.jobs FOR EACH ROW
  WHEN (current_user IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_delete_guard_v1();

-- ---------------------------------------------------------------------------
-- 5. Người nhận việc dời việc
-- ---------------------------------------------------------------------------
-- Huỷ yêu cầu đã mất hiệu lực. Không ghi giả quyết định của chủ.
CREATE OR REPLACE FUNCTION app_private.job_expire_postpone_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  UPDATE public.job_deadline_changes
     SET status='REJECTED'
   WHERE job_id=NEW.id AND organization_id=NEW.organization_id AND status='PENDING_OWNER';
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.job_expire_postpone_v1() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS z30_job_expire_postpone ON public.jobs;
CREATE TRIGGER z30_job_expire_postpone AFTER UPDATE OF status, deadline, assignee_id ON public.jobs
  FOR EACH ROW WHEN (OLD.deadline IS DISTINCT FROM NEW.deadline OR OLD.status IS DISTINCT FROM NEW.status
                    OR OLD.assignee_id IS DISTINCT FROM NEW.assignee_id)
  EXECUTE FUNCTION app_private.job_expire_postpone_v1();

CREATE OR REPLACE FUNCTION public.postpone_job_v1(
  p_job uuid,
  p_to date,
  p_reason_group text,
  p_reason text,
  p_expected_updated_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_job record;
  v_cfg jsonb;
  v_max integer;
  v_window integer;
  v_tz text;
  v_today date;
  v_cur date;
  v_reason text := NULLIF(pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g'), '');
  v_group text := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_reason_group, '')), ''), 'OTHER');
  v_new timestamptz;
  v_seq integer;
  v_change uuid;
  v_after record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Cần đăng nhập để dời việc.' USING ERRCODE = '42501', HINT = 'job_rule:not_signed_in';
  END IF;
  SELECT j.id, j.organization_id, j.assignee_id, j.status, j.updated_at, j.priority, j.deadline, j.postpone_count,
         j.job_type_id
    INTO v_job
    FROM public.jobs j
   WHERE j.id = p_job FOR UPDATE OF j;
  IF NOT FOUND OR v_job.assignee_id IS DISTINCT FROM v_uid OR v_job.organization_id IS NULL
     OR NOT app_private.org_active_member_v1(v_job.organization_id, v_uid) THEN
    RAISE EXCEPTION 'Chỉ người nhận việc mới dời được việc này.' USING ERRCODE = '42501', HINT = 'job_rule:not_assignee';
  END IF;
  IF NOT app_private.org_work_flag_v1(v_job.organization_id, 'postpone') THEN
    RAISE EXCEPTION 'Công ty chưa bật Dời việc.' USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_off';
  END IF;
  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Thiếu phiên bản của việc. Tải lại rồi dời.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_job.status IS DISTINCT FROM 'IN_PROGRESS' OR v_job.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Việc này vừa đổi ở nơi khác. Tải lại rồi xem lại.' USING ERRCODE = 'PT409', HINT = 'job_rule:stale';
  END IF;
  IF v_job.priority = 'URGENT' THEN
    RAISE EXCEPTION 'Việc gấp không dời được. Làm trong hôm nay, hoặc gửi chủ xem để chủ đổi hạn.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_urgent';
  END IF;
  IF app_private.job_is_inspection_v1(p_job, v_job.organization_id, v_job.job_type_id) THEN
    RAISE EXCEPTION 'Việc kiểm tra nhà không dời được. Không làm được thì bấm Báo vướng.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_inspection';
  END IF;
  IF v_job.deadline IS NULL THEN
    RAISE EXCEPTION 'Việc chưa có hạn nên không cần dời.' USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_no_deadline';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Ghi lý do dời việc.' USING ERRCODE = '22023', HINT = 'job_rule:postpone_reason_required';
  END IF;
  IF char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Lý do dài quá 1000 ký tự.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_group !~ '^[A-Z][A-Z0-9_]{0,39}$' THEN
    RAISE EXCEPTION 'Nhóm lý do không hợp lệ.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF p_to IS NULL OR NOT pg_catalog.isfinite(p_to) THEN
    RAISE EXCEPTION 'Chọn ngày dời đến.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;

  v_cfg := app_private.org_work_settings_effective_v1(v_job.organization_id);
  v_max := COALESCE((v_cfg->>'postpone_max')::integer, 3);
  v_window := COALESCE((v_cfg->>'postpone_window_days')::integer, 5);
  v_tz := app_private.org_timezone_v1(v_job.organization_id);
  v_today := public.org_today_v1(v_job.organization_id);
  v_cur := (v_job.deadline AT TIME ZONE v_tz)::date;

  IF p_to <= v_cur THEN
    RAISE EXCEPTION 'Chọn một ngày sau hạn hiện tại (%).', to_char(v_cur, 'DD/MM')
      USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_window';
  END IF;
  IF p_to < v_today THEN
    RAISE EXCEPTION 'Không dời về ngày đã qua.' USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_window';
  END IF;
  IF p_to - v_cur > v_window THEN
    RAISE EXCEPTION 'Mỗi lần chỉ dời tối đa % ngày tính từ hạn hiện tại (%). Chọn ngày sớm hơn.', v_window,
      to_char(v_cur, 'DD/MM') USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_window';
  END IF;
  IF NOT COALESCE(app_private.org_is_workday_v1(v_job.organization_id, p_to), false) THEN
    RAISE EXCEPTION 'Ngày % là Chủ nhật hoặc ngày lễ. Chọn ngày làm khác.', to_char(p_to, 'DD/MM')
      USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_not_workday';
  END IF;
  IF app_private.staff_on_leave_v1(v_uid, p_to) THEN
    RAISE EXCEPTION 'Ngày % bạn nghỉ phép. Chọn ngày làm khác.', to_char(p_to, 'DD/MM')
      USING ERRCODE = 'P0001', HINT = 'job_rule:postpone_not_workday';
  END IF;

  v_new := app_private.job_deadline_on_day_v1(v_job.organization_id, v_job.deadline, p_to);
  -- Dòng việc đã khoá FOR UPDATE ⇒ seq không chạy đua.
  SELECT COALESCE(max(c.seq), 0) + 1 INTO v_seq FROM public.job_deadline_changes c WHERE c.job_id = p_job;

  IF v_job.postpone_count >= v_max THEN
    IF EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = p_job AND c.status = 'PENDING_OWNER') THEN
      RAISE EXCEPTION 'Đã gửi chủ xin dời việc này, đang chờ chủ quyết.' USING ERRCODE = 'P0001',
        HINT = 'job_rule:postpone_pending';
    END IF;
    INSERT INTO public.job_deadline_changes (organization_id, job_id, seq, old_deadline, new_deadline, reason_group,
                                             reason_text, actor_id, kind, status)
    VALUES (v_job.organization_id, p_job, v_seq, v_job.deadline, v_new, v_group, v_reason, v_uid, 'POSTPONE',
            'PENDING_OWNER')
    RETURNING id INTO v_change;
    RETURN jsonb_build_object(
      'status', 'PENDING_OWNER', 'change_id', v_change, 'job_id', p_job, 'deadline', v_job.deadline,
      'requested_deadline', v_new, 'postpone_count', v_job.postpone_count, 'postpone_max', v_max,
      'updated_at', v_job.updated_at);
  END IF;

  INSERT INTO public.job_deadline_changes (organization_id, job_id, seq, old_deadline, new_deadline, reason_group,
                                           reason_text, actor_id, kind, status)
  VALUES (v_job.organization_id, p_job, v_seq, v_job.deadline, v_new, v_group, v_reason, v_uid, 'POSTPONE', 'APPLIED')
  RETURNING id INTO v_change;
  PERFORM app_private.job_deadline_write_v1(p_job, v_new, 'postpone_job_v1', true);

  SELECT j.deadline, j.postpone_count, j.updated_at, j.original_deadline INTO v_after FROM public.jobs j WHERE j.id = p_job;
  RETURN jsonb_build_object(
    'status', 'APPLIED', 'change_id', v_change, 'job_id', p_job, 'deadline', v_after.deadline,
    'original_deadline', v_after.original_deadline, 'postpone_count', v_after.postpone_count, 'postpone_max', v_max,
    'updated_at', v_after.updated_at);
END
$fn$;
ALTER FUNCTION public.postpone_job_v1(uuid, date, text, text, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.postpone_job_v1(uuid, date, text, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.postpone_job_v1(uuid, date, text, text, timestamptz) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Chủ quyết: xin dời lần thứ tư / chấm lý do lần dời đã áp
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decide_job_postpone_v1(p_change uuid, p_accept boolean, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_c record;
  v_job record;
  v_note text := NULLIF(pg_catalog.btrim(COALESCE(p_note, '')), '');
  v_status text;
  v_decision text;
BEGIN
  -- Cùng thứ tự khoá với trigger hết hiệu lực (việc trước, lịch sử sau).
  PERFORM 1 FROM public.jobs j JOIN public.job_deadline_changes c ON c.job_id=j.id AND c.organization_id=j.organization_id
    WHERE c.id=p_change AND app_private.ie_actor_is_company_owner_v1(j.organization_id, v_uid) FOR UPDATE OF j;
  SELECT c.id, c.organization_id, c.job_id, c.kind, c.status, c.old_deadline, c.new_deadline, c.owner_decision
    INTO v_c FROM public.job_deadline_changes c WHERE c.id = p_change FOR UPDATE;
  IF v_uid IS NULL OR NOT FOUND
     OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(v_c.organization_id, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty quyết được lần dời việc.' USING ERRCODE = '42501', HINT = 'job_rule:owner_only';
  END IF;
  IF p_accept IS NULL THEN
    RAISE EXCEPTION 'Chọn Chấp nhận hoặc Không chấp nhận.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_c.kind IS DISTINCT FROM 'POSTPONE' THEN
    RAISE EXCEPTION 'Chỉ quyết được lần dời do nhân viên xin.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'Ghi chú dài quá 500 ký tự.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_c.status = 'REJECTED' AND v_c.owner_decision IS NULL THEN
    RAISE EXCEPTION 'Yêu cầu dời đã hết hiệu lực. Tải lại để xem.' USING ERRCODE='PT409', HINT='job_rule:stale';
  END IF;
  IF v_c.owner_decision IS NOT NULL OR v_c.status = 'REJECTED' THEN
    RAISE EXCEPTION 'Lần dời này đã được quyết. Tải lại để xem.' USING ERRCODE = 'PT409', HINT = 'job_rule:postpone_decided';
  END IF;
  v_decision := CASE WHEN p_accept THEN 'ACCEPTED' ELSE 'REJECTED' END;
  v_status := v_c.status;

  IF v_c.status = 'PENDING_OWNER' THEN
    SELECT j.id, j.status, j.deadline INTO v_job FROM public.jobs j WHERE j.id = v_c.job_id FOR UPDATE;
    IF p_accept THEN
      -- Chỉ áp khi việc còn đang làm và hạn chưa đổi từ lúc xin (không thì chủ bấm Không cho / đặt hạn khác).
      IF v_job.status IS DISTINCT FROM 'IN_PROGRESS' OR v_job.deadline IS DISTINCT FROM v_c.old_deadline THEN
        RAISE EXCEPTION 'Việc đã đổi từ lúc xin dời (đã xong hoặc đã có hạn khác). Tải lại rồi quyết lại.'
          USING ERRCODE = 'PT409', HINT = 'job_rule:stale';
      END IF;
      PERFORM app_private.job_deadline_write_v1(v_c.job_id, v_c.new_deadline, 'decide_job_postpone_v1', true);
      v_status := 'APPLIED';
    ELSE
      v_status := 'REJECTED';
    END IF;
  END IF;

  UPDATE public.job_deadline_changes
     SET status = v_status,
         owner_decision = v_decision,
         owner_decided_by = v_uid,
         owner_decided_at = pg_catalog.now(),
         owner_note = v_note
   WHERE id = p_change;

  RETURN jsonb_build_object(
    'change_id', p_change, 'job_id', v_c.job_id, 'status', v_status, 'owner_decision', v_decision,
    'deadline', (SELECT j.deadline FROM public.jobs j WHERE j.id = v_c.job_id),
    'postpone_count', (SELECT j.postpone_count FROM public.jobs j WHERE j.id = v_c.job_id));
END
$fn$;
ALTER FUNCTION public.decide_job_postpone_v1(uuid, boolean, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_job_postpone_v1(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_job_postpone_v1(uuid, boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Chủ đổi hạn ngoài luật (có lịch sử, không tính lần dời)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_job_deadline_owner_v1(
  p_job uuid,
  p_deadline timestamptz,
  p_reason text,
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
  v_reason text := NULLIF(pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g'), '');
  v_seq integer;
  v_change uuid;
  v_after record;
BEGIN
  SELECT j.id, j.organization_id, j.status, j.updated_at, j.deadline INTO v_job
    FROM public.jobs j WHERE j.id = p_job FOR UPDATE;
  IF v_uid IS NULL OR NOT FOUND OR v_job.organization_id IS NULL
     OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(v_job.organization_id, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty đổi được hạn việc ngoài luật dời.' USING ERRCODE = '42501',
      HINT = 'job_rule:owner_only';
  END IF;
  IF p_deadline IS NULL OR NOT pg_catalog.isfinite(p_deadline) THEN
    RAISE EXCEPTION 'Chọn hạn mới.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Ghi lý do đổi hạn.' USING ERRCODE = '22023', HINT = 'job_rule:owner_reason_required';
  END IF;
  IF char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Lý do dài quá 1000 ký tự.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF (p_expected_updated_at IS NOT NULL AND v_job.updated_at IS DISTINCT FROM p_expected_updated_at)
     OR v_job.status IS DISTINCT FROM 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Việc này vừa đổi ở nơi khác hoặc đã xong. Tải lại rồi xem lại.' USING ERRCODE = 'PT409',
      HINT = 'job_rule:stale';
  END IF;
  IF v_job.deadline IS NOT DISTINCT FROM p_deadline THEN
    RETURN jsonb_build_object('job_id', p_job, 'changed', false, 'deadline', v_job.deadline,
                              'updated_at', v_job.updated_at);
  END IF;

  SELECT COALESCE(max(c.seq), 0) + 1 INTO v_seq FROM public.job_deadline_changes c WHERE c.job_id = p_job;
  INSERT INTO public.job_deadline_changes (organization_id, job_id, seq, old_deadline, new_deadline, reason_group,
                                           reason_text, actor_id, kind, status)
  VALUES (v_job.organization_id, p_job, v_seq, v_job.deadline, p_deadline, 'OWNER', v_reason, v_uid, 'OWNER_SET',
          'APPLIED')
  RETURNING id INTO v_change;
  PERFORM app_private.job_deadline_write_v1(p_job, p_deadline, 'set_job_deadline_owner_v1', false);

  SELECT j.deadline, j.updated_at, j.postpone_count INTO v_after FROM public.jobs j WHERE j.id = p_job;
  RETURN jsonb_build_object('job_id', p_job, 'changed', true, 'change_id', v_change, 'deadline', v_after.deadline,
                            'postpone_count', v_after.postpone_count, 'updated_at', v_after.updated_at);
END
$fn$;
ALTER FUNCTION public.set_job_deadline_owner_v1(uuid, timestamptz, text, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_job_deadline_owner_v1(uuid, timestamptz, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_job_deadline_owner_v1(uuid, timestamptz, text, timestamptz)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Hộp «Duyệt lý do dời» (bản chưa có AI) — chỉ chủ đọc
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.owner_postpone_queue_v1(p_org uuid, p_days integer DEFAULT 14)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 14), 1), 60);
  v_since timestamptz;
  v_max integer;
BEGIN
  IF v_uid IS NULL OR p_org IS NULL
     OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(p_org, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem được hộp duyệt lý do dời.' USING ERRCODE = '42501', HINT = 'job_rule:owner_only';
  END IF;
  v_since := pg_catalog.now() - pg_catalog.make_interval(days => v_days);
  v_max := COALESCE((app_private.org_work_settings_effective_v1(p_org)->>'postpone_max')::integer, 3);

  RETURN (
    WITH rows AS (
      SELECT c.id, c.job_id, c.seq, c.old_deadline, c.new_deadline, c.reason_group, c.reason_text, c.actor_id, c.status,
             c.owner_decision, c.owner_note, c.owner_decided_at, c.ai_verdict, c.ai_note, c.created_at,
             j.code AS job_code, j.title AS job_title, j.status AS job_status, j.deadline AS job_deadline,
             j.original_deadline, j.postpone_count, j.assignee_id, j.building_id, j.room_id,
             b.name AS building_name, r.name AS room_name, pa.full_name AS actor_name,
             (SELECT count(*) FROM public.job_deadline_changes c2
               WHERE c2.job_id = c.job_id AND c2.kind = 'POSTPONE' AND (c2.seq = c.seq OR (c2.seq < c.seq AND c2.status = 'APPLIED'))) AS postpone_no,
             CASE WHEN c.status = 'PENDING_OWNER' THEN 'FOURTH_REQUEST'
                  WHEN c.status = 'APPLIED' AND c.owner_decision IS NULL AND c.ai_verdict IS NULL THEN 'WAITING_REVIEW'
                  ELSE 'DONE' END AS review_state
        FROM public.job_deadline_changes c
        JOIN public.jobs j ON j.id = c.job_id
        LEFT JOIN public.buildings b ON b.id = j.building_id
        LEFT JOIN public.rooms r ON r.id = j.room_id
        LEFT JOIN public.profiles pa ON pa.id = c.actor_id
       WHERE c.organization_id = p_org AND j.organization_id = p_org AND c.kind = 'POSTPONE'
         AND (c.status = 'PENDING_OWNER' OR c.created_at >= v_since))
    SELECT jsonb_build_object(
      'organization_id', p_org,
      'version', 1,
      'today', public.org_today_v1(p_org),
      'days', v_days,
      'postpone_max', v_max,
      'items', COALESCE(jsonb_agg(jsonb_build_object(
        'change_id', x.id, 'job_id', x.job_id, 'job_code', x.job_code, 'job_title', x.job_title,
        'job_status', x.job_status, 'building_id', x.building_id, 'building_name', x.building_name,
        'room_id', x.room_id, 'room_name', x.room_name, 'assignee_id', x.assignee_id, 'actor_id', x.actor_id,
        'actor_name', x.actor_name, 'seq', x.seq, 'postpone_no', x.postpone_no, 'postpone_count', x.postpone_count,
        'old_deadline', x.old_deadline, 'new_deadline', x.new_deadline, 'job_deadline', x.job_deadline,
        'original_deadline', x.original_deadline, 'reason_group', x.reason_group, 'reason_text', x.reason_text,
        'status', x.status, 'review_state', x.review_state, 'owner_decision', x.owner_decision,
        'owner_note', x.owner_note, 'owner_decided_at', x.owner_decided_at, 'ai_verdict', x.ai_verdict,
        'ai_note', x.ai_note, 'created_at', x.created_at)
        ORDER BY (x.review_state = 'FOURTH_REQUEST') DESC, (x.review_state = 'WAITING_REVIEW') DESC, x.created_at DESC,
                 x.id), '[]'::jsonb))
      FROM rows x);
END
$fn$;
ALTER FUNCTION public.owner_postpone_queue_v1(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.owner_postpone_queue_v1(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_postpone_queue_v1(uuid, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Tự kiểm
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_fn text;
  v_defaults jsonb := app_private.org_work_settings_defaults_v1();
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.postpone_job_v1(uuid,date,text,text,timestamptz)',
    'public.decide_job_postpone_v1(uuid,boolean,text)',
    'public.set_job_deadline_owner_v1(uuid,timestamptz,text,timestamptz)',
    'public.owner_postpone_queue_v1(uuid,integer)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'doi_viec_verify: quyền gọi % sai', v_fn USING ERRCODE = '55000';
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'app_private.job_deadline_write_v1(uuid,timestamptz,text,boolean)',
    'app_private.jobs_deadline_guard_v1()',
    'app_private.jobs_delete_guard_v1()'] LOOP
    IF has_function_privilege('authenticated', v_fn, 'EXECUTE') OR has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'doi_viec_verify: % mở cho client', v_fn USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'app_private.job_deadline_writer_xids', 'INSERT')
    OR has_table_privilege('authenticated', 'public.job_deadline_changes', 'INSERT')
    OR has_table_privilege('authenticated', 'public.job_deadline_changes', 'UPDATE') THEN
    RAISE EXCEPTION 'doi_viec_verify: client ghi được cửa hẹp / lịch sử' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.jobs'::regclass AND NOT t.tgisinternal
         AND t.tgname IN ('z20_jobs_deadline_guard_api', 'z20_jobs_deadline_guard_sys', 'z20_jobs_delete_guard')) <> 3 THEN
    RAISE EXCEPTION 'doi_viec_verify: thiếu trigger' USING ERRCODE = '55000';
  END IF;
  -- Khoá cài đặt của đợt 2 phải có trong mặc định (kiểm kiểu của set_org_work_settings_v1 đọc danh sách này).
  IF v_defaults->'flags'->'postpone' IS DISTINCT FROM 'false'::jsonb
    OR v_defaults->'postpone_max' IS DISTINCT FROM '3'::jsonb
    OR v_defaults->'postpone_window_days' IS DISTINCT FROM '5'::jsonb THEN
    RAISE EXCEPTION 'doi_viec_verify: thiếu khoá cài đặt dời việc' USING ERRCODE = '55000';
  END IF;
END $verify$;

COMMIT;
