-- =============================================================================
-- Đợt 3 «việc tự sinh vào Hôm nay» — 3.1: sinh việc vệ sinh khi bấm Thanh lý (plan Đợt 3 mục 3.1, 5.4).
--
-- VÌ SAO. Khách trả phòng thì phòng phải được dọn; hôm nay không ai nhớ tạo việc, phòng nằm bẩn tới khi có khách hỏi.
-- Từ file này, mỗi hồ sơ trả phòng mới (`contract_exit_cases`, mọi đường: TerminateDialog DEFERRED/IMMEDIATE qua
-- confirm_contract_return_v2, Hermes gọi confirm_contract_return_v1) tự sinh việc:
--   • không phải sang nhượng ⇒ sổ CLEAN_ROOM + `contract:<id>`: nhận lại đúng dòng PLANNED của báo trả (nếu có), không
--     có thì giành khoá mới; tạo việc `ve_sinh` hạn `cleaning_days` ngày làm (mặc định 1, bỏ Chủ nhật + ngày lễ công ty)
--     tính từ hôm bấm. Bên vệ sinh chưa có tài khoản/link (đợt 3.3 chưa làm) ⇒ việc sinh ra ở trạng thái giữ UNASSIGNED,
--     nằm ở hộp chờ quyết của chủ («Việc vệ sinh chưa có ai nhận», plan mục Luật và ca biên). Bên vệ sinh của toà ghi
--     vào meta.cleaning_crew_id của dòng sổ (không thêm cột jobs.cleaning_crew_id ở lượt này — app vệ sinh 3.3 đọc sổ).
--   • sang nhượng (`contract_exit_early_terms.early_reason` ∈ SALE_ASSISTED, SELF_FOUND — đúng isTransferReason của web)
--     ⇒ không dọn ngay; sổ ASK_CLEAN_PASS + `exit_case:<id>`, việc `hoi_can_don` giao người phụ trách toà, hạn cuối ngày
--     làm đầu tiên từ hôm bấm. Dòng PLANNED của báo trả giữ nguyên chờ quản lý trả lời qua decide_turnover_clean_v1.
--   • phòng đã có việc dọn do nhân viên tự tạo trong 2 ngày gần đây (loại cùng system_key `ve_sinh`, cùng room_id, chưa
--     gắn sổ nào) ⇒ gắn sổ vào việc đó, không tạo thêm.
--   • toà loại trừ (`building_duties.excluded`) ⇒ không sinh gì.
--
-- CÔNG TẮC. Chỉ chạy khi `flags.autogen` (công tắc tổng của bộ sinh, plan 5.3) VÀ `flags.turnover` cùng bật; cả hai mặc
-- định false ⇒ áp xong, Thanh lý chạy đúng như hôm nay (trigger chỉ đọc cài đặt rồi thoát, không ghi gì).
--
-- KHÔNG LÀM HỎNG THANH LÝ. Trigger là CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED (chạy lúc cuối giao dịch ⇒ thấy
-- dòng contract_exit_early_terms mà confirm_contract_return_v2 ghi SAU hồ sơ). Mỗi lần chạy đúng MỘT khối bắt lỗi
-- (kể cả phần đọc công tắc): lỗi gì cũng chỉ ghi app_private.job_autogen_errors (nguồn TURNOVER_EXIT) rồi trả về, giao
-- dịch của người bấm vẫn commit. Lượt quét 15 phút (file 20261218142915) chạy lại hàm sinh cho hồ sơ gần đây — hàm
-- idempotent theo khoá sổ nên chạy lại không ra việc thứ hai.
--
-- ĐỔI LOẠI SAU KHI TẠO. update_contract_exit_case_kind_v1 chỉ đổi current_kind (NATURAL_EXPIRY / EARLY_RETURN /
-- FORFEIT): cả ba loại khách đều đã rời phòng ⇒ không đổi việc. Điều quyết dọn hay hỏi là early_reason (đặt/đổi qua
-- set_contract_exit_early_terms_v1, có thể SAU khi tạo hồ sơ): lượt quét đánh giá lại hồ sơ PENDING — sang nhượng chuyển
-- thành không sang nhượng ⇒ đóng việc hỏi (SOURCE_GONE) và sinh việc vệ sinh; chiều ngược lại giữ việc vệ sinh đã sinh
-- (dọn thừa không hại; quản lý tự đóng nếu không cần).
--
-- room_turnovers (plan 3.7) KHÔNG ghi ở lượt này: chưa có decor (3.4) để đưa phòng sang READY, ghi PENDING bây giờ sẽ làm
-- phòng kẹt «Đang chuẩn bị» trên Sale phòng / link công khai / bot. Ghi chú ở file tiến độ D3-MC.
--
-- Không DROP dữ liệu. Không đụng bảng tiền, không đụng hàm hermes_*. Chạy lại được (lane dán thân hai lần).
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
BEGIN
  IF to_regclass('public.contract_exit_cases') IS NULL
    OR to_regclass('public.contract_exit_early_terms') IS NULL
    OR to_regclass('public.job_sources') IS NULL
    OR to_regclass('public.jobs') IS NULL
    OR to_regclass('public.job_types') IS NULL
    OR to_regclass('public.building_duties') IS NULL
    OR to_regclass('public.rooms') IS NULL
    OR to_regclass('public.buildings') IS NULL
    OR to_regclass('public.profiles') IS NULL
    OR to_regprocedure('app_private.job_source_claim_v1(uuid,text,text,uuid,date,jsonb)') IS NULL
    OR to_regprocedure('app_private.job_create_system_v1(uuid,uuid,text,uuid,uuid,uuid,timestamptz,text,text,text,uuid)') IS NULL
    OR to_regprocedure('app_private.job_source_spawn_v1(uuid,text,text,uuid,text,uuid,uuid,uuid,uuid,timestamptz,text,text,text,jsonb)') IS NULL
    OR to_regprocedure('app_private.job_system_type_id_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_work_flag_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_work_settings_effective_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.org_next_workday_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_timezone_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.staff_on_leave_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.building_manager_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.building_excluded_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.job_autogen_log_error_v1(uuid,text,timestamptz,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'viec_ve_sinh_khi_thanh_ly_requires_missing' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.jobs'::regclass AND NOT a.attisdropped
         AND a.attname IN ('source_kind', 'held_reason', 'system_close_reason', 'system_closed_at', 'exclude_from_salary',
                           'room_id', 'created_at')) <> 7
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                    WHERE a.attrelid = 'public.contract_exit_early_terms'::regclass AND NOT a.attisdropped
                      AND a.attname = 'early_reason') THEN
    RAISE EXCEPTION 'viec_ve_sinh_khi_thanh_ly_requires_columns' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Hạn theo ngày làm: cuối ngày làm thứ p_days SAU p_base (p_days <= 0 ⇒ ngày làm đầu tiên từ p_base trở đi).
