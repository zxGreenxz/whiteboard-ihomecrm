-- Đồng hồ điện nước của toà: tự điền công ty khi thêm dòng, và điền cho các dòng đang thiếu.
--
-- TRIỆU CHỨNG: gate measure-org-leak đỏ trên main 22/12/2026 (run 50959283824): 2 dòng building_utility_accounts
--   có organization_id NULL, sinh ngày 21/12 khi người dùng lưu mã điện và mã nước cho một toà mới.
-- GỐC: màn điện nước gọi save_utility_account, hàm này chèn dòng mà không khai organization_id. Các bảng con khác của
--   toà (meters, building_fee_accounts…) có trigger autofill_org_strict điền giúp, bảng này bị bỏ sót. Từ 08/07 tới
--   21/12 không ai thêm đồng hồ mới nên chỗ hở không lộ ra.
-- PHẠM VI: chỉ thêm trigger và điền nhãn. Không đổi hàm, RLS, quyền hay cột nào khác.
-- LÙI LẠI: DROP TRIGGER trg_autofill_org_strict; nhãn đã điền bằng đúng công ty của toà nên giữ nguyên được.
--   updated_at của dòng được điền đổi thành giờ áp; không nơi nào đọc cột này.
-- CHẠY LẠI: vô hại (DROP IF EXISTS + CREATE; UPDATE chỉ lọc dòng NULL; phần thử tự lùi).

DO $requires$
BEGIN
  IF to_regclass('public.building_utility_accounts') IS NULL
     OR to_regprocedure('app_private.autofill_org_strict()') IS NULL THEN
    RAISE EXCEPTION 'dong_ho_toa_tu_dien_cong_ty: thiếu bảng hoặc app_private.autofill_org_strict()'
      USING ERRCODE = '55000';
  END IF;
END
$requires$;

-- 1. Đóng đường sinh dòng thiếu trước, để không dòng nào lọt vào giữa hai bước.
DROP TRIGGER IF EXISTS trg_autofill_org_strict ON public.building_utility_accounts;
CREATE TRIGGER trg_autofill_org_strict
  BEFORE INSERT ON public.building_utility_accounts
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();

-- 2. Điền công ty của toà cho dòng đang thiếu.
UPDATE public.building_utility_accounts a
   SET organization_id = b.organization_id
  FROM public.buildings b
 WHERE b.id = a.building_id
   AND a.organization_id IS NULL
   AND b.organization_id IS NOT NULL;

-- 3. Kiểm: mọi dòng mang đúng công ty của toà, và dòng thêm mới thật sự được điền (thử trên toà của công ty DEMO rồi lùi lại).
DO $verify$
DECLARE
  c_demo     constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  v_building uuid;
  v_user     uuid;
  v_org      uuid;
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.building_utility_accounts a
      JOIN public.buildings b ON b.id = a.building_id
     WHERE a.organization_id IS NULL OR a.organization_id IS DISTINCT FROM b.organization_id
  ) THEN
    RAISE EXCEPTION 'dong_ho_toa_tu_dien_cong_ty: còn dòng thiếu công ty hoặc lệch công ty của toà';
  END IF;

  SELECT b.id, b.user_id INTO v_building, v_user
    FROM public.buildings b
   WHERE b.organization_id = c_demo AND b.deleted_at IS NULL AND b.user_id IS NOT NULL
   ORDER BY b.id
   LIMIT 1;
  IF v_building IS NULL THEN
    RAISE NOTICE 'dong_ho_toa_tu_dien_cong_ty: không có toà DEMO nên bỏ qua phần thử thêm dòng';
    RETURN;
  END IF;

  -- Khối con luôn kết thúc bằng lỗi nên dòng thử không ở lại; biến v_org vẫn giữ giá trị trigger đã điền.
  BEGIN
    INSERT INTO public.building_utility_accounts (building_id, utility_type, user_id)
    VALUES (v_building, 'WATER', v_user)
    RETURNING organization_id INTO v_org;
    RAISE EXCEPTION 'THU_XONG';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'THU_XONG' THEN RAISE; END IF;
  END;

  IF v_org IS DISTINCT FROM c_demo THEN
    RAISE EXCEPTION 'dong_ho_toa_tu_dien_cong_ty: dòng thêm mới không được điền công ty (nhận %)', v_org;
  END IF;
END
$verify$;
