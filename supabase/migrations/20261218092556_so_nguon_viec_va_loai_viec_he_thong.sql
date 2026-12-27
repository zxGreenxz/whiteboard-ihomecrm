-- Sổ nguồn việc, cột nguồn của việc, loại việc hệ thống (18/12/2026 — plan «việc tự sinh vào Hôm nay», đợt 1 mục 1.4;
-- thiết kế ở mục 5.4 và phần đợt 1 của mục 5.5).
--
-- VÌ SAO. Máy sắp tự sinh việc (kiểm tra nhà, hỏi gia hạn, vệ sinh, decor…). Hôm nay `jobs` không nhớ việc sinh từ nghiệp vụ
-- nào, nên chạy lại bộ sinh là ra việc trùng, và màn Hôm nay không phân được «Máy giao / Chủ giao / Tự tạo». File này đặt nền:
--  1. `jobs` thêm cột nguồn: source_kind (SYSTEM | OWNER | SELF | OTHER), original_deadline (hạn lúc tạo), postpone_count,
--     system_close_reason + system_closed_at (máy đóng), held_reason + held_at (việc đang giữ). Không thêm trạng thái vào
--     `jobs.status` (vẫn chỉ IN_PROGRESS, COMPLETED). Không có cleaning_crew_id (đợt sau).
--  2. Trigger BEFORE INSERT đặt source_kind, không bao giờ ném lỗi, chạy được không cần JWT (cron):
--       biến phiên app.job_source_kind = 'SYSTEM' do hàm phía máy chủ đặt  → SYSTEM (vai API không giả được: bỏ qua biến này)
--       người tạo là người nhận                                             → SELF
--       người tạo là chủ công ty (ie_actor_is_company_owner_v1), người nhận khác → OWNER (kể cả chưa giao ai)
--       còn lại                                                             → OTHER
--     Người tạo: vai API (authenticated/anon) lấy auth.uid() — không tin user_id client gửi; đường máy chủ lấy NEW.user_id.
--     original_deadline := deadline lúc tạo. Vai API không tự đặt được postpone_count, system_close_*, held_* (máy chủ ghi).
--  3. Trigger BEFORE UPDATE ghim: source_kind không đổi; original_deadline không đổi, trừ lần ĐẦU việc có hạn (hạn cũ NULL);
--     vai API không sửa được postpone_count, system_close_*, held_*. Hàm DEFINER (bộ sinh, dời việc ở đợt 2) ghi được.
--  4. Backfill việc cũ theo cùng luật (không ra SYSTEM), original_deadline = deadline. Tắt tạm trigger_jobs_updated_at trong
--     lúc backfill để updated_at giữ nguyên; không đụng assignee_id (không bắn thông báo giao việc), không đụng tiền.
--  5. `public.job_sources` — sổ nguồn việc, UNIQUE (organization_id, source_type, source_key): một khoá chỉ bao giờ có một
--     việc. Chỉ máy chủ ghi. Client chỉ đọc dòng gắn với việc mà mình xem được.
--     Helper (app_private, DEFINER, không mở cho client) cho bộ sinh việc ở D1C:
--       job_source_claim_v1   INSERT … ON CONFLICT DO NOTHING RETURNING id — NULL = khoá đã có, dừng.
--       job_create_system_v1  tạo việc cho một dòng sổ PLANNED chưa có việc, đặt biến phiên SYSTEM trong lúc INSERT.
--       job_source_spawn_v1   claim + tạo việc trong cùng giao dịch.
--       job_system_actor_v1   chủ công ty đang hoạt động (người tạo mặc định cho loại việc hệ thống).
--       job_system_type_id_v1 id loại việc hệ thống theo khoá; thiếu thì tạo (công ty lập sau migration này).
--  6. `job_types` thêm system_key (UNIQUE theo công ty khi khác NULL), standard_minutes, on_site, steps, photo_required.
--     Mỗi công ty còn hoạt động có 8 loại hệ thống: kiem_tra_nha, hoi_gia_han, chot_hd_qua_han, ve_sinh, decor, bao_sale,
--     hoi_can_don (máy sinh, bonus_amount = 0) và sua_chua (nhận loại sửa chữa is_repair đang có, GIỮ bonus_amount).
--     Loại cùng tên đang có (một loại, không thưởng, không phải sửa chữa/hợp đồng) thì nhận làm loại hệ thống thay vì tạo trùng.
--     Loại TẠO MỚI để is_active = false (công tắc đợt chưa bật thì người dùng không thấy gì đổi): ô chọn loại khi tạo/sửa
--     việc tay, màn Loại công việc (web lọc loại có system_key mà đang tắt) và phần đoán/khớp loại của Hermes (vốn chỉ xét
--     loại đang bật) cho ra đúng danh sách như trước. Loại NHẬN LẠI giữ nguyên is_active. Tên loại vẫn hiện ở mọi màn
--     hiện việc (nhúng job_types theo khoá ngoại, không lọc is_active); job_create_system_v1 không đòi loại đang bật.
--     Vai API không đặt/sửa được system_key, không sửa steps/on_site/photo_required của loại hệ thống, không xoá loại hệ thống.
--  7. KHÔNG ẩn loại việc nào ở đây. app_private.job_types_hide_v1 có sẵn để migration sau ẩn theo id khi chủ đã chọn; hàm
--     không đổi job_type_id của việc cũ (thưởng đã tính giữ nguyên).
--
-- Không DROP bảng/cột. Không ghi bảng tiền. Idempotent (lane dán thân hai lần trong một giao dịch).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
BEGIN
  IF to_regclass('public.jobs') IS NULL OR to_regclass('public.job_types') IS NULL
    OR to_regclass('public.organizations') IS NULL OR to_regclass('public.organization_memberships') IS NULL
    OR to_regclass('auth.users') IS NULL
    OR to_regprocedure('app_private.ie_actor_is_company_owner_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('public.my_org_ids()') IS NULL OR to_regprocedure('public.is_super_admin()') IS NULL
    OR to_regprocedure('public.update_updated_at_column()') IS NULL THEN
    RAISE EXCEPTION 'so_nguon_viec_dependency_invalid';
  END IF;
END $requires$;

-- ─────────────────────────────────────────────────────────────────────
-- 1. Cột mới trên jobs. source_kind thêm KHÔNG default: NULL là dấu «chưa backfill» (backfill chạy lại không đè gì);
--    sau backfill mới đặt DEFAULT 'OTHER' (cho đường ghi chế độ replica không chạy trigger) và NOT NULL.
-- ─────────────────────────────────────────────────────────────────────
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS source_kind text,
  ADD COLUMN IF NOT EXISTS original_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS postpone_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS system_close_reason text,
  ADD COLUMN IF NOT EXISTS system_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS held_reason text,
  ADD COLUMN IF NOT EXISTS held_at timestamptz;

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_source_kind_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_kind_check
  CHECK (source_kind IN ('SYSTEM', 'OWNER', 'SELF', 'OTHER'));
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_postpone_count_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_postpone_count_check CHECK (postpone_count >= 0);
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_system_close_reason_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_system_close_reason_check
  CHECK (system_close_reason IS NULL OR system_close_reason IN
    ('RENEWED', 'MOVE_OUT_NOTICE', 'EXIT_CASE', 'NEW_TENANT', 'EXIT_CANCELLED', 'SOURCE_GONE', 'OWNER_CLOSED'));
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_system_close_pair_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_system_close_pair_check
  CHECK ((system_close_reason IS NULL) = (system_closed_at IS NULL));
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_held_reason_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_held_reason_check
  CHECK (held_reason IS NULL OR held_reason IN ('LEAVE', 'UNASSIGNED', 'BLOCKED'));
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_held_pair_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_held_pair_check CHECK ((held_reason IS NULL) = (held_at IS NULL));

-- ─────────────────────────────────────────────────────────────────────
-- 2. Backfill việc cũ (trước khi gắn trigger ghim). Cùng luật với trigger, trừ SYSTEM (việc cũ không có nguồn máy).
--    trigger_jobs_updated_at tắt tạm để updated_at giữ nguyên; trả lại đúng trạng thái cũ của nó.
--    Các trigger UPDATE còn lại của jobs không làm gì ở đây: z95_notify_job_assigned_upd chỉ bắn khi SET assignee_id,
--    zz_khoa_organization_id chỉ khi SET organization_id, jobs_stamp_completion_time chỉ khi status/completion_time đổi.
-- ─────────────────────────────────────────────────────────────────────
DO $backfill$
DECLARE
  v_state "char";
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.source_kind IS NULL) THEN
    RETURN;
  END IF;
  SELECT t.tgenabled INTO v_state FROM pg_catalog.pg_trigger t
   WHERE t.tgrelid = 'public.jobs'::regclass AND t.tgname = 'trigger_jobs_updated_at' AND NOT t.tgisinternal;
  IF v_state IS NOT NULL AND v_state <> 'D' THEN
    EXECUTE 'ALTER TABLE public.jobs DISABLE TRIGGER trigger_jobs_updated_at';
  END IF;

  UPDATE public.jobs j
     SET source_kind = CASE
           WHEN j.assignee_id IS NOT NULL AND j.assignee_id = j.user_id THEN 'SELF'
           WHEN j.organization_id IS NOT NULL AND j.user_id IS NOT NULL
             AND COALESCE(app_private.ie_actor_is_company_owner_v1(j.organization_id, j.user_id), false) THEN 'OWNER'
           ELSE 'OTHER' END,
         original_deadline = j.deadline
   WHERE j.source_kind IS NULL;

  IF v_state IS NOT NULL AND v_state <> 'D' THEN
    EXECUTE CASE v_state
      WHEN 'A' THEN 'ALTER TABLE public.jobs ENABLE ALWAYS TRIGGER trigger_jobs_updated_at'
      WHEN 'R' THEN 'ALTER TABLE public.jobs ENABLE REPLICA TRIGGER trigger_jobs_updated_at'
      ELSE 'ALTER TABLE public.jobs ENABLE TRIGGER trigger_jobs_updated_at' END;
  END IF;
