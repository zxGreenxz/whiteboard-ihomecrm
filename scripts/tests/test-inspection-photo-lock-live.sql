-- npm run test-env:thu-sql -- scripts/tests/test-inspection-photo-lock-live.sql   (chế độ ROLLBACK, không --ghi)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, sau khi đã áp 20261217163902_kiem_tra_nha_theo_tang (#623) và
-- 20261218092123_khoa_anh_kiem_tra_va_gio_chup (hoặc dán hai migration — bỏ BEGIN/COMMIT — lên đầu cùng giao dịch).
--
-- Kiểm trên chồng policy / trigger THẬT của storage.objects và inspection_photos:
--   A. Giờ chụp: phiên FULL thật mở bằng start_inspection, nộp ảnh bằng submit_inspection_photo với bốn kiểu giờ
--      (đúng, lệch 6 phút, sớm hơn giờ mở phiên, không gửi giờ): ảnh đều được nhận, cờ đúng, không ghi lỗi.
--   B. Bảng inspection_photos: anon / authenticated không còn quyền ghi.
--   C. Kho job-attachments (T1.10 ở mức SQL): chạy DELETE đúng như Storage API chạy — vai `authenticated`, JWT của
--      người gọi, `storage.allow_delete_query` = true — người cùng công ty và chính chủ ảnh đều không xoá được object
--      `/inspections/`, `/jobs/`; tệp đính kèm thường của chính mình vẫn xoá được (đối chứng, chống xanh rỗng).
--      Ghi đè / đổi tên (UPDATE) không kiểm ở đây: trên TEST chỉ super admin có policy UPDATE nên ca thường xanh sẵn;
--      ca super admin kiểm ở src/lib/__tests__/inspectionPhotoLockMigration.test.ts.
--      Bước T1.10 qua Storage API thật (HTTP): scripts/test-env/inspection-photo-lock-live.mjs (ghi TEST, cần --ghi).
-- Object chỉ là dòng trong storage.objects (không có tệp thật), mọi thứ ROLLBACK. Giá trị fixture truyền giữa các
-- khối bằng biến phiên `d1d.*` (đọc được dưới vai authenticated, mất khi ROLLBACK).
SET LOCAL statement_timeout = '120s';

DO $fx$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  u_chu uuid;
  u_ql uuid;
  actor uuid;
  peer uuid;
  bld uuid;
  b_lat double precision;
  b_lng double precision;
  sess jsonb;
  sid uuid;
  slot text;
  base constant text := 't1010-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
  insp text;
  job text;
  plain text;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                  AND policyname = 'job_attachments_evidence_no_delete') THEN
    RAISE EXCEPTION 'Migration 20261218092123 chưa áp (thiếu policy job_attachments_evidence_no_delete)';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = 'public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)'::regprocedure)
     <> '07a87e79bd29a39ff6945293992963d8' THEN
    RAISE EXCEPTION 'submit_inspection_photo không phải thân của 20261218092123';
  END IF;

  SELECT m.user_id INTO STRICT u_chu FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m.user_id INTO STRICT u_ql FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND u.email = 'demo.quanly@username.ihomecrm.local';

  -- Người làm kiểm tra: quản lý nếu vào được một toà DEMO, không thì chủ nhà. Người còn lại là «người cùng công ty».
  FOREACH actor IN ARRAY ARRAY[u_ql, u_chu] LOOP
    PERFORM set_config('request.jwt.claim.sub', actor::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);
    SELECT b.id, b.latitude, b.longitude INTO bld, b_lat, b_lng FROM public.buildings b
     WHERE b.organization_id = org AND b.deleted_at IS NULL AND COALESCE(public.can_access_building(b.id), false)
     ORDER BY b.id LIMIT 1;
    EXIT WHEN bld IS NOT NULL;
  END LOOP;
  IF bld IS NULL THEN RAISE EXCEPTION 'DEMO: không người nào vào được toà nào'; END IF;
  peer := CASE WHEN actor = u_ql THEN u_chu ELSE u_ql END;
  IF EXISTS (SELECT 1 FROM public.inspection_sessions s WHERE s.user_id = actor AND s.building_id = bld
              AND s.session_date = public.vn_local_date(now()) AND s.status IN ('open', 'presence')) THEN
    RAISE EXCEPTION 'DEMO đã có phiên kiểm tra dở hôm nay ở toà thử — fixture cần phiên mới';
  END IF;

  -- GPS hai đầu là bắt buộc. Tọa độ mẫu chỉ tồn tại trong ROLLBACK của DEMO.
  b_lat := 10.780;
  b_lng := 106.680;
  UPDATE public.buildings SET latitude=b_lat, longitude=b_lng WHERE organization_id=org AND id=bld;
  sess := public.start_inspection(bld, 'FULL', NULL, b_lat, b_lng, 10, 'ok');
  sid := (sess->>'session_id')::uuid;
  slot := sess->'checklist'->0->>'key';
  IF sid IS NULL OR slot IS NULL THEN RAISE EXCEPTION 'Không mở được phiên FULL thử: %', sess; END IF;

  insp := actor || '/inspections/' || sid || '/' || base || '-a.jpg';
  job := actor || '/jobs/' || gen_random_uuid() || '/' || base || '-b.jpg';
  plain := actor || '/' || base || '-dinh-kem.jpg';
  INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES
    ('job-attachments', insp, actor::text), ('job-attachments', job, actor::text), ('job-attachments', plain, actor::text);

  PERFORM set_config('d1d.actor', actor::text, true);
  PERFORM set_config('d1d.peer', peer::text, true);
  PERFORM set_config('d1d.sid', sid::text, true);
  PERFORM set_config('d1d.slot', slot, true);
  PERFORM set_config('d1d.base', base, true);
  PERFORM set_config('d1d.insp', insp, true);
  PERFORM set_config('d1d.job', job, true);
  PERFORM set_config('d1d.plain', plain, true);
  PERFORM set_config('d1d.claims_actor', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);
  PERFORM set_config('d1d.claims_peer', jsonb_build_object('sub', peer, 'role', 'authenticated')::text, true);
  PERFORM set_config('d1d.err_before',
    (SELECT count(*) FROM public.salary_award_errors WHERE fn_name = 'submit_inspection_photo')::text, true);
