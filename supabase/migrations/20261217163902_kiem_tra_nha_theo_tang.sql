-- Kiểm tra nhà FULL theo tầng và vị trí lúc bắt đầu.
--
-- LUẬT MỚI (chủ chốt 17/12/2026)
--   1. Mức tối thiểu theo số phòng ĐANG CÓ của toà (bỏ phòng đã xoá mềm, cùng cách đếm với danh sách
--      việc): dưới 10 phòng 10 phút / 7 việc / 7 ảnh; 10–19 phòng 12 / 10 / 10; từ 20 phòng 15 / 12 / 12.
--      `v5_building_reqs` so `<=` nên `size_breaks` = [9,19]. Thêm `items_min` và `random_min` (mặc định 1).
--      Số phút vẫn kẹp 900 giây: giữ lời hứa «tối đa 15 phút».
--   2. Danh sách FULL luôn có hành lang TỪNG TẦNG (mỗi tầng một mục), sân thượng và nhà xe. Toà không có
--      dữ liệu tầng lùi về một mục hành lang chung. Toà không có sân thượng / nhà xe khai trong
--      `coverage_v5.building_overrides.<building_id>.skip` (ví dụ ["nha_xe"]); `skip` bỏ được cả mục
--      trong kho ngẫu nhiên. Phần còn thiếu so với `items_min` (ít nhất `random_min`) lấy từ kho 12 mục
--      chung, xoay vòng theo lịch sử kiểm của chính toà: mục lâu chưa kiểm nhất lên trước, tủ điện và PCCC
--      tính tuổi gấp đôi để không bị bỏ lâu; hoà thì xếp theo md5(toà + ngày + mục). Chỉ đọc phiên FULL đạt
--      TRƯỚC ngày đang xét nên ổn định trong ngày. Kho thiếu thì không lặp mục, ghi `items_short`.
--      Mục PHÒNG TRỐNG giữ như cũ, thêm ngoài số trên. Số ảnh tối thiểu không nhỏ hơn số mục bắt buộc.
--   3. Bắt đầu FULL (mở phiên mới hoặc nâng QUICK lên FULL) nhận vị trí của máy; máy chủ tự đo khoảng
--      cách bằng bán kính nghiệm thu (`get_acceptance_geofence_config`, `v5_distance_m`) và ghi lại toạ
--      độ, sai số, khoảng cách, kết quả. Chỉ CHẶN khi `coverage_v5.full_start_gps_required` = true
--      (file này đặt false): server nhận tham số trước, web gửi vị trí, rồi mới bật cờ. Toà chưa có toạ độ
--      cho bắt đầu, ghi `no_coords`. Phiên FULL dở cùng ngày mở lại không xét vị trí. QUICK không đổi.
--      Khi cờ bật, nâng QUICK lên FULL đặt lại giờ bắt đầu về ảnh trong bán kính đầu tiên của phiên (không
--      có thì lúc nâng), và phút tại toà của phiên chưa xác minh vị trí (QUICK, phiên cũ) chỉ tính theo
--      khoảng ảnh trong bán kính, không theo đồng hồ từ lúc bấm.
--   4. Ảnh theo mục: `submit_inspection_photo` từ chối mục không có trong danh sách việc của phiên, đường
--      dẫn không nằm trong `<người gọi>/inspections/<phiên>/` và đường dẫn đã nộp; `complete_inspection`
--      đòi mỗi mục bắt buộc có ít nhất 1 ảnh của chính mục đó, chụp từ giờ bắt đầu phiên. Đo production
--      17/12: 1.852/1.852 ảnh cũ đúng thư mục, không mục lạ, không đường dẫn lặp; 1.459 mục đã ✓ đều có
--      ảnh ⇒ phiên đang mở và web đang chạy không bị kẹt.
--   5. Mức riêng của toà (chủ chốt 18/12): `building_overrides.<building_id>` nhận thêm `items_min`,
--      `photos_min`, `dwell_min_minutes` (đều tuỳ chọn, là số; kẹp ≥ 0, phút vẫn kẹp 15). Chỉ đọc ở
--      `v5_building_reqs`, kể cả `skip`, để mọi đường cùng ra một số; kết quả có `override` = true khi toà
--      dùng mức riêng. Khoá thiếu hoặc sai kiểu dùng mức theo cỡ toà. File này đặt mức riêng cho 481NVK.
--
-- KHÔNG ĐÁNH GIÁ LẠI. Mỗi phiên FULL chụp mức tối thiểu vào cột `reqs` lúc mở; `complete_inspection` chấm
-- theo bản chụp đó. Phiên FULL đang dở lúc áp file được chụp theo luật cũ (cùng công thức thân cũ). Phiên
-- đã đạt không bao giờ chấm lại; ngày công đã tick và kỳ đã chốt không bị chạm.
--
-- QUYỀN GHI BẢNG. Mọi đường ghi `inspection_sessions` là hàm SECURITY DEFINER; quyền INSERT/UPDATE trực
-- tiếp của `authenticated` cho phép tự dựng phiên và vượt kiểm vị trí, nên thu lại (web chỉ đọc bảng).
--
-- THÂN GỐC dựng từ định nghĩa đang chạy trên production đọc ngày 17/12/2026 (md5 trùng TEST):
--   start_inspection(uuid,text,uuid)                a4bb117cc3f05cf3d45ac622eefd1de3
--   v5_checklist_for_building(uuid,date,text)       15631061a44ec67a9a89b82f4383e34c
--   v5_building_reqs(uuid)                          c4144a7b106a567062faae17a0702fb3
--   complete_inspection(uuid,text)                  2e9fefa4912be51dbdb916201619b672
--   submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamptz)
--                                                   4ab7830512ccd38f7ab32b80b4c4be4b
-- `start_inspection` đổi chữ ký (thêm tham số có mặc định) nên DROP bản cũ rồi CREATE; web cũ gọi bằng
-- tên ba tham số vẫn khớp bản mới. `start_quick_check` gọi theo vị trí, không phải sửa.
--
-- Idempotent: IF NOT EXISTS, backfill/config chỉ ghi khi còn thiếu, CREATE OR REPLACE, ACL khẳng định lại.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $requires$
DECLARE
  v_md5 text;
  v_check record;