END $backfill$;

ALTER TABLE public.jobs ALTER COLUMN source_kind SET DEFAULT 'OTHER';
ALTER TABLE public.jobs ALTER COLUMN source_kind SET NOT NULL;

-- ─────────────────────────────────────────────────────────────────────
-- 3. Trigger nguồn trên jobs. Hai cặp trigger cùng một hàm: 'api' khi vai API (authenticated/anon) ghi, 'system' khi hàm
--    DEFINER / cron / service ghi. Tên z10_… để chạy SAU jobs_set_user_id_audit và trg_autofill_org (đã có user_id, org).
-- ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app_private.jobs_source_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_api constant boolean := TG_ARGV[0] = 'api';
  v_creator uuid;
  v_kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    BEGIN
      v_creator := CASE WHEN v_api THEN auth.uid() ELSE NEW.user_id END;
      IF NOT v_api AND COALESCE(pg_catalog.current_setting('app.job_source_kind', true), '') = 'SYSTEM' THEN
        v_kind := 'SYSTEM';
      ELSIF v_creator IS NOT NULL AND NEW.assignee_id IS NOT NULL AND NEW.assignee_id = v_creator THEN
        v_kind := 'SELF';
      ELSIF v_creator IS NOT NULL AND NEW.organization_id IS NOT NULL
        AND COALESCE(app_private.ie_actor_is_company_owner_v1(NEW.organization_id, v_creator), false) THEN
        v_kind := 'OWNER';
      ELSE
        v_kind := 'OTHER';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Không bao giờ làm hỏng đường tạo việc: phân loại lỗi thì ghi OTHER.
      v_kind := 'OTHER';
    END;
    NEW.source_kind := v_kind;
    NEW.original_deadline := NEW.deadline;
    IF v_api THEN
      NEW.postpone_count := 0;
      NEW.system_close_reason := NULL;
      NEW.system_closed_at := NULL;
      NEW.held_reason := NULL;
      NEW.held_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: nguồn không đổi; hạn gốc không đổi, trừ lần đầu việc có hạn.
  NEW.source_kind := OLD.source_kind;
  IF OLD.original_deadline IS NULL AND OLD.deadline IS NULL THEN
    NEW.original_deadline := NEW.deadline;
  ELSE
    NEW.original_deadline := OLD.original_deadline;
  END IF;
  IF v_api THEN
    NEW.postpone_count := OLD.postpone_count;
    NEW.system_close_reason := OLD.system_close_reason;
    NEW.system_closed_at := OLD.system_closed_at;
    NEW.held_reason := OLD.held_reason;
    NEW.held_at := OLD.held_at;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS z10_jobs_source_kind_api ON public.jobs;
