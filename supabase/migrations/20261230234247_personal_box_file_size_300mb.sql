-- =============================================================================
-- Nâng giới hạn mỗi tệp của kho lưu trữ cá nhân lên 300 MiB.
-- Migration tạo bucket ban đầu giữ nguyên vì lịch sử migration đã bất biến.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

UPDATE storage.buckets
   SET public = false,
       file_size_limit = 314572800
 WHERE id = 'personal-box';

DO $verify$
DECLARE
  v_limit bigint;
  v_public boolean;
BEGIN
  SELECT file_size_limit, public
    INTO v_limit, v_public
    FROM storage.buckets
   WHERE id = 'personal-box';

  IF NOT FOUND OR v_public OR v_limit IS DISTINCT FROM 314572800::bigint THEN
    RAISE EXCEPTION 'Bucket personal-box phải riêng tư và giới hạn đúng 300 MiB (314572800 byte)'
      USING ERRCODE = 'XX000';
  END IF;
END
$verify$;

COMMIT;