BEGIN
  IF to_regclass('public.inspection_sessions') IS NULL
    OR to_regclass('public.inspection_photos') IS NULL
    OR to_regclass('public.floors') IS NULL
    OR to_regclass('public.salary_bonus_rules') IS NULL
    OR to_regprocedure('public.get_salary_v5_config(uuid)') IS NULL
    OR to_regprocedure('public.get_acceptance_geofence_config()') IS NULL
    OR to_regprocedure('public.v5_distance_m(double precision,double precision,double precision,double precision)') IS NULL
    OR to_regprocedure('public.v5_tick_attendance(uuid,date,text,uuid,text)') IS NULL
    OR to_regprocedure('app_private.v5_salary_org_of_user_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.v5_salary_config_for_org_v1(uuid)') IS NULL THEN
    RAISE EXCEPTION 'kiem_tra_nha_theo_tang_requires_missing';
  END IF;

  -- Thân phải là bản production trước đợt này hoặc chính bản của file này. Thân khác nghĩa là có
  -- migration khác vừa thay hàm; chép đè sẽ gỡ mất thay đổi đó.
  FOR v_check IN SELECT * FROM (VALUES
    ('public.start_inspection(uuid,text,uuid)', 'a4bb117cc3f05cf3d45ac622eefd1de3'),
    ('public.start_inspection(uuid,text,uuid,double precision,double precision,double precision,text)', 'b981eaa8dfa958a6f42a9259084b3bb7'),
    ('public.v5_checklist_for_building(uuid,date,text)', '15631061a44ec67a9a89b82f4383e34c|d3bec0e5221904695827f28d5da7f6e2'),
    ('public.v5_building_reqs(uuid)', 'c4144a7b106a567062faae17a0702fb3|d9dfac407b083bfc5ff74da01d1bd2e1'),
    ('public.complete_inspection(uuid,text)', '2e9fefa4912be51dbdb916201619b672|73163255d7274a4bc7c809f21caab6ed'),
    ('public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)',
      '4ab7830512ccd38f7ab32b80b4c4be4b|fa34ae3d046861dd96b719c578cbfbd5')
  ) AS t(sig, allowed) LOOP
    IF to_regprocedure(v_check.sig) IS NULL THEN
      CONTINUE;
    END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5
    FROM pg_proc p WHERE p.oid = to_regprocedure(v_check.sig);
    IF NOT (v_md5 = ANY (string_to_array(v_check.allowed, '|'))) THEN
      RAISE EXCEPTION 'kiem_tra_nha_theo_tang_drifted: % %', v_check.sig, v_md5;
    END IF;
  END LOOP;

  IF to_regprocedure('public.start_inspection(uuid,text,uuid)') IS NULL
    AND to_regprocedure('public.start_inspection(uuid,text,uuid,double precision,double precision,double precision,text)') IS NULL THEN
    RAISE EXCEPTION 'kiem_tra_nha_theo_tang_start_missing';
  END IF;
  IF to_regprocedure('public.v5_checklist_for_building(uuid,date,text)') IS NULL
    OR to_regprocedure('public.v5_building_reqs(uuid)') IS NULL
    OR to_regprocedure('public.complete_inspection(uuid,text)') IS NULL
    OR to_regprocedure('public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'kiem_tra_nha_theo_tang_function_missing';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Cột: mức tối thiểu chụp lúc mở phiên + vị trí lúc bắt đầu
-- ---------------------------------------------------------------------------
ALTER TABLE public.inspection_sessions
  ADD COLUMN IF NOT EXISTS reqs jsonb,
  ADD COLUMN IF NOT EXISTS start_lat double precision,
  ADD COLUMN IF NOT EXISTS start_lng double precision,
  ADD COLUMN IF NOT EXISTS start_accuracy_m real,
  ADD COLUMN IF NOT EXISTS start_distance_m integer,
  ADD COLUMN IF NOT EXISTS start_geofence_status text,
  ADD COLUMN IF NOT EXISTS start_checked_at timestamptz;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inspection_sessions'::regclass
      AND conname = 'inspection_sessions_start_geofence_status_check'
  ) THEN
    ALTER TABLE public.inspection_sessions
      ADD CONSTRAINT inspection_sessions_start_geofence_status_check
      CHECK (start_geofence_status IS NULL
        OR start_geofence_status IN ('ok', 'out_of_range', 'no_gps', 'not_sent', 'no_coords'));
  END IF;
END $constraint$;

COMMENT ON COLUMN public.inspection_sessions.reqs IS
  'Mức tối thiểu chụp lúc mở phiên FULL (phút, ảnh, số việc, cờ vị trí). complete_inspection chấm theo bản này, đổi cấu hình sau không chấm lại.';
COMMENT ON COLUMN public.inspection_sessions.start_geofence_status IS
  'Vị trí lúc bắt đầu FULL: ok, out_of_range, no_gps (máy không lấy được), not_sent (web cũ không gửi), no_coords (toà chưa có toạ độ).';

-- Phiên FULL đang dở: chụp mức tối thiểu theo luật cũ, cùng công thức thân v5_building_reqs cũ
-- (đếm mọi phòng, cấu hình công ty của người làm). Chạy TRƯỚC khi đổi cấu hình bên dưới.
UPDATE public.inspection_sessions s
SET reqs = jsonb_build_object(
      'rooms', x.n,
      'size_idx', x.idx,
      'photos_min', (x.cov->'photos_min'->>x.idx)::int,
      'dwell_min_seconds', LEAST(((x.cov->'dwell_min_minutes'->>x.idx)::numeric * 60)::int, 900),
      'start_gps_required', false,
      'rules', 'legacy_backfill'
    )
FROM (
  SELECT s2.id, c.cov, c.n,
         CASE WHEN c.n <= (c.cov->'size_breaks'->>0)::int THEN 0
              WHEN c.n <= (c.cov->'size_breaks'->>1)::int THEN 1
              ELSE 2 END AS idx
  FROM public.inspection_sessions s2
  CROSS JOIN LATERAL (
    SELECT app_private.v5_salary_config_for_org_v1(app_private.v5_salary_org_of_user_v1(s2.user_id))->'coverage_v5' AS cov,
           (SELECT count(*)::int FROM public.rooms r WHERE r.building_id = s2.building_id) AS n
  ) c
  WHERE s2.type = 'FULL' AND s2.status IN ('open', 'presence') AND s2.reqs IS NULL
) x
WHERE s.id = x.id;

