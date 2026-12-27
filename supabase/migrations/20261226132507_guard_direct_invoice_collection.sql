-- Lượt 1: vẫn cho web lập và duyệt hoá đơn, sửa nháp và gắn ảnh thu cũ.
-- Hai trigger kiểm vai gọi ngay ở WHEN. Các hàm ghi nghiệp vụ chạy bằng
-- quyền chủ hàm và lịch đêm vẫn giữ quy tắc của từng luồng.
CREATE OR REPLACE FUNCTION app_private.guard_direct_invoice_collection_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $guard$
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    IF TG_OP = 'UPDATE' AND
       (to_jsonb(NEW) - ARRAY['receipt_image_url', 'updated_at'])
         IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['receipt_image_url', 'updated_at']) THEN
      RETURN NEW;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED')
       AND NEW.kind = 'MONTHLY'
       AND NEW.paid_amount = 0 AND NEW.paid_date IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.kind IS NOT DISTINCT FROM OLD.kind
       AND NEW.paid_amount IS NOT DISTINCT FROM OLD.paid_amount
       AND NEW.paid_date IS NOT DISTINCT FROM OLD.paid_date
       AND (NEW.status IS NOT DISTINCT FROM OLD.status
            OR (OLD.status IN ('DRAFT', 'PENDING_APPROVAL') AND NEW.status = 'APPROVED')) THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'Muốn ghi đã thu thì bấm Thu tiền để tiền vào sổ quỹ.' USING ERRCODE = '42501';
END
$guard$;
REVOKE ALL ON FUNCTION app_private.guard_direct_invoice_collection_v1() FROM PUBLIC, anon, authenticated, service_role;

-- Chạy trước các chốt a00_invoice_* và a00_payment_* để trả cùng một lý do.
-- active_payments là view cập nhật trực tiếp, mọi thay đổi đều đi qua bảng gốc.
DROP TRIGGER IF EXISTS a00_direct_payment_write_guard ON public.payments;
CREATE TRIGGER a00_direct_payment_write_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.payments FOR EACH ROW
WHEN (current_user IN ('authenticated', 'anon'))
EXECUTE FUNCTION app_private.guard_direct_invoice_collection_v1();

DROP TRIGGER IF EXISTS a00_direct_invoice_collection_guard ON public.invoices;
CREATE TRIGGER a00_direct_invoice_collection_guard
BEFORE INSERT OR UPDATE ON public.invoices FOR EACH ROW
WHEN (current_user IN ('authenticated', 'anon'))
EXECUTE FUNCTION app_private.guard_direct_invoice_collection_v1();