END
$fx$;

-- A. Giờ chụp (hàm SECURITY DEFINER, gọi với JWT của người làm như PostgREST)
DO $time$
DECLARE
  actor constant uuid := current_setting('d1d.actor')::uuid;
  sid constant uuid := current_setting('d1d.sid')::uuid;
  slot constant text := current_setting('d1d.slot');
  base constant text := current_setting('d1d.base');
  started timestamptz;
  r jsonb;
  c record;
  got record;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  PERFORM set_config('request.jwt.claims', current_setting('d1d.claims_actor'), true);
  SELECT started_at INTO STRICT started FROM public.inspection_sessions WHERE id = sid;

  FOR c IN SELECT * FROM (VALUES
    ('dung', now() - INTERVAL '30 seconds', 'ok', 30),
    ('lech6', now() - INTERVAL '6 minutes', 'skew', 360),
    ('truocphien', LEAST(now(), started) - INTERVAL '2 minutes', 'before_start', NULL),
    ('khonggio', NULL::timestamptz, 'missing', NULL)
  ) AS t(ten, exif, want, skew) LOOP
    r := public.submit_inspection_photo(sid, slot, actor || '/inspections/' || sid || '/' || base || '-' || c.ten || '.jpg',
                                        base || '-' || c.ten, NULL, NULL, c.exif);
    IF NOT COALESCE((r->>'accepted')::boolean, false) THEN
      RAISE EXCEPTION 'A/%: ảnh bị từ chối (cờ giờ không được chặn nộp): %', c.ten, r;
    END IF;
    SELECT time_check, time_suspect, time_skew_seconds INTO STRICT got FROM public.inspection_photos
     WHERE session_id = sid AND sha256_hash = base || '-' || c.ten;
    IF got.time_check IS DISTINCT FROM c.want OR got.time_suspect IS DISTINCT FROM (c.want <> 'ok')
       OR (c.skew IS NOT NULL AND got.time_skew_seconds IS DISTINCT FROM c.skew) THEN
      RAISE EXCEPTION 'A/%: muốn %/% giây, được %/%/%', c.ten, c.want, c.skew, got.time_check, got.time_suspect, got.time_skew_seconds;
    END IF;
  END LOOP;
  IF (SELECT photos_count FROM public.inspection_sessions WHERE id = sid) <> 4 THEN
    RAISE EXCEPTION 'A: phiên không đếm đủ 4 ảnh';
  END IF;
  IF (SELECT count(*) FROM public.salary_award_errors WHERE fn_name = 'submit_inspection_photo')
     <> current_setting('d1d.err_before')::bigint THEN
    RAISE EXCEPTION 'A: submit_inspection_photo ghi lỗi';
  END IF;
  RAISE NOTICE 'A giờ chụp: PASS 4/4';
END
$time$;

-- Đổi tòa sau khi có ảnh. Không biến một phiên đang tạm dừng thành việc đã xong.
DO $switch$
DECLARE
  sid uuid:=current_setting('d1d.sid')::uuid;
  actor uuid:=current_setting('d1d.actor')::uuid;
  b1 uuid; b2 uuid; s2 uuid; r jsonb;