-- Mọi đường ghi phiên là hàm SECURITY DEFINER; client chỉ đọc.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.inspection_sessions FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Danh sách việc FULL theo tầng (hàm nội bộ, chỉ gọi từ hàm SECURITY DEFINER)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.v5_full_checklist_v2(
  p_building uuid,
  p_date date,
  p_items_min integer,
  p_random_min integer,
  p_skip text[] DEFAULT '{}'::text[]
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_skip text[] := COALESCE(p_skip, '{}'::text[]);
  v_items jsonb;
  v_random jsonb;
  v_need int;
  v_vacant int;
  v_base date;
BEGIN
  -- Hành lang từng tầng: tầng có phòng đang dùng + tầng khai trong bảng tầng; tên tầng nếu có.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key', 'hanh_lang_t' || fl.n,
           'label', 'Hành lang ' || CASE
             WHEN fl.ten IS NULL THEN 'tầng ' || fl.n
             WHEN fl.ten ~* '^t(ầ|a)ng' THEN fl.ten
             ELSE 'tầng ' || fl.ten END,
           'required', true, 'done', false, 'floor', fl.n, 'kind', 'floor'
         ) ORDER BY fl.n), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT t.n,
           (SELECT NULLIF(btrim(f.name), '') FROM public.floors f
            WHERE f.building_id = p_building AND f.floor_number = t.n
              AND COALESCE(f.status, 'active') = 'active' AND NULLIF(btrim(f.name), '') IS NOT NULL
            ORDER BY f.created_at, f.id LIMIT 1) AS ten
    FROM (
      SELECT r.floor AS n FROM public.rooms r
      WHERE r.building_id = p_building AND r.deleted_at IS NULL AND r.floor > 0
      UNION
      SELECT f.floor_number FROM public.floors f
      WHERE f.building_id = p_building AND COALESCE(f.status, 'active') = 'active' AND f.floor_number > 0
    ) t
  ) fl;

  IF jsonb_array_length(v_items) = 0 THEN
    v_items := jsonb_build_array(jsonb_build_object(
      'key', 'hanh_lang', 'label', 'Hành lang / lối đi chung', 'required', true, 'done', false, 'kind', 'floor'));
  END IF;
  IF NOT ('san_thuong' = ANY (v_skip)) THEN
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'key', 'san_thuong', 'label', 'Sân thượng / mái', 'required', true, 'done', false, 'kind', 'fixed'));
  END IF;
  IF NOT ('nha_xe' = ANY (v_skip)) THEN
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'key', 'nha_xe', 'label', 'Nhà xe / chỗ để xe', 'required', true, 'done', false, 'kind', 'fixed'));
  END IF;

  v_need := GREATEST(COALESCE(p_random_min, 1), COALESCE(p_items_min, 0) - jsonb_array_length(v_items), 0);

  -- Xoay vòng: tuổi = số ngày từ lần cuối mục đó được ✓ trong một phiên FULL đạt TRƯỚC ngày đang xét,
  -- nhân trọng số; lớn nhất lên trước, hoà thì mục trọng số cao rồi md5(toà+ngày+mục). Mục chưa từng kiểm coi như kiểm
  -- lần cuối vào ngày toà bắt đầu dùng danh sách mới (phiên đạt đầu tiên có `kind`), nên tuổi vẫn tăng
  -- theo lịch và không mục nào bị bỏ đói.
  SELECT COALESCE(min(s.session_date), p_date)
  INTO v_base
  FROM public.inspection_sessions s
  WHERE s.building_id = p_building AND s.type = 'FULL' AND s.status = 'passed' AND s.session_date < p_date
    AND jsonb_typeof(s.checklist) = 'array'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.checklist) c WHERE c ? 'kind');

  WITH pool(key, label, weight, legacy) AS (
    VALUES
      ('tu_dien', 'Tủ điện tổng / CB', 2, ARRAY['tu_dien']),
      ('pccc', 'PCCC — bình (tem/kim) + lối thoát', 2, ARRAY['pccc']),
      ('nuoc', 'Nước — bơm/bồn/đồng hồ tổng', 1, ARRAY['nuoc', 'random_may_bom']),
      ('khu_rac', 'Khu rác và vệ sinh chung', 1, ARRAY['khu_rac', 'random_khu_rac']),
      ('camera_wifi', 'Camera và wifi', 1, ARRAY['camera_wifi']),
      ('cua_ra_vao', 'Cửa ra vào / khoá cổng', 1, ARRAY['cua_ra_vao']),
      ('cau_thang', 'Cầu thang chung', 1, ARRAY['cau_thang']),
      ('den_chung', 'Đèn chiếu sáng chung', 1, ARRAY['den_chung']),
      ('khu_phoi', 'Khu phơi đồ', 1, ARRAY['khu_phoi']),
      ('dong_ho_dien', 'Đồng hồ điện từng phòng', 1, ARRAY['dong_ho_dien']),
      ('thoat_nuoc', 'Thoát nước / máng xối', 1, ARRAY['thoat_nuoc']),
      ('bang_thong_bao', 'Bảng nội quy / thông báo chung', 1, ARRAY['bang_thong_bao'])
  ), hist AS (
    SELECT c->>'key' AS key, max(s.session_date) AS last_done
    FROM public.inspection_sessions s
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.checklist) = 'array' THEN s.checklist ELSE '[]'::jsonb END) c
    WHERE s.building_id = p_building AND s.type = 'FULL' AND s.status = 'passed'
      AND s.session_date < p_date AND c->'done' = 'true'::jsonb
    GROUP BY 1
  ), ranked AS (
    SELECT p.key, p.label, p.weight,
           (SELECT max(h.last_done) FROM hist h WHERE h.key = ANY (p.legacy)) AS last_done
    FROM pool p
    WHERE NOT (p.key = ANY (v_skip))
  ), ordered AS (
    SELECT r.key, r.label,
           row_number() OVER (
             ORDER BY (p_date - COALESCE(r.last_done, v_base)) * r.weight DESC, r.weight DESC,
                      md5(p_building::text || p_date::text || r.key)) AS rn
    FROM ranked r
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key', o.key, 'label', o.label, 'required', true, 'done', false, 'random', true, 'kind', 'random'
         ) ORDER BY o.rn), '[]'::jsonb)
  INTO v_random
  FROM ordered o
  WHERE o.rn <= v_need;

  v_items := v_items || v_random;

  SELECT COUNT(*) FILTER (WHERE r.status = 'AVAILABLE')
  INTO v_vacant
  FROM public.rooms r
  WHERE r.building_id = p_building AND r.deleted_at IS NULL;
  IF v_vacant > 0 THEN
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'key', 'phong_trong',
      'label', 'PHÒNG TRỐNG — mở cửa vào trong (' || v_vacant || ' phòng đang chào)',
      'required', true, 'done', false, 'kind', 'vacant'));
  END IF;

  RETURN v_items;