DROP TRIGGER IF EXISTS z10_jobs_source_kind_sys ON public.jobs;
DROP TRIGGER IF EXISTS z10_jobs_source_pin_api ON public.jobs;
DROP TRIGGER IF EXISTS z10_jobs_source_pin_sys ON public.jobs;
CREATE TRIGGER z10_jobs_source_kind_api BEFORE INSERT ON public.jobs FOR EACH ROW
  WHEN (current_user IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_source_guard_v1('api');
CREATE TRIGGER z10_jobs_source_kind_sys BEFORE INSERT ON public.jobs FOR EACH ROW
  WHEN (current_user NOT IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_source_guard_v1('system');
CREATE TRIGGER z10_jobs_source_pin_api
  BEFORE UPDATE OF source_kind, original_deadline, deadline, postpone_count, system_close_reason, system_closed_at,
    held_reason, held_at
  ON public.jobs FOR EACH ROW
  WHEN (current_user IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_source_guard_v1('api');
CREATE TRIGGER z10_jobs_source_pin_sys
  BEFORE UPDATE OF source_kind, original_deadline, deadline
  ON public.jobs FOR EACH ROW
  WHEN (current_user NOT IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_source_guard_v1('system');

-- ─────────────────────────────────────────────────────────────────────
-- 4. Sổ nguồn việc (mục 5.4).
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.job_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  source_type text NOT NULL,
  source_key text NOT NULL,
  source_ref_id uuid,
  job_id uuid REFERENCES public.jobs(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'PLANNED',
  planned_on date,
  close_reason text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_sources_key_uniq UNIQUE (organization_id, source_type, source_key),
  CONSTRAINT job_sources_source_type_check CHECK (source_type IN (
    'INSPECTION_DUE', 'RENEWAL_ASK', 'OVERDUE_CLOSE', 'CLEAN_ROOM', 'ASK_CLEAN_PASS',
    'DECOR', 'DECOR_BACKLOG', 'REPAIR_REPORT', 'SALE_INFO', 'AI_REDO')),
  CONSTRAINT job_sources_source_key_check CHECK (source_key ~ '^[A-Za-z0-9_:.-]{1,200}$'),
  CONSTRAINT job_sources_state_check CHECK (state IN ('PLANNED', 'OPEN', 'DONE', 'SYSTEM_CLOSED', 'CANCELLED')),
  CONSTRAINT job_sources_close_reason_check CHECK (close_reason IS NULL OR char_length(close_reason) BETWEEN 1 AND 200),
  CONSTRAINT job_sources_meta_check CHECK (jsonb_typeof(meta) = 'object')
);
CREATE INDEX IF NOT EXISTS job_sources_job_idx ON public.job_sources (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS job_sources_ref_idx ON public.job_sources (source_ref_id) WHERE source_ref_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS job_sources_live_idx ON public.job_sources (organization_id, source_type)
  WHERE state IN ('PLANNED', 'OPEN');

DROP TRIGGER IF EXISTS job_sources_updated_at ON public.job_sources;
CREATE TRIGGER job_sources_updated_at BEFORE UPDATE ON public.job_sources FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.job_sources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_sources_org_boundary ON public.job_sources;
DROP POLICY IF EXISTS job_sources_select ON public.job_sources;
CREATE POLICY job_sources_org_boundary ON public.job_sources AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT pg_catalog.unnest(public.my_org_ids())))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT pg_catalog.unnest(public.my_org_ids())));
-- Đọc được dòng sổ khi đọc được việc của nó (RLS của jobs quyết). Dòng chưa có việc chỉ đọc qua RPC phía máy chủ.
CREATE POLICY job_sources_select ON public.job_sources FOR SELECT TO authenticated
  USING ((SELECT public.is_super_admin())
    OR (job_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = job_sources.job_id)));

