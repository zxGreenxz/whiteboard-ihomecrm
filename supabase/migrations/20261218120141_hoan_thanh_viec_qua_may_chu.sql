-- =============================================================================
-- Đợt 2, phần 2a.1 «Hoàn thành việc qua máy chủ» — plan «việc tự sinh vào Hôm nay», mục 5.6.
--
-- ĐỔI GÌ
--   1. public.job_photos — mỗi ảnh xong việc một dòng (bước, đường dẫn trong kho, giờ chụp máy gửi, toạ độ, khoảng cách
--      tới toà do MÁY CHỦ tính, người chụp). Chỉ thêm: client chỉ đọc (theo việc mình đọc được), không thêm / sửa / xoá.
--   2. public.complete_job_v1(p_job, p_photos, p_lat, p_lng, p_accuracy_m, p_note, p_expected_updated_at) — bấm Xong:
--        - người gọi phải là người nhận việc và đang làm ở công ty của việc (42501);
--        - đúng phiên bản (updated_at) và việc còn IN_PROGRESS, sai thì PT409;
--        - đủ ảnh từng bước theo job_types.steps (photos_min của từng bước); loại không có bước: theo luật ảnh của việc
--          thường (ít nhất 1 ảnh, như TaskCompleteDialog), trừ loại đánh dấu photo_required = false (không cần ảnh);
--        - mỗi ảnh là tệp có thật trong bucket job-attachments, do chính người gọi tải lên, nằm dưới
--          `<người gọi>/jobs/<việc>/<tên tệp>` (nhận khoá trong kho hoặc URL công khai kết thúc bằng khoá đó);
--        - máy chủ tự tính khoảng cách tới toà (v5_distance_m, bán kính get_acceptance_geofence_config) và trạng thái
--          theo đúng bộ trạng thái của máy ảnh web (disabled | gps_denied | no_building_coords | out_of_range | ok).
--          KHÔNG chặn theo khoảng cách (chỉ ghi lại cho chủ xem, như đường cũ);
--        - ghi các cột completion_* như useCompleteJob đang ghi (attachments = completion_attachments = ảnh cũ + ảnh mới,
--          completion_captured_at, completion_lat/lng/distance_m/geofence_status), completion_time do trigger
--          jobs_stamp_completion_time đóng dấu now(); ghi job_photos.
--        - KHÔNG phát thưởng, KHÔNG tick ngày công: web vẫn gọi award_job_bonus và v5_tick_from_job sau đó như hôm nay
--          (plan 2a.1: giữ nguyên hai lời gọi để lương không đổi). Hai hàm đó đọc status, assignee_id và
--          job_photo_ok(completion_attachments, attachments) — hàm này ghi đủ cả ba.
--   3. Trigger z20_jobs_complete_guard: khi công ty BẬT flags.postpone (công tắc của đợt 2a), vai API (authenticated/anon —
--      PostgREST, và hàm SECURITY INVOKER như Hermes) không chuyển thẳng sang COMPLETED được việc source_kind = 'SYSTEM'
--      hoặc việc có loại có steps. Đường đó phải qua complete_job_v1.
--        - Công tắc tắt (mặc định) ⇒ trigger không làm gì: xong việc như hôm nay, kể cả loại «decor» đang có (D1B nhận lại
--          loại decor cùng tên và gắn 5 bước, nên chặn vô điều kiện sẽ làm hỏng bản web cũ — trái luật «công tắc tắt
--          thì y như trước»).
--        - Việc tự tạo / chủ giao không có bước vẫn xong qua useCompleteJob như cũ (plan 2a.1, T2.19).
--        - Chỉ chặn vai API, theo khuôn D1B (mệnh đề WHEN theo current_user): các đường máy đóng việc đều là hàm SECURITY
--          DEFINER chạy với vai chủ hàm nên không vào trigger — tự xong kiem_tra_nha khi lượt FULL hoàn tất
--          (inspection_jobs_complete_v1), đóng SOURCE_GONE của bộ sinh, chủ đóng việc đang giữ (owner_handle_held_job_v1),
--          và chính complete_job_v1. Vì vậy không cần cửa hẹp (khuôn ie_flex_writer_xids) cho Xong; cửa hẹp dùng cho hạn
--          việc ở migration kế (20261218120143), nơi trigger chạy với mọi vai.
--
-- Khi bật Dời việc, giữ độ ưu tiên và loại của việc OWNER/SYSTEM, chặn đổi khỏi loại có bước.
-- Việc máy kiểm tra nhà chỉ hoàn thành theo lượt kiểm tra, kể cả khi Dời việc đang tắt.
--
-- Không đổi thân hàm nào đang chạy. Không DROP bảng/cột. Không ghi bảng tiền. Idempotent.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
BEGIN
  IF to_regclass('public.jobs') IS NULL
    OR to_regclass('public.job_types') IS NULL
    OR to_regclass('public.buildings') IS NULL
    OR to_regclass('public.rooms') IS NULL
    OR to_regclass('public.organizations') IS NULL
    OR to_regclass('storage.objects') IS NULL
    OR to_regprocedure('app_private.org_work_flag_v1(uuid,text)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('public.v5_distance_m(double precision,double precision,double precision,double precision)') IS NULL
    OR to_regprocedure('public.get_acceptance_geofence_config()') IS NULL
    OR to_regprocedure('auth.jwt()') IS NULL
    OR to_regprocedure('public.my_org_ids()') IS NULL
    OR to_regprocedure('public.is_super_admin()') IS NULL THEN
    RAISE EXCEPTION 'hoan_thanh_viec_requires_missing' USING ERRCODE = '55000';
  END IF;
  -- Cột của D1B (20261218092556) và các cột completion_* mà useCompleteJob đang ghi.
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.jobs'::regclass AND NOT a.attisdropped
         AND a.attname IN ('source_kind', 'held_reason', 'held_at', 'attachments', 'completion_attachments',
                           'completion_captured_at', 'completion_lat', 'completion_lng', 'completion_distance_m',
                           'completion_geofence_status', 'completion_description', 'completion_time')) <> 12
    OR (SELECT count(*) FROM pg_catalog.pg_attribute a
         WHERE a.attrelid = 'public.job_types'::regclass AND NOT a.attisdropped
           AND a.attname IN ('steps', 'photo_required', 'system_key')) <> 3 THEN
    RAISE EXCEPTION 'hoan_thanh_viec_requires_d1b_columns' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Ảnh xong việc (mục 5.6)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.job_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  -- NULL: việc không chia bước.
  step_key text NULL CHECK (step_key IS NULL OR step_key ~ '^[a-z0-9_]{1,40}$'),
  -- Khoá trong bucket job-attachments: <người chụp>/jobs/<việc>/<tên tệp>.
  storage_path text NOT NULL CHECK (char_length(storage_path) BETWEEN 1 AND 300),
  -- Giờ bấm chụp do máy gửi (chỉ để đối chiếu). Giờ máy chủ nhận là uploaded_at.
  captured_at timestamptz NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  lat double precision NULL,
  lng double precision NULL,
  accuracy_m double precision NULL,
  -- Máy chủ tính (v5_distance_m tới toạ độ toà); NULL khi thiếu GPS hoặc toà chưa có toạ độ.
  distance_m integer NULL,
  geofence_status text NULL
    CHECK (geofence_status IS NULL OR geofence_status IN ('disabled', 'gps_denied', 'no_building_coords', 'out_of_range', 'ok')),
  actor_id uuid NOT NULL,
  CONSTRAINT job_photos_job_path_key UNIQUE (job_id, storage_path)
);
CREATE INDEX IF NOT EXISTS job_photos_org_idx ON public.job_photos (organization_id, uploaded_at DESC);