END;
$function$;

REVOKE ALL ON FUNCTION app_private.v5_full_checklist_v2(uuid, date, integer, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.v5_full_checklist_v2(uuid, date, integer, integer, text[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Mức tối thiểu theo cỡ toà
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v5_building_reqs(p_building uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg JSONB := public.get_salary_v5_config();
  v_cov JSONB := COALESCE(v_cfg->'coverage_v5', '{}'::jsonb);
  v_rooms INT;
  v_idx INT;
  v_break0 INT := 9;
  v_break1 INT := 19;
  v_photos INT := (ARRAY[7, 10, 12])[1];
  v_items INT := (ARRAY[7, 10, 12])[1];
  v_minutes NUMERIC := (ARRAY[10, 12, 15])[1];
  v_random INT := 1;
  v_ov JSONB;
  v_override BOOLEAN := false;
  v_skip JSONB := '[]'::jsonb;
BEGIN
  -- Phòng đang có (bỏ phòng đã xoá mềm), cùng cách đếm với danh sách việc.
  SELECT COUNT(*) INTO v_rooms FROM public.rooms WHERE building_id = p_building AND deleted_at IS NULL;
  IF jsonb_typeof(v_cov->'size_breaks'->0) = 'number' THEN v_break0 := (v_cov->'size_breaks'->>0)::numeric::int; END IF;
  IF jsonb_typeof(v_cov->'size_breaks'->1) = 'number' THEN v_break1 := (v_cov->'size_breaks'->>1)::numeric::int; END IF;
  v_idx := CASE WHEN v_rooms <= v_break0 THEN 0 WHEN v_rooms <= v_break1 THEN 1 ELSE 2 END;

  v_photos := (ARRAY[7, 10, 12])[v_idx + 1];
  v_items := (ARRAY[7, 10, 12])[v_idx + 1];
  v_minutes := (ARRAY[10, 12, 15])[v_idx + 1];
  IF jsonb_typeof(v_cov->'photos_min'->v_idx) = 'number' THEN v_photos := (v_cov->'photos_min'->>v_idx)::numeric::int; END IF;
  IF jsonb_typeof(v_cov->'items_min'->v_idx) = 'number' THEN v_items := (v_cov->'items_min'->>v_idx)::numeric::int; END IF;
  IF jsonb_typeof(v_cov->'dwell_min_minutes'->v_idx) = 'number' THEN v_minutes := (v_cov->'dwell_min_minutes'->>v_idx)::numeric; END IF;
  IF jsonb_typeof(v_cov->'random_min') = 'number' THEN v_random := (v_cov->>'random_min')::numeric::int; END IF;

  -- Mức riêng của toà (`building_overrides.<toà>`): khoá nào là số thì thay mức theo cỡ toà, khoá thiếu
  -- hay sai kiểu giữ mức theo cỡ. Chỉ đọc ở đây để danh sách việc, mức chụp lúc mở phiên, chấm phiên và
  -- nâng QUICK lên FULL cùng ra một số. Kẹp [0, 1000] trước khi đổi sang số nguyên; phút vẫn kẹp 15.
  v_ov := v_cov->'building_overrides'->p_building::text;
  IF jsonb_typeof(v_ov) = 'object' THEN
    IF jsonb_typeof(v_ov->'items_min') = 'number' THEN
      v_items := LEAST(GREATEST((v_ov->>'items_min')::numeric, 0), 1000)::int;
      v_override := true;
    END IF;
    IF jsonb_typeof(v_ov->'photos_min') = 'number' THEN
      v_photos := LEAST(GREATEST((v_ov->>'photos_min')::numeric, 0), 1000)::int;
      v_override := true;
    END IF;
    IF jsonb_typeof(v_ov->'dwell_min_minutes') = 'number' THEN
      v_minutes := LEAST(GREATEST((v_ov->>'dwell_min_minutes')::numeric, 0), 1000);
      v_override := true;
    END IF;
    IF jsonb_typeof(v_ov->'skip') = 'array' THEN
      SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) INTO v_skip
      FROM jsonb_array_elements(v_ov->'skip') e WHERE jsonb_typeof(e) = 'string';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'rooms', v_rooms, 'size_idx', v_idx,
    'photos_min', GREATEST(v_photos, 0),
    -- Lời hứa với nhân viên: tối đa 15 phút tại toà kể từ lúc bấm Kiểm tra
    'dwell_min_seconds', LEAST(GREATEST((v_minutes * 60)::int, 0), 900),
    'items_min', GREATEST(v_items, 0),
    'random_min', GREATEST(v_random, 0),
    'override', v_override,
    'skip', v_skip,
    'start_gps_required', COALESCE(jsonb_typeof(v_cov->'full_start_gps_required') = 'boolean'
      AND (v_cov->>'full_start_gps_required')::boolean, false)
  );
END; $function$;

-- ---------------------------------------------------------------------------
-- 4. Danh sách việc theo loại phiên
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.v5_checklist_for_building(p_building uuid, p_date date, p_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_reqs JSONB;
  v_skip TEXT[];
BEGIN
  IF p_type = 'QUICK' THEN
    RETURN jsonb_build_array(
      jsonb_build_object('key','pccc','label','PCCC — bình + lối thoát','required',true,'done',false),
      jsonb_build_object('key','tu_dien','label','Tủ điện tổng','required',true,'done',false)
    );
  END IF;

  -- Mức và mục bỏ của toà đều lấy từ v5_building_reqs (nơi duy nhất đọc `building_overrides`).
  v_reqs := public.v5_building_reqs(p_building);
  v_skip := ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_reqs->'skip', '[]'::jsonb)));

  RETURN app_private.v5_full_checklist_v2(
    p_building, p_date, (v_reqs->>'items_min')::int, (v_reqs->>'random_min')::int, v_skip);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. Bắt đầu / mở lại phiên (thêm vị trí lúc bắt đầu)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.start_inspection(uuid, text, uuid);