ALTER TABLE public.job_sources OWNER TO postgres;
REVOKE ALL ON TABLE public.job_sources FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.job_sources TO authenticated;

COMMENT ON TABLE public.job_sources IS
  'Sổ nguồn việc máy sinh: một khoá (công ty, loại nguồn, khoá nguồn) chỉ bao giờ có một việc. Chỉ máy chủ ghi '
  '(app_private.job_source_claim_v1 / job_create_system_v1 / job_source_spawn_v1). PLANNED = có sổ, chưa sinh việc.';

-- ─────────────────────────────────────────────────────────────────────
-- 5. Cột mới trên job_types (mục 5.5).
-- ─────────────────────────────────────────────────────────────────────
ALTER TABLE public.job_types
  ADD COLUMN IF NOT EXISTS system_key text,
  ADD COLUMN IF NOT EXISTS standard_minutes integer,
  ADD COLUMN IF NOT EXISTS on_site boolean,
  ADD COLUMN IF NOT EXISTS steps jsonb,
  ADD COLUMN IF NOT EXISTS photo_required boolean;

ALTER TABLE public.job_types DROP CONSTRAINT IF EXISTS job_types_system_key_check;
ALTER TABLE public.job_types ADD CONSTRAINT job_types_system_key_check
  CHECK (system_key IS NULL OR (system_key ~ '^[a-z][a-z0-9_]{1,39}$' AND organization_id IS NOT NULL));
ALTER TABLE public.job_types DROP CONSTRAINT IF EXISTS job_types_standard_minutes_check;
ALTER TABLE public.job_types ADD CONSTRAINT job_types_standard_minutes_check
  CHECK (standard_minutes IS NULL OR standard_minutes BETWEEN 1 AND 1440);