ALTER TABLE public.job_photos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_photos_org_boundary ON public.job_photos;
DROP POLICY IF EXISTS job_photos_select ON public.job_photos;
CREATE POLICY job_photos_org_boundary ON public.job_photos AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT pg_catalog.unnest(public.my_org_ids())))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT pg_catalog.unnest(public.my_org_ids())));
-- Đọc được ảnh khi đọc được việc (RLS của jobs quyết).
CREATE POLICY job_photos_select ON public.job_photos FOR SELECT TO authenticated
  USING ((SELECT public.is_super_admin())
    OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = job_photos.job_id));

ALTER TABLE public.job_photos OWNER TO postgres;
REVOKE ALL ON TABLE public.job_photos FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.job_photos TO authenticated, service_role;

COMMENT ON TABLE public.job_photos IS
  'Ảnh xong việc (plan 5.6). Chỉ complete_job_v1 ghi; client chỉ đọc, không sửa/xoá. Khoảng cách tới toà do máy chủ tính.';

-- ---------------------------------------------------------------------------
-- Nguồn kiểm tra vẫn có giá trị nếu loại đã bị đổi trên phiên bản trước.
CREATE OR REPLACE FUNCTION app_private.job_is_inspection_v1(p_job uuid, p_org uuid, p_type uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.job_sources s WHERE s.organization_id=p_org
    AND s.job_id=p_job AND s.source_type='INSPECTION_DUE')
    OR EXISTS (SELECT 1 FROM public.job_types t WHERE t.id=p_type AND t.system_key='kiem_tra_nha');