CREATE OR REPLACE FUNCTION public.start_inspection(
  p_building uuid,
  p_type text DEFAULT 'FULL'::text,
  p_paired_income_expense_id uuid DEFAULT NULL::uuid,
  p_lat double precision DEFAULT NULL::double precision,
  p_lng double precision DEFAULT NULL::double precision,
  p_accuracy_m double precision DEFAULT NULL::double precision,
  p_gps_state text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_today DATE := public.vn_local_date(now());
  v_sess public.inspection_sessions;
  v_found BOOLEAN;
  v_reqs JSONB;
  v_checklist JSONB;
  v_b public.buildings;
  v_radius INT;
  v_lat DOUBLE PRECISION;
  v_lng DOUBLE PRECISION;
  v_acc REAL;
  v_dist INT;
  v_geo TEXT;
  v_enforce BOOLEAN;
  v_items_required INT;
  v_items_core INT;
  v_first_ok TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập'; END IF;
  IF p_type NOT IN ('FULL','QUICK') THEN RAISE EXCEPTION 'type không hợp lệ'; END IF;
  IF NOT COALESCE(public.can_access_building(p_building), false) THEN
    RAISE EXCEPTION 'Không có quyền truy cập tòa nhà'
      USING ERRCODE = '42501';
  END IF;
  IF p_paired_income_expense_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.income_expenses ie
    WHERE ie.id = p_paired_income_expense_id
      AND ie.deleted_at IS NULL
      AND ie.building_id = p_building
      AND ie.collect_geofence_status = 'ok'
      AND (ie.user_id = v_uid OR public.is_admin())
  ) THEN
    RAISE EXCEPTION 'Phiếu thu ghép không hợp lệ'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('v5_insp' || v_uid::text || p_building::text || v_today::text));

  -- RESUME đúng phiên đang dở cùng ngày cùng toà (open/presence) — không tạo phiên mới
  SELECT * INTO v_sess FROM public.inspection_sessions
  WHERE user_id = v_uid AND building_id = p_building AND session_date = v_today
    AND status IN ('open','presence')
    AND (type = p_type OR p_type = 'FULL')  -- "Nâng cấp lên FULL": resume phiên QUICK thành FULL
  ORDER BY started_at DESC LIMIT 1;
  v_found := FOUND;

  -- Vị trí chỉ xét khi MỞ phiên FULL mới hoặc NÂNG QUICK lên FULL. Phiên FULL dở mở lại như cũ.
  IF p_type = 'FULL' AND (NOT v_found OR v_sess.type = 'QUICK') THEN
    v_reqs := public.v5_building_reqs(p_building);
    v_enforce := COALESCE((v_reqs->>'start_gps_required')::boolean, false);
    SELECT * INTO v_b FROM public.buildings WHERE id = p_building;
    v_radius := COALESCE((public.get_acceptance_geofence_config()->>'radius_m')::int, 70);
    IF p_lat IS NOT NULL AND p_lng IS NOT NULL
       AND p_lat BETWEEN -90 AND 90 AND p_lng BETWEEN -180 AND 180
       AND NOT (p_lat = 0 AND p_lng = 0)
       AND (p_accuracy_m IS NULL OR p_accuracy_m >= 0) THEN
      v_lat := p_lat;
      v_lng := p_lng;
      v_acc := p_accuracy_m;
    END IF;

    IF v_b.latitude IS NULL OR v_b.longitude IS NULL THEN
      v_geo := 'no_coords'; -- toà chưa gắn toạ độ: cho bắt đầu, ghi dấu chưa kiểm được vị trí
    ELSIF v_lat IS NULL THEN
      v_geo := CASE WHEN p_gps_state IS NULL THEN 'not_sent' ELSE 'no_gps' END;
    ELSE
      v_dist := public.v5_distance_m(v_lat, v_lng, v_b.latitude, v_b.longitude);
      v_geo := CASE WHEN v_dist <= v_radius THEN 'ok' ELSE 'out_of_range' END;
    END IF;

    IF v_enforce AND v_geo IN ('not_sent', 'no_gps', 'out_of_range') THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0001',
        MESSAGE = CASE v_geo
          WHEN 'out_of_range' THEN format(
            'Bạn đang cách toà %s m. Cần đứng trong %s m quanh toà mới bắt đầu kiểm tra FULL được.', v_dist, v_radius)
          WHEN 'no_gps' THEN
            'Chưa lấy được vị trí. Bật định vị cho trình duyệt, ra chỗ thoáng rồi bấm Thử lại.'
          ELSE 'Tải lại ứng dụng rồi bấm Bắt đầu lại: bản đang mở chưa gửi vị trí khi bắt đầu kiểm tra FULL.'
        END,
        DETAIL = jsonb_build_object('reason', v_geo, 'distance_m', v_dist, 'radius_m', v_radius,
          'accuracy_m', round(v_acc::numeric))::text,
        HINT = 'full_start_location';
    END IF;

    v_checklist := public.v5_checklist_for_building(p_building, v_today, 'FULL');
    SELECT count(*) FILTER (WHERE c->'required' = 'true'::jsonb),
           count(*) FILTER (WHERE c->>'kind' IN ('floor', 'fixed', 'random'))
    INTO v_items_required, v_items_core
    FROM jsonb_array_elements(v_checklist) c;
    v_reqs := v_reqs || jsonb_build_object(
      -- Mục nào ✓ cũng phải có ảnh: số ảnh không nhỏ hơn số mục bắt buộc thực tế.
      'photos_min', GREATEST((v_reqs->>'photos_min')::int, v_items_required),
      'items_required', v_items_required,
      'items_core', v_items_core,
      'random_count', (SELECT count(*) FROM jsonb_array_elements(v_checklist) c WHERE c->>'kind' = 'random'),
      'items_short', GREATEST((v_reqs->>'items_min')::int - v_items_core, 0),
      'rules', 'floors_v1'
    );

    IF v_found THEN
      -- Nâng QUICK → FULL. Khi cờ vị trí bật: phiên QUICK có thể đã mở từ xa nên giờ bắt đầu dời về ảnh
      -- trong bán kính đầu tiên của phiên (không có thì lúc nâng); toà chưa có toạ độ giữ giờ cũ.
      IF v_enforce AND v_geo = 'ok' THEN
        SELECT min(ph.created_at) INTO v_first_ok
        FROM public.inspection_photos ph
        WHERE ph.session_id = v_sess.id AND ph.geofence_status = 'ok';
      END IF;
      UPDATE public.inspection_sessions
      SET type = 'FULL', checklist = v_checklist, reqs = v_reqs,
          paired_income_expense_id = COALESCE(p_paired_income_expense_id, paired_income_expense_id),
          started_at = CASE WHEN v_enforce AND v_geo = 'ok' THEN COALESCE(v_first_ok, now()) ELSE started_at END,
          dwell_seconds = CASE WHEN v_enforce AND v_geo = 'ok' THEN 0 ELSE dwell_seconds END,
          start_lat = v_lat, start_lng = v_lng, start_accuracy_m = v_acc, start_distance_m = v_dist,
          start_geofence_status = v_geo, start_checked_at = now(),
          status = 'open', updated_at = now()
      WHERE id = v_sess.id RETURNING * INTO v_sess;
    ELSE
      INSERT INTO public.inspection_sessions
        (user_id, building_id, type, session_date, checklist, paired_income_expense_id,
         random_item_key, reqs, start_lat, start_lng, start_accuracy_m, start_distance_m,
         start_geofence_status, start_checked_at)
      VALUES (v_uid, p_building, 'FULL', v_today, v_checklist, p_paired_income_expense_id,
              NULL, v_reqs, v_lat, v_lng, v_acc, v_dist, v_geo, now())
      RETURNING * INTO v_sess;
    END IF;
  ELSIF v_found THEN
    IF p_paired_income_expense_id IS NOT NULL AND v_sess.paired_income_expense_id IS NULL THEN
      UPDATE public.inspection_sessions SET paired_income_expense_id = p_paired_income_expense_id,
          status = 'open', updated_at = now()
      WHERE id = v_sess.id RETURNING * INTO v_sess;
    ELSIF v_sess.status = 'presence' THEN
      UPDATE public.inspection_sessions SET status = 'open', updated_at = now()
      WHERE id = v_sess.id RETURNING * INTO v_sess;
    END IF;
  ELSE
    INSERT INTO public.inspection_sessions
      (user_id, building_id, type, session_date, checklist, paired_income_expense_id,
       random_item_key)
    VALUES (v_uid, p_building, p_type, v_today,
            public.v5_checklist_for_building(p_building, v_today, p_type),
            p_paired_income_expense_id,
            NULL)
    RETURNING * INTO v_sess;
  END IF;

  v_reqs := COALESCE(CASE WHEN v_sess.type = 'FULL' THEN v_sess.reqs END, public.v5_building_reqs(p_building));
  RETURN jsonb_build_object(
    'session_id', v_sess.id, 'type', v_sess.type, 'status', v_sess.status,
    'session_date', v_sess.session_date, 'checklist', v_sess.checklist,
    'reqs', v_reqs, 'photos_count', v_sess.photos_count, 'dwell_seconds', v_sess.dwell_seconds,
    'started_at', v_sess.started_at,
    'start_check', CASE WHEN v_sess.start_geofence_status IS NOT NULL THEN jsonb_build_object(
      'status', v_sess.start_geofence_status, 'distance_m', v_sess.start_distance_m,
      'accuracy_m', round(v_sess.start_accuracy_m::numeric),
      'enforced', COALESCE((v_reqs->>'start_gps_required')::boolean, false)) END,
    'slot_counts', COALESCE(
      (SELECT jsonb_object_agg(t.slot, t.n)
       FROM (SELECT slot, COUNT(*)::int AS n FROM public.inspection_photos
             WHERE session_id = v_sess.id GROUP BY slot) t),
      '{}'::jsonb)
  );
