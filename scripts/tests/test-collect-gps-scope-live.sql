-- npm run test-env:thu-sql -- scripts/tests/test-collect-gps-scope-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, sau khi đã áp migration
-- 20261217163218_ghi_vi_tri_thu_tien_qua_cua_hep (hoặc dán migration — bỏ BEGIN/COMMIT — lên đầu cùng giao dịch).
--
-- Kiểm record_payment_gps + cửa COLLECT_GPS của guard phiếu canonical trên ĐỦ chồng trigger thật của
-- income_expenses: phiếu thu lập bằng writer thật record_invoice_collection_v5, gọi RPC dưới vai authenticated
-- như PostgREST. Toạ độ là số giả (không phải vị trí thật). Mọi thứ ROLLBACK.
SET LOCAL statement_timeout = '120s';
DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  inv uuid;
  bld uuid;
  u1 uuid;  -- người thu (chủ phiếu)
  u2 uuid;  -- nhân viên khác, không phải chủ phiếu
  acc uuid;
  today date := public.vn_local_date(now());
  lat0 constant numeric := 10.000000;   -- toạ độ giả của toà
  lng0 constant numeric := 106.000000;
  far constant numeric := 0.010000;     -- ~1,1 km
  v uuid[] := '{}';
  vab uuid[];
  legacy_old uuid;
  legacy_new uuid;
  r jsonb;
  paid numeric;
  sess uuid;
  n int;
  n2 int;
  snap_before jsonb;
  snap_after jsonb;
  inv_before jsonb;
  post_before bigint;
  post_mine_before bigint;
  err_before bigint;
  pass int := 0;
  i int;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF position('COLLECT_GPS' IN pg_get_functiondef('app_private.guard_income_expense_owned_payload()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Migration 20261217163218 chưa áp (guard chưa có cửa COLLECT_GPS)';
  END IF;

  SELECT m.user_id INTO STRICT u1 FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m.user_id INTO STRICT u2 FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.quanly@username.ihomecrm.local';
  SELECT i.id, i.building_id INTO STRICT inv, bld FROM public.invoices i
   WHERE i.organization_id = org AND i.deleted_at IS NULL AND i.status IN ('APPROVED', 'PARTIAL_PAID', 'OVERDUE')
     AND i.remaining_amount >= 20000 AND i.building_id IS NOT NULL
   ORDER BY i.id LIMIT 1;
  IF EXISTS (SELECT 1 FROM public.salary_attendance_day WHERE user_id IN (u1, u2) AND work_date = today) THEN
    RAISE EXCEPTION 'DEMO đã có ngày công hôm nay — fixture cần ngày trống';
  END IF;

  -- Sổ nhận tiền: trong giao dịch thử, đặt sổ chuyển khoản / sổ thứ ba mặc định của toà là một sổ thật chủ đang giữ.
  SELECT a.id INTO STRICT acc FROM public.accounts a
    JOIN public.organization_memberships m ON m.organization_id = org AND m.user_id = u1 AND m.status = 'ACTIVE'
   WHERE a.organization_id = org AND a.deleted_at IS NULL AND NOT coalesce(a.is_virtual, false)
     AND app_private.ie_has_cashbook_possession_v1(org, a.id, m.id)
   ORDER BY a.is_default DESC NULLS LAST, a.id LIMIT 1;
  UPDATE public.buildings SET default_account_id_tk = acc, default_account_id_tt = acc,
         latitude = lat0, longitude = lng0
   WHERE id = bld;

  PERFORM set_config('request.jwt.claim.sub', u1::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u1, 'role', 'authenticated')::text, true);

  -- ── Phiếu thu canonical lập bằng writer thật: 9 lượt một dòng + 1 lượt hai dòng (TK + TT).
  --    Số tiền mỗi lượt khác nhau vì writer chặn trùng hợp đồng + ngày + số tiền. ──
  FOR i IN 1..9 LOOP
    SELECT coalesce(paid_amount, 0) INTO paid FROM public.invoices WHERE id = inv;
    SET LOCAL ROLE authenticated;
    r := public.record_invoice_collection_v5(inv, today,
           jsonb_build_array(jsonb_build_object('payment_method', 'TK', 'gross_amount', 1000 + 100 * i, 'account_id', acc)),
           'REJECT', false, 'QA vị trí thu tiền ' || i, NULL, paid, 'qa-collect-gps-' || i || '-' || gen_random_uuid());
    RESET ROLE;
    v := v || (r->'tenders'->0->>'voucher_id')::uuid;
  END LOOP;
  SELECT coalesce(paid_amount, 0) INTO paid FROM public.invoices WHERE id = inv;
  SET LOCAL ROLE authenticated;
  r := public.record_invoice_collection_v5(inv, today, jsonb_build_array(
         jsonb_build_object('payment_method', 'TK', 'gross_amount', 2100, 'account_id', acc),
         jsonb_build_object('payment_method', 'TT', 'gross_amount', 2300, 'account_id', acc)),
         'REJECT', false, 'QA vị trí thu tiền hai dòng', NULL, paid, 'qa-collect-gps-ab-' || gen_random_uuid());
  RESET ROLE;
  SELECT array_agg((t->>'voucher_id')::uuid) INTO vab FROM jsonb_array_elements(r->'tenders') t;
  IF cardinality(v) <> 9 OR cardinality(vab) <> 2 OR EXISTS (
       SELECT 1 FROM public.income_expenses ie WHERE ie.id = ANY (v || vab)
        AND (NOT app_private.is_income_expense_flow_owned(ie.id) OR ie.user_id <> u1
             OR ie.collect_geofence_status IS NOT NULL OR ie.type <> 'INCOME'))
  THEN RAISE EXCEPTION 'Tiền đề: phiếu thu mới phải là canonical, của người thu, chưa có vị trí'; END IF;

  -- Phiếu legacy (không flow-owned): một phiếu lập hôm nay, một phiếu lập hai ngày trước.
  INSERT INTO public.income_expenses (organization_id, user_id, building_id, account_id, type, name,
         total_amount, voucher_date, approval_status, created_at)
  VALUES (org, u1, bld, acc, 'INCOME', 'QA legacy hôm nay', 1000, today, 'UNAPPROVED', now())
  RETURNING id INTO legacy_new;
  INSERT INTO public.income_expenses (organization_id, user_id, building_id, account_id, type, name,
         total_amount, voucher_date, approval_status, created_at)
  VALUES (org, u1, bld, acc, 'INCOME', 'QA legacy ngày cũ', 1000, today, 'UNAPPROVED', now() - interval '2 days')
  RETURNING id INTO legacy_old;
  IF app_private.is_income_expense_flow_owned(legacy_new) OR app_private.is_income_expense_flow_owned(legacy_old) THEN
    RAISE EXCEPTION 'Tiền đề: phiếu chèn thẳng phải là legacy';
  END IF;

  -- Ngoài đời record_payment_gps chạy ở request SAU, không còn token vòng đời mà writer thu tiền cấp cho
  -- giao dịch của nó. Cả bài chạy trong một giao dịch nên xoá token của giao dịch này để mô phỏng đúng.
  DELETE FROM app_private.ie_transition_authorization t WHERE t.xid = pg_current_xact_id();

  -- ── Ảnh chụp trước mọi lượt ghi vị trí: bút toán, cột tiền của phiếu, hoá đơn, sổ lỗi ──
  SELECT count(*) INTO post_before FROM public.income_expense_postings;
  SELECT count(*) INTO post_mine_before FROM public.income_expense_postings WHERE voucher_id = ANY (v || vab);
  SELECT jsonb_object_agg(ie.id, to_jsonb(ie) - ARRAY['collect_lat','collect_lng','collect_distance_m',
           'collect_geofence_status','updated_at']) INTO snap_before
    FROM public.income_expenses ie WHERE ie.id = ANY (v || vab || legacy_new || legacy_old);
  SELECT jsonb_build_object('paid', i.paid_amount, 'remaining', i.remaining_amount, 'status', i.status)
    INTO inv_before FROM public.invoices i WHERE i.id = inv;
  SELECT count(*) INTO err_before FROM public.salary_award_errors WHERE fn_name = 'record_payment_gps';

  -- S0 — guard KHÔNG nới: không mở cửa thì UPDATE vị trí lên phiếu canonical vẫn 55000 "is frozen".
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'ok' WHERE id = v[1];
    RAISE EXCEPTION 'S0: ghi được vị trí khi không mở cửa' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%is frozen (update rejected)%' THEN RAISE; END IF;
  END;
  pass := pass + 1;

  -- S1 — ngoài phạm vi: ghi out_of_range + khoảng cách, không tick, không treo, không thông báo.
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(v[1], lat0 + far, lng0);
  RESET ROLE;
  IF r->>'action' <> 'none' OR r->>'geofence_status' <> 'out_of_range'
     OR NOT EXISTS (SELECT 1 FROM public.income_expenses WHERE id = v[1]
                     AND collect_geofence_status = 'out_of_range' AND collect_distance_m > 70
                     AND collect_lat = lat0 + far AND collect_lng = lng0)
     OR EXISTS (SELECT 1 FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today) THEN
    RAISE EXCEPTION 'S1 ngoài phạm vi sai: %', r;
  END IF;
  pass := pass + 1;

  -- S2 — GPS bị từ chối: ghi gps_denied, không toạ độ, không tick.
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(v[2], NULL, NULL);
  RESET ROLE;
  IF r->>'action' <> 'none' OR r->>'geofence_status' <> 'gps_denied'
     OR NOT EXISTS (SELECT 1 FROM public.income_expenses WHERE id = v[2]
                     AND collect_geofence_status = 'gps_denied' AND collect_lat IS NULL AND collect_distance_m IS NULL)
     OR EXISTS (SELECT 1 FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today) THEN
    RAISE EXCEPTION 'S2 gps_denied sai: %', r;
  END IF;
  pass := pass + 1;

  -- S3 — người không phải chủ phiếu: không ghi gì.
  PERFORM set_config('request.jwt.claim.sub', u2::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u2, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(v[3], lat0, lng0);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', u1::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u1, 'role', 'authenticated')::text, true);
  IF r->>'reason' IS DISTINCT FROM 'not_owner_of_receipt'
     OR (SELECT collect_geofence_status FROM public.income_expenses WHERE id = v[3]) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.salary_attendance_day WHERE user_id = u2 AND work_date = today) THEN
    RAISE EXCEPTION 'S3 không phải chủ phiếu sai: %', r;
  END IF;
  pass := pass + 1;

  -- S4 — một lần thu hai phiếu, toà chưa kiểm hôm nay: mỗi phiếu ghi vị trí riêng, ngày treo pending_check,
  --      đúng MỘT thông báo "Cần check nhà sau khi thu tiền".
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(vab[1], lat0, lng0);
  RESET ROLE;
  IF r->>'action' <> 'pending_check' THEN RAISE EXCEPTION 'S4a: %', r; END IF;
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(vab[2], lat0, lng0);
  RESET ROLE;
  IF r->>'action' <> 'pending_check' THEN RAISE EXCEPTION 'S4b: %', r; END IF;
  SELECT count(*) INTO n FROM public.notifications
   WHERE user_id = u1 AND metadata->>'v5' = 'pending_check' AND metadata->>'date' = today::text
     AND metadata->>'building_id' = bld::text AND subject = 'Cần check nhà sau khi thu tiền';
  IF n <> 1
     OR (SELECT count(*) FROM public.income_expenses WHERE id = ANY (vab)
          AND collect_geofence_status = 'ok' AND collect_distance_m = 0) <> 2
     OR NOT EXISTS (SELECT 1 FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today
                     AND status = 'pending_check' AND jsonb_array_length(evidence) = 2) THEN
    RAISE EXCEPTION 'S4 hai phiếu: thông báo %, ngày công %', n,
      (SELECT to_jsonb(s) FROM public.salary_attendance_day s WHERE user_id = u1 AND work_date = today);
  END IF;
  pass := pass + 1;

  -- S5 — gọi lại phiếu đã có vị trí (toạ độ khác): already_recorded, không ghi đè, không thêm dấu, không nhân đôi thông báo.
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(vab[1], lat0 + far, lng0);
  RESET ROLE;
  SELECT count(*) INTO n2 FROM public.notifications
   WHERE user_id = u1 AND metadata->>'v5' = 'pending_check' AND metadata->>'date' = today::text;
  IF r->>'reason' IS DISTINCT FROM 'already_recorded' OR n2 <> 1
     OR (SELECT collect_geofence_status FROM public.income_expenses WHERE id = vab[1]) <> 'ok'
     OR (SELECT jsonb_array_length(evidence) FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today) <> 2 THEN
    RAISE EXCEPTION 'S5 gọi lại sai: % thông báo %', r, n2;
  END IF;
  pass := pass + 1;

  -- S6 — thu trước, kiểm nhanh SAU tại đúng toà: phiên QUICK đạt (2 ảnh, ≥1 ảnh trong bán kính) chốt tick nguồn PAYMENT,
  --      thông báo treo chuyển READ.
  SET LOCAL ROLE authenticated;
  r := public.start_quick_check(bld, NULL);
  RESET ROLE;
  SELECT id INTO STRICT sess FROM public.inspection_sessions
   WHERE user_id = u1 AND building_id = bld AND session_date = today AND type = 'QUICK' AND status = 'open';
  INSERT INTO public.inspection_photos (session_id, slot, storage_path, sha256_hash, lat, lng, distance_m, geofence_status)
  VALUES (sess, 'pccc', 'qa/collect-gps/1.jpg', md5(gen_random_uuid()::text), lat0, lng0, 0, 'ok'),
         (sess, 'tu_dien', 'qa/collect-gps/2.jpg', md5(gen_random_uuid()::text), lat0, lng0, 0, 'ok');
  SET LOCAL ROLE authenticated;
  r := public.complete_inspection(sess, 'OK');
  RESET ROLE;
  IF r->>'status' <> 'quick_done' OR r->'tick' IS NULL OR jsonb_typeof(r->'tick') <> 'object'
     OR NOT EXISTS (SELECT 1 FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today
                     AND status = 'ticked' AND tick_source = 'PAYMENT')
     OR EXISTS (SELECT 1 FROM public.notifications WHERE user_id = u1 AND metadata->>'v5' = 'pending_check'
                 AND metadata->>'date' = today::text AND status <> 'READ') THEN
    RAISE EXCEPTION 'S6 thu trước rồi kiểm nhanh: %', r;
  END IF;
  pass := pass + 1;

  -- S7 — toà ĐÃ kiểm nhanh hôm nay, thu SAU: tick ngay nguồn PAYMENT (ngày dọn trắng trong giao dịch thử).
  DELETE FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today;
  DELETE FROM public.notifications WHERE user_id = u1 AND metadata->>'v5' = 'pending_check' AND metadata->>'date' = today::text;
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(v[4], lat0, lng0);
  RESET ROLE;
  IF r->>'action' <> 'ticked'
     OR NOT EXISTS (SELECT 1 FROM public.salary_attendance_day s, jsonb_array_elements(s.evidence) e
                     WHERE s.user_id = u1 AND s.work_date = today AND s.status = 'ticked' AND s.tick_source = 'PAYMENT'
                       AND e->>'ref_id' = v[4]::text)
     OR EXISTS (SELECT 1 FROM public.notifications WHERE user_id = u1 AND metadata->>'v5' = 'pending_check'
                 AND metadata->>'date' = today::text) THEN
    RAISE EXCEPTION 'S7 kiểm nhanh trước rồi thu: %', r;
  END IF;
  pass := pass + 1;

  -- S8 — ngày đã có công, toà chưa kiểm hôm nay: chỉ gợi ý piggyback, không treo, không thông báo.
  DELETE FROM public.inspection_photos WHERE session_id = sess;
  DELETE FROM public.inspection_sessions WHERE id = sess;
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(v[5], lat0, lng0);
  RESET ROLE;
  IF r->>'action' <> 'piggyback_prompt'
     OR EXISTS (SELECT 1 FROM public.notifications WHERE user_id = u1 AND metadata->>'v5' = 'pending_check'
                 AND metadata->>'date' = today::text) THEN
    RAISE EXCEPTION 'S8 piggyback: %', r;
  END IF;
  pass := pass + 1;

  -- S9 — toà thiếu toạ độ: vị trí người thu vẫn ghi, trạng thái ok, không có khoảng cách (luật cũ giữ nguyên).
  DELETE FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today;
  UPDATE public.buildings SET latitude = NULL, longitude = NULL WHERE id = bld;
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(v[6], lat0 + far, lng0);
  RESET ROLE;
  IF r->>'action' <> 'pending_check'
     OR NOT EXISTS (SELECT 1 FROM public.income_expenses WHERE id = v[6]
                     AND collect_geofence_status = 'ok' AND collect_distance_m IS NULL AND collect_lat = lat0 + far) THEN
    RAISE EXCEPTION 'S9 toà thiếu toạ độ: %', r;
  END IF;
  UPDATE public.buildings SET latitude = lat0, longitude = lng0 WHERE id = bld;
  pass := pass + 1;

  -- S10 — phiếu legacy lập hôm nay: ghi được (đi qua cùng cửa), gọi lại không ghi đè.
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(legacy_new, lat0 + far, lng0);
  RESET ROLE;
  IF r->>'geofence_status' <> 'out_of_range'
     OR (SELECT collect_geofence_status FROM public.income_expenses WHERE id = legacy_new) <> 'out_of_range' THEN
    RAISE EXCEPTION 'S10 legacy hôm nay: %', r;
  END IF;
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(legacy_new, lat0, lng0);
  RESET ROLE;
  IF r->>'reason' IS DISTINCT FROM 'already_recorded'
     OR (SELECT collect_geofence_status FROM public.income_expenses WHERE id = legacy_new) <> 'out_of_range' THEN
    RAISE EXCEPTION 'S10 legacy gọi lại: %', r;
  END IF;
  pass := pass + 1;

  -- S11 — phiếu lập ngày cũ: not_today, không ghi, không tick.
  SELECT count(*) INTO n FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today;
  SET LOCAL ROLE authenticated;
  r := public.record_payment_gps(legacy_old, lat0, lng0);
  RESET ROLE;
  IF r->>'reason' IS DISTINCT FROM 'not_today'
     OR (SELECT collect_geofence_status FROM public.income_expenses WHERE id = legacy_old) IS NOT NULL
     OR (SELECT count(*) FROM public.salary_attendance_day WHERE user_id = u1 AND work_date = today) <> n THEN
    RAISE EXCEPTION 'S11 phiếu ngày cũ: %', r;
  END IF;
  pass := pass + 1;

  -- S12 — cửa COLLECT_GPS ĐANG MỞ vẫn chặn mọi cột khác và chặn ghi lần hai (canonical + legacy).
  PERFORM app_private.begin_ie_flex_write_v1(v[7], 'COLLECT_GPS');
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'ok', total_amount = total_amount + 1 WHERE id = v[7];
    RAISE EXCEPTION 'S12a: đổi được số tiền khi cửa mở' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only change collect_*%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'ok',
           account_id = (SELECT a.id FROM public.accounts a WHERE a.organization_id = org AND a.id <> acc
                          AND a.deleted_at IS NULL ORDER BY a.id LIMIT 1)
     WHERE id = v[7];
    RAISE EXCEPTION 'S12b: đổi được sổ khi cửa mở' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only change collect_*%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'ok', approval_status = 'CANCELLED' WHERE id = v[7];
    RAISE EXCEPTION 'S12c: đổi được trạng thái duyệt khi cửa mở' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only change collect_*%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'gia_mao' WHERE id = v[7];
    RAISE EXCEPTION 'S12d: ghi được trạng thái lạ' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only record GPS once%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.income_expenses SET collect_lat = lat0 WHERE id = v[7];
    RAISE EXCEPTION 'S12e: ghi toạ độ không kèm trạng thái' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only record GPS once%' THEN RAISE; END IF;
  END;
  UPDATE public.income_expenses SET collect_lat = lat0, collect_lng = lng0, collect_distance_m = 0,
         collect_geofence_status = 'ok' WHERE id = v[7];
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'out_of_range' WHERE id = v[7];
    RAISE EXCEPTION 'S12f: ghi đè được vị trí đã có' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only record GPS once%' THEN RAISE; END IF;
  END;
  PERFORM app_private.end_ie_flex_write_v1(v[7]);
  BEGIN
    UPDATE public.income_expenses SET collect_distance_m = 1 WHERE id = v[8];
    RAISE EXCEPTION 'S12g: đóng cửa rồi vẫn ghi được' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%is frozen (update rejected)%' THEN RAISE; END IF;
  END;
  PERFORM app_private.begin_ie_flex_write_v1(legacy_old, 'COLLECT_GPS');
  BEGIN
    UPDATE public.income_expenses SET collect_geofence_status = 'ok', total_amount = total_amount + 1 WHERE id = legacy_old;
    RAISE EXCEPTION 'S12h: phiếu legacy đổi được số tiền qua cửa' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%collect gps scope may only change collect_*%' THEN RAISE; END IF;
  END;
  PERFORM app_private.end_ie_flex_write_v1(legacy_old);
  pass := pass + 1;

  -- S13 — bất biến tiền: không thêm bút toán, cột ngoài collect_*/updated_at không đổi, hoá đơn không đổi,
  --       record_payment_gps không ghi lỗi nào, không còn dòng cửa mở sót trong giao dịch.
  IF (SELECT count(*) FROM public.income_expense_postings) <> post_before
     OR (SELECT count(*) FROM public.income_expense_postings WHERE voucher_id = ANY (v || vab)) <> post_mine_before THEN
    RAISE EXCEPTION 'S13: số bút toán đổi (% → %)', post_before, (SELECT count(*) FROM public.income_expense_postings);
  END IF;
  SELECT jsonb_object_agg(ie.id, to_jsonb(ie) - ARRAY['collect_lat','collect_lng','collect_distance_m',
           'collect_geofence_status','updated_at']) INTO snap_after
    FROM public.income_expenses ie WHERE ie.id = ANY (v || vab || legacy_new || legacy_old);
  IF snap_after IS DISTINCT FROM snap_before THEN
    RAISE EXCEPTION 'S13: cột ngoài vị trí của phiếu bị đổi';
  END IF;
  IF (SELECT jsonb_build_object('paid', i.paid_amount, 'remaining', i.remaining_amount, 'status', i.status)
        FROM public.invoices i WHERE i.id = inv) IS DISTINCT FROM inv_before THEN
    RAISE EXCEPTION 'S13: hoá đơn bị đổi';
  END IF;
  IF (SELECT count(*) FROM public.salary_award_errors WHERE fn_name = 'record_payment_gps') <> err_before THEN
    RAISE EXCEPTION 'S13: record_payment_gps ghi lỗi: %', (SELECT array_agg(error_text) FROM public.salary_award_errors
      WHERE fn_name = 'record_payment_gps' AND created_at >= now());
  END IF;
  IF EXISTS (SELECT 1 FROM app_private.ie_flex_writer_xids w WHERE w.transaction_id = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'S13: còn dòng cửa mở sót';
  END IF;
  pass := pass + 1;

  RAISE NOTICE 'COLLECT_GPS PASS %/14', pass;
  IF pass <> 14 THEN RAISE EXCEPTION 'Thiếu ca: %/14', pass; END IF;
END
$test$;