$fn$;
REVOKE ALL ON FUNCTION app_private.job_is_inspection_v1(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

-- 2. Bấm Xong qua máy chủ
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_job_v1(
  p_job uuid,
  p_photos jsonb,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL,
  p_accuracy_m double precision DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_job record;
  v_steps jsonb;
  v_photo_required boolean;
  v_photo jsonb;
  v_raw text;
  v_key text;
  v_step text;
  v_at timestamptz;
  v_plat double precision;
  v_plng double precision;
  v_n integer := 0;
  v_keys text[] := ARRAY[]::text[];
  v_rows jsonb := '[]'::jsonb;
  v_refs jsonb := '[]'::jsonb;
  v_missing text;
  v_geo jsonb;
  v_enabled boolean;
  v_radius integer;
  v_blat double precision;
  v_blng double precision;
  v_dist integer;
  v_status text;
  v_pdist integer;
  v_pstatus text;
  v_base text;
  v_note text := NULLIF(pg_catalog.btrim(COALESCE(p_note, '')), '');
  v_captured timestamptz;
  v_after record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Cần đăng nhập để bấm Xong.' USING ERRCODE = '42501', HINT = 'job_rule:not_signed_in';
  END IF;
  IF p_job IS NULL THEN
    RAISE EXCEPTION 'Thiếu việc cần bấm Xong.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;

  SELECT j.id, j.organization_id, j.assignee_id, j.status, j.updated_at, j.source_kind, j.job_type_id, j.building_id,
         j.room_id, j.attachments, j.code
    INTO v_job
    FROM public.jobs j WHERE j.id = p_job FOR UPDATE;
  -- Việc không có hoặc không phải việc của mình: cùng một câu (không lộ việc của người khác).
  IF NOT FOUND OR v_job.assignee_id IS DISTINCT FROM v_uid OR v_job.organization_id IS NULL
     OR NOT app_private.org_active_member_v1(v_job.organization_id, v_uid) THEN
    RAISE EXCEPTION 'Chỉ người nhận việc mới bấm Xong được việc này.' USING ERRCODE = '42501',
      HINT = 'job_rule:not_assignee';
  END IF;
  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Thiếu phiên bản của việc. Tải lại rồi bấm Xong.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF v_job.status IS DISTINCT FROM 'IN_PROGRESS' OR v_job.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Việc này vừa đổi ở nơi khác. Tải lại rồi xem lại.' USING ERRCODE = 'PT409', HINT = 'job_rule:stale';
  END IF;
  IF app_private.job_is_inspection_v1(p_job, v_job.organization_id, v_job.job_type_id) THEN
    RAISE EXCEPTION 'Hãy hoàn tất lượt kiểm tra nhà để xong việc này.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:inspection_only';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 2000 THEN
    RAISE EXCEPTION 'Ghi chú dài quá 2000 ký tự.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  IF p_photos IS NOT NULL AND jsonb_typeof(p_photos) <> 'array' THEN
    RAISE EXCEPTION 'Danh sách ảnh không hợp lệ.' USING ERRCODE = '22023', HINT = 'job_rule:photos_invalid';
  END IF;
  IF jsonb_array_length(COALESCE(p_photos, '[]'::jsonb)) > 40 THEN
    RAISE EXCEPTION 'Mỗi lần bấm Xong gửi tối đa 40 ảnh.' USING ERRCODE = '22023', HINT = 'job_rule:photos_invalid';
  END IF;

  SELECT CASE WHEN jsonb_typeof(t.steps) = 'array' AND jsonb_array_length(t.steps) > 0 THEN t.steps END, t.photo_required
    INTO v_steps, v_photo_required
    FROM public.job_types t WHERE t.id = v_job.job_type_id;

  -- Từng ảnh: khoá kho đúng thư mục của người gọi + việc này, tệp có thật, do chính người gọi tải lên.
  FOR v_photo IN SELECT e.value FROM jsonb_array_elements(COALESCE(p_photos, '[]'::jsonb)) e LOOP
    IF jsonb_typeof(v_photo) <> 'object' OR jsonb_typeof(v_photo->'path') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Ảnh gửi lên thiếu đường dẫn.' USING ERRCODE = '22023', HINT = 'job_rule:photos_invalid';
    END IF;
    v_raw := v_photo->>'path';
    v_key := pg_catalog.substring(v_raw,
      '(?:^|/)(' || v_uid::text || '/jobs/' || p_job::text || '/[A-Za-z0-9._-]{1,120})$');
    IF v_key IS NULL OR char_length(v_raw) > 600 OR v_key ~ '/[.]{1,2}$' THEN
      RAISE EXCEPTION 'Ảnh không thuộc việc này. Chụp ảnh mới tại chỗ.' USING ERRCODE = '22023',
        HINT = 'job_rule:photo_bad_path';
    END IF;
    IF v_key = ANY (v_keys) THEN
      RAISE EXCEPTION 'Một ảnh được gửi hai lần.' USING ERRCODE = '22023', HINT = 'job_rule:photos_invalid';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM storage.objects o
       WHERE o.bucket_id = 'job-attachments' AND o.name = v_key
         AND COALESCE(o.owner_id, o.owner::text) = v_uid::text) THEN
      RAISE EXCEPTION 'Chưa thấy ảnh trong kho. Đợi ảnh tải xong rồi bấm Xong lại.' USING ERRCODE = '22023',
        HINT = 'job_rule:photo_not_uploaded';
    END IF;
    IF EXISTS (SELECT 1 FROM public.job_photos p WHERE p.job_id = p_job AND p.storage_path = v_key) THEN
      RAISE EXCEPTION 'Ảnh này đã dùng cho việc này. Chụp ảnh mới.' USING ERRCODE = '22023',
        HINT = 'job_rule:photos_invalid';
    END IF;

    v_step := NULLIF(v_photo->>'step_key', '');
    IF v_step IS NOT NULL AND v_step !~ '^[a-z0-9_]{1,40}$' THEN
      RAISE EXCEPTION 'Mã bước chụp ảnh không hợp lệ. Báo chủ kiểm tra loại việc.'
        USING ERRCODE = '22023', HINT = 'job_rule:photos_invalid';
    END IF;
    IF v_steps IS NULL THEN
      IF v_step IS NOT NULL THEN
        RAISE EXCEPTION 'Việc này không chia bước.' USING ERRCODE = '22023', HINT = 'job_rule:photos_invalid';
      END IF;
    ELSIF v_step IS NULL OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_steps) s WHERE s.value->>'key' = v_step) THEN
      RAISE EXCEPTION 'Ảnh gắn với một bước không có trong việc này.' USING ERRCODE = '22023',
        HINT = 'job_rule:photos_invalid';
    END IF;

    v_at := NULL;
    IF jsonb_typeof(v_photo->'captured_at') = 'string' THEN
      BEGIN
        v_at := (v_photo->>'captured_at')::timestamptz;
        IF NOT pg_catalog.isfinite(v_at) THEN v_at := NULL; END IF;
      EXCEPTION WHEN OTHERS THEN
        v_at := NULL;
      END;
    END IF;
    v_plat := CASE WHEN jsonb_typeof(v_photo->'lat') = 'number' THEN (v_photo->>'lat')::double precision END;
    v_plng := CASE WHEN jsonb_typeof(v_photo->'lng') = 'number' THEN (v_photo->>'lng')::double precision END;
    IF v_plat IS NOT NULL AND (v_plat NOT BETWEEN -90 AND 90) OR v_plng IS NOT NULL AND (v_plng NOT BETWEEN -180 AND 180) THEN
      v_plat := NULL; v_plng := NULL;
    END IF;

    v_keys := v_keys || v_key;
    v_n := v_n + 1;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'key', v_key, 'step', v_step, 'at', v_at, 'lat', v_plat, 'lng', v_plng));
  END LOOP;

  -- Đủ ảnh: từng bước đạt photos_min; không chia bước thì ít nhất 1 ảnh (trừ loại không cần ảnh).
  IF v_steps IS NOT NULL THEN
    SELECT s.value->>'label' INTO v_missing
      FROM jsonb_array_elements(v_steps) WITH ORDINALITY s(value, ord)
     WHERE (SELECT count(*) FROM jsonb_array_elements(v_rows) r WHERE r.value->>'step' = s.value->>'key')
           < COALESCE((s.value->>'photos_min')::numeric, 0)
     ORDER BY s.ord LIMIT 1;
    IF v_missing IS NOT NULL THEN
      RAISE EXCEPTION 'Còn thiếu ảnh bước «%».', v_missing USING ERRCODE = '22023', HINT = 'job_rule:photo_step_missing';
    END IF;
  ELSIF v_n = 0 AND v_photo_required IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Chụp ít nhất một ảnh rồi mới bấm Xong.' USING ERRCODE = '22023', HINT = 'job_rule:photo_step_missing';
  END IF;

  -- Khoảng cách tới toà, đúng bộ trạng thái của máy ảnh web (JobCaptureCamera.computeStatus). Không chặn.
  IF p_lat IS NOT NULL AND (p_lat NOT BETWEEN -90 AND 90) OR p_lng IS NOT NULL AND (p_lng NOT BETWEEN -180 AND 180) THEN
    RAISE EXCEPTION 'Toạ độ gửi lên không hợp lệ.' USING ERRCODE = '22023', HINT = 'job_rule:invalid';
  END IF;
  v_geo := public.get_acceptance_geofence_config()::jsonb;
  v_enabled := COALESCE((v_geo->>'enabled')::boolean, true);
  v_radius := COALESCE((v_geo->>'radius_m')::integer, 70);
  SELECT b.latitude::double precision, b.longitude::double precision INTO v_blat, v_blng
    FROM public.buildings b
   WHERE b.id = COALESCE(v_job.building_id, (SELECT r.building_id FROM public.rooms r WHERE r.id = v_job.room_id));
  v_dist := public.v5_distance_m(p_lat, p_lng, v_blat, v_blng);
  v_status := CASE
    WHEN NOT v_enabled THEN 'disabled'
    WHEN p_lat IS NULL OR p_lng IS NULL THEN 'gps_denied'
    WHEN v_blat IS NULL OR v_blng IS NULL THEN 'no_building_coords'
    WHEN v_dist IS NOT NULL AND v_dist > v_radius THEN 'out_of_range'
    ELSE 'ok' END;

  -- URL công khai như uploadFile trả (để màn đang có hiện / ký được ảnh): dựng từ iss của JWT như các hàm Hermes;
  -- iss lạ thì lưu khoá kho.
  v_base := auth.jwt()->>'iss';
  v_base := CASE WHEN v_base ~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$'
                 THEN left(v_base, -8) || '/storage/v1/object/public/job-attachments/' ELSE '' END;

  FOR v_photo IN SELECT e.value FROM jsonb_array_elements(v_rows) e LOOP
    v_plat := COALESCE((v_photo->>'lat')::double precision, p_lat);
    v_plng := COALESCE((v_photo->>'lng')::double precision, p_lng);
    v_pdist := public.v5_distance_m(v_plat, v_plng, v_blat, v_blng);
    v_pstatus := CASE
      WHEN NOT v_enabled THEN 'disabled'
      WHEN v_plat IS NULL OR v_plng IS NULL THEN 'gps_denied'
      WHEN v_blat IS NULL OR v_blng IS NULL THEN 'no_building_coords'
      WHEN v_pdist IS NOT NULL AND v_pdist > v_radius THEN 'out_of_range'
      ELSE 'ok' END;
    INSERT INTO public.job_photos (organization_id, job_id, step_key, storage_path, captured_at, lat, lng, accuracy_m,
                                   distance_m, geofence_status, actor_id)
    VALUES (v_job.organization_id, p_job, v_photo->>'step', v_photo->>'key', (v_photo->>'at')::timestamptz, v_plat,
            v_plng, CASE WHEN p_accuracy_m >= 0 AND p_accuracy_m < 'Infinity'::double precision THEN p_accuracy_m END, v_pdist, v_pstatus, v_uid);
    v_refs := v_refs || to_jsonb(v_base || (v_photo->>'key'));
  END LOOP;
  SELECT max((r.value->>'at')::timestamptz) INTO v_captured FROM jsonb_array_elements(v_rows) r;

  UPDATE public.jobs
     SET status = 'COMPLETED',
         completion_time = NULL, -- jobs_stamp_completion_time đóng dấu now()
         attachments = CASE WHEN jsonb_typeof(v_job.attachments) = 'array' THEN v_job.attachments ELSE '[]'::jsonb END
                       || v_refs,
         completion_attachments = CASE WHEN jsonb_typeof(v_job.attachments) = 'array' THEN v_job.attachments
                                       ELSE '[]'::jsonb END || v_refs,
         completion_captured_at = COALESCE(v_captured, pg_catalog.now()),
         completion_lat = p_lat,
         completion_lng = p_lng,
         completion_distance_m = v_dist,
         completion_geofence_status = v_status,
         completion_description = COALESCE(v_note, completion_description),
         held_reason = NULL,
         held_at = NULL
   WHERE id = p_job;

  IF v_job.source_kind = 'SYSTEM' THEN
    UPDATE public.job_sources SET state = 'DONE'
     WHERE organization_id = v_job.organization_id AND job_id = p_job AND state = 'OPEN';
  END IF;

  SELECT j.status, j.updated_at, j.completion_time INTO v_after FROM public.jobs j WHERE j.id = p_job;
  RETURN jsonb_build_object(
    'job_id', p_job,
    'status', v_after.status,
    'updated_at', v_after.updated_at,
    'completion_time', v_after.completion_time,
    'photos', v_n,
    'distance_m', v_dist,
    'geofence_status', v_status);
