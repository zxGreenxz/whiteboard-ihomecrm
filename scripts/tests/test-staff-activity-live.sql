-- npm run test-env:thu-sql -- scripts/tests/test-staff-activity-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, sau khi đã áp migration 20261218092103_ghi_nguoi_thao_tac_hd_phong_khach
-- (hoặc dán migration — bỏ BEGIN/COMMIT — lên đầu cùng giao dịch).
--
-- Kiểm trigger ghi người thao tác trên ĐỦ chồng trigger thật của contracts / rooms / customers: sửa dưới vai
-- authenticated bằng JWT như PostgREST, không JWT như cron; quyền đọc của quản lý / Chủ công ty / người công ty khác;
-- đo thời gian một lượt cập nhật cả bảng phòng (không JWT có / không trigger, có JWT) và số giao dịch con của phiên.
-- Chỉ in số đếm và mili giây.
-- Mọi thứ ROLLBACK.
SET LOCAL statement_timeout = '120s';
DO $test$
DECLARE
  demo constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  chu uuid;
  ql uuid;
  outsider uuid;
  hd uuid;
  phong uuid;
  khach uuid;
  n int;
  n2 int;
  t0 timestamptz;
  ms_on numeric;
  ms_off numeric;
  ms_jwt numeric;
  sx_a int;
  sx_b int;
  sx_c int;
  sx_d int;
  ov_d boolean;
  rows_upd int;
  pass int := 0;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = demo AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF to_regclass('public.staff_activity_events') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261218092103 chưa áp (thiếu staff_activity_events)';
  END IF;

  SELECT m.user_id INTO STRICT chu FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = demo AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  -- Người thử: tài khoản demo.* không phải chủ, có ít nhất một khách sửa được theo đúng điều kiện của
  -- customers_update_rbac (can_access_org_entity + current_visible_owner_ids), đo dưới JWT của chính người đó.
  FOR ql IN
    SELECT m.user_id FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
     WHERE m.organization_id = demo AND m.status = 'ACTIVE' AND u.email LIKE 'demo.%'
       AND NOT app_private.ie_actor_is_company_owner_v1(demo, m.user_id)
       AND NOT EXISTS (SELECT 1 FROM public.super_admins sa WHERE sa.user_id = m.user_id)
     ORDER BY u.email
  LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', ql, 'role', 'authenticated')::text, true);
    SELECT k.id INTO khach FROM public.customers k
     WHERE k.organization_id = demo AND k.deleted_at IS NULL
       AND public.can_access_org_entity('customers', 'edit') AND k.user_id = ANY (public.current_visible_owner_ids())
     ORDER BY k.id LIMIT 1;
    EXIT WHEN khach IS NOT NULL;
  END LOOP;
  IF khach IS NULL THEN RAISE EXCEPTION 'Tiền đề: không tài khoản demo.* (không phải chủ) nào sửa được khách DEMO'; END IF;
  SELECT r.id INTO phong FROM public.rooms r
   WHERE r.organization_id = demo AND r.deleted_at IS NULL
     AND r.building_id = ANY (app_private.buildings_for_v3('rooms.edit'))
   ORDER BY r.id LIMIT 1;
  SELECT c.id INTO hd FROM public.contracts c JOIN public.rooms r ON r.id = c.room_id
   WHERE c.organization_id = demo AND c.deleted_at IS NULL
     AND r.building_id = ANY (app_private.buildings_for_v3('contracts.edit'))
   ORDER BY c.id LIMIT 1;
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'Tiền đề: người thử có khách sửa được; phòng sửa được: %; hợp đồng sửa được: %',
    phong IS NOT NULL, hd IS NOT NULL;
  -- Người công ty khác: thành viên đang hoạt động, không thuộc DEMO, không phải super admin.
  SELECT m.user_id INTO outsider FROM public.organization_memberships m
   WHERE m.status = 'ACTIVE' AND m.organization_id <> demo
     AND NOT EXISTS (SELECT 1 FROM public.organization_memberships x WHERE x.user_id = m.user_id AND x.organization_id = demo)
     AND NOT EXISTS (SELECT 1 FROM public.super_admins sa WHERE sa.user_id = m.user_id)
   ORDER BY m.user_id LIMIT 1;
  IF NOT app_private.ie_actor_is_company_owner_v1(demo, chu) THEN
    RAISE NOTICE 'demo.chunha không mang vai Chủ công ty DEMO — ca đọc của chủ sẽ dùng nhánh super admin nếu có';
  END IF;

  -- S1 — không JWT (như cron): sửa cả ba bảng, không ghi dấu.
  SELECT count(*) INTO n FROM public.staff_activity_events;
  UPDATE public.customers SET full_name = full_name WHERE id = khach;
  UPDATE public.rooms SET updated_at = updated_at WHERE id = phong;
  UPDATE public.contracts SET updated_at = updated_at WHERE id = hd;
  IF (SELECT count(*) FROM public.staff_activity_events) <> n THEN
    RAISE EXCEPTION 'S1: không JWT mà vẫn ghi dấu';
  END IF;
  pass := pass + 1;

  -- S2 — người thử sửa khách / phòng / hợp đồng qua vai authenticated (như web): mỗi thao tác một dòng dấu.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', ql, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE public.customers SET full_name = full_name WHERE id = khach;
  GET DIAGNOSTICS rows_upd = ROW_COUNT;
  RESET ROLE;
  IF rows_upd <> 1 THEN RAISE EXCEPTION 'Tiền đề S2: người thử không sửa được khách đã chọn (RLS)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.staff_activity_events e WHERE e.actor_id = ql AND e.table_name = 'customers'
                  AND e.row_id = khach AND e.op = 'UPDATE' AND NOT e.indirect AND e.organization_id = demo) THEN
    RAISE EXCEPTION 'S2: sửa khách không ghi dấu';
  END IF;
  -- Phòng và hợp đồng: thử như web; guard thật của bảng chặn thì ghi nhận mã lỗi, không tính là lỗi của trigger
  -- dấu (lỗi của bài thử dùng mã riêng QA001 nên không bị nuốt).
  IF phong IS NOT NULL THEN
    BEGIN
      SET LOCAL ROLE authenticated;
      UPDATE public.rooms SET updated_at = updated_at WHERE id = phong;
      GET DIAGNOSTICS rows_upd = ROW_COUNT;
      RESET ROLE;
      IF rows_upd <> 1 OR NOT EXISTS (SELECT 1 FROM public.staff_activity_events e WHERE e.actor_id = ql
                                       AND e.table_name = 'rooms' AND e.row_id = phong AND e.op = 'UPDATE') THEN
        RAISE EXCEPTION 'S2: sửa phòng (% dòng) không ghi dấu', rows_upd USING ERRCODE = 'QA001';
      END IF;
      RAISE NOTICE 'S2: sửa phòng dưới vai người thử: có dấu';
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE = 'QA001' THEN RAISE; END IF;
      RAISE NOTICE 'S2: guard thật chặn sửa phòng (%), bỏ ca phòng', SQLSTATE;
    END;
  END IF;
  IF hd IS NOT NULL THEN
    BEGIN
      SET LOCAL ROLE authenticated;
      UPDATE public.contracts SET updated_at = updated_at WHERE id = hd;
      GET DIAGNOSTICS rows_upd = ROW_COUNT;
      RESET ROLE;
      IF rows_upd <> 1 OR NOT EXISTS (SELECT 1 FROM public.staff_activity_events e WHERE e.actor_id = ql
                                       AND e.table_name = 'contracts' AND e.row_id = hd AND e.op = 'UPDATE') THEN
        RAISE EXCEPTION 'S2: sửa hợp đồng (% dòng) không ghi dấu', rows_upd USING ERRCODE = 'QA001';
      END IF;
      RAISE NOTICE 'S2: sửa hợp đồng dưới vai người thử: có dấu';
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE = 'QA001' THEN RAISE; END IF;
      RAISE NOTICE 'S2: guard thật chặn sửa hợp đồng (%), bỏ ca hợp đồng', SQLSTATE;
    END;
  END IF;
  pass := pass + 1;

  -- S3 — sửa lại cùng dòng trong cùng phút: không thêm dòng.
  SELECT count(*) INTO n FROM public.staff_activity_events WHERE actor_id = ql AND row_id = khach;
  SET LOCAL ROLE authenticated;
  UPDATE public.customers SET full_name = full_name WHERE id = khach;
  UPDATE public.customers SET full_name = full_name WHERE id = khach;
  RESET ROLE;
  IF (SELECT count(*) FROM public.staff_activity_events WHERE actor_id = ql AND row_id = khach) <> n THEN
    RAISE EXCEPTION 'S3: ghi trùng trong một phút';
  END IF;
  pass := pass + 1;

  -- S4 — quyền đọc: quản lý chỉ thấy dòng của mình; chủ DEMO thấy dòng của quản lý; người công ty khác không thấy.
  -- Thêm một dòng dấu của chủ để quản lý có thứ không được thấy.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', chu, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE public.customers SET full_name = full_name WHERE id = khach;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', ql, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*), count(*) FILTER (WHERE actor_id <> ql) INTO n, n2 FROM public.staff_activity_events;
  RESET ROLE;
  IF n = 0 OR n2 <> 0 THEN RAISE EXCEPTION 'S4: quản lý thấy % dòng, % dòng của người khác', n, n2; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', chu, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) FILTER (WHERE actor_id = ql), count(*) FILTER (WHERE organization_id <> demo AND actor_id <> chu)
    INTO n, n2 FROM public.staff_activity_events;
  RESET ROLE;
  IF n = 0 OR n2 <> 0 THEN RAISE EXCEPTION 'S4: chủ DEMO thấy % dòng của quản lý, % dòng công ty khác', n, n2; END IF;
  IF outsider IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', outsider, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO n FROM public.staff_activity_events WHERE organization_id = demo;
    RESET ROLE;
    IF n <> 0 THEN RAISE EXCEPTION 'S4: người công ty khác thấy % dòng của DEMO', n; END IF;
  END IF;
  pass := pass + 1;

  -- S5 — không ai sửa / xoá dấu: vai authenticated bị 42501, chủ bảng bị trigger chỉ-thêm.
  BEGIN
    SET LOCAL ROLE authenticated;
    DELETE FROM public.staff_activity_events WHERE organization_id = demo;
    RAISE EXCEPTION 'S5: authenticated xoá được dấu' USING ERRCODE = 'P0001';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RESET ROLE;
  BEGIN
    UPDATE public.staff_activity_events SET op = 'INSERT' WHERE organization_id = demo;
    RAISE EXCEPTION 'S5: chủ bảng sửa được dấu' USING ERRCODE = 'P0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  pass := pass + 1;

  -- S6 — UPDATE mọi phòng (khuôn đường hàng loạt), cùng một câu, lần chạy nóng đầu bỏ đi:
  --      (a) không JWT, có trigger dấu: hàm không chạy nhưng PostgreSQL vẫn chép bảng chuyển tiếp;
  --      (b) không JWT, đã DROP trigger UPDATE của phòng (DISABLE vẫn chép bảng chuyển tiếp nên không dùng được làm mốc);
  --      (c) có JWT: số dòng dấu = số phòng, và số giao dịch con của phiên tăng không quá 1 so với (a).
  UPDATE public.rooms SET updated_at = updated_at;
  PERFORM pg_stat_clear_snapshot();
  SELECT s.subxact_count INTO sx_a FROM pg_stat_get_backend_idset() b, pg_stat_get_backend_subxact(b) s
   WHERE pg_stat_get_backend_pid(b) = pg_backend_pid();
  t0 := clock_timestamp();
  UPDATE public.rooms SET updated_at = updated_at;
  GET DIAGNOSTICS rows_upd = ROW_COUNT;
  ms_on := extract(epoch FROM clock_timestamp() - t0) * 1000;
  PERFORM pg_stat_clear_snapshot();
  SELECT s.subxact_count INTO sx_b FROM pg_stat_get_backend_idset() b, pg_stat_get_backend_subxact(b) s
   WHERE pg_stat_get_backend_pid(b) = pg_backend_pid();
  DROP TRIGGER zz_staff_activity_upd ON public.rooms;
  t0 := clock_timestamp();
  UPDATE public.rooms SET updated_at = updated_at;
  ms_off := extract(epoch FROM clock_timestamp() - t0) * 1000;
  CREATE TRIGGER zz_staff_activity_upd AFTER UPDATE ON public.rooms
    REFERENCING NEW TABLE AS staff_activity_new_rows
    FOR EACH STATEMENT
    WHEN (COALESCE(current_setting('request.jwt.claim.sub', true), '') <> ''
          OR COALESCE(current_setting('request.jwt.claims', true), '') <> '')
    EXECUTE FUNCTION app_private.staff_activity_capture_v1();
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', ql, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM public.staff_activity_events WHERE actor_id = ql AND table_name = 'rooms';
  PERFORM pg_stat_clear_snapshot();
  SELECT s.subxact_count INTO sx_c FROM pg_stat_get_backend_idset() b, pg_stat_get_backend_subxact(b) s
   WHERE pg_stat_get_backend_pid(b) = pg_backend_pid();
  t0 := clock_timestamp();
  UPDATE public.rooms SET updated_at = updated_at;
  ms_jwt := extract(epoch FROM clock_timestamp() - t0) * 1000;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_stat_clear_snapshot();
  SELECT s.subxact_count, s.subxact_overflowed INTO sx_d, ov_d FROM pg_stat_get_backend_idset() b, pg_stat_get_backend_subxact(b) s
   WHERE pg_stat_get_backend_pid(b) = pg_backend_pid();
  SELECT count(*) INTO n2 FROM public.staff_activity_events WHERE actor_id = ql AND table_name = 'rooms';
  RAISE NOTICE 'S6: UPDATE % phòng: không JWT có trigger % ms, không trigger % ms; có JWT % ms (+% dòng dấu)',
    rows_upd, round(ms_on, 1), round(ms_off, 1), round(ms_jwt, 1), n2 - n;
  RAISE NOTICE 'S6: giao dịch con của phiên: không JWT +%, có JWT +% (đang có %, tràn: %)',
    sx_b - sx_a, sx_d - sx_c, sx_d, ov_d;
  IF n2 - n < rows_upd - 1 THEN RAISE EXCEPTION 'S6: có JWT mà thiếu dấu (% / %)', n2 - n, rows_upd; END IF;
  IF (sx_d - sx_c) > (sx_b - sx_a) + 1 THEN
    RAISE EXCEPTION 'S6: trigger dấu mở % giao dịch con cho một câu lệnh', (sx_d - sx_c) - (sx_b - sx_a);
  END IF;
  pass := pass + 1;

  -- S7 — UPDATE không trúng dòng nào: không ghi; và đúng sáu trigger mức câu lệnh có bảng chuyển tiếp.
  SELECT count(*) INTO n FROM public.staff_activity_events;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', ql, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE public.contracts SET updated_at = updated_at WHERE false;
  UPDATE public.customers SET full_name = full_name WHERE false;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF (SELECT count(*) FROM public.staff_activity_events) <> n THEN
    RAISE EXCEPTION 'S7: UPDATE không trúng dòng nào mà vẫn ghi dấu';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t
       WHERE NOT t.tgisinternal AND t.tgname IN ('zz_staff_activity_ins', 'zz_staff_activity_upd')
         AND (t.tgtype & 1) = 0 AND t.tgnewtable = 'staff_activity_new_rows'
         AND t.tgrelid IN ('public.contracts'::regclass, 'public.rooms'::regclass, 'public.customers'::regclass)) <> 6 THEN
    RAISE EXCEPTION 'S7: thiếu trigger mức câu lệnh';
  END IF;
  SELECT count(*) FILTER (WHERE indirect), count(*) INTO n, n2 FROM public.staff_activity_events WHERE actor_id = ql;
  RAISE NOTICE 'S7: dấu của người thử trong lượt này: % dòng, % dòng gián tiếp (indirect)', n2, n;
  pass := pass + 1;

  RAISE NOTICE 'STAFF ACTIVITY PASS %/7', pass;
  IF pass <> 7 THEN RAISE EXCEPTION 'Thiếu ca: %/7', pass; END IF;
END
$test$;
