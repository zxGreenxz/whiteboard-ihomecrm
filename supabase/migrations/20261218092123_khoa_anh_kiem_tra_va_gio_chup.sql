-- Ảnh kiểm tra nhà: khoá xoá / ghi đè ảnh trong kho, và ghi giờ chụp thật kèm cờ nghi ngờ.
--
-- CHẠY SAU 20261217163902_kiem_tra_nha_theo_tang (PR #623). Thân `submit_inspection_photo` dưới đây là thân
-- của #623 cộng phần giờ chụp; khối $requires$ chỉ nhận md5 thân #623 hoặc thân của chính file này, nên áp
-- trước #623 sẽ dừng ở `khoa_anh_gio_chup_drifted` (chủ ý: chép đè thân production cũ sẽ mất luật của #623).
--
-- 1. KHOÁ XOÁ ẢNH TRONG KHO (bucket `job-attachments`)
--    Đọc production 18/12/2026: policy PERMISSIVE «Users can delete own job attachments» cho mọi người đăng nhập
--    xoá object bất kỳ của bucket (không xét chủ), lớp RESTRICTIVE `storage_pii_org_isolation_delete` chỉ giới
--    hạn trong cùng công ty ⇒ người cùng công ty xoá được ảnh kiểm tra của nhau. UPDATE (ghi đè / đổi tên) chỉ
--    super admin có permissive (`storage_objects_super_admin_all`).
--    Thêm hai policy RESTRICTIVE cho mọi vai (`public`): cấm DELETE và UPDATE object có đường dẫn chứa
--    `/inspections/` (ảnh kiểm tra nhà) hoặc `/jobs/` (ảnh xong việc của Đợt 2, mục 5.6). `service_role`,
--    `postgres` có BYPASSRLS và `supabase_storage_admin` là chủ bảng nên không bị chặn (đọc production
--    18/12). Super admin cũng bị chặn: ảnh bằng chứng không ai xoá tay qua Storage API.
--    Không làm hỏng luồng đang chạy (đọc mã 18/12):
--      - Màn chạy lượt (`InspectionRunner`) tải ảnh vào `<uid>/inspections/<phiên>/<giờ>-<mục>.jpg`, `upsert:false`;
--        chụp lại là tệp mới tên mới, máy chủ từ chối đường dẫn đã nộp ⇒ không bao giờ ghi đè hay xoá.
--      - Đường xoá duy nhất chạm ảnh kiểm tra: `uploadToStorageWithDeadline` xoá tệp tải xong SAU hạn chờ. Bị
--        chặn thì Storage trả danh sách rỗng, không lỗi; tệp đó thành tệp mồ côi (chưa nộp, không ai dùng).
--      - Ảnh đính kèm việc tự tạo / gỡ ảnh vừa tải (`AttachmentUpload`, `TaskEditDialog`, `TaskCompleteDialog`,
--        `DayResult`) nằm ở `<uid>/<giờ>-…` không có `/jobs/`. Production 18/12: 556 object dạng `<uid>/<tệp>`,
--        1.939 object `/inspections/`, 0 object `/jobs/` ⇒ khoá `/jobs/` hôm nay không chạm tệp nào.
--      - Không có edge function, cron hay script nào xoá object của bucket này (tìm trong repo 18/12).
--
-- 2. KHOÁ GHI TRỰC TIẾP BẢNG `inspection_photos`
--    Production 18/12: `anon` và `authenticated` còn quyền INSERT/UPDATE/DELETE/TRUNCATE. RLS đang chặn
--    INSERT/UPDATE/DELETE (không có policy permissive) nhưng TRUNCATE không qua RLS. Mọi đường ghi là hàm
--    SECURITY DEFINER (`submit_inspection_photo`), web chỉ đọc ⇒ thu quyền ghi, giữ SELECT.
--
-- 3. GIỜ CHỤP THẬT (không chặn nộp)
--    #623 đã cho web gửi giờ bấm chụp (`capturedAt` của camera) vào `p_exif_time`, nhưng máy chủ ghi thẳng,
--    không so với gì. Nay máy chủ so và ghi kết quả trên dòng ảnh:
--      time_check       'ok' | 'skew' (lệch giờ máy chủ nhận quá 5 phút, cả hai phía)
--                       | 'before_start' (sớm hơn giờ mở phiên quá 60 giây) | 'missing' (không gửi giờ hợp lệ)
--      time_suspect     = time_check <> 'ok'
--      time_skew_seconds giờ máy chủ nhận trừ giờ chụp, đơn vị giây (dương = chụp trước lúc nhận); NULL khi
--                       không gửi giờ.
--    Dòng ảnh cũ để NULL cả ba cột (chưa xét): giờ lưu ở ảnh cũ là giờ gửi của bản web cũ, không phải giờ chụp,
--    nên không suy ngược. Ảnh không gửi giờ vẫn lưu `exif_time` = giờ nhận như trước.
--    Ngưỡng: tải ảnh có hạn 20 giây + 20 giây mỗi MB (`uploadDeadlineMs`) nên ảnh thật đi từ lúc bấm chụp tới
--    máy chủ dưới 5 phút; 60 giây bù lệch đồng hồ máy với máy chủ cho vế «trước giờ mở phiên».
--    Phút tại toà vẫn tính theo giờ máy chủ nhận (`created_at`), không theo giờ máy gửi.
--
-- THÂN GỐC: `submit_inspection_photo` sau #623 — md5 fa34ae3d046861dd96b719c578cbfbd5 (đo trên PGlite từ chính
-- file #623, khớp md5 #623 tự ghim cho thân của nó). Production và TEST 18/12 còn thân trước #623
-- (4ab7830512ccd38f7ab32b80b4c4be4b) ⇒ dry-run báo lệch tới khi #623 áp.
--
-- Idempotent: IF NOT EXISTS, ràng buộc trong khối kiểm tồn tại, DROP POLICY IF EXISTS rồi CREATE, CREATE OR
-- REPLACE, REVOKE/GRANT khẳng định lại.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
DECLARE
  v_md5 text;
BEGIN
  IF to_regclass('public.inspection_photos') IS NULL
    OR to_regclass('public.inspection_sessions') IS NULL
    OR to_regclass('storage.objects') IS NULL
    OR to_regprocedure('public.get_acceptance_geofence_config()') IS NULL
    OR to_regprocedure('public.v5_distance_m(double precision,double precision,double precision,double precision)') IS NULL THEN
    RAISE EXCEPTION 'khoa_anh_gio_chup_requires_missing';
  END IF;
  -- #623 thêm cột `reqs`; thiếu cột nghĩa là #623 chưa áp.
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.inspection_sessions'::regclass AND attname = 'reqs' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'khoa_anh_gio_chup_requires_623';
  END IF;
  IF to_regprocedure('public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'khoa_anh_gio_chup_function_missing';
  END IF;

  -- Thân phải là bản của #623 hoặc chính bản của file này. Thân khác nghĩa là có migration khác vừa thay hàm.
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)');
  IF NOT (v_md5 = ANY (ARRAY['fa34ae3d046861dd96b719c578cbfbd5', '07a87e79bd29a39ff6945293992963d8'])) THEN
    RAISE EXCEPTION 'khoa_anh_gio_chup_drifted: submit_inspection_photo %', v_md5;
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Khoá xoá / ghi đè ảnh bằng chứng trong kho
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS job_attachments_evidence_no_delete ON storage.objects;
CREATE POLICY job_attachments_evidence_no_delete ON storage.objects
  AS RESTRICTIVE FOR DELETE TO public
  USING (bucket_id <> 'job-attachments'
         OR (name NOT LIKE '%/inspections/%' AND name NOT LIKE '%/jobs/%'));

DROP POLICY IF EXISTS job_attachments_evidence_no_update ON storage.objects;
CREATE POLICY job_attachments_evidence_no_update ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO public
  USING (bucket_id <> 'job-attachments'
         OR (name NOT LIKE '%/inspections/%' AND name NOT LIKE '%/jobs/%'))
  WITH CHECK (bucket_id <> 'job-attachments'
         OR (name NOT LIKE '%/inspections/%' AND name NOT LIKE '%/jobs/%'));

COMMENT ON POLICY job_attachments_evidence_no_delete ON storage.objects IS
  'Ảnh kiểm tra nhà (/inspections/) và ảnh xong việc (/jobs/) của job-attachments: không vai nào ngoài vai BYPASSRLS (service_role) xoá được.';
COMMENT ON POLICY job_attachments_evidence_no_update ON storage.objects IS
  'Ảnh kiểm tra nhà (/inspections/) và ảnh xong việc (/jobs/) của job-attachments: không ghi đè, không đổi tên ra / vào hai thư mục này.';

-- ---------------------------------------------------------------------------
-- 2. Bảng ảnh kiểm tra: client chỉ đọc
-- ---------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.inspection_photos FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Cột giờ chụp
-- ---------------------------------------------------------------------------
ALTER TABLE public.inspection_photos
  ADD COLUMN IF NOT EXISTS time_check text,
  ADD COLUMN IF NOT EXISTS time_suspect boolean,
  ADD COLUMN IF NOT EXISTS time_skew_seconds integer;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inspection_photos'::regclass
      AND conname = 'inspection_photos_time_check_check'
  ) THEN
    ALTER TABLE public.inspection_photos
      ADD CONSTRAINT inspection_photos_time_check_check
      CHECK ((time_check IS NULL AND time_suspect IS NULL)
        OR (time_check IN ('ok', 'skew', 'before_start', 'missing')
            AND time_suspect IS NOT NULL AND time_suspect = (time_check <> 'ok')));
  END IF;