END
$fn$;

ALTER FUNCTION public.complete_job_v1(uuid, jsonb, double precision, double precision, double precision, text, timestamptz)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.complete_job_v1(uuid, jsonb, double precision, double precision, double precision, text, timestamptz)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_job_v1(uuid, jsonb, double precision, double precision, double precision, text, timestamptz)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Chặn xong thẳng việc máy giao / việc chụp theo bước khi đợt 2a đã bật
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.jobs_complete_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF OLD.source_kind = 'SYSTEM'
     AND app_private.job_is_inspection_v1(OLD.id, OLD.organization_id, OLD.job_type_id)
     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.job_type_id IS DISTINCT FROM OLD.job_type_id) THEN
    RAISE EXCEPTION 'Hãy hoàn tất lượt kiểm tra nhà để xong việc này.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:inspection_only';
  END IF;
  IF (OLD.priority IS DISTINCT FROM NEW.priority OR OLD.job_type_id IS DISTINCT FROM NEW.job_type_id)
     AND app_private.org_work_flag_v1(OLD.organization_id, 'postpone')
     AND (OLD.source_kind IN ('OWNER','SYSTEM') OR (OLD.job_type_id IS DISTINCT FROM NEW.job_type_id
       AND EXISTS (SELECT 1 FROM public.job_types t WHERE t.id=OLD.job_type_id
                    AND jsonb_typeof(t.steps)='array' AND jsonb_array_length(t.steps)>0))) THEN
    RAISE EXCEPTION 'Không thể đổi loại hoặc độ ưu tiên của việc đã giao.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:assignment_locked';
  END IF;
  IF NEW.status IS DISTINCT FROM 'COMPLETED' OR OLD.status IS NOT DISTINCT FROM 'COMPLETED' THEN
    RETURN NEW;
  END IF;
  IF OLD.organization_id IS NULL OR NOT app_private.org_work_flag_v1(OLD.organization_id, 'postpone') THEN
    RETURN NEW;
  END IF;
  IF OLD.source_kind IS DISTINCT FROM 'SYSTEM' AND NOT EXISTS (
    SELECT 1 FROM public.job_types t
     WHERE t.id IN (OLD.job_type_id, NEW.job_type_id)
       AND jsonb_typeof(t.steps) = 'array' AND jsonb_array_length(t.steps) > 0) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Việc này bấm Xong trên màn Hôm nay mới: chụp đủ ảnh từng bước rồi bấm Xong.'
    USING ERRCODE = 'P0001', HINT = 'job_rule:complete_in_app';