BEGIN
  SELECT building_id INTO STRICT b1 FROM public.inspection_sessions WHERE id=sid;
  SELECT id INTO STRICT b2 FROM public.buildings b
  WHERE b.organization_id='dddd0000-0000-4000-8000-000000000001' AND b.deleted_at IS NULL
    AND b.id<>b1 AND public.can_access_building(b.id) ORDER BY b.id LIMIT 1;
  UPDATE public.buildings SET latitude=10.785, longitude=106.685 WHERE id=b2;
  BEGIN
    PERFORM public.start_inspection(b2,'FULL',NULL,10.780,106.680,10,'ok');
    RAISE EXCEPTION 'Sai GPS vẫn mở';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%779 m%' AND SQLERRM NOT LIKE '%phạm vi%' THEN RAISE; END IF;
  END;
  IF EXISTS(SELECT FROM public.inspection_sessions WHERE id=sid AND reqs->>'full_paused'='true') THEN RAISE EXCEPTION 'Sai GPS làm mất phiên'; END IF;
  r:=public.start_inspection(b2,'FULL',NULL,10.785,106.685,10,'ok');
  s2:=(r->>'session_id')::uuid;
  IF s2 IS NULL OR NOT EXISTS(SELECT FROM public.inspection_sessions WHERE id=sid AND reqs->>'full_paused'='true') THEN
    RAISE EXCEPTION 'Hai đồng hồ FULL đồng thời'; END IF;
  BEGIN
    PERFORM public.complete_inspection(sid,'OK',10.780,106.680,10,'ok');
    RAISE EXCEPTION 'Phiên dừng vẫn hoàn thành';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%tạm dừng%' THEN RAISE; END IF;
  END;
  r:=public.start_inspection(b1,'FULL',NULL,10.780,106.680,10,'ok');
  IF (r->>'session_id')::uuid IS DISTINCT FROM sid OR (r->>'photos_count')::int IS DISTINCT FROM 4
    OR (r->>'dwell_seconds')::int IS DISTINCT FROM 0 OR r#>>'{reqs,full_paused}'='true'
    OR NOT EXISTS(SELECT FROM public.inspection_sessions WHERE id=s2 AND user_id=actor AND reqs->>'full_paused'='true')
  THEN RAISE EXCEPTION 'Mở lại phải giữ ảnh, không tính thời gian ở tòa khác'; END IF;
  RAISE NOTICE 'PASS đổi tòa, chặn sai GPS, chỉ chạy một FULL, giữ phiên và 4 ảnh';
END $switch$;

-- B. Bảng ảnh: client chỉ đọc
DO $grants$
DECLARE
  rolename text;
  priv text;
BEGIN
  FOREACH rolename IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      IF has_table_privilege(rolename, 'public.inspection_photos', priv) THEN
        RAISE EXCEPTION 'B: % còn quyền % trên inspection_photos', rolename, priv;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT has_table_privilege('authenticated', 'public.inspection_photos', 'SELECT') THEN
    RAISE EXCEPTION 'B: authenticated mất quyền đọc inspection_photos';
  END IF;
  RAISE NOTICE 'B quyền bảng: PASS';
END
$grants$;

-- C. Kho: chạy như Storage API (vai authenticated + JWT + cờ cho phép câu DELETE của Storage)
SELECT set_config('storage.allow_delete_query', 'true', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claim.sub', current_setting('d1d.peer'), true),
       set_config('request.jwt.claims', current_setting('d1d.claims_peer'), true);
SET LOCAL ROLE authenticated;

DO $peer$
DECLARE
  n int;
BEGIN
  DELETE FROM storage.objects WHERE bucket_id = 'job-attachments' AND name = current_setting('d1d.insp');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'C/T1.10: người cùng công ty xoá được ảnh kiểm tra'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'job-attachments' AND name = current_setting('d1d.job');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'C: người cùng công ty xoá được ảnh xong việc /jobs/'; END IF;
END
$peer$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', current_setting('d1d.actor'), true),
       set_config('request.jwt.claims', current_setting('d1d.claims_actor'), true);
SET LOCAL ROLE authenticated;

DO $owner$
DECLARE
  n int;
BEGIN
  DELETE FROM storage.objects WHERE bucket_id = 'job-attachments' AND name = current_setting('d1d.insp');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'C: chính chủ ảnh xoá được ảnh kiểm tra'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'job-attachments' AND name = current_setting('d1d.job');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'C: chính chủ xoá được ảnh /jobs/'; END IF;
  -- Đối chứng: tệp đính kèm thường của chính mình vẫn gỡ được (đường gỡ ảnh trong TaskEditDialog không hỏng,
  -- và các ca trên không xanh rỗng vì sai vai / sai JWT / thiếu cờ của Storage).
  DELETE FROM storage.objects WHERE bucket_id = 'job-attachments' AND name = current_setting('d1d.plain');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'C đối chứng: chính chủ không gỡ được tệp đính kèm thường (% dòng)', n; END IF;
END
$owner$;

RESET ROLE;

DO $after$
BEGIN
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'job-attachments'
       AND name IN (current_setting('d1d.insp'), current_setting('d1d.job'))) <> 2 THEN
    RAISE EXCEPTION 'C: ảnh bằng chứng không còn đủ sau các lần xoá thử';
  END IF;
  RAISE NOTICE 'C kho job-attachments (T1.10 mức SQL): PASS';
  RAISE NOTICE 'INSPECTION_PHOTO_LOCK PASS 3/3';
END
$after$;