END $constraint$;

COMMENT ON COLUMN public.inspection_photos.time_check IS
  'Kết quả so giờ chụp máy gửi: ok, skew (lệch giờ máy chủ nhận quá 5 phút), before_start (sớm hơn giờ mở phiên quá 60 giây), missing (không gửi giờ). NULL: ảnh trước khi có phép so.';
COMMENT ON COLUMN public.inspection_photos.time_suspect IS
  'Giờ chụp đáng nghi (time_check khác ok). Chỉ để chủ xem, không chặn nộp ảnh.';
COMMENT ON COLUMN public.inspection_photos.time_skew_seconds IS
  'Giờ máy chủ nhận trừ giờ chụp máy gửi, đơn vị giây (dương: chụp trước lúc nhận). NULL khi máy không gửi giờ.';

-- ---------------------------------------------------------------------------
-- 4. Nộp ảnh: thân #623 + so giờ chụp
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_inspection_photo(p_session uuid, p_slot text, p_storage_path text, p_sha256 text, p_lat numeric DEFAULT NULL::numeric, p_lng numeric DEFAULT NULL::numeric, p_exif_time timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_sess public.inspection_sessions;
  v_b public.buildings;
  v_geo JSONB;
  v_dist INT;
  v_status TEXT;
  v_dup_day BOOLEAN;
  v_first TIMESTAMPTZ; v_last TIMESTAMPTZ;
  v_time_check TEXT;
  v_skew INT;
BEGIN
  SELECT * INTO v_sess FROM public.inspection_sessions WHERE id = p_session;
  IF NOT FOUND OR v_sess.user_id <> v_uid THEN RAISE EXCEPTION 'Phiên không hợp lệ'; END IF;
  IF v_sess.status NOT IN ('open','presence') THEN RAISE EXCEPTION 'Phiên đã đóng'; END IF;

  -- Mục lạ: ảnh không gắn được với việc nào của phiên thì không được đánh dấu xong việc nào.
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_sess.checklist) = 'array'
                                            THEN v_sess.checklist ELSE '[]'::jsonb END) c
    WHERE c->>'key' = p_slot
  ) THEN
    RETURN jsonb_build_object('accepted', false, 'reason', 'unknown_slot',
      'message', 'Mục này không có trong danh sách kiểm tra của phiên. Mở lại phiên rồi chụp đúng mục.');
  END IF;
  -- Ảnh phải là tệp vừa tải lên thư mục của chính người gọi và chính phiên này (đường dẫn kho
  -- hoặc URL công khai kết thúc bằng khoá đó).
  IF p_storage_path IS NULL
     OR p_storage_path !~ ('(^|/)' || v_uid::text || '/inspections/' || p_session::text || '/[A-Za-z0-9._-]+$') THEN
    RETURN jsonb_build_object('accepted', false, 'reason', 'bad_path',
      'message', 'Ảnh không thuộc phiên kiểm tra này. Chụp ảnh mới tại chỗ.');
  END IF;

  -- ảnh trùng hash trong CÙNG NGÀY của user (mọi phiên) → không tính (chống nộp lại/chụp hộ)
  SELECT EXISTS (
    SELECT 1 FROM public.inspection_photos ph
    JOIN public.inspection_sessions s2 ON s2.id = ph.session_id
    WHERE s2.user_id = v_uid AND s2.session_date = v_sess.session_date AND ph.sha256_hash = p_sha256
  ) INTO v_dup_day;
  IF v_dup_day THEN
    RETURN jsonb_build_object('accepted', false, 'reason', 'duplicate_hash',
      'message', 'Ảnh này đã dùng hôm nay — chụp ảnh mới tại chỗ nhé');
  END IF;
  -- Một tệp chỉ tính cho một mục: nộp lại cùng đường dẫn với mã băm khác không thành ảnh mới.
  IF EXISTS (SELECT 1 FROM public.inspection_photos ph
             WHERE ph.session_id = p_session AND ph.storage_path = p_storage_path) THEN
    RETURN jsonb_build_object('accepted', false, 'reason', 'path_reused',
      'message', 'Ảnh này đã nộp cho phiên. Chụp ảnh mới tại chỗ.');
  END IF;

  SELECT * INTO v_b FROM public.buildings WHERE id = v_sess.building_id;
  v_geo := public.get_acceptance_geofence_config(); -- 1 nguồn sự thật bán kính (B11)
  IF p_lat IS NULL OR p_lng IS NULL THEN v_status := 'gps_denied'; v_dist := NULL;
  ELSIF v_b.latitude IS NULL OR v_b.longitude IS NULL THEN v_status := 'ok'; v_dist := NULL; -- toà chưa gắn toạ độ: không phạt oan
  ELSE
    v_dist := public.v5_distance_m(p_lat, p_lng, v_b.latitude, v_b.longitude);
    v_status := CASE WHEN v_dist <= COALESCE((v_geo->>'radius_m')::int, 70) THEN 'ok' ELSE 'out_of_range' END;
  END IF;

  -- Giờ chụp máy gửi so với giờ máy chủ nhận và giờ mở phiên. Chỉ ghi cờ cho chủ xem, KHÔNG chặn nộp.
  -- Lệch quá 5 phút (cả chụp quá sớm lẫn giờ máy chạy trước) ⇒ skew; sớm hơn giờ mở phiên quá 60 giây ⇒
  -- before_start; không gửi giờ (hoặc giờ vô hạn) ⇒ missing. Giờ xa quá 60 năm kẹp về biên của integer
  -- (trừ thẳng hai mốc quá xa làm tràn interval).
  IF p_exif_time IS NULL OR NOT isfinite(p_exif_time) THEN
    v_time_check := 'missing';
    v_skew := NULL;
  ELSE
    v_skew := CASE
      WHEN p_exif_time < now() - INTERVAL '60 years' THEN 2147483647
      WHEN p_exif_time > now() + INTERVAL '60 years' THEN -2147483647
      ELSE round(EXTRACT(EPOCH FROM (now() - p_exif_time)))::int END;
    v_time_check := CASE
      WHEN abs(v_skew) > 300 THEN 'skew'
      WHEN p_exif_time < v_sess.started_at - INTERVAL '60 seconds' THEN 'before_start'
      ELSE 'ok' END;
  END IF;

  INSERT INTO public.inspection_photos (session_id, slot, storage_path, sha256_hash, exif_time, lat, lng, distance_m, geofence_status,
                                        time_check, time_suspect, time_skew_seconds)
  VALUES (p_session, p_slot, p_storage_path, p_sha256,
          CASE WHEN v_time_check = 'missing' THEN now() ELSE p_exif_time END,
          p_lat, p_lng, v_dist, v_status,
          v_time_check, v_time_check <> 'ok', v_skew)
  ON CONFLICT (session_id, sha256_hash) DO NOTHING;

  -- cập nhật checklist done + dwell (span ảnh đầu→cuối kể từ giờ bắt đầu phiên) + photos_count
  SELECT MIN(created_at), MAX(created_at) INTO v_first, v_last
  FROM public.inspection_photos WHERE session_id = p_session AND created_at >= v_sess.started_at;
  UPDATE public.inspection_sessions SET
    photos_count = (SELECT COUNT(*) FROM public.inspection_photos WHERE session_id = p_session),
    dwell_seconds = GREATEST(dwell_seconds, COALESCE(EXTRACT(EPOCH FROM (v_last - v_first))::int, 0)),
    checklist = (
      SELECT jsonb_agg(CASE WHEN item->>'key' = p_slot THEN item || '{"done":true}'::jsonb ELSE item END)
      FROM jsonb_array_elements(checklist) item),
    updated_at = now()
  WHERE id = p_session;

  RETURN jsonb_build_object('accepted', true, 'geofence_status', v_status, 'distance_m', v_dist);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
  VALUES (v_uid, 'submit_inspection_photo', p_session, SQLERRM, jsonb_build_object('slot', p_slot));
  RAISE;
END; $function$;

REVOKE ALL ON FUNCTION public.submit_inspection_photo(uuid, text, text, text, numeric, numeric, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_inspection_photo(uuid, text, text, text, numeric, numeric, timestamp with time zone) TO authenticated, service_role;

COMMIT;
