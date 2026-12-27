-- =====================================================================
-- Camera: ghi kết quả của nhiều đầu ghi trong MỘT lần gọi.
--
-- VÌ SAO
--   Chương trình camera gọi network_center_worker_camera_ingest_v1 một lần cho mỗi đầu ghi mỗi phút: 7 đầu ghi là
--   khoảng 10.000 lệnh một ngày (đo ở nhật ký edge production, 10:00–22:00 ngày 22/12/2026: 4.991 lệnh trong 12 giờ).
--
-- LÀM GÌ
--   Thêm public.network_center_worker_camera_ingest_batch_v1(digest, mảng). Mỗi phần tử đi qua ĐÚNG hàm v1 đang chạy,
--   trong một giao dịch con riêng, nên giữ nguyên phép kiểm, quyền theo toà, chống ghi trùng và sự kiện chuyển trạng thái:
--     · một phần tử lỗi chỉ lùi phần tử đó; các đầu ghi khác vẫn ghi. Kết quả trả về theo đúng thứ tự gửi lên;
--     · phần tử sau của CÙNG đầu ghi đã lỗi bị bỏ qua (SKIPPED_AFTER_FAILURE). Ghi nó trước sẽ làm phần tử lỗi thành
--       «cũ» ở lần gửi lại, và mất sự kiện chuyển trạng thái của phần tử đó. v1 cũng dừng ở lỗi đầu tiên như vậy;
--     · khoá worker sai hoặc vừa bị thu hồi (28000) làm hỏng CẢ lô: không phần tử nào được ghi.
--   Đầu ghi được xử lý theo thứ tự id, là thứ tự lượt chấm cảnh báo cũng dùng, nên hai bên không chờ chéo nhau. Một
--   đầu ghi đang bị khoá thì chờ tối đa 2 giây rồi tính là lỗi của riêng nó, không kéo cả lô quá hạn câu lệnh.
--   Lô giữ dòng worker tới khi xong, nên chạy đè lên một lô khác (đổi bản, gửi lại sau rớt mạng) hoặc lượt đăng ký đầu
--   ghi thì vẫn có thể khoá chéo (40P01). Khi đó cũng chỉ một phần tử bị trả lại; bằng chứng còn ở máy gửi và được gửi lại.
--
-- KHÔNG ĐỔI
--   Hàm v1 giữ nguyên thân và quyền: worker bản cũ vẫn gọi được. Không đụng bảng, dữ liệu hay cảnh báo.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $kiem_truoc$
BEGIN
  IF to_regprocedure('public.network_center_worker_camera_ingest_v1(text,jsonb)') IS NULL
     OR to_regprocedure('app_private.network_center_authenticate_worker_v2(text)') IS NULL THEN
    RAISE EXCEPTION 'Thiếu hàm ghi camera v1 hoặc hàm xác thực worker' USING ERRCODE = '55000';
  END IF;
END
$kiem_truoc$;

CREATE OR REPLACE FUNCTION public.network_center_worker_camera_ingest_batch_v1(p_credential_digest text, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog' SET lock_timeout TO '2s'
AS $fn$
DECLARE
  item jsonb; outcome jsonb; results jsonb[] := '{}'::jsonb[]; place bigint;
  recorder text; failed text[] := '{}'::text[];
BEGIN
  -- Authenticate before looking at the payload, outside every per-item subtransaction.
  PERFORM 1 FROM app_private.network_center_authenticate_worker_v2(p_credential_digest);
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR octet_length(p_items::text) > 1200000 THEN
    RAISE EXCEPTION 'Invalid camera batch' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid camera batch size' USING ERRCODE = '22023';
  END IF;
  -- v1 locks a recorder and keeps it locked until the batch ends. One fixed order across recorders, the one the alert
  -- evaluator uses; within a recorder the order sent is kept. Answers go back in the order sent. A deadlock with an
  -- overlapping batch is still possible through the worker row, and costs one item, which is sent again.
  FOR item, place, recorder IN
    SELECT i.value, i.position, lower(i.value ->> 'recorderId') FROM jsonb_array_elements(p_items) WITH ORDINALITY i(value, position)
     ORDER BY lower(i.value ->> 'recorderId') COLLATE "C", i.position
  LOOP
    IF recorder = ANY (failed) THEN
      results[place] := jsonb_build_object('accepted', false, 'code', 'SKIPPED_AFTER_FAILURE');
      CONTINUE;
    END IF;
    BEGIN
      outcome := public.network_center_worker_camera_ingest_v1(p_credential_digest, item);
    EXCEPTION
      -- A credential revoked half way is not one recorder's problem: nothing of this batch is kept.
      WHEN invalid_authorization_specification THEN RAISE;
      WHEN OTHERS THEN
        outcome := jsonb_build_object('accepted', false, 'code', SQLSTATE);
        IF recorder IS NOT NULL THEN failed := failed || recorder; END IF;
    END;
    results[place] := outcome;
  END LOOP;
  RETURN jsonb_build_object('results', to_jsonb(results));
END;
$fn$;

REVOKE ALL ON FUNCTION public.network_center_worker_camera_ingest_batch_v1(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.network_center_worker_camera_ingest_batch_v1(text, jsonb) TO service_role;

DO $kiem_sau$
DECLARE f record;
BEGIN
  SELECT p.prosecdef AS bao_mat, p.proconfig::text AS cau_hinh,
         (SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END, ',' ORDER BY a.grantee)
            FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
           WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) AS quyen
    INTO f FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.network_center_worker_camera_ingest_batch_v1(text,jsonb)');
  IF NOT FOUND OR NOT f.bao_mat OR f.cau_hinh IS DISTINCT FROM '{search_path=pg_catalog,lock_timeout=2s}' OR f.quyen IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Hàm ghi camera theo lô lệch SECURITY / cấu hình / quyền (%, %)', f.cau_hinh, f.quyen USING ERRCODE = '55000';
  END IF;
END
$kiem_sau$;

NOTIFY pgrst, 'reload schema';
COMMIT;
