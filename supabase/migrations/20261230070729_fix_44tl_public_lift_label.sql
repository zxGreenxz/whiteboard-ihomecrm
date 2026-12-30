-- Sale Phòng: 44TL có thang máy. Đồng bộ nhãn địa chỉ với cấu hình tòa.
-- Idempotent and scoped to the verified 44TL production row.
UPDATE public.buildings
   SET public_lift_type = 'Thang máy'
 WHERE id = 'd6610998-457c-4b9c-8016-073fd0f827fe'::uuid
   AND name = '44TL'
   AND code = '44TL'
   AND is_virtual = false
   AND deleted_at IS NULL
   AND public_lift_type IS DISTINCT FROM 'Thang máy';

DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
    FROM public.buildings
   WHERE id = 'd6610998-457c-4b9c-8016-073fd0f827fe'::uuid
     AND name = '44TL'
     AND code = '44TL'
     AND is_virtual = false
     AND deleted_at IS NULL
     AND public_lift_type = 'Thang máy';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Không xác nhận được nhãn thang máy của 44TL (count=%)', v_count;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