EXCEPTION WHEN OTHERS THEN
  -- Ghi nhật ký lỗi không được che lỗi gốc: người dùng nhiều công ty làm trigger tự điền tổ chức
  -- của salary_award_errors báo 23502, thay mất câu hướng dẫn vị trí.
  BEGIN
    INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
    VALUES (v_uid, 'start_inspection', p_building, SQLERRM, jsonb_build_object('type', p_type));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RAISE;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Ảnh: chỉ nhận ảnh của đúng mục trong danh sách việc của phiên, nằm trong thư mục
--    `<người gọi>/inspections/<phiên>/` và chưa nộp lần nào; khoảng ảnh tính từ giờ bắt đầu
--    của phiên (phiên nâng QUICK → FULL đã dời giờ bắt đầu). Từ chối trả `accepted:false` như ảnh
--    trùng, web đang chạy đã hiện thông báo cho trường hợp này.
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

  INSERT INTO public.inspection_photos (session_id, slot, storage_path, sha256_hash, exif_time, lat, lng, distance_m, geofence_status)
  VALUES (p_session, p_slot, p_storage_path, p_sha256, COALESCE(p_exif_time, now()), p_lat, p_lng, v_dist, v_status)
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

-- ---------------------------------------------------------------------------
-- 7. Chấm phiên theo mức tối thiểu đã chụp lúc mở
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_inspection(p_session uuid, p_condition_note text DEFAULT 'OK'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_sess public.inspection_sessions;
  v_reqs JSONB;
  v_strict BOOLEAN;
  v_missing TEXT[] := '{}';
  v_dwell_total INT;
  v_photos_ok INT;
  v_geo_ok BOOLEAN;
  v_pass BOOLEAN;
  v_tick JSONB := NULL;
  v_spawned UUID := NULL;
  v_pending_b BOOLEAN := false;
  it JSONB;
BEGIN
  SELECT * INTO v_sess FROM public.inspection_sessions WHERE id = p_session;
  IF NOT FOUND OR v_sess.user_id <> v_uid THEN RAISE EXCEPTION 'Phiên không hợp lệ'; END IF;
  IF v_sess.status NOT IN ('open','presence') THEN
    RETURN jsonb_build_object('status', v_sess.status, 'message', 'Phiên đã đóng trước đó');
  END IF;
  -- Ân hạn qua nửa đêm (20260720190000): phiên bắt đầu 23:50 hoàn thành 00:10 KHÔNG
  -- được rơi vào khoảng trống. Ngày công tính theo session_date (ngày nhân viên
  -- thực sự có mặt), miễn là chưa quá 4 giờ kể từ lúc bắt đầu.
  IF v_sess.session_date <> public.vn_local_date(now())
     AND now() - v_sess.started_at > INTERVAL '4 hours' THEN
    UPDATE public.inspection_sessions SET status='expired', ended_at=now(), updated_at=now() WHERE id = p_session;
    RETURN jsonb_build_object('status','expired','message','Phiên đã quá hạn — hôm nay là cơ hội mới');
  END IF;

  -- Chấm theo mức đã chụp lúc mở phiên; phiên chưa có bản chụp dùng mức hiện hành như trước.
  v_reqs := COALESCE(CASE WHEN v_sess.type = 'FULL' THEN v_sess.reqs END, public.v5_building_reqs(v_sess.building_id));
  v_strict := v_sess.type = 'FULL' AND COALESCE((v_sess.reqs->>'start_gps_required')::boolean, false);

  -- Chốt dwell phiên hiện tại = now - started_at (cap 900s) — đồng hồ thật, không cần chụp thêm ảnh
  UPDATE public.inspection_sessions SET
    dwell_seconds = GREATEST(dwell_seconds, LEAST(EXTRACT(EPOCH FROM (now() - started_at))::int, 900)),
    updated_at = now()
  WHERE id = p_session;

  -- Σ dwell các phiên CÙNG NGÀY CÙNG TOÀ (C1 — cộng dồn), mỗi phiên cap 900s. Khi phiên mở lúc cờ vị
  -- trí bật: phiên chưa xác minh vị trí lúc bắt đầu (QUICK, phiên cũ) chỉ tính khoảng ảnh trong bán kính.
  SELECT COALESCE(SUM(LEAST(CASE
           WHEN NOT v_strict OR s.start_geofence_status IN ('ok', 'no_coords') THEN GREATEST(s.dwell_seconds,
             COALESCE(EXTRACT(EPOCH FROM (COALESCE(s.ended_at, now()) - s.started_at))::int, 0))
           ELSE COALESCE((SELECT EXTRACT(EPOCH FROM (max(ph.created_at) - min(ph.created_at)))::int
                          FROM public.inspection_photos ph
                          WHERE ph.session_id = s.id AND ph.geofence_status = 'ok'), 0)
         END, 900)), 0)
  INTO v_dwell_total
  FROM public.inspection_sessions s
  WHERE s.user_id = v_uid AND s.building_id = v_sess.building_id AND s.session_date = v_sess.session_date;

  SELECT COUNT(*) INTO v_photos_ok FROM public.inspection_photos WHERE session_id = p_session;
  SELECT EXISTS (SELECT 1 FROM public.inspection_photos WHERE session_id = p_session AND geofence_status = 'ok')
    INTO v_geo_ok;

  IF v_sess.type = 'QUICK' THEN
    v_pass := v_photos_ok >= 2 AND v_geo_ok;
    IF NOT v_pass THEN
      IF v_photos_ok < 2 THEN v_missing := array_append(v_missing, 'Còn ' || (2 - v_photos_ok) || ' ảnh nữa'); END IF;
      IF NOT v_geo_ok THEN v_missing := array_append(v_missing, 'Cần ≥1 ảnh trong bán kính toà'); END IF;
    END IF;
  ELSE
    -- Mỗi mục bắt buộc (từng tầng, sân thượng, nhà xe, mục ngẫu nhiên, phòng trống) phải đã đánh dấu
    -- xong VÀ có ít nhất 1 ảnh của chính mục đó trong phiên, chụp từ giờ bắt đầu của phiên.
    FOR it IN SELECT * FROM jsonb_array_elements(v_sess.checklist) LOOP
      IF (it->>'required')::boolean AND (
           NOT COALESCE((it->>'done')::boolean, false)
           OR NOT EXISTS (SELECT 1 FROM public.inspection_photos ph
                          WHERE ph.session_id = p_session AND ph.slot = it->>'key'
                            AND ph.created_at >= v_sess.started_at)) THEN
        v_missing := array_append(v_missing, it->>'label');
      END IF;
    END LOOP;
    IF v_photos_ok < (v_reqs->>'photos_min')::int THEN
      v_missing := array_append(v_missing, 'Còn ' || ((v_reqs->>'photos_min')::int - v_photos_ok) || ' ảnh nữa');
    END IF;
    IF v_dwell_total < (v_reqs->>'dwell_min_seconds')::int THEN
      v_missing := array_append(v_missing,
        'Ở lại thêm ' || CEIL(((v_reqs->>'dwell_min_seconds')::int - v_dwell_total) / 60.0) || ' phút nữa');
    END IF;
    IF NOT v_geo_ok THEN v_missing := array_append(v_missing, 'Cần ≥1 ảnh trong bán kính toà'); END IF;
    v_pass := COALESCE(array_length(v_missing, 1), 0) = 0;
  END IF;

  IF v_pass AND v_sess.type = 'FULL' AND p_condition_note IS NOT NULL AND p_condition_note <> 'OK' THEN
    INSERT INTO public.jobs (user_id, title, description, building_id, status, priority, assignee_id)
    VALUES (v_uid, 'Sửa chữa từ kiểm tra nhà', p_condition_note, v_sess.building_id, 'IN_PROGRESS', 'NORMAL', v_uid)
    RETURNING id INTO v_spawned;
  END IF;

  IF v_pass THEN
    UPDATE public.inspection_sessions SET
      status = CASE WHEN type = 'FULL' THEN 'passed' ELSE 'quick_done' END,
      condition_note = p_condition_note, spawned_job_id = v_spawned,
      ended_at = now(), fail_reasons = NULL, updated_at = now()
    WHERE id = p_session;

    IF v_sess.type = 'FULL' THEN
      v_tick := public.v5_tick_attendance(v_uid, v_sess.session_date, 'FULL', p_session, NULL);
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM public.salary_attendance_day sad
        WHERE sad.user_id = v_uid AND sad.work_date = v_sess.session_date AND sad.status = 'pending_check'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(sad.evidence) e
                      WHERE e->>'kind' = 'pending_check' AND e->>'building_id' = v_sess.building_id::text)
      ) INTO v_pending_b;
      IF v_pending_b THEN
        v_tick := public.v5_tick_attendance(v_uid, v_sess.session_date, 'PAYMENT', p_session, 'check-sau-thu-tiền');
      END IF;
    END IF;

    RETURN jsonb_build_object('status', CASE WHEN v_sess.type='FULL' THEN 'passed' ELSE 'quick_done' END,
                              'spawned_job_id', v_spawned, 'tick', v_tick,
                              'dwell_total_seconds', v_dwell_total);
  ELSE
    UPDATE public.inspection_sessions SET
      status = 'presence',
      condition_note = p_condition_note, fail_reasons = v_missing, updated_at = now()
    WHERE id = p_session;
    RETURN jsonb_build_object('status', 'presence', 'missing', to_jsonb(v_missing),
      'message', 'Còn ' || COALESCE(array_length(v_missing,1),0) || ' mục nữa là đủ công hôm nay',
      'dwell_total_seconds', v_dwell_total);
  END IF;
