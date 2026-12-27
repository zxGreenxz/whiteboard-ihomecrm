-- Bài kiểm đợt 2a máy chủ «việc tự sinh vào Hôm nay» (Xong qua máy chủ + Dời việc) trên ihomecrm-test, công ty DEMO —
-- CHẾ ĐỘ ROLLBACK, KHÔNG --ghi.
--
-- Chạy trên BẢN GHÉP (không chạy thẳng file này khi TEST chưa áp migration). Bản ghép, theo đúng thứ tự — bỏ dòng
-- `BEGIN;`, `COMMIT;` và `NOTIFY` của từng migration:
--   1. bản ghép đợt 1 như đầu file scripts/tests/test-hom-nay-dot1-live.sql (tuyen_0, #623, D1D, D1B, D1A, tuyen_1, D1C,
--      tuyen_2);
--   2. 20261218120141_hoan_thanh_viec_qua_may_chu, 20261218120143_doi_viec_co_ly_do — HAI lượt (chạy lại được);
--      rồi 20261227040306_chu_xoa_viec_chua_xong (chủ xoá được việc chưa xong) — HAI lượt;
--   3. file này (để công tắc Dời BẬT khi xong);
--   4. scripts/tests/test-hom-nay-dot1-live.sql — đường máy chủ của đợt 1 phải đạt khi Dời đang bật.
--   npm run test-env:thu-sql -- <bản ghép>          (thu-sql tự bọc BEGIN … ROLLBACK)
--
-- Kiểm: công tắc tắt ⇒ đường cũ như trước (web tạo / sửa hạn / xoá hạn / Xong thẳng + thưởng + tick ngày công, việc máy
-- giao và việc decor có bước, xoá việc, Hermes sửa hạn, RPC Dời từ chối); bật ⇒ complete_job_v1 (thiếu ảnh bước, đường dẫn
-- sai, đủ 5 bước, khoảng cách máy chủ tính, thưởng / tick gọi sau vẫn chạy), chặn Xong thẳng việc máy giao, T2.19, T2.1,
-- T2.2, T2.4 + chủ quyết, T2.5, T2.6, T2.7, T2.8, T2.9, chủ đổi hạn, hộp duyệt lý do, chặn xoá, anon.
-- Ngày tính theo hôm nay của công ty (org_today_v1), ngày dời chọn theo lịch thật. Không in toạ độ, tên, mã người.
SET LOCAL statement_timeout = '300s';

CREATE FUNCTION pg_temp.d2a_as(p_user uuid) RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"anon"}' ELSE
           jsonb_build_object('sub', p_user, 'role', 'authenticated', 'iss', 'https://qa-test.supabase.co/auth/v1')::text END, true);
$fn$;
-- Ngày dời hợp lệ đầu tiên sau ngày c: ngày làm của công ty, người đó không nghỉ phép, không trước hôm nay, trong 5 ngày.
CREATE FUNCTION pg_temp.d2a_next(p_org uuid, p_user uuid, c date) RETURNS date LANGUAGE sql AS $fn$
  SELECT min(d)::date FROM generate_series(c + 1, c + 5, interval '1 day') g(d)
   WHERE COALESCE(app_private.org_is_workday_v1(p_org, d::date), false)
     AND NOT COALESCE(app_private.staff_on_leave_v1(p_user, d::date), false)
     AND d::date >= public.org_today_v1(p_org);
$fn$;
CREATE FUNCTION pg_temp.d2a_at(d date, hm time) RETURNS timestamptz LANGUAGE sql AS $fn$
  SELECT (d::timestamp + hm) AT TIME ZONE 'Asia/Ho_Chi_Minh';
$fn$;
-- Supabase bỏ quyền EXECUTE mặc định của PUBLIC: hàm phụ được gọi cả khi đang mang vai authenticated / anon.
GRANT EXECUTE ON FUNCTION pg_temp.d2a_as(uuid), pg_temp.d2a_at(date, time) TO authenticated, anon;

DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  steps constant text[] := ARRAY['xep_do', 'trang_tri', 'thu_thiet_bi', 'wc_bep', 'chup_toan_phong'];
  u_owner uuid;
  u_mgr uuid;
  bld uuid;
  b_lat double precision;
  b_lng double precision;
  t_decor uuid;
  t_insp uuid;
  d0 date;
  dl date;
  t date;
  j_self uuid;
  j_sys uuid;
  j_decor uuid;
  j_del uuid;
  j_h uuid;
  j_p uuid;
  first_due date;
  j_p2 uuid;
  j_urg uuid;
  j_insp uuid;
  j_none uuid;
  j_own uuid;
  j_due uuid;
  j_later uuid;
  ch uuid;
  r jsonb;
  photos jsonb;
  v timestamptz;
  dd timestamptz;
  err text;
  hint text;
  n int;
  i int;
  pass int := 0;
  h_role text;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF to_regprocedure('public.complete_job_v1(uuid,jsonb,double precision,double precision,double precision,text,timestamptz)') IS NULL
    OR to_regprocedure('public.postpone_job_v1(uuid,date,text,text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Migration D2A chưa có trong giao dịch';
  END IF;
  IF app_private.org_work_flag_v1(org, 'postpone') THEN RAISE EXCEPTION 'Fixture: DEMO đã bật Dời việc'; END IF;
  SELECT m.user_id INTO STRICT u_owner FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m.user_id INTO STRICT u_mgr FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.quanly@username.ihomecrm.local';
  IF NOT app_private.ie_actor_is_company_owner_v1(org, u_owner) OR app_private.ie_actor_is_company_owner_v1(org, u_mgr) THEN
    RAISE EXCEPTION 'Fixture: demo.chunha phải là chủ, demo.quanly không';
  END IF;
  SELECT b.id, b.latitude, b.longitude INTO STRICT bld, b_lat, b_lng FROM public.buildings b
   WHERE b.organization_id = org AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false) AND b.status = 'ACTIVE'
   ORDER BY b.name, b.id LIMIT 1;
  SELECT id INTO STRICT t_decor FROM public.job_types WHERE organization_id = org AND system_key = 'decor';
  SELECT id INTO STRICT t_insp FROM public.job_types WHERE organization_id = org AND system_key = 'kiem_tra_nha';
  d0 := public.org_today_v1(org);
  -- Hermes chạy dưới vai authenticated, tới hàm ghi qua OID (không cần USAGE trên app_private). Ở đây gọi theo tên nên
  -- cấp tạm USAGE quanh đúng lời gọi rồi thu lại (giao dịch cũng ROLLBACK). Chưa có quyền EXECUTE ⇒ gọi bằng vai máy chủ.
  IF has_schema_privilege('authenticated', 'app_private', 'USAGE') THEN RAISE EXCEPTION 'Fixture: authenticated đã có USAGE app_private'; END IF;
  h_role := CASE WHEN has_function_privilege('authenticated', 'app_private.hermes_task_action_write_v1(jsonb)', 'EXECUTE')
                 THEN 'authenticated' ELSE 'postgres' END;

  -- ===== A. Công tắc tắt: đường cũ y như trước =====
  -- A1. Chủ tạo việc cho mình trên web, sửa hạn, xoá hạn, Xong thẳng kèm ảnh; thưởng và tick ngày công gọi sau như web.
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  INSERT INTO public.jobs (organization_id, title, assignee_id, deadline, priority)
  VALUES (org, '[QA d2a] viec tu tao', u_owner, pg_temp.d2a_at(d0 + 1, '17:00'), 'NORMAL') RETURNING id INTO j_self;
  UPDATE public.jobs SET title = '[QA d2a] doi ten', deadline = pg_temp.d2a_at(d0 + 2, '08:00') WHERE id = j_self;
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_self AND source_kind = 'SELF' AND deadline = pg_temp.d2a_at(d0 + 2, '08:00')) THEN
    RAISE EXCEPTION 'A1: web tạo / sửa hạn sai';
  END IF;
  SET LOCAL ROLE authenticated;
  UPDATE public.jobs SET deadline = NULL WHERE id = j_self;
  UPDATE public.jobs SET status = 'COMPLETED', attachments = '["https://example.invalid/qa-d2a.jpg"]'::jsonb,
         completion_attachments = '["https://example.invalid/qa-d2a.jpg"]'::jsonb, completion_captured_at = now(),
         completion_geofence_status = 'gps_denied'
   WHERE id = j_self AND status = 'IN_PROGRESS';
  BEGIN
    PERFORM public.award_job_bonus(j_self);
    r := public.v5_tick_from_job(j_self);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = MESSAGE_TEXT;
  END;
  RESET ROLE;
  IF err <> 'ok' OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_self AND status = 'COMPLETED' AND deadline IS NULL) THEN
    RAISE EXCEPTION 'A1: Xong / thưởng / tick đường cũ lỗi (% %)', err, hint;
  END IF;
  pass := pass + 1;

  -- A2. Việc máy giao + việc decor có bước: sửa hạn thẳng, Xong thẳng được; xoá việc máy giao đã quá hạn được.
  PERFORM set_config('app.job_source_kind', 'SYSTEM', true);
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_owner, org, '[QA d2a] viec may giao', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld) RETURNING id INTO j_sys;
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_owner, org, '[QA d2a] viec may giao qua han', u_mgr, pg_temp.d2a_at(d0 - 1, '17:00'), bld) RETURNING id INTO j_del;
  PERFORM set_config('app.job_source_kind', '', true);
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id, job_type_id)
  VALUES (u_owner, org, '[QA d2a] decor', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld, t_decor) RETURNING id INTO j_decor;
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  IF NOT EXISTS (SELECT 1 FROM public.jobs_board_v1(org,ARRAY[bld],true,'OVERDUE') x WHERE x.job_id=j_del AND x.overdue)
    THEN RAISE EXCEPTION 'B1: thiếu việc quá hạn'; END IF;
  RESET ROLE;
  UPDATE public.jobs SET held_reason='LEAVE',held_at=now() WHERE id=j_del;
  SET LOCAL ROLE authenticated;
  IF NOT EXISTS (SELECT 1 FROM public.jobs_board_v1(org,ARRAY[bld],true) x WHERE x.job_id=j_del AND NOT x.overdue AND x.overdue_days IS NULL)
    OR EXISTS (SELECT 1 FROM public.jobs_board_v1(org,ARRAY[bld],true,'OVERDUE') x WHERE x.job_id=j_del)
    THEN RAISE EXCEPTION 'B1: còn tính trễ việc giữ'; END IF;
  RESET ROLE;
  UPDATE public.jobs SET held_reason=NULL,held_at=NULL WHERE id=j_del;
  RAISE NOTICE 'Đạt jobs_board_v1 khi giữ việc';
  SET LOCAL ROLE authenticated;
  UPDATE public.jobs SET deadline = pg_temp.d2a_at(d0 + 3, '17:00') WHERE id = j_sys;
  UPDATE public.jobs SET status = 'COMPLETED', completion_attachments = '["https://example.invalid/qa-d2a.jpg"]'::jsonb
   WHERE id IN (j_sys, j_decor) AND status = 'IN_PROGRESS';
  DELETE FROM public.jobs WHERE id = j_del;
  RESET ROLE;
  IF (SELECT count(*) FROM public.jobs WHERE id IN (j_sys, j_decor) AND status = 'COMPLETED') <> 2
     OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_sys AND source_kind = 'SYSTEM' AND deadline = pg_temp.d2a_at(d0 + 3, '17:00'))
     OR EXISTS (SELECT 1 FROM public.jobs WHERE id = j_del) THEN
    RAISE EXCEPTION 'A2: công tắc tắt mà việc máy giao / decor không như cũ';
  END IF;
  pass := pass + 1;

  first_due := d0 + CASE extract(isodow FROM d0)::int WHEN 6 THEN 3 WHEN 7 THEN 2 ELSE 1 END;
  -- A3. RPC Dời từ chối khi chưa bật; anon không gọi được; Hermes sửa hạn như cũ.
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  -- Chọn hạn thứ Ba đến thứ Bảy để năm ngày tiếp theo luôn có Chủ nhật, kể cả khi chạy vào cuối tuần.
  VALUES (u_mgr, org, '[QA d2a] doi viec', u_mgr,
    pg_temp.d2a_at(first_due, '17:00'), bld)
    RETURNING id INTO j_p;
  SELECT updated_at INTO v FROM public.jobs WHERE id = j_p;
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.postpone_job_v1(j_p, first_due + 1, NULL, 'QA', v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  IF err <> 'P0001' OR hint <> 'job_rule:postpone_off' THEN RAISE EXCEPTION 'A3: Dời khi chưa bật (% %)', err, hint; END IF;
  PERFORM pg_temp.d2a_as(NULL);
  SET LOCAL ROLE anon;
  BEGIN
    r := public.postpone_job_v1(j_p, first_due + 1, NULL, 'QA', v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '42501' THEN RAISE EXCEPTION 'A3: anon gọi được postpone_job_v1 (%)', err; END IF;
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_owner, org, '[QA d2a] hermes', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld) RETURNING id INTO j_h;
  PERFORM pg_temp.d2a_as(u_owner);
  IF h_role = 'authenticated' THEN
    EXECUTE 'GRANT USAGE ON SCHEMA app_private TO authenticated';
    SET LOCAL ROLE authenticated;
  END IF;
  r := app_private.hermes_task_action_write_v1(jsonb_build_object('kind', 'write', 'action', 'task.update', 'actorId', u_owner,
         'jobId', j_h, 'job', jsonb_build_object('deadline', pg_temp.d2a_at(d0 + 2, '17:00'))));
  RESET ROLE;
  IF h_role = 'authenticated' THEN EXECUTE 'REVOKE USAGE ON SCHEMA app_private FROM authenticated'; END IF;
  IF r->>'kind' <> 'written' OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_h AND deadline = pg_temp.d2a_at(d0 + 2, '17:00')) THEN
    RAISE EXCEPTION 'A3: Hermes sửa hạn khi tắt (vai %): %', h_role, r;
  END IF;
  pass := pass + 1;

  -- ===== Chủ bật Dời việc =====
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  r := public.get_org_work_settings_v1(org);
  r := public.set_org_work_settings_v1(org, '{"flags": {"postpone": true}}'::jsonb, (r->>'version')::bigint);
  RESET ROLE;
  IF NOT app_private.org_work_flag_v1(org, 'postpone') THEN RAISE EXCEPTION 'Bật Dời việc không ăn'; END IF;

  -- YC-01.e. Báo vướng từ việc tự tạo về chủ, gửi lặp không tạo hai thông báo.
  SELECT updated_at INTO STRICT v FROM public.jobs WHERE id=j_p;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.report_job_blocked_v1(j_p,'QA',v);
    RAISE EXCEPTION 'Báo vướng thay người khác';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.report_job_blocked_v1(j_p,'QA',v - interval '1 second');
    RAISE EXCEPTION 'Nhận sai phiên bản';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  BEGIN
    PERFORM public.report_job_blocked_v1(j_p,E' \n ',v);
    RAISE EXCEPTION 'Nhận ghi chú trống';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
  r:=public.report_job_blocked_v1(j_p,'QA chờ thợ',v);
  IF r IS DISTINCT FROM public.report_job_blocked_v1(j_p,'QA chờ thợ',v) THEN RAISE EXCEPTION 'Gửi trùng'; END IF;
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE id=j_p AND updated_at=v AND status='IN_PROGRESS'
        AND deadline=pg_temp.d2a_at(first_due,'17:00'))
     OR (SELECT count(*) FROM public.notifications WHERE organization_id=org
         AND user_id=app_private.job_system_actor_v1(org) AND app_private.ie_actor_is_company_owner_v1(org,user_id)
         AND metadata->>'report_id'=r->>'report_id' AND metadata->>'event'='JOB_BLOCKED')<>1 THEN
    RAISE EXCEPTION 'Sai kết quả báo vướng'; END IF;
  RAISE NOTICE 'Đạt báo vướng, giữ nguyên việc, không báo trùng';
  PERFORM pg_temp.d2a_as(u_owner);
  -- ===== B. complete_job_v1 =====
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id, job_type_id)
  VALUES (u_owner, org, '[QA d2a] decor bat', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld, t_decor) RETURNING id INTO j_decor;
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  FOR i IN 1..5 LOOP
    INSERT INTO storage.objects (bucket_id, name, owner, owner_id)
    VALUES ('job-attachments', u_mgr || '/jobs/' || j_decor || '/qa-' || steps[i] || '.jpg', u_mgr, u_mgr::text);
  END LOOP;
  RESET ROLE;
  SELECT jsonb_agg(jsonb_build_object('path', u_mgr || '/jobs/' || j_decor || '/qa-' || s || '.jpg', 'step_key', s))
    INTO photos FROM unnest(steps[1:4]) s;
  SELECT updated_at INTO v FROM public.jobs WHERE id = j_decor;
  -- B1. Thiếu bước «chụp toàn phòng».
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.complete_job_v1(j_decor, photos, NULL, NULL, NULL, NULL, v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  IF err <> '22023' OR hint <> 'job_rule:photo_step_missing' THEN RAISE EXCEPTION 'B1: thiếu ảnh bước (% %)', err, hint; END IF;
  -- B2. Ảnh nằm ngoài thư mục <người gọi>/jobs/<việc>/.
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.complete_job_v1(j_decor, photos || jsonb_build_array(jsonb_build_object(
           'path', u_owner || '/jobs/' || j_decor || '/qa-x.jpg', 'step_key', 'chup_toan_phong')), NULL, NULL, NULL, NULL, v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  IF err <> '22023' OR hint <> 'job_rule:photo_bad_path' THEN RAISE EXCEPTION 'B2: đường dẫn sai (% %)', err, hint; END IF;
  -- B3. Chủ (không phải người nhận) bấm Xong.
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.complete_job_v1(j_decor, photos, NULL, NULL, NULL, NULL, v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  IF err <> '42501' THEN RAISE EXCEPTION 'B3: chủ bấm Xong thay người nhận (%)', err; END IF;
  -- B4. Đủ 5 bước, vị trí = toạ độ toà (nếu có) ⇒ COMPLETED, 5 ảnh, khoảng cách 0; thưởng + tick gọi sau vẫn chạy.
  photos := photos || jsonb_build_array(jsonb_build_object(
    'path', 'https://qa-test.supabase.co/storage/v1/object/public/job-attachments/' || u_mgr || '/jobs/' || j_decor || '/qa-chup_toan_phong.jpg',
    'step_key', 'chup_toan_phong'));
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  r := public.complete_job_v1(j_decor, photos, b_lat, b_lng, 10, '[QA d2a] xong', v);
  BEGIN
    PERFORM public.award_job_bonus(j_decor);
    PERFORM public.v5_tick_from_job(j_decor);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = MESSAGE_TEXT;
  END;
  RESET ROLE;
  IF r->>'status' <> 'COMPLETED' OR (r->>'photos')::int <> 5 OR err <> 'ok'
     OR (SELECT count(*) FROM public.job_photos WHERE job_id = j_decor AND actor_id = u_mgr AND organization_id = org) <> 5
     OR (SELECT array_agg(step_key ORDER BY step_key) FROM public.job_photos WHERE job_id = j_decor)
        <> (SELECT array_agg(s ORDER BY s) FROM unnest(steps) s)
     OR NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = j_decor AND j.status = 'COMPLETED' AND j.completion_time IS NOT NULL
                      AND jsonb_array_length(j.completion_attachments) = 5 AND j.completion_attachments = j.attachments
                      AND j.completion_description = '[QA d2a] xong')
     OR (b_lat IS NOT NULL AND b_lng IS NOT NULL
         AND NOT (r->>'distance_m' = '0' AND r->>'geofence_status' IN ('ok', 'disabled')))
     OR (b_lat IS NULL AND r->>'geofence_status' <> 'gps_denied') THEN
    RAISE EXCEPTION 'B4: Xong qua máy chủ sai (% / % %)', r - 'updated_at', err, hint;
  END IF;
  pass := pass + 1;

  -- B5. Bật rồi: web Xong thẳng việc máy giao bị chặn; việc tự tạo không bước vẫn Xong + thưởng + tick như cũ (T2.19).
  PERFORM set_config('app.job_source_kind', 'SYSTEM', true);
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_owner, org, '[QA d2a] may giao bat', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld) RETURNING id INTO j_sys;
  PERFORM set_config('app.job_source_kind', '', true);
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE public.jobs SET status = 'COMPLETED', completion_attachments = '["https://example.invalid/qa-d2a.jpg"]'::jsonb
     WHERE id = j_sys AND status = 'IN_PROGRESS';
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  INSERT INTO public.jobs (organization_id, title, assignee_id, deadline, priority)
  VALUES (org, '[QA d2a] tu tao bat', u_owner, pg_temp.d2a_at(d0 + 1, '17:00'), 'NORMAL') RETURNING id INTO j_self;
  UPDATE public.jobs SET status = 'COMPLETED', attachments = '["https://example.invalid/qa-d2a.jpg"]'::jsonb,
         completion_attachments = '["https://example.invalid/qa-d2a.jpg"]'::jsonb, completion_captured_at = now()
   WHERE id = j_self AND status = 'IN_PROGRESS';
  BEGIN
    PERFORM public.award_job_bonus(j_self);
    PERFORM public.v5_tick_from_job(j_self);
    hint := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS hint = RETURNED_SQLSTATE;
  END;
  RESET ROLE;
  IF err <> 'P0001' OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_sys AND status = 'IN_PROGRESS')
     OR hint <> 'ok' OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_self AND status = 'COMPLETED') THEN
    RAISE EXCEPTION 'B5 / T2.19: chặn Xong thẳng sai (% / %)', err, hint;
  END IF;
  pass := pass + 1;

  -- ===== C. Dời việc =====
  -- T2.1. Dời sang ngày làm hợp lệ đầu tiên (sau ca Chủ nhật bị từ chối) ⇒ hạn đổi, hạn gốc giữ, lần dời 1, một dòng lịch sử.
  SELECT (deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, updated_at, deadline INTO dl, v, dd FROM public.jobs WHERE id = j_p;
  t := pg_temp.d2a_next(org, u_mgr, dl);
  IF t IS NULL THEN RAISE EXCEPTION 'Fixture: không có ngày làm nào trong 5 ngày sau %', dl; END IF;
  PERFORM pg_temp.d2a_as(u_mgr);
  -- T2.3. Chủ nhật nằm trong khung 5 ngày vẫn không phải ngày làm.
  t := (SELECT min(d)::date FROM generate_series(dl + 1, dl + 5, interval '1 day') g(d) WHERE extract(isodow FROM d) = 7);
  IF t IS NOT NULL THEN
    SET LOCAL ROLE authenticated;
    BEGIN
      r := public.postpone_job_v1(j_p, t, NULL, 'Chủ nhật', v);
      err := 'ok';
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
    END;
    RESET ROLE;
    IF err <> 'P0001' OR hint <> 'job_rule:postpone_not_workday' THEN RAISE EXCEPTION 'T2.3: % %', err, hint; END IF;
  ELSE
    RAISE EXCEPTION 'T2.3 thiếu Chủ nhật trong khung 5 ngày';
  END IF;
  t := pg_temp.d2a_next(org, u_mgr, dl);
  SET LOCAL ROLE authenticated;
  r := public.postpone_job_v1(j_p, t, 'WAIT_PARTS', 'Chờ vật tư', v);
  RESET ROLE;
  IF r->>'status' <> 'APPLIED' OR NOT EXISTS (
       SELECT 1 FROM public.jobs j WHERE j.id = j_p AND j.postpone_count = 1 AND j.original_deadline = dd
         AND j.deadline = app_private.job_deadline_on_day_v1(org, dd, t))
     OR (SELECT count(*) FROM public.job_deadline_changes c WHERE c.job_id = j_p AND c.kind = 'POSTPONE' AND c.status = 'APPLIED'
           AND c.actor_id = u_mgr AND c.reason_text = 'Chờ vật tư') <> 1 THEN
    RAISE EXCEPTION 'T2.1: %', r;
  END IF;
  pass := pass + 1;

  -- T2.9. Phiên bản cũ ⇒ PT409, hạn không đổi thêm. Cả bài chạy trong MỘT giao dịch nên now() không đổi và updated_at
  -- sau lần dời bằng đúng phiên bản trước đó: phiên bản cũ ở đây lấy lùi 1 giây (ca bấm hai lần thật, mỗi lần một giao
  -- dịch, đã có ở test PGlite). T2.2: quá 5 ngày ⇒ từ chối.
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.postpone_job_v1(j_p, t + 1, NULL, 'Lần hai', v - interval '1 second');
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  IF err <> 'PT409' OR (SELECT postpone_count FROM public.jobs WHERE id = j_p) <> 1 THEN RAISE EXCEPTION 'T2.9: %', err; END IF;
  SELECT updated_at INTO v FROM public.jobs WHERE id = j_p;
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.postpone_job_v1(j_p, t + 6, NULL, 'Quá xa', v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  IF err <> 'P0001' OR hint <> 'job_rule:postpone_window' THEN RAISE EXCEPTION 'T2.2: % %', err, hint; END IF;
  pass := pass + 1;

  -- T2.4. Lần 2, 3 áp; lần 4 thành yêu cầu chờ chủ, hạn chưa đổi; chủ cho dời ⇒ áp, lần dời 4; hạn gốc giữ.
  FOR i IN 2..3 LOOP
    SELECT (deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, updated_at INTO dl, v FROM public.jobs WHERE id = j_p;
    t := pg_temp.d2a_next(org, u_mgr, dl);
    SET LOCAL ROLE authenticated;
    r := public.postpone_job_v1(j_p, t, NULL, 'Lần ' || i, v);
    RESET ROLE;
    IF r->>'status' <> 'APPLIED' THEN RAISE EXCEPTION 'T2.4 lần %: %', i, r; END IF;
  END LOOP;
  SELECT (deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, updated_at, deadline INTO dl, v, dd FROM public.jobs WHERE id = j_p;
  t := pg_temp.d2a_next(org, u_mgr, dl);
  SET LOCAL ROLE authenticated;
  r := public.postpone_job_v1(j_p, t, NULL, 'Lần bốn', v);
  RESET ROLE;
  ch := (r->>'change_id')::uuid;
  IF r->>'status' <> 'PENDING_OWNER' OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_p AND postpone_count = 3 AND deadline = dd) THEN
    RAISE EXCEPTION 'T2.4: lần bốn %', r;
  END IF;
  -- Hộp duyệt lý do: thành viên thường không đọc được; chủ thấy yêu cầu lần bốn.
  SET LOCAL ROLE authenticated;
  BEGIN
    r := public.owner_postpone_queue_v1(org, 14);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE;
  END;
  BEGIN
    r := public.decide_job_postpone_v1(ch, true, NULL);
    hint := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS hint = RETURNED_SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '42501' OR hint <> '42501' THEN RAISE EXCEPTION 'T2.4: thành viên đọc hộp / tự quyết (% %)', err, hint; END IF;
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  r := public.owner_postpone_queue_v1(org, 14);
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') e
                  WHERE (e->>'change_id')::uuid = ch AND e->>'review_state' = 'FOURTH_REQUEST') THEN
    RAISE EXCEPTION 'T2.4: hộp chủ thiếu yêu cầu lần bốn';
  END IF;
  SET LOCAL ROLE authenticated;
  r := public.decide_job_postpone_v1(ch, true, 'QA đồng ý');
  BEGIN
    PERFORM public.decide_job_postpone_v1(ch, false, NULL);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE;
  END;
  RESET ROLE;
  IF r->>'status' <> 'APPLIED' OR err <> 'PT409' OR NOT EXISTS (
       SELECT 1 FROM public.jobs j WHERE j.id = j_p AND j.postpone_count = 4
         AND j.deadline = app_private.job_deadline_on_day_v1(org, dd, t)
         AND j.original_deadline = pg_temp.d2a_at(first_due, '17:00')) THEN
    RAISE EXCEPTION 'T2.4: chủ cho dời sai (% / %)', r, err;
  END IF;
  pass := pass + 1;

  -- T2.5 / T2.6. Việc gấp, việc kiểm tra nhà, thiếu lý do, người không nhận việc ⇒ từ chối.
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id, priority)
  VALUES (u_owner, org, '[QA d2a] gap', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld, 'URGENT') RETURNING id INTO j_urg;
  PERFORM set_config('app.job_source_kind', 'SYSTEM', true);
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id, job_type_id)
  VALUES (u_owner, org, '[QA d2a] kiem tra nha', u_mgr, pg_temp.d2a_at(d0 + 1, '17:00'), bld, t_insp) RETURNING id INTO j_insp;
  PERFORM set_config('app.job_source_kind', '', true);
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_mgr, org, '[QA d2a] doi 2', u_mgr, pg_temp.d2a_at(d0 + 1, '23:59:59.999'), bld) RETURNING id INTO j_p2;
  t := pg_temp.d2a_next(org, u_mgr, d0 + 1);
  PERFORM pg_temp.d2a_as(u_mgr);
  FOR i IN 1..4 LOOP
    SELECT updated_at INTO v FROM public.jobs WHERE id = CASE i WHEN 1 THEN j_urg WHEN 2 THEN j_insp ELSE j_p2 END;
    SET LOCAL ROLE authenticated;
    BEGIN
      IF i = 4 THEN PERFORM pg_temp.d2a_as(u_owner); END IF;
      r := public.postpone_job_v1(CASE i WHEN 1 THEN j_urg WHEN 2 THEN j_insp ELSE j_p2 END, t, NULL,
                                  CASE i WHEN 3 THEN '   ' ELSE 'QA' END, v);
      err := 'ok';
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
    END;
    RESET ROLE;
    PERFORM pg_temp.d2a_as(u_mgr);
    IF err || '/' || hint <> (ARRAY['P0001/job_rule:postpone_urgent', 'P0001/job_rule:postpone_inspection',
                                    '22023/job_rule:postpone_reason_required', '42501/job_rule:not_assignee'])[i] THEN
      RAISE EXCEPTION 'T2.5/T2.6 ca %: % %', i, err, hint;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.job_deadline_changes WHERE job_id IN (j_urg, j_insp, j_p2)) THEN
    RAISE EXCEPTION 'T2.5: bị từ chối mà vẫn ghi lịch sử';
  END IF;
  pass := pass + 1;

  -- T2.7. Sửa hạn qua PostgREST (kể cả chủ) bị chặn; cùng phút coi như không đổi; đặt hạn lần đầu được.
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_owner, org, '[QA d2a] chua co han', u_owner, NULL, bld) RETURNING id INTO j_none;
  SELECT deadline INTO dd FROM public.jobs WHERE id = j_p2;
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE public.jobs SET deadline = deadline + interval '1 day' WHERE id = j_p2;
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE, hint = PG_EXCEPTION_HINT;
  END;
  UPDATE public.jobs SET title = '[QA d2a] doi ten bat', deadline = date_trunc('minute', deadline) WHERE id = j_p2;
  UPDATE public.jobs SET deadline = pg_temp.d2a_at(d0 + 2, '09:00') WHERE id = j_none;
  RESET ROLE;
  IF err <> 'P0001' OR hint <> 'job_rule:deadline_postpone_only'
     OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_p2 AND deadline = dd AND title = '[QA d2a] doi ten bat')
     OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_none AND deadline = pg_temp.d2a_at(d0 + 2, '09:00')) THEN
    RAISE EXCEPTION 'T2.7: % %', err, hint;
  END IF;
  pass := pass + 1;

  -- Chủ đổi hạn ngoài luật (việc gấp): có lịch sử OWNER_SET, không tính lần dời; lý do bắt buộc.
  SELECT deadline INTO dd FROM public.jobs WHERE id = j_urg;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.set_job_deadline_owner_v1(j_urg, pg_temp.d2a_at(d0 + 9, '10:00'), '  ', NULL);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = RETURNED_SQLSTATE;
  END;
  r := public.set_job_deadline_owner_v1(j_urg, pg_temp.d2a_at(d0 + 9, '10:00'), 'QA chủ đổi hạn', NULL);
  RESET ROLE;
  IF err <> '22023' OR (r->>'changed')::boolean IS NOT TRUE OR NOT EXISTS (
       SELECT 1 FROM public.jobs WHERE id = j_urg AND deadline = pg_temp.d2a_at(d0 + 9, '10:00') AND postpone_count = 0
         AND original_deadline = dd)
     OR NOT EXISTS (SELECT 1 FROM public.job_deadline_changes WHERE job_id = j_urg AND kind = 'OWNER_SET' AND actor_id = u_owner) THEN
    RAISE EXCEPTION 'Chủ đổi hạn: % %', err, r;
  END IF;
  pass := pass + 1;

  -- T2.8. Hermes sửa hạn khi đã bật ⇒ write_failed P0001 → lý do crm_refused, hạn không đổi.
  SELECT deadline INTO dd FROM public.jobs WHERE id = j_h;
  PERFORM pg_temp.d2a_as(u_owner);
  IF h_role = 'authenticated' THEN
    EXECUTE 'GRANT USAGE ON SCHEMA app_private TO authenticated';
    SET LOCAL ROLE authenticated;
  END IF;
  r := app_private.hermes_task_action_write_v1(jsonb_build_object('kind', 'write', 'action', 'task.update', 'actorId', u_owner,
         'jobId', j_h, 'job', jsonb_build_object('deadline', pg_temp.d2a_at(d0 + 4, '17:00'))));
  RESET ROLE;
  IF h_role = 'authenticated' THEN EXECUTE 'REVOKE USAGE ON SCHEMA app_private FROM authenticated'; END IF;
  IF r->>'kind' <> 'write_failed' OR r->>'sqlstate' <> 'P0001'
     OR app_private.hermes_action_reason_v1(r->>'sqlstate', r->>'message', r->>'constraint') <> 'crm_refused'
     OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_h AND deadline = dd) THEN
    RAISE EXCEPTION 'T2.8 (vai %): %', h_role, r;
  END IF;
  pass := pass + 1;

  -- Xoá việc khi bật: nhân viên bị chặn ở việc chủ giao / máy giao; chủ xoá được việc chưa xong kể cả tới hạn; việc đã xong
  -- thì chủ cũng bị chặn.
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline, building_id)
  VALUES (u_owner, org, '[QA d2a] chu giao', u_mgr, pg_temp.d2a_at(d0 + 3, '17:00'), bld) RETURNING id INTO j_own;
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline)
  VALUES (u_owner, org, '[QA d2a] toi han', u_owner, pg_temp.d2a_at(d0, '23:00')) RETURNING id INTO j_due;
  INSERT INTO public.jobs (user_id, organization_id, title, assignee_id, deadline)
  VALUES (u_owner, org, '[QA d2a] han sau', u_owner, pg_temp.d2a_at(d0 + 3, '17:00')) RETURNING id INTO j_later;
  PERFORM pg_temp.d2a_as(u_mgr);
  SET LOCAL ROLE authenticated;
  BEGIN
    DELETE FROM public.jobs WHERE id = j_own;
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS err = PG_EXCEPTION_HINT;
  END;
  RESET ROLE;
  UPDATE public.jobs SET status = 'COMPLETED', completion_time = now() WHERE id = j_later;
  PERFORM pg_temp.d2a_as(u_owner);
  SET LOCAL ROLE authenticated;
  BEGIN
    DELETE FROM public.jobs WHERE id = j_later;
    hint := 'ok';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS hint = PG_EXCEPTION_HINT;
  END;
  DELETE FROM public.jobs WHERE id IN (j_own, j_due);
  GET DIAGNOSTICS n = ROW_COUNT;
  RESET ROLE;
  IF err <> 'job_rule:delete_assigned' OR hint <> 'job_rule:delete_completed' OR n <> 2
     OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = j_later) THEN
    RAISE EXCEPTION 'Xoá việc: % % %', err, hint, n;
  END IF;
  pass := pass + 1;

  -- Client không ghi được ảnh / lịch sử / cửa hẹp.
  IF has_table_privilege('authenticated', 'public.job_photos', 'INSERT') OR has_table_privilege('authenticated', 'public.job_photos', 'DELETE')
     OR has_table_privilege('authenticated', 'app_private.job_deadline_writer_xids', 'INSERT')
     OR has_function_privilege('authenticated', 'app_private.job_deadline_write_v1(uuid,timestamptz,text,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.complete_job_v1(uuid,jsonb,double precision,double precision,double precision,text,timestamptz)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM app_private.job_deadline_writer_xids) THEN
    RAISE EXCEPTION 'Quyền: client ghi được bảng nội bộ, hoặc cửa hẹp còn mở';
  END IF;
  pass := pass + 1;

  RAISE NOTICE 'HOM_NAY_D2A PASS %/14 (Hermes chạy với vai %)', pass, h_role;
  IF pass <> 14 THEN RAISE EXCEPTION 'Thiếu ca: %/14', pass; END IF;
END
$test$;
