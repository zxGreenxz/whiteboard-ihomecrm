-- Theo ngày từng công ty như org_today_v1. Lần đầu 00:05 giờ địa phương,
-- sau đó bắt kịp hóa đơn duyệt muộn hoặc đang bị khóa, kể cả khi không ai mở CRM.
-- Chỉ chủ lịch gọi trực tiếp, không thêm quyền cho ứng dụng hay người dùng.
CREATE OR REPLACE FUNCTION app_private.invoice_overdue_tick_v1()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog, public, app_private
AS $tick$
DECLARE
  org record;
  local_now timestamp;
  changed integer;
  total integer := 0;
  failed integer := 0;
BEGIN
  -- Lịch có giao dịch riêng. Buộc cả trigger trì hoãn kiểm tra ngay trong
  -- khối từng công ty để lỗi ở một nơi không hoàn tác công ty khác khi COMMIT.
  SET CONSTRAINTS ALL IMMEDIATE;
  FOR org IN SELECT id FROM public.organizations WHERE status = 'ACTIVE' ORDER BY id LOOP
    BEGIN
      local_now := now() AT TIME ZONE app_private.org_timezone_v1(org.id);
      IF local_now::time < time '00:05' THEN CONTINUE; END IF;

      -- Nhường giao dịch đang thu tiền. Lượt kế sẽ kiểm lại các dòng đang khóa.
      WITH due AS (
        SELECT i.id FROM public.invoices i
        WHERE i.organization_id = org.id AND i.deleted_at IS NULL
          AND i.status = 'APPROVED' AND coalesce(i.paid_amount, 0) = 0
          AND i.due_date < local_now::date
        ORDER BY i.id FOR UPDATE SKIP LOCKED
      )
      UPDATE public.invoices i SET status = 'OVERDUE'
        FROM due WHERE i.id = due.id AND i.organization_id = org.id
          AND i.deleted_at IS NULL AND i.status = 'APPROVED'
          AND coalesce(i.paid_amount, 0) = 0 AND i.due_date < local_now::date;
      GET DIAGNOSTICS changed = ROW_COUNT;
      total := total + changed;
    EXCEPTION WHEN OTHERS THEN
      failed := failed + 1;
      RAISE WARNING 'invoice-overdue: org %, SQLSTATE %', org.id, SQLSTATE;
    END;
  END LOOP;
  IF failed > 0 AND total = 0 THEN
    RAISE EXCEPTION 'invoice-overdue: % công ty lỗi, sẽ thử lại ở lượt kế', failed;
  END IF;
  IF total > 0 THEN RAISE LOG 'invoice-overdue: % hóa đơn, % công ty lỗi', total, failed; END IF;
  RETURN total;
END;
$tick$;
REVOKE ALL ON FUNCTION app_private.invoice_overdue_tick_v1() FROM PUBLIC, anon, authenticated, service_role;

-- Cơ sở dữ liệu diễn tập có thể không cài pg_cron.
DO $calendar$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'Không có pg_cron, chưa cài lịch hóa đơn';
    RETURN;
  END IF;
  PERFORM cron.schedule('invoice-overdue-by-org', '5,20,35,50 * * * *',
    'SELECT app_private.invoice_overdue_tick_v1();');
  IF NOT EXISTS (
    SELECT 1 FROM cron.job
    WHERE jobname = 'invoice-overdue-by-org' AND username = current_user AND active
      AND schedule = '5,20,35,50 * * * *' AND command = 'SELECT app_private.invoice_overdue_tick_v1();'
  ) THEN
    RAISE EXCEPTION 'Chưa xác nhận lịch hóa đơn đang bật cho vai trò cài đặt.';
  END IF;
END;
$calendar$;
