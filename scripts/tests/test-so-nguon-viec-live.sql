-- npm run test-env:thu-sql -- scripts/tests/test-so-nguon-viec-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, SAU khi migration 20261218092556_so_nguon_viec_va_loai_viec_he_thong đã có
-- trong cùng giao dịch: hoặc đã áp lên TEST (`thu-sql … --ghi`, do D1-KT quyết), hoặc dán thân migration — bỏ BEGIN;,
-- COMMIT; và NOTIFY — lên đầu một bản sao của file này rồi chạy bản sao ở chế độ ROLLBACK.
--
-- Kiểm trên ĐỦ chồng trigger thật của jobs (set_user_id_from_auth, autofill_org_strict, sinh mã, đóng dấu giờ xong,
-- z95 thông báo, khoá org) và RLS thật: bốn đường tạo việc ra đúng source_kind, ghim khi sửa, sổ nguồn giành khoá hai lần
-- ra một việc, loại việc hệ thống của DEMO (loại tạo mới đang tắt, tên vẫn đọc được qua khoá ngoại), quyền client, việc
-- định kỳ thật. Mọi thứ ROLLBACK.
--
-- T1.3 (hai phiên cùng lúc) KHÔNG nằm trong file này — cần hai kết nối psql, xem cuối file.
SET LOCAL statement_timeout = '120s';
DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  u_owner uuid;    -- demo.chunha: chủ công ty DEMO
  u_staff uuid;    -- demo.quanly: thành viên thường
  bld uuid;
  t_check uuid;
  t_plain uuid;
  j_sys uuid;
  j uuid;
  j2 uuid;
  r record;
  r2 record;
  v_rule uuid;
  k text;
  n int;
  pass int := 0;
  d1 constant timestamptz := date_trunc('day', now()) + interval '3 days 10 hours';
  d2 constant timestamptz := date_trunc('day', now()) + interval '5 days 10 hours';
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF to_regclass('public.job_sources') IS NULL
     OR to_regprocedure('app_private.job_source_spawn_v1(uuid,text,text,uuid,text,uuid,uuid,uuid,uuid,timestamptz,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261218092556 chưa có trong giao dịch này';
  END IF;

  SELECT m.user_id INTO STRICT u_owner FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m.user_id INTO STRICT u_staff FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.quanly@username.ihomecrm.local';
  IF NOT app_private.ie_actor_is_company_owner_v1(org, u_owner) OR app_private.ie_actor_is_company_owner_v1(org, u_staff) THEN
    RAISE EXCEPTION 'Tiền đề: demo.chunha phải là chủ công ty, demo.quanly không';
  END IF;
  SELECT b.id INTO STRICT bld FROM public.buildings b
   WHERE b.organization_id = org AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual, false)
   ORDER BY b.created_at, b.id LIMIT 1;

  -- S1 — backfill: không còn việc nào thiếu nguồn; việc có từ trước không bị đóng dấu updated_at = now() của giao dịch
  --      (nếu migration dán cùng giao dịch mà backfill quên tắt trigger_jobs_updated_at thì ca này đỏ).
  IF EXISTS (SELECT 1 FROM public.jobs WHERE source_kind IS NULL) THEN RAISE EXCEPTION 'S1: còn việc thiếu source_kind'; END IF;
  IF EXISTS (SELECT 1 FROM public.jobs WHERE created_at < now() AND updated_at = now()) THEN
    RAISE EXCEPTION 'S1: backfill đổi updated_at của % việc', (SELECT count(*) FROM public.jobs WHERE created_at < now() AND updated_at = now());
  END IF;
  IF EXISTS (SELECT 1 FROM public.jobs WHERE deadline IS NOT NULL AND original_deadline IS NULL) THEN
    RAISE EXCEPTION 'S1: % việc có hạn mà thiếu original_deadline',
      (SELECT count(*) FROM public.jobs WHERE deadline IS NOT NULL AND original_deadline IS NULL);
  END IF;
  IF (SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.jobs'::regclass AND tgname = 'trigger_jobs_updated_at') <> 'O' THEN
    RAISE EXCEPTION 'S1: trigger_jobs_updated_at không ở trạng thái bật thường';
  END IF;
  pass := pass + 1;

  -- S2 — loại việc hệ thống của DEMO: đủ 8 khoá, loại máy sinh thưởng 0. Loại TẠO MỚI (mang ghi chú của migration) đều
  --      đang tắt: ô chọn loại tay và phần đoán loại của Hermes y như trước khi áp (công tắc đợt chưa bật).
  SELECT count(*) INTO n FROM public.job_types WHERE organization_id = org AND system_key IN
    ('kiem_tra_nha', 'hoi_gia_han', 'chot_hd_qua_han', 've_sinh', 'decor', 'bao_sale', 'hoi_can_don', 'sua_chua');
  IF n <> 8 OR EXISTS (SELECT 1 FROM public.job_types WHERE organization_id = org AND system_key IS NOT NULL
                        AND system_key <> 'sua_chua' AND bonus_amount <> 0) THEN
    RAISE EXCEPTION 'S2: DEMO có % loại hệ thống (cần 8, thưởng 0): %', n, app_private.job_types_ensure_system_v1(org);
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_types WHERE system_key IS NOT NULL AND COALESCE(is_active, true)
              AND description = 'Loại việc hệ thống: máy sinh việc dùng loại này. Đổi tên, thời gian chuẩn được; không xoá được.') THEN
    RAISE EXCEPTION 'S2: có loại hệ thống tạo mới đang bật (sẽ hiện ở ô chọn tay / Hermes)';
  END IF;
  t_check := app_private.job_system_type_id_v1(org, 'kiem_tra_nha');
  -- Loại thường đang bật (DEMO chưa có loại nào): cho việc định kỳ S9 và đối chứng S10.
  INSERT INTO public.job_types (user_id, organization_id, name) VALUES (u_owner, org, '[QA so nguon] loai thuong')
  RETURNING id INTO t_plain;
  pass := pass + 1;

  -- S3 — web, chủ giao cho nhân viên: OWNER; client gửi source_kind/held/postpone bị bỏ; thông báo giao việc vẫn bắn.
  PERFORM set_config('request.jwt.claim.sub', u_owner::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  INSERT INTO public.jobs (user_id, organization_id, building_id, title, assignee_id, deadline,
                           source_kind, postpone_count, held_reason, held_at)
  VALUES (u_owner, org, bld, '[QA so nguon] chu giao', u_staff, d1, 'SYSTEM', 5, 'LEAVE', now())
  RETURNING id INTO j;
  RESET ROLE;
  SELECT source_kind, original_deadline, postpone_count, held_reason INTO r FROM public.jobs WHERE id = j;
  IF r.source_kind <> 'OWNER' OR r.original_deadline <> d1 OR r.postpone_count <> 0 OR r.held_reason IS NOT NULL THEN
    RAISE EXCEPTION 'S3: % / % / % / %', r.source_kind, r.original_deadline, r.postpone_count, r.held_reason;
  END IF;
  pass := pass + 1;

  -- S4 — web, chủ tự tạo cho mình: SELF. Dời hạn qua web: original_deadline giữ, source_kind không đổi được.
  SET LOCAL ROLE authenticated;
  INSERT INTO public.jobs (user_id, organization_id, building_id, title, assignee_id, deadline)
  VALUES (u_owner, org, bld, '[QA so nguon] tu lam', u_owner, d1)
  RETURNING id INTO j2;
  UPDATE public.jobs SET deadline = d2, source_kind = 'SYSTEM', original_deadline = d2, held_reason = 'LEAVE', held_at = now()
   WHERE id = j2;
  RESET ROLE;
  SELECT source_kind, original_deadline, deadline, held_reason INTO r FROM public.jobs WHERE id = j2;
  IF r.source_kind <> 'SELF' OR r.original_deadline <> d1 OR r.deadline <> d2 OR r.held_reason IS NOT NULL THEN
    RAISE EXCEPTION 'S4: % / % / % / %', r.source_kind, r.original_deadline, r.deadline, r.held_reason;
  END IF;
  pass := pass + 1;

  -- S5 — không JWT (như cron job-recurrence-daily): chạy bằng vai migration, xét theo user_id của dòng.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.jobs (user_id, organization_id, building_id, title, assignee_id)
  VALUES (u_owner, org, bld, '[QA so nguon] cron chu giao', u_staff) RETURNING id INTO j;
  INSERT INTO public.jobs (user_id, organization_id, building_id, title, assignee_id)
  VALUES (u_staff, org, bld, '[QA so nguon] cron tu lam', u_staff) RETURNING id INTO j2;
  IF (SELECT source_kind FROM public.jobs WHERE id = j) <> 'OWNER' OR (SELECT source_kind FROM public.jobs WHERE id = j2) <> 'SELF' THEN
    RAISE EXCEPTION 'S5: không JWT ra % / %', (SELECT source_kind FROM public.jobs WHERE id = j), (SELECT source_kind FROM public.jobs WHERE id = j2);
  END IF;
  pass := pass + 1;

  -- S6 — bộ sinh việc: spawn hai lần cùng khoá ⇒ một dòng sổ, một việc SYSTEM; biến phiên trả lại; gọi lần hai không tạo.
  k := 'building:' || bld::text || ':qa-' || to_char(now(), 'YYYYMMDDHH24MISS');
  SELECT * INTO r FROM app_private.job_source_spawn_v1(org, 'INSPECTION_DUE', k, t_check, '[QA so nguon] kiem tra nha',
    p_source_ref_id => bld, p_building_id => bld, p_assignee_id => u_staff, p_deadline => d1);
  SELECT * INTO r2 FROM app_private.job_source_spawn_v1(org, 'INSPECTION_DUE', k, t_check, '[QA so nguon] kiem tra nha',
    p_source_ref_id => bld, p_building_id => bld, p_assignee_id => u_staff, p_deadline => d1);
  IF NOT r.o_created OR r2.o_created OR r2.o_job_id IS DISTINCT FROM r.o_job_id
     OR (SELECT count(*) FROM public.job_sources WHERE organization_id = org AND source_key = k) <> 1
     OR (SELECT count(*) FROM public.jobs WHERE id = r.o_job_id AND source_kind = 'SYSTEM' AND job_type_id = t_check) <> 1
     OR coalesce(current_setting('app.job_source_kind', true), '') <> '' THEN
    RAISE EXCEPTION 'S6: spawn hai lần sai (% / %)', r, r2;
  END IF;
  j_sys := r.o_job_id;
  pass := pass + 1;

  -- S7 — quyền client: không gọi helper, không ghi sổ; nhân viên thấy dòng sổ của việc giao mình.
  PERFORM set_config('request.jwt.claim.sub', u_staff::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_staff, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM app_private.job_source_claim_v1(org, 'DECOR', 'room:qa-live:1');
    RAISE EXCEPTION 'S7: client gọi được helper' USING ERRCODE = 'P0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.job_sources (organization_id, source_type, source_key) VALUES (org, 'DECOR', 'room:qa-live:2');
    RAISE EXCEPTION 'S7: client ghi được job_sources' USING ERRCODE = 'P0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SELECT count(*) INTO n FROM public.job_sources WHERE source_key = k;
  RESET ROLE;
  IF n <> 1 THEN RAISE EXCEPTION 'S7: nhân viên nhận việc không thấy dòng sổ (% dòng)', n; END IF;
  pass := pass + 1;

  -- S8 — web không xoá được loại việc hệ thống; không đặt được system_key.
  PERFORM set_config('request.jwt.claim.sub', u_owner::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    DELETE FROM public.job_types WHERE id = t_check;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE EXCEPTION 'S8: xoá được loại hệ thống' USING ERRCODE = 'P0001'; END IF;
    RAISE NOTICE 'S8: RLS không cho chủ DEMO xoá loại việc — chưa thử được trigger chặn xoá';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.job_types SET system_key = 'khac', steps = '[{"key":"a","label":"b","photos_min":0}]' WHERE id = t_check;
  GET DIAGNOSTICS n = ROW_COUNT;
  RESET ROLE;
  IF n = 0 THEN RAISE NOTICE 'S8: RLS không cho chủ DEMO sửa loại việc — ca ghim chỉ đúng vì không sửa được'; END IF;
  IF (SELECT system_key FROM public.job_types WHERE id = t_check) <> 'kiem_tra_nha'
     OR (SELECT steps FROM public.job_types WHERE id = t_check) IS NOT NULL THEN
    RAISE EXCEPTION 'S8: web đổi được khoá / bước của loại hệ thống';
  END IF;
  pass := pass + 1;

  -- S9 — việc định kỳ thật (hermes_task_recurrence_generate_v1, đường cron job-recurrence-daily, không JWT): quy tắc do chủ
  --      lập, giao nhân viên ⇒ việc sinh ra OWNER, original_deadline = deadline. TEST/production hiện chưa có quy tắc nào.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.job_recurrence_rules (organization_id, building_id, job_type_id, title, assignee_id, frequency, created_by)
  VALUES (org, bld, t_plain, '[QA so nguon] dinh ky', u_staff, 'daily', u_owner)
  RETURNING id INTO v_rule;
  PERFORM app_private.hermes_task_recurrence_generate_v1(public.org_today_v1(org));
  SELECT j.source_kind, j.original_deadline, j.deadline INTO r
    FROM public.job_recurrence_occurrences o JOIN public.jobs j ON j.id = o.job_id
   WHERE o.rule_id = v_rule;
  IF NOT FOUND OR r.source_kind <> 'OWNER' OR r.original_deadline IS DISTINCT FROM r.deadline THEN
    RAISE EXCEPTION 'S9: việc định kỳ ra % / % / %', r.source_kind, r.original_deadline, r.deadline;
  END IF;
  pass := pass + 1;

  -- S10 — việc máy sinh mang loại đang tắt (việc S6): tên loại đọc qua khoá ngoại như job_types(id, name) của web, cùng quyền
  --       với loại đang bật (loại tắt không làm mất tên ở Hôm nay / Cả đội / chi tiết việc).
  FOREACH j IN ARRAY ARRAY[u_owner, u_staff] LOOP
    PERFORM set_config('request.jwt.claim.sub', j::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', j, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    SELECT (SELECT t.name FROM public.jobs x JOIN public.job_types t ON t.id = x.job_type_id WHERE x.id = j_sys) AS ten,
           EXISTS (SELECT 1 FROM public.job_types WHERE id = t_plain) AS thay_loai_thuong,
           EXISTS (SELECT 1 FROM public.jobs WHERE id = j_sys) AS thay_viec
      INTO r2;
    RESET ROLE;
    IF r2.thay_viec AND r2.thay_loai_thuong AND r2.ten IS DISTINCT FROM 'Kiểm tra nhà' THEN
      RAISE EXCEPTION 'S10: % thấy việc và loại thường mà tên loại máy ra %', j, r2.ten;
    END IF;
    IF NOT (r2.thay_viec AND r2.thay_loai_thuong) THEN
      RAISE NOTICE 'S10: % không thấy việc hoặc loại thường (% / %) — quyền sẵn có, không do loại tắt', j, r2.thay_viec, r2.thay_loai_thuong;
    END IF;
  END LOOP;
  pass := pass + 1;

  RAISE NOTICE 'SO NGUON VIEC PASS %/10', pass;
  IF pass <> 10 THEN RAISE EXCEPTION 'Thiếu ca: %/10', pass; END IF;
END
$test$;

-- ── T1.3 trên TEST: hai phiên psql cùng lúc (làm tay, không chạy trong thu-sql) ─────────────────────────────────
-- Phiên A:  BEGIN; SELECT * FROM app_private.job_source_spawn_v1('<org DEMO>', 'INSPECTION_DUE', 'building:<toà>:qa-t13',
--             app_private.job_system_type_id_v1('<org DEMO>', 'kiem_tra_nha'), 'QA T1.3');   -- giữ giao dịch, chưa COMMIT
-- Phiên B:  cùng câu SELECT   → phải ĐỨNG CHỜ (khoá chỉ mục UNIQUE của job_sources).
-- Phiên A:  ROLLBACK;  → B chạy tiếp, o_created = true (A bỏ, B giành được).
-- Lặp lại với A: COMMIT; → B trả o_created = false, không lỗi, cùng o_job_id của A. Đếm: một dòng sổ, một việc.
-- Dọn sau lượt COMMIT: xoá việc và dòng sổ thử bằng tay (chỉ trên TEST).
