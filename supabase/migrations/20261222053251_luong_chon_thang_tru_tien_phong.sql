-- Bảng lương quản lý: chọn lương tháng T trừ tiền phòng của tháng nào (tháng kế hay cùng tháng).
--
-- VÌ SAO: từ 06/2026 web trừ cứng hoá đơn phòng của tháng T+1 (lương T11 trả trong tháng 12 nên trừ phòng T12). Quy tắc nằm
--   trong mã, không hiện ở cấu hình và không đổi được cho từng người.
-- LÀM GÌ:
--   1. manager_salary_config.rent_month_offset: 1 = tháng kế (mặc định, đúng cách đang chạy), 0 = cùng tháng.
--   2. salary_monthly.rent_month_offset: cách trừ đã dùng khi kỳ được CHỐT hoặc được TRẢ. Lần trả sau của kỳ đó cấn vào đúng
--      tháng cũ, kể cả khi cấu hình đổi. NULL = kỳ chưa chốt và chưa trả, hoặc chốt/trả trước file này (luôn là tháng kế).
--   3. Trigger ghi cột 2 khi kỳ được chốt hoặc gắn phiếu chi lương, xoá khi mở chốt mà chưa trả. Đặt ở trigger để mọi đường
--      ghi đều đi qua (lock_salary_month_v1/v2, salary_payout_v1, accrue_salary_paid_on_approve, đường ghi cũ của web).
-- PHẠM VI: không đổi số tiền, hàm chốt, hàm trả lương, RLS hay quyền nào. Không ghi dòng dữ liệu nào.
-- THỨ TỰ: áp file này TRƯỚC khi web mới lên (web mới lưu cấu hình có ghi cột 1).
-- LÙI LẠI: lùi web trước, rồi DROP TRIGGER zz_salary_monthly_rent_month_offset, DROP FUNCTION, DROP hai cột.
-- CHẠY LẠI: vô hại (IF NOT EXISTS, DROP + CREATE).

DO $requires$
BEGIN
  IF to_regclass('public.manager_salary_config') IS NULL OR to_regclass('public.salary_monthly') IS NULL THEN
    RAISE EXCEPTION 'luong_chon_thang_tru_tien_phong: thiếu bảng cấu hình lương hoặc bảng lương tháng' USING ERRCODE = '55000';
  END IF;
END
$requires$;

ALTER TABLE public.manager_salary_config
  ADD COLUMN IF NOT EXISTS rent_month_offset smallint NOT NULL DEFAULT 1;
ALTER TABLE public.manager_salary_config DROP CONSTRAINT IF EXISTS manager_salary_config_rent_month_offset_check;
ALTER TABLE public.manager_salary_config
  ADD CONSTRAINT manager_salary_config_rent_month_offset_check CHECK (rent_month_offset IN (0, 1));
COMMENT ON COLUMN public.manager_salary_config.rent_month_offset IS
  'Lương tháng T trừ hoá đơn phòng của tháng T + n: 1 = tháng kế (mặc định), 0 = cùng tháng.';

ALTER TABLE public.salary_monthly
  ADD COLUMN IF NOT EXISTS rent_month_offset smallint;
ALTER TABLE public.salary_monthly DROP CONSTRAINT IF EXISTS salary_monthly_rent_month_offset_check;
ALTER TABLE public.salary_monthly
  ADD CONSTRAINT salary_monthly_rent_month_offset_check CHECK (rent_month_offset IN (0, 1));
COMMENT ON COLUMN public.salary_monthly.rent_month_offset IS
  'Cách trừ tiền phòng đã dùng lúc chốt hoặc trả (xem manager_salary_config.rent_month_offset). NULL = chưa chốt và chưa trả, hoặc chốt/trả trước 22/12/2026 (tháng kế).';

-- INVOKER: người ghi được dòng lương (hàm chốt DEFINER, hoặc chủ/quản trị) cũng đọc được cấu hình lương của nhân viên đó.
CREATE OR REPLACE FUNCTION app_private.salary_monthly_rent_month_offset_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  -- Giữ dấu cũ khi kỳ vốn đã chốt hoặc đã trả tiền, và khi vẫn là phiếu chi lương lúc lập (chờ duyệt → duyệt → bỏ duyệt).
  IF TG_OP = 'UPDATE' AND (
       ((OLD.status = 'LOCKED' OR OLD.paid > 0) AND (NEW.status = 'LOCKED' OR NEW.paid > 0))
       OR (NEW.status <> 'LOCKED' AND NEW.payout_voucher_id = OLD.payout_voucher_id)
     ) THEN
    NEW.rent_month_offset := OLD.rent_month_offset;
  ELSIF NEW.status = 'LOCKED' OR NEW.paid > 0 OR NEW.payout_voucher_id IS NOT NULL THEN
    NEW.rent_month_offset := (
      SELECT c.rent_month_offset
        FROM public.manager_salary_config c
       WHERE c.staff_id = NEW.staff_id
         AND c.organization_id = NEW.organization_id
         AND c.is_active
         AND c.effective_from <= NEW.period_month
         AND (c.effective_to IS NULL OR c.effective_to >= NEW.period_month)
       ORDER BY c.created_at
       LIMIT 1
    );
  ELSE
    NEW.rent_month_offset := NULL;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.salary_monthly_rent_month_offset_v1() FROM PUBLIC, anon, authenticated;

-- Tên zz_: chạy sau trg_autofill_org_salary để đã có organization_id khi dò cấu hình.
DROP TRIGGER IF EXISTS zz_salary_monthly_rent_month_offset ON public.salary_monthly;
CREATE TRIGGER zz_salary_monthly_rent_month_offset
  BEFORE INSERT OR UPDATE ON public.salary_monthly
  FOR EACH ROW EXECUTE FUNCTION app_private.salary_monthly_rent_month_offset_v1();

DO $verify$
BEGIN
  IF EXISTS (SELECT 1 FROM public.manager_salary_config WHERE rent_month_offset IS NULL) THEN
    RAISE EXCEPTION 'luong_chon_thang_tru_tien_phong: còn cấu hình lương thiếu cách trừ tiền phòng';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
     WHERE tgrelid = 'public.salary_monthly'::regclass
       AND tgname = 'zz_salary_monthly_rent_month_offset' AND tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'luong_chon_thang_tru_tien_phong: trigger ghi cách trừ lúc chốt chưa bật';
  END IF;
END
$verify$;