EXCEPTION WHEN OTHERS THEN
  INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
  VALUES (v_uid, 'complete_inspection', p_session, SQLERRM, NULL);
  RAISE;
END; $function$;

-- ACL: giữ như bản production (không PUBLIC/anon); hàm danh sách việc chỉ gọi nội bộ.
REVOKE ALL ON FUNCTION public.start_inspection(uuid, text, uuid, double precision, double precision, double precision, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_inspection(uuid, text, uuid, double precision, double precision, double precision, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.v5_building_reqs(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.v5_building_reqs(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.v5_checklist_for_building(uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v5_checklist_for_building(uuid, date, text) TO service_role;
REVOKE ALL ON FUNCTION public.complete_inspection(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_inspection(uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_inspection_photo(uuid, text, text, text, numeric, numeric, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_inspection_photo(uuid, text, text, text, numeric, numeric, timestamp with time zone) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Cấu hình: mức chủ chốt 17/12, cờ chặn vị trí TẮT. Chỉ ghi khi chưa có `items_min` (chạy lại không đổi).
--    Mức riêng chủ chốt 18/12 cho 481NVK (một tầng, không sân thượng, không nhà xe): hành lang tầng + 2 mục
--    ngẫu nhiên = 3 việc, 3 ảnh; số phút theo cỡ toà. Tìm toà theo tên trong đúng công ty của bộ luật (không
--    ghi cứng mã toà production vào repo), chỉ đặt khi khớp đúng MỘT toà đang dùng; gộp vào `building_overrides`
--    sẵn có, không đụng toà khác. Cùng một lần tăng `config_version` và một dòng nhật ký với mức chung.
-- ---------------------------------------------------------------------------
UPDATE public.salary_bonus_rules r
SET rules = jsonb_set(
      jsonb_set(
        jsonb_set(r.rules, '{coverage_v5}', (r.rules->'coverage_v5') || p.patch),
        '{system_v5,audit}',
        (SELECT COALESCE(jsonb_agg(e ORDER BY i), '[]'::jsonb) FROM (
           SELECT e, i FROM jsonb_array_elements(
             COALESCE(r.rules->'system_v5'->'audit', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
               'at', now(), 'by', NULL, 'source', 'migration 20261217163902_kiem_tra_nha_theo_tang',
               'patch', jsonb_build_object('coverage_v5', p.patch), 'money_effective', NULL))
           ) WITH ORDINALITY t(e, i)
           ORDER BY i DESC LIMIT 50) last50)
      ),
      '{system_v5,config_version}',
      to_jsonb(COALESCE((r.rules->'system_v5'->>'config_version')::int, 1) + 1)
    ),
    updated_at = now()
FROM (
  SELECT r2.id,
         jsonb_build_object(
           'size_breaks', jsonb_build_array(9, 19),
           'dwell_min_minutes', jsonb_build_array(10, 12, 15),
           'photos_min', jsonb_build_array(7, 10, 12),
           'items_min', jsonb_build_array(7, 10, 12),
           'random_min', 1,
           'full_start_gps_required', false
         ) || CASE WHEN t.building_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
           'building_overrides', t.overrides || jsonb_build_object(t.building_id::text,
             t.current || jsonb_build_object(
               'items_min', 3,
               'photos_min', 3,
               'skip', (SELECT jsonb_agg(DISTINCT k ORDER BY k) FROM (
                 SELECT e #>> '{}' AS k
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.current->'skip') = 'array'
                   THEN t.current->'skip' ELSE '[]'::jsonb END) e
                 WHERE jsonb_typeof(e) = 'string'
                 UNION SELECT unnest(ARRAY['san_thuong', 'nha_xe'])) ks)))) END AS patch
  FROM public.salary_bonus_rules r2
  LEFT JOIN LATERAL (
    SELECT o.building_id,
           CASE WHEN jsonb_typeof(r2.rules->'coverage_v5'->'building_overrides') = 'object'
             THEN r2.rules->'coverage_v5'->'building_overrides' ELSE '{}'::jsonb END AS overrides,
           CASE WHEN jsonb_typeof(r2.rules->'coverage_v5'->'building_overrides'->o.building_id::text) = 'object'
             THEN r2.rules->'coverage_v5'->'building_overrides'->o.building_id::text ELSE '{}'::jsonb END AS current
    FROM (
      SELECT (array_agg(b.id))[1] AS building_id
      FROM public.buildings b
      WHERE b.organization_id = r2.organization_id
        AND b.deleted_at IS NULL
        AND upper(regexp_replace(b.name, '\s', '', 'g')) = '481NVK'
      HAVING count(*) = 1
    ) o
  ) t ON true
) p
WHERE p.id = r.id
  AND r.rules ? 'system_v5'
  AND jsonb_typeof(r.rules->'coverage_v5') = 'object'
  AND NOT (r.rules->'coverage_v5' ? 'items_min');

COMMIT;