-- ---------------------------------------------------------------------------
-- YC-07. Chỉ ghi khoá sự kiện ngày nghỉ để quét lại, kể cả khi nghỉ Tết dài hơn cửa sổ 3 ngày.
CREATE TABLE IF NOT EXISTS app_private.turnover_pending_events (
  organization_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('EXIT','TRANSFER')),
  ref_id uuid NOT NULL,
  event_day date NOT NULL,
  PRIMARY KEY(organization_id,kind,ref_id)
);
ALTER TABLE app_private.turnover_pending_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.turnover_pending_events FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.turnover_due_v1(p_org uuid, p_base date, p_days integer)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_day date;
BEGIN
  IF p_org IS NULL OR p_base IS NULL THEN
    RETURN NULL;
  END IF;
  IF COALESCE(p_days, 0) <= 0 THEN
    v_day := app_private.org_next_workday_v1(p_org, p_base);
  ELSE
    v_day := p_base;
    FOR i IN 1 .. LEAST(p_days, 30) LOOP
      v_day := app_private.org_next_workday_v1(p_org, v_day + 1);
      EXIT WHEN v_day IS NULL;
    END LOOP;
  END IF;
  IF v_day IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (v_day::timestamp + interval '23:59:59.999') AT TIME ZONE app_private.org_timezone_v1(p_org);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Máy đóng việc của một dòng sổ (việc máy sinh còn mở) và chốt dòng sổ. Việc nhân viên tự tạo được gắn sổ thì KHÔNG