END
$fn$;
ALTER FUNCTION app_private.jobs_complete_guard_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.jobs_complete_guard_v1() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS z20_jobs_complete_guard ON public.jobs;
CREATE TRIGGER z20_jobs_complete_guard
  BEFORE UPDATE OF status, priority, job_type_id ON public.jobs FOR EACH ROW
  WHEN (current_user IN ('authenticated', 'anon')) EXECUTE FUNCTION app_private.jobs_complete_guard_v1();

-- ---------------------------------------------------------------------------
-- 4. Tự kiểm
-- ---------------------------------------------------------------------------
DO $verify$
BEGIN
  IF has_function_privilege('anon',
       'public.complete_job_v1(uuid,jsonb,double precision,double precision,double precision,text,timestamptz)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated',
       'public.complete_job_v1(uuid,jsonb,double precision,double precision,double precision,text,timestamptz)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'app_private.jobs_complete_guard_v1()', 'EXECUTE') THEN
    RAISE EXCEPTION 'hoan_thanh_viec_verify: quyền gọi hàm sai' USING ERRCODE = '55000';
  END IF;
  IF has_table_privilege('authenticated', 'public.job_photos', 'INSERT')
    OR has_table_privilege('authenticated', 'public.job_photos', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.job_photos', 'DELETE')
    OR has_table_privilege('anon', 'public.job_photos', 'SELECT')
    OR NOT has_table_privilege('authenticated', 'public.job_photos', 'SELECT') THEN
    RAISE EXCEPTION 'hoan_thanh_viec_verify: quyền bảng job_photos sai' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.jobs'::regclass AND t.tgname = 'z20_jobs_complete_guard' AND NOT t.tgisinternal)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = 'public.job_photos'::regclass AND c.relrowsecurity) THEN
    RAISE EXCEPTION 'hoan_thanh_viec_verify: thiếu trigger hoặc RLS' USING ERRCODE = '55000';
  END IF;
END $verify$;

-- B1. Cả ba đường đọc bảng việc (cờ, số ngày, bộ lọc) cùng bỏ việc đang giữ.
DO $jobs_board$
DECLARE
  fn regprocedure := 'public.jobs_board_v1(uuid,uuid[],boolean,text,text,date,date,text,uuid,uuid)'::regprocedure;
  before_md5 constant text := 'ffaeebcef88c8f9a1c2f5f96967ef636';
  after_md5 constant text := 'b66190cc1c0a04d18c3f74caeb0c0428';
  body_hash text;
BEGIN
  SELECT md5(replace(prosrc,chr(13),'')) INTO STRICT body_hash FROM pg_proc WHERE oid=fn;
  IF body_hash=before_md5 THEN
    EXECUTE replace(pg_get_functiondef(fn),'j.deadline<v_now','j.held_reason IS NULL AND j.deadline<v_now');
    SELECT md5(replace(prosrc,chr(13),'')) INTO STRICT body_hash FROM pg_proc WHERE oid=fn;
  END IF;
  IF body_hash IS DISTINCT FROM after_md5 THEN
    RAISE EXCEPTION 'jobs_board_v1 đã thay đổi (%)',body_hash USING ERRCODE='55000';
  END IF;
END
$jobs_board$;

COMMIT;