-- Mỗi bước {key: chuỗi, label: chuỗi, photos_min: số >= 0}; 1–20 bước. Dùng hàm dựng sẵn (jsonb_path_exists) để CHECK
-- không gọi hàm riêng — hàm không mở cho authenticated sẽ làm mọi INSERT/UPDATE của web lỗi quyền.
ALTER TABLE public.job_types DROP CONSTRAINT IF EXISTS job_types_steps_check;
ALTER TABLE public.job_types ADD CONSTRAINT job_types_steps_check
  CHECK (steps IS NULL OR (
    jsonb_typeof(steps) = 'array'
    AND jsonb_array_length(steps) BETWEEN 1 AND 20
    AND NOT jsonb_path_exists(steps,
      '$[*] ? (@.type() != "object" || !exists(@.key ? (@.type() == "string"))
               || !exists(@.label ? (@.type() == "string"))
               || !exists(@.photos_min ? (@.type() == "number" && @ >= 0)))')));

CREATE UNIQUE INDEX IF NOT EXISTS job_types_org_system_key_uidx ON public.job_types (organization_id, system_key)
  WHERE system_key IS NOT NULL;

-- Vai API: không đặt/sửa system_key; loại hệ thống giữ steps/on_site/photo_required; không xoá được loại hệ thống.
-- Đổi tên, thời gian chuẩn, thưởng… vẫn qua màn Loại công việc như cũ.
CREATE OR REPLACE FUNCTION app_private.job_types_system_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.system_key := NULL;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.system_key := OLD.system_key;
    IF OLD.system_key IS NOT NULL THEN
      NEW.steps := OLD.steps;
      NEW.on_site := OLD.on_site;
      NEW.photo_required := OLD.photo_required;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'Loại việc hệ thống không xoá được (máy sinh việc dùng loại này).'
      USING ERRCODE = '42501', HINT = 'job_types_system_undeletable';
  END IF;
  RETURN OLD;
END
$fn$;

DROP TRIGGER IF EXISTS z10_job_types_system_guard ON public.job_types;
CREATE TRIGGER z10_job_types_system_guard BEFORE INSERT OR UPDATE OR DELETE ON public.job_types FOR EACH ROW
  WHEN (current_user IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.job_types_system_guard_v1();

-- ─────────────────────────────────────────────────────────────────────
-- 6. Helper phía máy chủ (không mở cho client).
-- ─────────────────────────────────────────────────────────────────────

-- Chủ công ty đang hoạt động, có tài khoản. Người tạo mặc định cho loại việc hệ thống và việc máy sinh chưa giao ai.
-- Không có chủ thì NULL (không mượn người khác).
CREATE OR REPLACE FUNCTION app_private.job_system_actor_v1(p_org uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT m.user_id
    FROM public.organization_memberships m
    JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = p_org
     AND m.status = 'ACTIVE'
     AND app_private.ie_actor_is_company_owner_v1(p_org, m.user_id)
   ORDER BY m.activated_at NULLS LAST, m.valid_from NULLS LAST, m.user_id
   LIMIT 1;
$fn$;

-- Giành khoá sổ. Trả id dòng MỚI; NULL khi khoá đã có (kể cả phiên khác vừa giành — phiên thua đợi khoá chỉ mục
-- UNIQUE rồi gặp DO NOTHING, không lỗi). Người gọi: chỉ sinh việc khi nhận được id.
CREATE OR REPLACE FUNCTION app_private.job_source_claim_v1(
  p_org uuid,
  p_source_type text,
  p_source_key text,
  p_source_ref_id uuid DEFAULT NULL,
  p_planned_on date DEFAULT NULL,
  p_meta jsonb DEFAULT '{}'::jsonb)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.job_sources (organization_id, source_type, source_key, source_ref_id, planned_on, meta)
  VALUES (p_org, p_source_type, p_source_key, p_source_ref_id, p_planned_on, COALESCE(p_meta, '{}'::jsonb))
  ON CONFLICT (organization_id, source_type, source_key) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;

-- Tạo việc cho một dòng sổ PLANNED chưa có việc (khoá dòng sổ trước). Dòng đã có việc / đã đóng / đã huỷ ⇒ NULL, không
-- tạo. Đặt app.job_source_kind = 'SYSTEM' (cục bộ giao dịch) quanh INSERT rồi trả lại giá trị cũ.
-- Người tạo (user_id): p_user_id, không có thì người nhận, không có nữa thì chủ công ty — để việc máy sinh không lọt vào
-- danh sách «việc tôi tạo» của chủ (useDayWork lọc assignee_id hoặc user_id).
CREATE OR REPLACE FUNCTION app_private.job_create_system_v1(
  p_source_id uuid,
  p_job_type_id uuid,
  p_title text,
  p_building_id uuid DEFAULT NULL,
  p_room_id uuid DEFAULT NULL,
  p_assignee_id uuid DEFAULT NULL,
  p_deadline timestamptz DEFAULT NULL,
  p_priority text DEFAULT 'NORMAL',
  p_description text DEFAULT NULL,
  p_held_reason text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_src public.job_sources%ROWTYPE;
  v_user uuid;
  v_job uuid;
  v_prev text;
BEGIN
  SELECT * INTO v_src FROM public.job_sources s WHERE s.id = p_source_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_source_not_found' USING ERRCODE = '22023';
  END IF;
  IF v_src.job_id IS NOT NULL OR v_src.state <> 'PLANNED' THEN
    RETURN NULL;
  END IF;
  IF p_job_type_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.job_types t WHERE t.id = p_job_type_id AND t.organization_id = v_src.organization_id
  ) THEN
    RAISE EXCEPTION 'job_create_system_type_invalid' USING ERRCODE = '22023';
  END IF;
  v_user := COALESCE(p_user_id, p_assignee_id, app_private.job_system_actor_v1(v_src.organization_id));
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'job_create_system_no_actor' USING ERRCODE = '22023';
  END IF;

  v_prev := pg_catalog.current_setting('app.job_source_kind', true);
  PERFORM pg_catalog.set_config('app.job_source_kind', 'SYSTEM', true);
  INSERT INTO public.jobs (user_id, organization_id, title, description, building_id, room_id, job_type_id, priority,
                           assignee_id, deadline, status, started_at, visible_to_customer, held_reason, held_at)
  VALUES (v_user, v_src.organization_id, p_title, p_description, p_building_id, p_room_id, p_job_type_id,
          COALESCE(p_priority, 'NORMAL'), p_assignee_id, p_deadline, 'IN_PROGRESS', pg_catalog.clock_timestamp(), false,
          p_held_reason, CASE WHEN p_held_reason IS NOT NULL THEN pg_catalog.now() END)
  RETURNING id INTO v_job;
  PERFORM pg_catalog.set_config('app.job_source_kind', COALESCE(v_prev, ''), true);

  UPDATE public.job_sources SET job_id = v_job, state = 'OPEN' WHERE id = v_src.id;
  RETURN v_job;
END
$fn$;

-- Giành khoá + tạo việc trong cùng giao dịch. Khoá đã có ⇒ trả dòng cũ, o_created = false, không tạo gì.
CREATE OR REPLACE FUNCTION app_private.job_source_spawn_v1(
  p_org uuid,
  p_source_type text,
  p_source_key text,
  p_job_type_id uuid,
  p_title text,
  p_source_ref_id uuid DEFAULT NULL,
  p_building_id uuid DEFAULT NULL,
  p_room_id uuid DEFAULT NULL,
  p_assignee_id uuid DEFAULT NULL,
  p_deadline timestamptz DEFAULT NULL,
  p_priority text DEFAULT 'NORMAL',
  p_description text DEFAULT NULL,
  p_held_reason text DEFAULT NULL,
  p_meta jsonb DEFAULT '{}'::jsonb,
  OUT o_source_id uuid,
  OUT o_job_id uuid,
  OUT o_created boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  o_source_id := app_private.job_source_claim_v1(p_org, p_source_type, p_source_key, p_source_ref_id, NULL, p_meta);
  IF o_source_id IS NULL THEN
    SELECT s.id, s.job_id INTO o_source_id, o_job_id
      FROM public.job_sources s
     WHERE s.organization_id = p_org AND s.source_type = p_source_type AND s.source_key = p_source_key;
    o_created := false;
    RETURN;
  END IF;
  o_job_id := app_private.job_create_system_v1(o_source_id, p_job_type_id, p_title, p_building_id, p_room_id,
    p_assignee_id, p_deadline, p_priority, p_description, p_held_reason, NULL);
  o_created := o_job_id IS NOT NULL;
END
$fn$;

-- Tạo đủ loại việc hệ thống cho một công ty. Chỉ thêm, không sửa loại đã gắn khoá, không đổi tên, không đổi thưởng.
--   sua_chua: đúng một loại is_repair đang dùng ⇒ gắn khoá (giữ bonus_amount); không có ⇒ tạo «Sửa chữa» thưởng 0;
--             nhiều hơn một ⇒ bỏ qua, báo lại cho chủ chọn.
--   loại khác: đúng một loại đang dùng cùng tên (không phân hoa thường), không thưởng, không phải sửa chữa/hợp đồng ⇒ gắn
--             khoá; có loại cùng tên nhưng không nhận được ⇒ bỏ qua (không tạo tên trùng); không có ⇒ tạo mới thưởng 0.
--   Loại tạo mới luôn is_active = false: không vào ô chọn tay / phần đoán loại của Hermes cho tới khi đợt sau quyết bật.
--   Loại nhận lại giữ is_active như cũ (vẫn chọn được như hôm nay).
-- Trả {created:[…], adopted:[…], skipped:{khoá: lý do}}.
CREATE OR REPLACE FUNCTION app_private.job_types_ensure_system_v1(p_org uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  c record;
  v_actor uuid;
  v_n integer;
  v_id uuid;
  v_created text[] := '{}';
  v_adopted text[] := '{}';
  v_skipped jsonb := '{}'::jsonb;
  v_note constant text := 'Loại việc hệ thống: máy sinh việc dùng loại này. Đổi tên, thời gian chuẩn được; không xoá được.';
BEGIN
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org) THEN
    RAISE EXCEPTION 'job_types_ensure_org_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('job_types_system:' || p_org::text, 0));
  v_actor := app_private.job_system_actor_v1(p_org);

  FOR c IN
    SELECT * FROM (VALUES
      (1, 'kiem_tra_nha',    'Kiểm tra nhà',    20,   true,  true,  NULL::jsonb),
      (2, 'hoi_gia_han',     'Hỏi gia hạn',     10,   false, false, NULL::jsonb),
      (3, 'chot_hd_qua_han', 'Chốt HĐ quá hạn', NULL, false, false, NULL::jsonb),
      (4, 've_sinh',         'Vệ sinh',         120,  true,  true,  NULL::jsonb),
      (5, 'decor',           'Decor',           120,  true,  true,  '[
        {"key": "xep_do",          "label": "Xếp đồ đạc gọn, báo món hư hoặc thiếu.",       "photos_min": 1},
        {"key": "trang_tri",       "label": "Bày đồ trang trí, treo túi thơm.",             "photos_min": 1},
        {"key": "thu_thiet_bi",    "label": "Bật thử đèn, máy lạnh, nước nóng, vòi nước.",  "photos_min": 1},
        {"key": "wc_bep",          "label": "Kiểm tra nhà vệ sinh và bếp sạch, khô.",       "photos_min": 1},
        {"key": "chup_toan_phong", "label": "Chụp toàn phòng để đăng tin cho thuê.",        "photos_min": 1}
      ]'::jsonb),
      (6, 'bao_sale',        'Báo sale',        NULL, false, false, NULL::jsonb),
      (7, 'hoi_can_don',     'Hỏi cần dọn',     NULL, false, false, NULL::jsonb),
      (8, 'sua_chua',        'Sửa chữa',        45,   true,  NULL::boolean, NULL::jsonb)
    ) AS v(ord, system_key, name, standard_minutes, on_site, photo_required, steps)
    ORDER BY ord
  LOOP
    IF EXISTS (SELECT 1 FROM public.job_types t WHERE t.organization_id = p_org AND t.system_key = c.system_key) THEN
      CONTINUE;
    END IF;

    IF c.system_key = 'sua_chua' THEN
      SELECT count(*), min(t.id::text)::uuid INTO v_n, v_id FROM public.job_types t
       WHERE t.organization_id = p_org AND t.is_repair AND COALESCE(t.is_active, true) AND t.system_key IS NULL;
      IF v_n > 1 THEN
        v_skipped := v_skipped || jsonb_build_object(c.system_key, 'nhieu_loai_sua_chua');
        CONTINUE;
      END IF;
    ELSE
      SELECT count(*) INTO v_n FROM public.job_types t
       WHERE t.organization_id = p_org AND COALESCE(t.is_active, true)
         AND pg_catalog.lower(pg_catalog.btrim(t.name)) = pg_catalog.lower(c.name);
      SELECT min(t.id::text)::uuid INTO v_id FROM public.job_types t
       WHERE t.organization_id = p_org AND COALESCE(t.is_active, true)
         AND pg_catalog.lower(pg_catalog.btrim(t.name)) = pg_catalog.lower(c.name)
         AND t.system_key IS NULL AND t.bonus_amount = 0 AND NOT t.is_repair AND NOT t.is_contract;
      IF v_n > 1 OR (v_n = 1 AND v_id IS NULL) THEN
        v_skipped := v_skipped || jsonb_build_object(c.system_key, 'trung_ten_loai_dang_co');
        CONTINUE;
      END IF;
    END IF;

    IF v_n = 1 AND v_id IS NOT NULL THEN
      UPDATE public.job_types t
         SET system_key = c.system_key,
             standard_minutes = COALESCE(t.standard_minutes, c.standard_minutes),
             on_site = COALESCE(t.on_site, c.on_site),
             photo_required = COALESCE(t.photo_required, c.photo_required),
             steps = COALESCE(t.steps, c.steps),
             updated_at = pg_catalog.now()
       WHERE t.id = v_id;
      v_adopted := v_adopted || c.system_key;
      CONTINUE;
    END IF;

    IF v_actor IS NULL THEN
      v_skipped := v_skipped || jsonb_build_object(c.system_key, 'chua_co_chu_cong_ty');
      CONTINUE;
    END IF;
    INSERT INTO public.job_types (user_id, organization_id, name, description, bonus_amount, is_repair, is_contract,
                                  is_active, system_key, standard_minutes, on_site, photo_required, steps)
    VALUES (v_actor, p_org, c.name, v_note, 0, c.system_key = 'sua_chua', false,
            false, c.system_key, c.standard_minutes, c.on_site, c.photo_required, c.steps);
    v_created := v_created || c.system_key;
  END LOOP;

  RETURN jsonb_build_object('created', to_jsonb(v_created), 'adopted', to_jsonb(v_adopted), 'skipped', v_skipped);
END
$fn$;

-- Id loại việc hệ thống theo khoá; công ty chưa có thì tạo đủ bộ trước (công ty lập sau migration này).
CREATE OR REPLACE FUNCTION app_private.job_system_type_id_v1(p_org uuid, p_system_key text)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  SELECT t.id INTO v_id FROM public.job_types t WHERE t.organization_id = p_org AND t.system_key = p_system_key;
  IF v_id IS NULL THEN
    PERFORM app_private.job_types_ensure_system_v1(p_org);
    SELECT t.id INTO v_id FROM public.job_types t WHERE t.organization_id = p_org AND t.system_key = p_system_key;
  END IF;
  RETURN v_id;
END
$fn$;

-- Ẩn loại việc theo id (is_active = false). CHƯA GỌI Ở ĐÂU: chủ chọn danh sách xong thì một migration sau gọi
--   SELECT app_private.job_types_hide_v1('<org>'::uuid, ARRAY['<id>', …]::uuid[]);
-- Chỉ đổi job_types.is_active / updated_at — việc cũ giữ job_type_id, thưởng đã tính không đổi. Từ chối loại hệ thống
-- và id không thuộc công ty. Trả số loại vừa ẩn.
CREATE OR REPLACE FUNCTION app_private.job_types_hide_v1(p_org uuid, p_type_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_n integer;
BEGIN
  IF p_org IS NULL OR p_type_ids IS NULL OR cardinality(p_type_ids) = 0 THEN
    RAISE EXCEPTION 'job_types_hide_invalid' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_type_ids) x(id)
     WHERE NOT EXISTS (SELECT 1 FROM public.job_types t WHERE t.id = x.id AND t.organization_id = p_org)
  ) THEN
    RAISE EXCEPTION 'job_types_hide_not_in_org' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_types t WHERE t.id = ANY (p_type_ids) AND t.system_key IS NOT NULL) THEN
    RAISE EXCEPTION 'job_types_hide_system_type' USING ERRCODE = '22023';
  END IF;
  UPDATE public.job_types t SET is_active = false, updated_at = pg_catalog.now()
   WHERE t.id = ANY (p_type_ids) AND t.organization_id = p_org AND COALESCE(t.is_active, true);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$fn$;

-- Quyền: mọi hàm mới chỉ chủ hàm gọi (trigger không cần quyền EXECUTE lúc chạy).
REVOKE ALL ON FUNCTION app_private.jobs_source_guard_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_types_system_guard_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_system_actor_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_source_claim_v1(uuid, text, text, uuid, date, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_create_system_v1(uuid, uuid, text, uuid, uuid, uuid, timestamptz, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_source_spawn_v1(uuid, text, text, uuid, text, uuid, uuid, uuid, uuid, timestamptz, text,
  text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_types_ensure_system_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_system_type_id_v1(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.job_types_hide_v1(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────
-- 7. Loại việc hệ thống cho mọi công ty còn hoạt động. Công ty lập sau: job_system_type_id_v1 tạo khi bộ sinh cần.
-- ─────────────────────────────────────────────────────────────────────
DO $seed$
DECLARE
  o record;
  r jsonb;
  v_bat_truoc uuid[];
  v_bat_sau uuid[];
BEGIN
  -- Ô chọn loại phải y như trước khi áp: tập loại đang bật không được đổi.
  v_bat_truoc := ARRAY(SELECT t.id FROM public.job_types t WHERE COALESCE(t.is_active, true) ORDER BY t.id);
  FOR o IN SELECT org.id, org.slug FROM public.organizations org WHERE org.status <> 'CLOSED' ORDER BY org.created_at, org.id LOOP
    r := app_private.job_types_ensure_system_v1(o.id);
    IF r->'created' <> '[]'::jsonb OR r->'adopted' <> '[]'::jsonb OR r->'skipped' <> '{}'::jsonb THEN
      RAISE NOTICE 'loai viec he thong %: %', o.slug, r;
    END IF;
  END LOOP;
  v_bat_sau := ARRAY(SELECT t.id FROM public.job_types t WHERE COALESCE(t.is_active, true) ORDER BY t.id);
  IF v_bat_sau IS DISTINCT FROM v_bat_truoc THEN
    RAISE EXCEPTION 'so_nguon_viec_check: tap loai viec dang bat bi doi (% -> % loai)',
      cardinality(v_bat_truoc), cardinality(v_bat_sau);
  END IF;
END $seed$;

DO $check$
DECLARE
  v_bad integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.source_kind IS NULL) THEN
    RAISE EXCEPTION 'so_nguon_viec_check: con viec chua co source_kind';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.jobs'::regclass
       AND t.tgname IN ('z10_jobs_source_kind_api', 'z10_jobs_source_kind_sys', 'z10_jobs_source_pin_api',
                        'z10_jobs_source_pin_sys') AND t.tgenabled <> 'D') <> 4 THEN
    RAISE EXCEPTION 'so_nguon_viec_check: thieu trigger nguon tren jobs';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.jobs'::regclass
              AND t.tgname = 'trigger_jobs_updated_at' AND t.tgenabled = 'D') THEN
    RAISE EXCEPTION 'so_nguon_viec_check: trigger_jobs_updated_at bi bo tat';
  END IF;
  -- Công ty còn hoạt động có chủ: đủ 7 loại máy sinh (sua_chua có thể bị bỏ qua khi có nhiều loại sửa chữa — NOTICE ở trên).
  SELECT count(*) INTO v_bad FROM public.organizations org
   WHERE org.status <> 'CLOSED' AND app_private.job_system_actor_v1(org.id) IS NOT NULL
     AND (SELECT count(*) FROM public.job_types t WHERE t.organization_id = org.id AND t.system_key IN
           ('kiem_tra_nha', 'hoi_gia_han', 'chot_hd_qua_han', 've_sinh', 'decor', 'bao_sale', 'hoi_can_don')) < 7
     AND NOT EXISTS (SELECT 1 FROM public.job_types t WHERE t.organization_id = org.id AND COALESCE(t.is_active, true)
           AND t.system_key IS NULL AND pg_catalog.lower(pg_catalog.btrim(t.name)) IN
           ('kiểm tra nhà', 'hỏi gia hạn', 'chốt hđ quá hạn', 'vệ sinh', 'decor', 'báo sale', 'hỏi cần dọn'));
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'so_nguon_viec_check: % cong ty thieu loai viec he thong', v_bad;
  END IF;
  IF has_function_privilege('authenticated', 'app_private.job_source_claim_v1(uuid,text,text,uuid,date,jsonb)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'app_private.job_types_ensure_system_v1(uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'app_private.job_types_hide_v1(uuid,uuid[])', 'EXECUTE')
    OR has_table_privilege('authenticated', 'public.job_sources', 'INSERT')
    OR has_table_privilege('authenticated', 'public.job_sources', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.job_sources', 'DELETE')
    OR has_table_privilege('anon', 'public.job_sources', 'SELECT') THEN
    RAISE EXCEPTION 'so_nguon_viec_check: quyen helper hoac job_sources mo qua rong';
  END IF;
END $check$;

COMMIT;

NOTIFY pgrst, 'reload schema';