--    đóng (người thật quyết), chỉ chốt sổ. Dùng chung cho 3.1 (SOURCE_GONE) và 3.5 (EXIT_CANCELLED).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.turnover_close_source_v1(
  p_source uuid, p_job_reason text, p_source_state text, p_close_reason text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  s public.job_sources%ROWTYPE;
  v_closed boolean := false;
BEGIN
  IF p_source_state NOT IN ('SYSTEM_CLOSED', 'CANCELLED') THEN
    RAISE EXCEPTION 'turnover_close_source_state' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.job_sources WHERE id = p_source FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF s.job_id IS NOT NULL THEN
    UPDATE public.jobs
       SET status = 'COMPLETED', held_reason = NULL, held_at = NULL, exclude_from_salary = true,
           system_close_reason = p_job_reason, system_closed_at = pg_catalog.now()
     WHERE id = s.job_id AND organization_id = s.organization_id AND status = 'IN_PROGRESS' AND source_kind = 'SYSTEM';
    v_closed := FOUND;
  END IF;
  IF s.state IN ('PLANNED', 'OPEN') OR v_closed THEN
    UPDATE public.job_sources SET state = p_source_state, close_reason = left(p_close_reason, 200) WHERE id = s.id;
  END IF;
  RETURN CASE WHEN v_closed THEN 'job_closed' ELSE 'source_closed' END;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Mở việc vệ sinh cho một khoá CLEAN_ROOM (dùng cho Thanh lý `contract:<id>` và chuyển phòng `transfer:<id>`).
--    Khoá đã có việc / đã đóng ⇒ không làm gì. Dòng PLANNED (báo trả) ⇒ nhận lại. Dòng CANCELLED chưa từng có việc
--    (báo trả rồi huỷ) ⇒ mở lại thành PLANNED rồi dùng (một khoá vẫn chỉ một việc).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.turnover_clean_open_v1(
  p_org uuid, p_key text, p_ref uuid, p_room uuid, p_building uuid, p_base date, p_now timestamptz,
  p_meta jsonb, p_description text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  s public.job_sources%ROWTYPE;
  v_sid uuid;
  v_staff record;
  v_type uuid;
  v_job uuid;
  v_crew uuid;
  v_title text;
BEGIN
  SELECT * INTO s FROM public.job_sources
   WHERE organization_id = p_org AND source_type = 'CLEAN_ROOM' AND source_key = p_key FOR UPDATE;
  IF FOUND THEN
    IF s.job_id IS NOT NULL OR s.state NOT IN ('PLANNED', 'CANCELLED') THEN
      RETURN 'clean_exists';
    END IF;
    UPDATE public.job_sources
       SET state = 'PLANNED', close_reason = NULL, planned_on = COALESCE(planned_on, p_base),
           source_ref_id = COALESCE(p_ref, source_ref_id), meta = meta || COALESCE(p_meta, '{}'::jsonb)
     WHERE id = s.id;
    v_sid := s.id;
  ELSE
    v_sid := app_private.job_source_claim_v1(p_org, 'CLEAN_ROOM', p_key, p_ref, p_base, COALESCE(p_meta, '{}'::jsonb));
    IF v_sid IS NULL THEN
      RETURN 'clean_exists';
    END IF;
  END IF;

  -- Hai lượt trả phòng sát nhau không được nhận cùng một việc tự tạo.
  PERFORM pg_advisory_xact_lock(hashtextextended('turnover:room:' || p_room::text,0));
  -- Việc dọn nhân viên tự tạo cho đúng phòng trong 2 ngày gần đây, chưa gắn sổ nào ⇒ gắn sổ vào đó.
  SELECT j.id, j.status INTO v_staff
    FROM public.jobs j
    JOIN public.job_types t ON t.id = j.job_type_id AND t.organization_id = p_org AND t.system_key = 've_sinh'
   WHERE j.organization_id = p_org AND j.room_id = p_room AND j.source_kind <> 'SYSTEM'
     AND j.created_at >= p_now - interval '2 days'
     AND NOT EXISTS (SELECT 1 FROM public.job_sources x WHERE x.job_id = j.id)
   ORDER BY j.created_at DESC, j.id
   LIMIT 1 FOR UPDATE OF j;
  IF FOUND THEN
    UPDATE public.job_sources
       SET job_id = v_staff.id, state = CASE WHEN v_staff.status = 'COMPLETED' THEN 'DONE' ELSE 'OPEN' END,
           meta = meta || jsonb_build_object('attached_staff_job', true)
     WHERE id = v_sid;
    RETURN 'clean_attached';
  END IF;

  v_type := app_private.job_system_type_id_v1(p_org, 've_sinh');
  IF v_type IS NULL THEN
    -- Công ty chưa có loại việc hệ thống (không có chủ): sổ giữ PLANNED, lượt quét sau làm lại.
    RETURN 'no_type';
  END IF;
  v_crew := (SELECT d.cleaning_crew_id FROM public.building_duties d WHERE d.building_id = p_building AND NOT d.excluded);
  v_title := 'Vệ sinh phòng ' || COALESCE((SELECT r.name FROM public.rooms r WHERE r.id = p_room), '?')
             || ' – ' || COALESCE((SELECT b.name FROM public.buildings b WHERE b.id = p_building), '?');
  -- Chưa có app/link của bên vệ sinh (3.3) ⇒ không có người nhận: việc giữ UNASSIGNED ở hộp chờ quyết của chủ.
  v_job := app_private.job_create_system_v1(
    v_sid, v_type, v_title, p_building, p_room, NULL,
    app_private.turnover_due_v1(p_org, p_base,
      COALESCE((app_private.org_work_settings_effective_v1(p_org)->>'cleaning_days')::integer, 1)),
    'NORMAL', p_description, 'UNASSIGNED', NULL);
  IF v_job IS NULL THEN
    RETURN 'clean_exists';
  END IF;
  UPDATE public.job_sources SET meta = meta || jsonb_build_object('cleaning_crew_id', v_crew) WHERE id = v_sid;
  RETURN 'clean_created';
END
$fn$;

-- ---------------------------------------------------------------------------
-- 4. Việc «hỏi có cần dọn» cho ca sang nhượng (ASK_CLEAN_PASS + `exit_case:<id>`), giao người phụ trách toà.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.turnover_ask_open_v1(
  p_org uuid, p_case uuid, p_contract uuid, p_room uuid, p_building uuid, p_today date)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_type uuid;
  v_mgr uuid;
  v_due timestamptz;
  v_hold text;
  v_spawn record;
BEGIN
  v_type := app_private.job_system_type_id_v1(p_org, 'hoi_can_don');
  IF v_type IS NULL THEN
    RETURN 'no_type';
  END IF;
  v_due := app_private.turnover_due_v1(p_org, p_today, 0);
  v_mgr := app_private.building_manager_v1(p_building);
  IF v_mgr IS NOT NULL AND NOT app_private.org_active_member_v1(p_org, v_mgr) THEN
    v_mgr := NULL;
  END IF;
  v_hold := CASE WHEN v_mgr IS NULL THEN 'UNASSIGNED'
                 WHEN app_private.staff_on_leave_v1(v_mgr, (v_due AT TIME ZONE app_private.org_timezone_v1(p_org))::date)
                   THEN 'LEAVE' END;
  SELECT * INTO v_spawn FROM app_private.job_source_spawn_v1(
    p_org, 'ASK_CLEAN_PASS', 'exit_case:' || p_case::text, v_type,
    'Hỏi có cần dọn phòng ' || COALESCE((SELECT r.name FROM public.rooms r WHERE r.id = p_room), '?')
      || ' – ' || COALESCE((SELECT b.name FROM public.buildings b WHERE b.id = p_building), '?'),
    p_case, p_building, p_room, v_mgr, v_due, 'NORMAL',
    'Khách trả phòng theo diện sang nhượng (nhờ sale hoặc tự tìm khách). Hỏi xem phòng có cần dọn trước khi khách mới vào.',
    v_hold,
    jsonb_build_object('exit_case_id', p_case, 'contract_id', p_contract, 'room_id', p_room));
  IF NOT v_spawn.o_created THEN
    RETURN 'ask_exists';
  END IF;
  IF v_mgr IS NOT NULL THEN
    UPDATE public.jobs SET assignee_name = (SELECT p.full_name FROM public.profiles p WHERE p.id = v_mgr)
     WHERE id = v_spawn.o_job_id AND assignee_name IS NULL;
  END IF;
  RETURN 'ask_created';
END
$fn$;

-- ---------------------------------------------------------------------------
-- 5. Hàm sinh cho một hồ sơ trả phòng (idempotent). Gọi từ trigger cuối giao dịch và từ lượt quét 15 phút.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.turnover_exit_ensure_v1(p_case uuid, p_now timestamptz)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  e public.contract_exit_cases%ROWTYPE;
  v_transfer boolean;
  v_today date;
  v_clean public.job_sources%ROWTYPE;
  v_ask public.job_sources%ROWTYPE;
  v_out text;
BEGIN
  SELECT * INTO e FROM public.contract_exit_cases WHERE id = p_case FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF NOT (app_private.org_work_flag_v1(e.organization_id, 'autogen')
          AND app_private.org_work_flag_v1(e.organization_id, 'turnover')) THEN
    RETURN 'off';
  END IF;
  IF e.state NOT IN ('PENDING','FINALIZED') THEN RETURN 'ignored'; END IF;
  IF app_private.building_excluded_v1(e.building_id) THEN
    RETURN 'excluded';
  END IF;
  v_today := (p_now AT TIME ZONE app_private.org_timezone_v1(e.organization_id))::date;
  IF NOT app_private.org_is_workday_v1(e.organization_id,v_today) THEN
    INSERT INTO app_private.turnover_pending_events(organization_id,kind,ref_id,event_day)
      VALUES(e.organization_id,'EXIT',e.id,v_today) ON CONFLICT DO NOTHING;
    RETURN 'next_workday';
  END IF;
  v_transfer := EXISTS (SELECT 1 FROM public.contract_exit_early_terms t
                         WHERE t.exit_case_id = e.id AND t.early_reason IN ('SALE_ASSISTED', 'SELF_FOUND'));
  SELECT * INTO v_clean FROM public.job_sources
   WHERE organization_id = e.organization_id AND source_type = 'CLEAN_ROOM'
     AND source_key = 'contract:' || e.contract_id::text;

  IF v_transfer THEN
    IF v_clean.id IS NOT NULL AND v_clean.job_id IS NOT NULL THEN
      RETURN 'clean_exists';
    END IF;
    SELECT * INTO v_ask FROM public.job_sources WHERE organization_id=e.organization_id
      AND source_type='ASK_CLEAN_PASS' AND source_key='exit_case:'||e.id;
    IF v_ask.state='DONE' AND v_ask.meta @> '{"needs_cleaning":true}'::jsonb THEN
      RETURN app_private.turnover_clean_open_v1(e.organization_id,'contract:'||e.contract_id,e.contract_id,
        e.room_at_handover_id,e.building_id,v_today,p_now,
        jsonb_build_object('contract_id',e.contract_id,'exit_case_id',e.id,'room_id',e.room_at_handover_id,
                           'building_id',e.building_id),'Quản lý xác nhận cần dọn sau sang nhượng.');
    END IF;
    RETURN app_private.turnover_ask_open_v1(e.organization_id, e.id, e.contract_id, e.room_at_handover_id,
                                            e.building_id, v_today);
  END IF;

  v_out := app_private.turnover_clean_open_v1(
    e.organization_id, 'contract:' || e.contract_id::text, e.contract_id, e.room_at_handover_id, e.building_id,
    v_today, p_now,
    jsonb_build_object('contract_id', e.contract_id, 'exit_case_id', e.id, 'room_id', e.room_at_handover_id,
                       'building_id', e.building_id),
    'Khách đã trả phòng (Thanh lý hợp đồng). Dọn phòng, chụp ảnh khi xong.');

  -- Sang nhượng đã chuyển thành không sang nhượng: việc hỏi còn mở không còn nghĩa.
  SELECT * INTO v_ask FROM public.job_sources
   WHERE organization_id = e.organization_id AND source_type = 'ASK_CLEAN_PASS' AND source_key = 'exit_case:' || e.id::text;
  IF v_ask.id IS NOT NULL AND v_ask.state IN ('PLANNED', 'OPEN') THEN
    PERFORM app_private.turnover_close_source_v1(v_ask.id, 'SOURCE_GONE', 'SYSTEM_CLOSED', 'Không còn là sang nhượng');
  END IF;
  RETURN v_out;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 6. Trigger cuối giao dịch trên contract_exit_cases. Một khối bắt lỗi / lần chạy, kể cả phần đọc công tắc.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.turnover_exit_case_jobs_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_state text;
  v_msg text;
  v_ctx text;
BEGIN
  BEGIN
    IF app_private.org_work_flag_v1(NEW.organization_id, 'autogen')
       AND app_private.org_work_flag_v1(NEW.organization_id, 'turnover') THEN
      PERFORM app_private.turnover_exit_ensure_v1(NEW.id, pg_catalog.now());
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Không bao giờ làm hỏng Thanh lý. Lượt quét 15 phút làm lại.
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(NEW.organization_id, 'TURNOVER_EXIT', pg_catalog.now(), v_state, v_msg,
                                                 'exit_case ' || NEW.id::text || ' | ' || COALESCE(v_ctx, ''));
  END;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS z60_turnover_exit_jobs ON public.contract_exit_cases;
CREATE CONSTRAINT TRIGGER z60_turnover_exit_jobs
  AFTER INSERT ON public.contract_exit_cases
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.turnover_exit_case_jobs_v1();

-- Không cho hoàn thành câu hỏi bằng đường Xong chung, kể cả hàm DEFINER.
-- Khi hệ thống đóng vì nguồn mất, thao tác đó có system_close_reason riêng.
CREATE OR REPLACE FUNCTION app_private.turnover_require_answer_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.job_sources s WHERE s.job_id=OLD.id AND s.organization_id=OLD.organization_id
             AND s.source_type='ASK_CLEAN_PASS' AND s.state='OPEN') THEN
    RAISE EXCEPTION 'Hãy chọn Có hoặc Không để xác nhận có cần dọn phòng.' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION app_private.turnover_require_answer_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.turnover_require_answer_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS z25_turnover_require_answer ON public.jobs;
CREATE TRIGGER z25_turnover_require_answer BEFORE UPDATE OF status ON public.jobs
  FOR EACH ROW WHEN (OLD.source_kind='SYSTEM' AND OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED'
                    AND NEW.system_close_reason IS NULL) EXECUTE FUNCTION app_private.turnover_require_answer_v1();

CREATE OR REPLACE FUNCTION public.decide_turnover_clean_v1(
  p_job uuid, p_needed boolean, p_expected_updated_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  e public.contract_exit_cases%ROWTYPE;
  s public.job_sources%ROWTYPE;
  j public.jobs%ROWTYPE;
  v_result text;
  v_key text;
BEGIN
  IF p_needed IS NULL THEN RAISE EXCEPTION 'Cần chọn Có hoặc Không.' USING ERRCODE='22023'; END IF;
  SELECT x.* INTO e FROM public.contract_exit_cases x
    JOIN public.job_sources a ON a.source_ref_id=x.id AND a.organization_id=x.organization_id
    JOIN public.jobs b ON b.id=a.job_id AND b.organization_id=x.organization_id
   WHERE a.job_id=p_job AND a.source_type='ASK_CLEAN_PASS' AND b.assignee_id=v_actor
     AND x.organization_id=ANY(public.my_org_ids()) AND x.state IN ('PENDING','FINALIZED') FOR SHARE OF x;
  IF NOT FOUND OR v_actor IS NULL OR NOT coalesce(app_private.org_active_member_v1(e.organization_id,v_actor),false)
     OR NOT coalesce(app_private.duty_can_view_v1(v_actor,e.building_id),false)
     OR app_private.building_excluded_v1(e.building_id)
     OR NOT coalesce(app_private.org_work_flag_v1(e.organization_id,'autogen')
                 AND app_private.org_work_flag_v1(e.organization_id,'turnover'),false) THEN
    RAISE EXCEPTION 'Không thể trả lời việc này.' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.contract_exit_early_terms t WHERE t.exit_case_id=e.id
    AND t.early_reason IN ('SALE_ASSISTED','SELF_FOUND') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Hồ sơ đã thay đổi.' USING ERRCODE='PT409'; END IF;
  SELECT * INTO s FROM public.job_sources WHERE organization_id=e.organization_id
    AND source_type='ASK_CLEAN_PASS' AND source_key='exit_case:'||e.id AND job_id=p_job FOR UPDATE;
  SELECT * INTO j FROM public.jobs WHERE id=p_job AND organization_id=e.organization_id
    AND assignee_id=v_actor AND source_kind='SYSTEM' AND held_reason IS NULL
    AND room_id=e.room_at_handover_id AND building_id=e.building_id FOR UPDATE;
  IF NOT FOUND OR s.state IS DISTINCT FROM 'OPEN' OR j.status IS DISTINCT FROM 'IN_PROGRESS'
     OR p_expected_updated_at IS NULL OR j.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Việc vừa thay đổi. Tải lại rồi thử lại.' USING ERRCODE='PT409';
  END IF;
  v_key := 'contract:'||e.contract_id;
  IF p_needed AND NOT app_private.org_is_workday_v1(e.organization_id,public.org_today_v1(e.organization_id)) THEN
    INSERT INTO app_private.turnover_pending_events(organization_id,kind,ref_id,event_day)
      VALUES(e.organization_id,'EXIT',e.id,public.org_today_v1(e.organization_id)) ON CONFLICT DO NOTHING;
  ELSIF p_needed THEN
    v_result := app_private.turnover_clean_open_v1(e.organization_id,v_key,e.contract_id,e.room_at_handover_id,
      e.building_id,public.org_today_v1(e.organization_id),now(),
      s.meta || jsonb_build_object('building_id',e.building_id),'Quản lý xác nhận cần dọn sau sang nhượng.');
    IF v_result NOT IN ('clean_created','clean_attached') THEN
      RAISE EXCEPTION 'Chưa mở được việc vệ sinh.' USING ERRCODE='55000';
    END IF;
  ELSE
    UPDATE public.job_sources SET state='CANCELLED',close_reason='Không cần dọn sau sang nhượng'
     WHERE organization_id=e.organization_id AND source_type='CLEAN_ROOM' AND source_key=v_key
       AND job_id IS NULL AND state='PLANNED';
    IF EXISTS(SELECT 1 FROM public.job_sources WHERE organization_id=e.organization_id
             AND source_type='CLEAN_ROOM' AND source_key=v_key AND job_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Phòng đã có việc vệ sinh.' USING ERRCODE='PT409';
    END IF;
  END IF;
  UPDATE public.job_sources SET state='DONE',meta=meta || jsonb_build_object(
      'needs_cleaning',p_needed,'decided_by',v_actor,'decided_at',now()) WHERE id=s.id;
  UPDATE public.jobs SET status='COMPLETED',completion_time=NULL,
    completion_description=CASE WHEN p_needed THEN 'Cần dọn phòng' ELSE 'Không cần dọn phòng' END WHERE id=j.id;
  RETURN jsonb_build_object('job_id',j.id,'needs_cleaning',p_needed,'status','COMPLETED');
END
$fn$;
ALTER FUNCTION public.decide_turnover_clean_v1(uuid,boolean,timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_turnover_clean_v1(uuid,boolean,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_turnover_clean_v1(uuid,boolean,timestamptz) TO authenticated;

ALTER FUNCTION app_private.turnover_due_v1(uuid, date, integer) OWNER TO postgres;
ALTER FUNCTION app_private.turnover_close_source_v1(uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION app_private.turnover_clean_open_v1(uuid, text, uuid, uuid, uuid, date, timestamptz, jsonb, text) OWNER TO postgres;
ALTER FUNCTION app_private.turnover_ask_open_v1(uuid, uuid, uuid, uuid, uuid, date) OWNER TO postgres;
ALTER FUNCTION app_private.turnover_exit_ensure_v1(uuid, timestamptz) OWNER TO postgres;
ALTER FUNCTION app_private.turnover_exit_case_jobs_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.turnover_due_v1(uuid, date, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.turnover_close_source_v1(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.turnover_clean_open_v1(uuid, text, uuid, uuid, uuid, date, timestamptz, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.turnover_ask_open_v1(uuid, uuid, uuid, uuid, uuid, date)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.turnover_exit_ensure_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.turnover_exit_case_jobs_v1() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION app_private.turnover_exit_ensure_v1(uuid, timestamptz) IS
  'Đợt 3.1: sinh việc vệ sinh (CLEAN_ROOM contract:<id>) hoặc việc hỏi cần dọn (ASK_CLEAN_PASS exit_case:<id>) cho một '
  'hồ sơ trả phòng. Idempotent theo khoá sổ. Chỉ chạy khi flags.autogen và flags.turnover cùng bật.';

COMMIT;
