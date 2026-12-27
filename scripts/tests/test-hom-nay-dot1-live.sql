-- Bài kiểm đợt 1 «việc tự sinh vào Hôm nay» trên ihomecrm-test, công ty DEMO — CHẾ ĐỘ ROLLBACK, KHÔNG --ghi.
--
-- Chạy trên BẢN GHÉP (không chạy thẳng file này khi TEST chưa áp migration). Bản ghép, theo đúng thứ tự:
--   1. ảnh chụp tuyến trước:  CREATE TEMP TABLE tuyen_0 AS <thân scripts/tests/tuyen-kiem-tra-truoc-sau.sql>;
--   2. #623 + migration đợt 1 theo thứ tự tên file — bỏ dòng `BEGIN;`, `COMMIT;` và `NOTIFY`:
--        20261217163902_kiem_tra_nha_theo_tang       (#623)
--        20261218092123_*                            (D1D)
--        20261218092556_so_nguon_viec_va_loai_viec_he_thong        (D1B)
--        20261218092724_*, 20261218092726_*, 20261218092728_*      (D1A)
--      rồi CREATE TEMP TABLE tuyen_1 AS <cùng câu>;
--   3. 20261218103057, 103059, 103101, 103103 (D1C), rồi CREATE TEMP TABLE tuyen_2 AS <cùng câu>;
--   4. file này.
--   npm run test-env:thu-sql -- <bản ghép>          (thu-sql tự bọc BEGIN … ROLLBACK; từ chối file còn BEGIN;/COMMIT;)
-- Migration đã áp lên TEST thì bỏ khỏi bản ghép (thân idempotent, dán lại cũng chạy).
--
-- Kiểm: T1.1 (người phụ trách mọi toà), T1.2 (chạy lại không thêm việc), T1.4 (hạn FULL rơi Chủ nhật 20/12/2026 ⇒ việc
-- hạn thứ Hai 21/12), T1.5 (nghỉ phép giữ 3 việc, hộp chủ, hoãn lại không tăng số lần dời), T1.11 (toà loại trừ: 0 việc,
-- 0 lượt kiểm tra), T1.12 (phiên FULL hoàn tất ⇒ việc tự xong, không thưởng, không đánh dấu ngày công thêm), ngày lễ
-- nhập sau dời hạn, quyền hộp chủ, PT409, tin sáng một lần. D1C không đổi tuyến kiểm tra: tuyen_1 = tuyen_2 từng dòng.
-- Mọi ngày là ngày cố định của tháng 12/2026 truyền qua p_now. Mọi thứ ROLLBACK.
--
-- Phiên FULL thật (complete_inspection #623) cần ảnh đủ tầng + GPS: ở đây phiên được chuyển 'passed' bằng UPDATE như
-- complete_inspection làm — trigger tự xong chạy trên bảng thật, còn đường complete_inspection đầy đủ đã có test PGlite.
SET LOCAL statement_timeout = '300s';

-- D1C không đổi tuyến: tuyen_1 (sau D1A) = tuyen_2 (sau D1C). Lệch tuyen_0 → tuyen_1 thuộc D1A, chỉ báo.
DO $route$
DECLARE
  n_d1c int;
  n_d1a int;
BEGIN
  IF to_regclass('pg_temp.tuyen_0') IS NULL OR to_regclass('pg_temp.tuyen_1') IS NULL OR to_regclass('pg_temp.tuyen_2') IS NULL THEN
    RAISE EXCEPTION 'Bản ghép thiếu ảnh chụp tuyến tuyen_0 / tuyen_1 / tuyen_2';
  END IF;
  SELECT count(*) INTO n_d1c FROM (
    (SELECT * FROM tuyen_1 EXCEPT ALL SELECT * FROM tuyen_2) UNION ALL (SELECT * FROM tuyen_2 EXCEPT ALL SELECT * FROM tuyen_1)
  ) x;
  IF n_d1c <> 0 THEN RAISE EXCEPTION 'D1C làm đổi tuyến kiểm tra: % dòng lệch', n_d1c; END IF;
  SELECT count(*) INTO n_d1a FROM (
    (SELECT * FROM tuyen_0 EXCEPT ALL SELECT * FROM tuyen_1) UNION ALL (SELECT * FROM tuyen_1 EXCEPT ALL SELECT * FROM tuyen_0)
  ) x;
  RAISE NOTICE 'TUYEN: D1C 0 dòng lệch; trước đợt 1 → sau D1A % dòng lệch (% dòng trước, % dòng sau)',
    n_d1a, (SELECT count(*) FROM tuyen_0), (SELECT count(*) FROM tuyen_1);
END
$route$;

DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  u_owner uuid;    -- demo.chunha: chủ công ty DEMO
  u_mgr uuid;      -- demo.quanly: thành viên thường, người phụ trách toà trong bài
  bld uuid;        -- T1.4 / T1.2 / T1.12
  bld_l uuid;      -- T1.5 (đến hạn đúng ngày nghỉ)
  bld_x uuid;      -- T1.11 (loại trừ)
  iv int;
  r jsonb;
  q jsonb;
  v bigint;
  n int;
  n0 int;
  j_insp uuid;
  j_l uuid;
  j_a uuid;
  j_b uuid;
  sess uuid;
  pc int;
  ret date;
  pass int := 0;
  err text;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF to_regprocedure('app_private.job_autogen_run_v1(uuid,timestamptz)') IS NULL
    OR to_regprocedure('public.owner_handle_held_job_v1(uuid,text,text,timestamptz)') IS NULL
    OR to_regclass('public.job_deadline_changes') IS NULL THEN
    RAISE EXCEPTION 'Migration D1C chưa có trong giao dịch';
  END IF;

  SELECT m.user_id INTO STRICT u_owner FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m.user_id INTO STRICT u_mgr FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.quanly@username.ihomecrm.local';
  IF NOT app_private.ie_actor_is_company_owner_v1(org, u_owner) OR app_private.ie_actor_is_company_owner_v1(org, u_mgr) THEN
    RAISE EXCEPTION 'Fixture: demo.chunha phải là chủ, demo.quanly không';
  END IF;
  IF EXISTS (SELECT 1 FROM public.salary_attendance_day a WHERE a.user_id = u_mgr
              AND a.work_date BETWEEN date '2026-12-19' AND date '2026-12-31' AND a.status = 'leave_approved') THEN
    RAISE EXCEPTION 'Fixture: demo.quanly đã có phép trong 19–31/12/2026';
  END IF;
  SELECT b.id INTO STRICT bld FROM public.buildings b JOIN public.building_coverage bc ON bc.building_id = b.id
   WHERE b.organization_id = org AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false) AND b.status = 'ACTIVE'
     AND bc.rooms_total > 0 ORDER BY b.name, b.id LIMIT 1;
  SELECT b.id INTO STRICT bld_l FROM public.buildings b JOIN public.building_coverage bc ON bc.building_id = b.id
   WHERE b.organization_id = org AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false) AND b.status = 'ACTIVE'
     AND bc.rooms_total > 0 ORDER BY b.name, b.id OFFSET 1 LIMIT 1;
  SELECT b.id INTO STRICT bld_x FROM public.buildings b JOIN public.building_coverage bc ON bc.building_id = b.id
   WHERE b.organization_id = org AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false) AND b.status = 'ACTIVE'
     AND bc.rooms_total > 0 ORDER BY b.name, b.id OFFSET 2 LIMIT 1;

  -- T1.1. Mỗi toà thật (mọi công ty) có đúng một dòng người phụ trách; toà loại trừ không có người; 45/3 TTT loại trừ;
  --       224VL, 950NK chưa giao (nếu có trên TEST).
  IF EXISTS (SELECT 1 FROM public.buildings b WHERE b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)
              AND (SELECT count(*) FROM public.building_duties d WHERE d.building_id = b.id) <> 1) THEN
    RAISE EXCEPTION 'T1.1: có toà thật không đúng một dòng building_duties';
  END IF;
  IF EXISTS (SELECT 1 FROM public.building_duties d WHERE d.excluded AND d.manager_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'T1.1: toà loại trừ vẫn có người phụ trách';
  END IF;
  IF EXISTS (SELECT 1 FROM public.buildings b JOIN public.building_duties d ON d.building_id = b.id
              WHERE b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false) AND NOT d.excluded
                AND lower(normalize(regexp_replace(b.name, '\s', '', 'g'), NFC)) = lower(normalize('45/3TrầnTháiTông', NFC))
                AND (SELECT count(*) FROM public.buildings b2
                      WHERE b2.organization_id = b.organization_id AND b2.deleted_at IS NULL
                        AND NOT COALESCE(b2.is_virtual, false)
                        AND lower(normalize(regexp_replace(b2.name, '\s', '', 'g'), NFC))
                            = lower(normalize('45/3TrầnTháiTông', NFC))) = 1) THEN
    RAISE EXCEPTION 'T1.1: 45/3 TTT chưa loại trừ';
  END IF;
  IF EXISTS (SELECT 1 FROM public.buildings b JOIN public.building_duties d ON d.building_id = b.id
              WHERE b.deleted_at IS NULL AND upper(regexp_replace(b.name, '\s', '', 'g')) IN ('224VL', '950NK')
                AND d.manager_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'T1.1: 224VL / 950NK đã có người phụ trách (dữ liệu đầu phải để trống)';
  END IF;
  pass := pass + 1;

  -- Chuẩn bị DEMO (chủ bấm như trên màn): bật bộ sinh + nguồn kiểm tra nhà; bld, bld_l giao demo.quanly; bld_x loại trừ.
  PERFORM set_config('request.jwt.claim.sub', u_owner::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.get_org_work_settings_v1(org);
  r := public.set_org_work_settings_v1(org, '{"flags": {"autogen": true, "inspection_jobs": true}}'::jsonb,
                                       (r->>'version')::bigint);
  q := public.list_building_duties_v1(org);
  SELECT (e->>'version')::bigint INTO STRICT v FROM jsonb_array_elements(q->'buildings') e WHERE (e->>'building_id')::uuid = bld;
  PERFORM public.set_building_duty_v1(bld, u_mgr, NULL, false, NULL, v);
  SELECT (e->>'version')::bigint INTO STRICT v FROM jsonb_array_elements(q->'buildings') e WHERE (e->>'building_id')::uuid = bld_l;
  PERFORM public.set_building_duty_v1(bld_l, u_mgr, NULL, false, NULL, v);
  SELECT (e->>'version')::bigint INTO STRICT v FROM jsonb_array_elements(q->'buildings') e WHERE (e->>'building_id')::uuid = bld_x;
  PERFORM public.set_building_duty_v1(bld_x, NULL, NULL, true, 'Kiểm thử loại trừ', v);
  RESET ROLE;
  IF NOT app_private.org_work_flag_v1(org, 'autogen') OR NOT app_private.org_work_flag_v1(org, 'inspection_jobs')
     OR app_private.org_work_flag_v1(org, 'morning_digest') THEN
    RAISE EXCEPTION 'Chuẩn bị: công tắc sai';
  END IF;

  -- Mốc FULL cố định (ROLLBACK): FULL sau mốc chuyển thành QUICK để mốc là FULL gần nhất.
  iv := app_private.inspection_full_interval_v1(org, u_mgr, date '2026-12-21');
  UPDATE public.inspection_sessions SET type = 'QUICK'
   WHERE building_id IN (bld, bld_l, bld_x) AND type = 'FULL' AND session_date > date '2026-12-20' - iv - 30;
  INSERT INTO public.inspection_sessions (user_id, building_id, type, status, session_date, organization_id) VALUES
    (u_mgr, bld, 'FULL', 'passed', date '2026-12-20' - iv, org),   -- hạn FULL rơi Chủ nhật 20/12
    (u_mgr, bld_l, 'FULL', 'passed', date '2026-12-22' - iv, org), -- hạn FULL đúng thứ Ba 22/12
    (u_mgr, bld_x, 'FULL', 'passed', date '2026-12-20' - iv - 30, org);

  -- T1.4. Chủ nhật 20/12: không sinh; thứ Hai 21/12: một việc cho bld, hạn trong ngày 21/12, giao demo.quanly.
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-20 00:15+07');
  IF (r->'INSPECTION_DUE'->>'workday')::boolean OR EXISTS (
       SELECT 1 FROM public.job_sources s WHERE s.source_type = 'INSPECTION_DUE' AND s.source_ref_id IN (bld, bld_l, bld_x)) THEN
    RAISE EXCEPTION 'T1.4: Chủ nhật vẫn sinh việc (%)', r;
  END IF;
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-21 00:15+07');
  SELECT s.job_id INTO STRICT j_insp FROM public.job_sources s
   WHERE s.source_type = 'INSPECTION_DUE' AND s.source_ref_id = bld
     AND s.source_key = 'building:' || bld || ':' || to_char(date '2026-12-20' - iv, 'YYYY-MM-DD');
  IF NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = j_insp AND j.assignee_id = u_mgr AND j.held_reason IS NULL
                   AND j.source_kind = 'SYSTEM' AND (j.deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = date '2026-12-21')
     OR EXISTS (SELECT 1 FROM public.job_sources s WHERE s.source_type = 'INSPECTION_DUE' AND s.source_ref_id = bld_l) THEN
    RAISE EXCEPTION 'T1.4: việc kiểm tra thứ Hai sai (%)', r;
  END IF;
  pass := pass + 1;

  -- T1.2. Chạy lại cùng ngày và lượt của lịch: không thêm việc nào.
  SELECT count(*) INTO n0 FROM public.jobs WHERE organization_id = org;
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-21 00:30+07');
  r := app_private.job_autogen_tick_v1(timestamptz '2026-12-21 00:45+07');
  SELECT count(*) INTO n FROM public.jobs WHERE organization_id = org;
  IF n <> n0 OR (r->>'failed')::int <> 0 THEN RAISE EXCEPTION 'T1.2: chạy lại thêm % việc (%)', n - n0, r; END IF;
  pass := pass + 1;

  -- T1.11. Toà loại trừ: không việc, không ở tuyến của ai.
  IF EXISTS (SELECT 1 FROM public.job_sources s WHERE s.source_ref_id = bld_x)
     OR EXISTS (SELECT 1 FROM app_private.staff_day_member_ids_v1(org, public.vn_local_date(now())) x(user_id)
                CROSS JOIN LATERAL public.v5_route_candidates(x.user_id) c WHERE c.building_id = bld_x)
     OR EXISTS (SELECT 1 FROM app_private.inspection_due_buildings_v1(org, date '2026-12-21') d WHERE d.building_id = bld_x) THEN
    RAISE EXCEPTION 'T1.11: toà loại trừ vẫn có việc / lượt kiểm tra';
  END IF;
  pass := pass + 1;

  -- T1.12. Phiên FULL của bld hoàn tất ⇒ việc tự xong thật (không lý do máy đóng), không thưởng, ngày công không đổi.
  SELECT count(*) INTO n0 FROM public.salary_attendance_day WHERE user_id = u_mgr AND work_date = date '2026-12-21';
  INSERT INTO public.inspection_sessions (user_id, building_id, type, status, session_date, organization_id)
  VALUES (u_mgr, bld, 'FULL', 'open', date '2026-12-21', org) RETURNING id INTO sess;
  UPDATE public.inspection_sessions SET status = 'passed', ended_at = now() WHERE id = sess;
  IF NOT EXISTS (SELECT 1 FROM public.jobs j JOIN public.job_sources s ON s.job_id = j.id
                  WHERE j.id = j_insp AND j.status = 'COMPLETED' AND j.completion_time IS NOT NULL
                    AND j.system_close_reason IS NULL AND j.exclude_from_salary AND s.state = 'DONE')
     OR (SELECT count(*) FROM public.salary_attendance_day WHERE user_id = u_mgr AND work_date = date '2026-12-21') <> n0
     OR EXISTS (SELECT 1 FROM app_private.job_autogen_errors e WHERE e.organization_id = org) THEN
    RAISE EXCEPTION 'T1.12: việc kiểm tra không tự xong đúng cách';
  END IF;
  pass := pass + 1;

  -- T1.5. demo.quanly nghỉ thứ Ba 22/12: hai việc tay hạn 22/12 + toà bld_l đến hạn 22/12 ⇒ ba việc giữ LEAVE.
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline)
  VALUES (u_owner, org, '[QA hom nay] viec tay 1', u_mgr, timestamptz '2026-12-22 10:00+07') RETURNING id INTO j_a;
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline)
  VALUES (u_owner, org, '[QA hom nay] viec tay 2', u_mgr, timestamptz '2026-12-22 15:00+07') RETURNING id INTO j_b;
  INSERT INTO public.salary_attendance_day (user_id, work_date, status, organization_id)
  VALUES (u_mgr, date '2026-12-22', 'pending_leave', org)
  ON CONFLICT (user_id, work_date) DO UPDATE SET status = 'pending_leave';
  UPDATE public.salary_attendance_day SET status = 'leave_approved' WHERE user_id = u_mgr AND work_date = date '2026-12-22';
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-22 00:15+07');
  SELECT s.job_id INTO STRICT j_l FROM public.job_sources s WHERE s.source_type = 'INSPECTION_DUE' AND s.source_ref_id = bld_l;
  IF (SELECT count(*) FROM public.jobs j WHERE j.id IN (j_a, j_b, j_l) AND j.held_reason = 'LEAVE' AND j.assignee_id = u_mgr)
     <> 3 THEN
    RAISE EXCEPTION 'T1.5: không đủ ba việc giữ LEAVE (%)', r;
  END IF;
  ret := app_private.staff_return_day_v1(org, u_mgr, date '2026-12-22');
  PERFORM set_config('request.jwt.claim.sub', u_mgr::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_mgr, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.owner_review_queue_v1(org);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '42501' THEN RAISE EXCEPTION 'T1.5: thành viên thường đọc được hộp chủ (%)', err; END IF;
  PERFORM set_config('request.jwt.claim.sub', u_owner::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  q := public.owner_review_queue_v1(org);
  RESET ROLE;
  IF (SELECT count(*) FROM jsonb_array_elements(q->'held_jobs') e
       WHERE (e->>'job_id')::uuid IN (j_a, j_b, j_l) AND e->>'held_reason' = 'LEAVE'
         AND (e->>'return_day')::date = ret) <> 3 OR ret IS NULL OR ret <= date '2026-12-22' THEN
    RAISE EXCEPTION 'T1.5: hộp chủ thiếu việc / ngày đi làm lại sai (%)', ret;
  END IF;
  SELECT postpone_count INTO STRICT pc FROM public.jobs WHERE id = j_a;
  SET LOCAL ROLE authenticated;
  r := public.owner_handle_held_job_v1(j_a, 'DEFER_TO_STAFF', NULL,
         (SELECT (e->>'updated_at')::timestamptz FROM jsonb_array_elements(q->'held_jobs') e WHERE (e->>'job_id')::uuid = j_a));
  BEGIN
    PERFORM public.owner_handle_held_job_v1(j_a, 'DEFER_TO_STAFF', NULL, NULL);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> 'PT409' OR NOT EXISTS (
       SELECT 1 FROM public.jobs j WHERE j.id = j_a AND j.held_reason IS NULL AND j.postpone_count = pc
         AND j.deadline = (ret::timestamp + time '10:00') AT TIME ZONE 'Asia/Ho_Chi_Minh')
     OR NOT EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = j_a AND c.kind = 'LEAVE_DEFER'
                     AND c.actor_id = u_owner AND c.status = 'APPLIED') THEN
    RAISE EXCEPTION 'T1.5: hoãn lại sai (%, %)', err, r;
  END IF;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.owner_handle_held_job_v1(j_b, 'CLOSE', '  ', NULL);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  r := public.owner_handle_held_job_v1(j_b, 'CLOSE', 'Kiểm thử đóng', NULL);
  RESET ROLE;
  IF err <> '22023' OR NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = j_b AND j.status = 'COMPLETED'
                                     AND j.system_close_reason = 'OWNER_CLOSED' AND j.exclude_from_salary) THEN
    RAISE EXCEPTION 'T1.5: đóng việc sai (%)', err;
  END IF;
  pass := pass + 1;

  -- Ngày lễ nhập sau: thứ Ba 22/12 thành ngày nghỉ ⇒ việc kiểm tra bld_l (máy sinh) dời sang ngày làm kế tiếp, ghi
  -- HOLIDAY_SHIFT, không tăng số lần dời; hạn mới demo.quanly đi làm ⇒ lượt quét trả việc khỏi hộp chủ.
  SELECT postpone_count INTO STRICT pc FROM public.jobs WHERE id = j_l;
  INSERT INTO public.salary_holidays (organization_id, user_id, holiday_date, name)
  VALUES (org, u_owner, date '2026-12-22', '[QA hom nay] ngay le thu');
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-22 08:00+07');
  IF (r->'HOLIDAY_SHIFT'->>'shifted')::int < 1 OR NOT EXISTS (
       SELECT 1 FROM public.jobs j WHERE j.id = j_l AND j.postpone_count = pc AND j.held_reason IS NULL
         AND (j.deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = app_private.org_next_workday_v1(org, date '2026-12-22'))
     OR NOT EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = j_l AND c.kind = 'HOLIDAY_SHIFT'
                     AND c.actor_id IS NULL) THEN
    RAISE EXCEPTION 'H1: ngày lễ nhập sau không dời hạn (%)', r;
  END IF;
  pass := pass + 1;

  -- Tin sáng: bật công tắc ⇒ 07:30 ngày làm một tin cho demo.quanly (nếu công tắc thông báo việc của người đó bật); chạy
  -- lại 09:00 không thêm.
  PERFORM set_config('request.jwt.claim.sub', u_owner::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.get_org_work_settings_v1(org);
  r := public.set_org_work_settings_v1(org, '{"flags": {"morning_digest": true}}'::jsonb, (r->>'version')::bigint);
  RESET ROLE;
  IF NOT app_private.org_work_flag_v1(org, 'morning_digest') OR NOT app_private.org_work_flag_v1(org, 'autogen') THEN
    RAISE EXCEPTION 'M1: bật tin sáng làm mất công tắc khác';
  END IF;
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-23 07:30+07');
  r := app_private.job_autogen_run_v1(org, timestamptz '2026-12-23 09:00+07');
  SELECT count(*) INTO n FROM public.notifications
   WHERE user_id = u_mgr AND organization_id = org AND metadata->>'event' = 'MORNING_JOBS' AND metadata->>'date' = '2026-12-23';
  IF n <> (SELECT CASE WHEN g.g_in_app THEN 1 ELSE 0 END FROM app_private.notify_gate_v1(u_mgr, org, 'E4', NULL) g) THEN
    RAISE EXCEPTION 'M1: tin sáng % lần (%)', n, r;
  END IF;
  IF EXISTS (SELECT 1 FROM app_private.job_autogen_errors e WHERE e.organization_id = org) THEN
    RAISE EXCEPTION 'Bộ sinh ghi lỗi: %', (SELECT jsonb_agg(to_jsonb(e)) FROM app_private.job_autogen_errors e WHERE e.organization_id = org);
  END IF;
  pass := pass + 1;

  -- Khi bật gộp cho DEMO, cùng một buổi chỉ sinh một dòng cho mỗi người.
  SET LOCAL ROLE authenticated;
  r := public.get_org_work_settings_v1(org);
  r := public.set_org_work_settings_v1(org, '{"flags":{"morning_merge":true,"morning_merge_push":false}}'::jsonb, (r->>'version')::bigint);
  RESET ROLE;
  PERFORM app_private.job_morning_digest_v1(org, timestamptz '2026-12-24 07:00+07');
  PERFORM app_private.job_morning_digest_v1(org, timestamptz '2026-12-24 07:15+07');
  PERFORM app_private.job_morning_digest_v1(org, timestamptz '2026-12-24 08:00+07');
  IF NOT EXISTS (SELECT FROM public.notifications WHERE organization_id=org AND metadata->>'event'='MORNING_JOBS'
      AND metadata->>'date'='2026-12-24' AND metadata->>'merged'='true')
    OR EXISTS (SELECT FROM public.notifications WHERE organization_id=org AND metadata->>'event'='MORNING_JOBS'
      AND metadata->>'date'='2026-12-24' GROUP BY user_id HAVING count(*)>1 OR bool_or(push_state='QUEUED')) THEN
    RAISE EXCEPTION 'M2: tin sáng thiếu, trùng hoặc đẩy khi công ty chưa bật';
  END IF;

  RAISE NOTICE 'HOM_NAY_DOT1 PASS %/8', pass;
  IF pass <> 8 THEN RAISE EXCEPTION 'Thiếu ca: %/8', pass; END IF;
END
$test$;

-- T1.3 (hai phiên cùng lúc — KHÔNG chạy trong file này; cần hai kết nối psql tới TEST, cả hai ROLLBACK):
--   Chuẩn bị như trên (công tắc bật, toà đến hạn) trong CẢ HAI phiên, rồi:
--   Phiên A:  BEGIN; SELECT app_private.job_autogen_run_v1('<org DEMO>', '2026-12-21 00:15+07');   -- chưa COMMIT
--   Phiên B:  BEGIN; SELECT app_private.job_autogen_run_v1('<org DEMO>', '2026-12-21 00:15+07');   -- chờ khoá tư vấn
--   Phiên A:  COMMIT;   ⇒ Phiên B chạy tiếp, `created` = 0 (khoá nguồn đã có), không lỗi; mỗi toà đúng một việc.
--   (Trên TEST chỉ làm được khi các migration đã áp thật — cần chủ cho `--ghi`; hiện CHƯA chạy.)
-- T1.10 (thành viên thường xoá ảnh `…/inspections/…` qua Storage API — KHÔNG chạy ở đây):
--   Đăng nhập demo.quanly trên TEST, gọi `supabase.storage.from('<bucket ảnh kiểm tra>').remove(['<org>/inspections/<ảnh>'])`
--   ⇒ kỳ vọng bị từ chối (403 / không xoá), ảnh còn nguyên. Đây là phần của #623, không thuộc D1C.
