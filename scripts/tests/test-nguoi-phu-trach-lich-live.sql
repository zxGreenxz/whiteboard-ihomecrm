-- npm run test-env:thu-sql -- scripts/tests/test-nguoi-phu-trach-lich-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, sau khi đã áp ba migration
--   20261218092724_lich_ngay_lam_va_cai_dat_cong_ty
--   20261218092726_nguoi_phu_trach_toa_va_ben_ve_sinh
--   20261218092728_tuyen_kiem_tra_doc_nguoi_phu_trach
-- (hoặc dán cả ba — bỏ BEGIN/COMMIT — lên đầu cùng giao dịch).
--
-- Kiểm trên catalog và dữ liệu thật của TEST: lịch ngày làm khớp vn_workdays_for_org_v1, cài đặt công ty (chỉ chủ,
-- PT409), người phụ trách toà (chỉ chủ, PT409), tuyến kiểm tra đọc người phụ trách và bỏ toà loại trừ. Mọi thứ ROLLBACK.
SET LOCAL statement_timeout = '120s';
DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  owner_u uuid;
  mgr_u uuid;
  bld uuid;
  crew uuid;
  r jsonb;
  v bigint;
  n int;
  m date;
  pass int := 0;
  err text;
  pair record;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF to_regclass('public.building_duties') IS NULL
    OR to_regprocedure('app_private.org_is_workday_v1(uuid,date)') IS NULL
    OR position('-- building-duties-workday-v1' IN pg_get_functiondef('public.v5_route_candidates(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Ba migration 20261218092724/26/28 chưa áp';
  END IF;

  SELECT m2.user_id INTO STRICT owner_u FROM public.organization_memberships m2 JOIN auth.users u ON u.id = m2.user_id
   WHERE m2.organization_id = org AND m2.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m2.user_id INTO STRICT mgr_u FROM public.organization_memberships m2 JOIN auth.users u ON u.id = m2.user_id
   WHERE m2.organization_id = org AND m2.status = 'ACTIVE' AND u.email = 'demo.quanly@username.ihomecrm.local';
  IF NOT app_private.ie_actor_is_company_owner_v1(org, owner_u) OR app_private.ie_actor_is_company_owner_v1(org, mgr_u) THEN
    RAISE EXCEPTION 'Fixture: demo.chunha phải là chủ, demo.quanly không';
  END IF;
  SELECT b.id INTO STRICT bld FROM public.buildings b JOIN public.building_coverage bc ON bc.building_id = b.id
   WHERE b.organization_id = org AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false) AND b.status = 'ACTIVE'
     AND bc.rooms_total > 0
   ORDER BY b.name LIMIT 1;

  -- B3. So quyền từng cặp người và toà với hàm gốc trên cùng bản TEST.
  IF has_function_privilege('authenticated','app_private.duty_can_view_v1(uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','app_private.duty_can_view_v1(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'B3: helper nội bộ bị cấp quyền'; END IF;
  FOR pair IN SELECT m.user_id, b.id FROM public.organization_memberships m
    JOIN public.buildings b ON b.organization_id=m.organization_id
    WHERE app_private.org_active_member_v1(m.organization_id,m.user_id) AND b.deleted_at IS NULL
  LOOP
    PERFORM set_config('request.jwt.claim.sub',pair.user_id::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pair.user_id,'role','authenticated')::text,true);
    IF app_private.duty_can_view_v1(pair.user_id,pair.id) IS DISTINCT FROM public.can_access_building(pair.id) THEN
      RAISE EXCEPTION 'B3: lệch quyền xem toà';
    END IF;
  END LOOP;

  -- L1. Lịch ngày làm khớp vn_workdays_for_org_v1 trên 24 tháng, cho DEMO và mọi công ty có ngày lễ.
  FOR m IN SELECT generate_series(date '2026-01-01', date '2027-12-01', interval '1 month')::date LOOP
    SELECT count(*) INTO n FROM (
      SELECT d FROM app_private.vn_workdays_for_org_v1(m, org) d
      EXCEPT
      SELECT g::date FROM generate_series(m, (m + interval '1 month - 1 day')::date, interval '1 day') g
       WHERE app_private.org_is_workday_v1(org, g::date)
    ) x;
    IF n <> 0 OR (SELECT count(*) FROM app_private.vn_workdays_for_org_v1(m, org))
       <> (SELECT count(*) FROM generate_series(m, (m + interval '1 month - 1 day')::date, interval '1 day') g
            WHERE app_private.org_is_workday_v1(org, g::date)) THEN
      RAISE EXCEPTION 'L1: lệch lịch tháng %', m;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM (SELECT DISTINCT organization_id, holiday_date FROM public.salary_holidays) h
    WHERE app_private.org_is_workday_v1(h.organization_id, h.holiday_date)
  ) THEN RAISE EXCEPTION 'L1: ngày lễ vẫn là ngày làm'; END IF;
  IF app_private.org_next_workday_v1(org, date '2026-12-20') <= date '2026-12-20'
     OR NOT app_private.org_is_workday_v1(org, app_private.org_next_workday_v1(org, date '2026-12-20')) THEN
    RAISE EXCEPTION 'L1: Chủ nhật 20/12/2026 không sang ngày làm kế tiếp';
  END IF;
  pass := pass + 1;

  -- L2. Cài đặt công ty: quản lý đọc được nhưng không ghi; chủ ghi theo phiên bản; lệch ⇒ PT409; khoá lạ ⇒ 22023.
  PERFORM set_config('request.jwt.claim.sub', mgr_u::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', mgr_u, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.get_org_work_settings_v1(org);
  BEGIN
    PERFORM public.set_org_work_settings_v1(org, '{"postpone_max": 4}'::jsonb, (r->>'version')::bigint);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '42501' OR (r->>'can_edit')::boolean THEN RAISE EXCEPTION 'L2: quản lý ghi được cài đặt (%)', err; END IF;
  v := (r->>'version')::bigint;
  PERFORM set_config('request.jwt.claim.sub', owner_u::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', owner_u, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.set_org_work_settings_v1(org, '{"postpone_max": 4, "flags": {"postpone": true}}'::jsonb, v);
  BEGIN
    PERFORM public.set_org_work_settings_v1(org, '{"postpone_max": 5}'::jsonb, v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> 'PT409' OR (r->>'version')::bigint <> v + 1 OR (r->'settings'->>'postpone_max')::int <> 4 THEN
    RAISE EXCEPTION 'L2: phiên bản cài đặt sai (%, %)', err, r;
  END IF;
  IF NOT app_private.org_work_flag_v1(org, 'postpone') OR app_private.org_work_flag_v1(org, 'autogen') THEN
    RAISE EXCEPTION 'L2: helper cron đọc sai công tắc';
  END IF;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.set_org_work_settings_v1(org, '{"khoa_la": 1}'::jsonb, v + 1);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '22023' THEN RAISE EXCEPTION 'L2: khoá lạ không bị từ chối (%)', err; END IF;
  pass := pass + 1;

  -- L3. Người phụ trách toà: chỉ chủ đọc/ghi; lệch phiên bản ⇒ PT409; người ngoài công ty ⇒ 22023.
  SET LOCAL ROLE authenticated;
  r := public.list_building_duties_v1(org);
  RESET ROLE;
  IF jsonb_array_length(r->'buildings') <> (SELECT count(*) FROM public.buildings b WHERE b.organization_id = org
       AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)) OR NOT (r->>'can_edit')::boolean THEN
    RAISE EXCEPTION 'L3: danh sách toà sai';
  END IF;
  SELECT (e->>'version')::bigint INTO STRICT v FROM jsonb_array_elements(r->'buildings') e WHERE (e->>'building_id')::uuid = bld;
  SET LOCAL ROLE authenticated;
  r := public.set_building_duty_v1(bld, mgr_u, NULL, false, 'Kiểm thử', v);
  BEGIN
    PERFORM public.set_building_duty_v1(bld, owner_u, NULL, false, NULL, v);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> 'PT409' OR (r->>'version')::bigint <> v + 1 OR app_private.building_manager_v1(bld) <> mgr_u THEN
    RAISE EXCEPTION 'L3: ghi người phụ trách sai (%, %)', err, r;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', mgr_u::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', mgr_u, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.list_building_duties_v1(org);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '42501' THEN RAISE EXCEPTION 'L3: quản lý đọc được bảng người phụ trách (%)', err; END IF;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.set_building_duty_v1(bld, mgr_u, NULL, false, NULL, v + 1);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> '42501' THEN RAISE EXCEPTION 'L3: quản lý tự đổi người phụ trách (%)', err; END IF;
  pass := pass + 1;

  -- L4. Tuyến kiểm tra: toà đã giao ra ở tuyến người phụ trách; loại trừ thì biến mất.
  IF NOT EXISTS (SELECT 1 FROM public.v5_route_candidates(mgr_u) c WHERE c.building_id = bld) THEN
    RAISE EXCEPTION 'L4: toà đã giao không ra ở tuyến người phụ trách';
  END IF;
  IF EXISTS (SELECT 1 FROM public.v5_route_candidates(owner_u) c WHERE c.building_id = bld) THEN
    RAISE EXCEPTION 'L4: toà đã giao vẫn ra ở tuyến người khác';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', owner_u::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', owner_u, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.set_building_duty_v1(bld, NULL, NULL, true, 'Kiểm thử loại trừ', v + 1);
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.v5_route_candidates(mgr_u) c WHERE c.building_id = bld)
     OR NOT app_private.building_excluded_v1(bld) THEN
    RAISE EXCEPTION 'L4: toà loại trừ vẫn ra ở tuyến';
  END IF;
  pass := pass + 1;

  -- L5. Đổi tên bên vệ sinh: chỉ chủ, có phiên bản.
  INSERT INTO public.cleaning_crews (organization_id, code, display_name) VALUES (org, 'KT-1', 'KT-1') RETURNING id INTO crew;
  SET LOCAL ROLE authenticated;
  r := public.rename_cleaning_crew_v1(crew, 'Bên kiểm thử', 1);
  BEGIN
    PERFORM public.rename_cleaning_crew_v1(crew, 'Bên khác', 1);
    err := 'ok';
  EXCEPTION WHEN OTHERS THEN err := SQLSTATE;
  END;
  RESET ROLE;
  IF err <> 'PT409' OR (r->>'version')::bigint <> 2 THEN RAISE EXCEPTION 'L5: đổi tên bên vệ sinh sai (%)', err; END IF;
  pass := pass + 1;

  RAISE NOTICE 'NGUOI_PHU_TRACH_LICH PASS %/5', pass;
  IF pass <> 5 THEN RAISE EXCEPTION 'Thiếu ca: %/5', pass; END IF;
END
$test$;
