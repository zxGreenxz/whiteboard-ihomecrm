-- npm run test-env:thu-sql -- scripts/tests/test-salary-snapshot-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, sau khi đã áp migration 20261218092102_chup_luong_thang_cu_va_bai_so
-- (hoặc dán migration — bỏ BEGIN/COMMIT — lên đầu cùng giao dịch).
--
-- Kiểm bảng chụp lương + bài so trên BẢN SAO dữ liệu lương thật của TEST: chụp mọi tháng 06/2026 đến tháng hiện tại,
-- so ngay ra 0 dòng, giá trị chụp trùng giá trị màn lương nhận từ v5_month_money_bulk (gọi dưới vai authenticated bằng
-- JWT của Chủ công ty), đổi một đầu vào thì ra đúng dòng lệch, chụp lại ra bản số 2, quyền RPC cho chủ.
-- Chỉ in SỐ ĐẾM, không in số tiền, tên hay mã người. Mọi thứ ROLLBACK.
SET LOCAL statement_timeout = '120s';
DO $test$
DECLARE
  org uuid;
  owner_uid uuid;
  staff_uid uuid;
  m date;
  months date[] := '{}';
  r jsonb;
  bulk jsonb;
  people uuid[];
  n int;
  n2 int;
  compared int := 0;
  target uuid;
  pass int := 0;
  this_month date := date_trunc('month', public.vn_local_date(now()))::date;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL THEN RAISE EXCEPTION 'Fixture requires TEST'; END IF;
  IF to_regprocedure('app_private.salary_snapshot_capture_v1(uuid,date,text)') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261218092102 chưa áp (thiếu salary_snapshot_capture_v1)';
  END IF;
  SELECT r0.organization_id INTO STRICT org FROM public.salary_bonus_rules r0 WHERE r0.rules ? 'system_v5';
  SELECT m0.user_id INTO owner_uid FROM public.organization_memberships m0
   WHERE m0.organization_id = org AND m0.status = 'ACTIVE'
     AND app_private.ie_actor_is_company_owner_v1(org, m0.user_id)
   ORDER BY m0.user_id LIMIT 1;
  IF owner_uid IS NULL THEN RAISE EXCEPTION 'Tiền đề: công ty có luật lương v5 phải có Chủ công ty'; END IF;

  -- S1 — chụp từng tháng 06/2026 → tháng hiện tại; số thứ tự nối tiếp; so ngay ra 0 dòng.
  m := '2026-06-01';
  WHILE m <= this_month LOOP
    SELECT count(*) INTO n FROM app_private.salary_month_snapshot_runs WHERE organization_id = org AND period_month = m;
    r := app_private.salary_snapshot_capture_v1(org, m, 'QA live');
    SELECT count(*) INTO n2 FROM (SELECT DISTINCT x FROM app_private.salary_snapshot_people_v1(org, m) x) p;
    IF (r->>'capture_no')::int <> n + 1 OR (r->>'people_count')::int <> n2 OR r ? 'total' THEN
      RAISE EXCEPTION 'S1 chụp tháng % sai: số thứ tự %, người % (mong %)', m, r->>'capture_no', r->>'people_count', n2;
    END IF;
    SELECT count(*) INTO n FROM app_private.salary_snapshot_diff_v1(org, m);
    IF n <> 0 THEN RAISE EXCEPTION 'S1 so ngay sau khi chụp tháng % ra % dòng lệch', m, n; END IF;
    months := months || m;
    m := (m + interval '1 month')::date;
  END LOOP;
  RAISE NOTICE 'S1: chụp % tháng, so ngay 0 dòng lệch', cardinality(months);
  pass := pass + 1;

  -- S2 — giá trị chụp trùng giá trị màn lương nhận (v5_month_money_bulk, vai authenticated, JWT Chủ công ty).
  FOREACH m IN ARRAY months LOOP
    SELECT array_agg(s.user_id ORDER BY s.user_id) INTO people FROM app_private.salary_month_snapshots s
     WHERE s.organization_id = org AND s.period_month = m
       AND s.capture_no = (SELECT max(capture_no) FROM app_private.salary_month_snapshot_runs
                            WHERE organization_id = org AND period_month = m);
    CONTINUE WHEN people IS NULL;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', owner_uid, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    bulk := public.v5_month_money_bulk(people, m);
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '', true);
    SELECT count(*), count(*) FILTER (WHERE bulk -> s.user_id::text IS DISTINCT FROM s.result)
      INTO n, n2
      FROM app_private.salary_month_snapshots s
     WHERE s.organization_id = org AND s.period_month = m AND bulk ? s.user_id::text
       AND s.capture_no = (SELECT max(capture_no) FROM app_private.salary_month_snapshot_runs
                            WHERE organization_id = org AND period_month = m);
    IF n2 <> 0 THEN RAISE EXCEPTION 'S2 tháng %: % người lệch giữa bản chụp và v5_month_money_bulk', m, n2; END IF;
    compared := compared + n;
  END LOOP;
  IF compared = 0 THEN RAISE EXCEPTION 'S2: không so được người nào với v5_month_money_bulk (chủ không có quyền xem lương?)'; END IF;
  RAISE NOTICE 'S2: % cặp (người, tháng) trùng v5_month_money_bulk', compared;
  pass := pass + 1;

  -- S3 — đổi một đầu vào của MỘT người (cộng một mốc chuỗi giả vào tháng có chuỗi chưa chạm trần): đúng một dòng lệch.
  SELECT s.user_id, s.period_month INTO target, m
    FROM app_private.salary_month_snapshots s
    JOIN public.salary_streak_state st ON st.user_id = s.user_id AND st.period_month = s.period_month
   WHERE s.organization_id = org AND s.period_month = ANY (months)
     AND (s.result->>'streak_amount')::numeric < (s.result->>'streak_budget')::numeric
   ORDER BY s.period_month DESC, s.user_id LIMIT 1;
  IF target IS NULL THEN
    RAISE NOTICE 'S3: không có (người, tháng) nào còn dư trần chuỗi — bỏ ca một người, chỉ chạy ca ngày lễ';
  ELSE
    UPDATE public.salary_streak_state SET milestones_banked = milestones_banked || '[{"day": 0, "delta": 1}]'::jsonb
     WHERE user_id = target AND period_month = m;
    SELECT count(*), count(*) FILTER (WHERE d.user_id = target AND d.kind = 'LECH' AND 'streak_amount' = ANY (d.changed_keys))
      INTO n, n2 FROM app_private.salary_snapshot_diff_v1(org, m) d;
    IF n <> 1 OR n2 <> 1 THEN RAISE EXCEPTION 'S3: mong một dòng lệch đúng người, ra % dòng (% đúng)', n, n2; END IF;
    -- Chụp lại: bản số mới, so lại 0 dòng, bản cũ còn nguyên.
    SELECT count(*) INTO n FROM app_private.salary_month_snapshots WHERE organization_id = org AND period_month = m;
    r := app_private.salary_snapshot_capture_v1(org, m, 'QA live sau khi đổi');
    IF (r->>'capture_no')::int < 2 THEN RAISE EXCEPTION 'S3: chụp lại không ra bản số mới'; END IF;
    IF (SELECT count(*) FROM app_private.salary_snapshot_diff_v1(org, m)) <> 0 THEN
      RAISE EXCEPTION 'S3: so với bản chụp mới vẫn lệch';
    END IF;
    IF (SELECT count(*) FROM app_private.salary_month_snapshots WHERE organization_id = org AND period_month = m)
       <> n + (r->>'people_count')::int THEN
      RAISE EXCEPTION 'S3: bản chụp cũ bị đổi số dòng';
    END IF;
  END IF;
  pass := pass + 1;

  -- S4 — đổi đầu vào chung (thêm một ngày lễ giả vào tháng đầu): mọi người của tháng đó lệch, tháng khác không.
  m := months[1];
  INSERT INTO public.salary_holidays (organization_id, user_id, holiday_date)
  SELECT org, owner_uid, d::date
    FROM generate_series(m, (m + interval '1 month - 1 day')::date, interval '1 day') d
   WHERE extract(dow FROM d) <> 0
     AND d::date NOT IN (SELECT holiday_date FROM public.salary_holidays WHERE organization_id = org)
   ORDER BY d LIMIT 1;
  SELECT count(*), count(*) FILTER (WHERE d.kind = 'LECH' AND 'n_chuan' = ANY (d.changed_keys))
    INTO n, n2 FROM app_private.salary_snapshot_diff_v1(org, m) d;
  SELECT people_count INTO STRICT compared FROM app_private.salary_month_snapshot_runs
   WHERE organization_id = org AND period_month = m ORDER BY capture_no DESC LIMIT 1;
  IF n <> compared OR n2 <> compared THEN
    RAISE EXCEPTION 'S4: thêm ngày lễ, mong % dòng lệch n_chuan, ra % (% đúng)', compared, n, n2;
  END IF;
  IF cardinality(months) > 1 AND (SELECT count(*) FROM app_private.salary_snapshot_diff_v1(org, months[2])) <> 0 THEN
    RAISE EXCEPTION 'S4: tháng khác bị kéo theo';
  END IF;
  RAISE NOTICE 'S4: ngày lễ giả làm lệch % / % người tháng đầu', n, compared;
  pass := pass + 1;

  -- S5 — RPC cho chủ: chủ đọc được (không có số tiền); quản lý thường và người công ty khác bị 42501.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', owner_uid, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.salary_snapshot_check_v1(months[cardinality(months)]);
  RESET ROLE;
  IF NOT (r->>'has_snapshot')::boolean OR (r->>'diff_count')::int <> 0 OR (r->>'calc_changed')::boolean
     OR r::text ~ '"(attend_amount|streak_amount|total|result)"\s*:' THEN
    RAISE EXCEPTION 'S5 chủ đọc kết quả so sai (has_snapshot %, diff %, calc_changed %)',
      r->>'has_snapshot', r->>'diff_count', r->>'calc_changed';
  END IF;
  SELECT c.staff_id INTO staff_uid FROM public.manager_salary_config c
   WHERE c.organization_id = org AND c.is_active
     AND NOT app_private.ie_actor_is_company_owner_v1(org, c.staff_id)
     AND NOT EXISTS (SELECT 1 FROM public.super_admins sa WHERE sa.user_id = c.staff_id)
   ORDER BY c.staff_id LIMIT 1;
  IF staff_uid IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', staff_uid, 'role', 'authenticated')::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      r := public.salary_snapshot_check_v1(months[1]);
      RAISE EXCEPTION 'S5: quản lý thường đọc được kết quả so' USING ERRCODE = 'P0001';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    RESET ROLE;
  ELSE
    RAISE NOTICE 'S5: không có quản lý thường để thử ca bị từ chối';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  pass := pass + 1;

  -- S6 — chỉ thêm: sửa / xoá bản chụp bị chặn kể cả với chủ bảng.
  BEGIN
    UPDATE app_private.salary_month_snapshots SET result = '{}'::jsonb WHERE organization_id = org;
    RAISE EXCEPTION 'S6: sửa được bản chụp' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;
  BEGIN
    DELETE FROM app_private.salary_month_snapshot_runs WHERE organization_id = org;
    RAISE EXCEPTION 'S6: xoá được lượt chụp' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;
  pass := pass + 1;

  RAISE NOTICE 'SALARY SNAPSHOT PASS %/6', pass;
  IF pass <> 6 THEN RAISE EXCEPTION 'Thiếu ca: %/6', pass; END IF;
END
$test$;
