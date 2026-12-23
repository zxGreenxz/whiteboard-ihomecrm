-- Tắt lịch tự ghi ảnh chụp số liệu tài chính tháng (finance_month_snapshot_daily_v1, 23:55 giờ Việt Nam mỗi ngày).
--
-- LÝ DO: màn duy nhất đọc các ảnh chụp này là trang «Trung tâm tài chính», đã gỡ khỏi web ngày 23/12/2026 (PR #703).
--   Trong database chỉ còn business_performance_break_even_v1 và business_performance_inventory_history_v1 đọc, và không
--   màn nào hay bot nào gọi hai hàm đó. Chủ dự án chọn tắt ngày 23/12/2026.
-- PHẠM VI: chỉ gỡ lịch. Ba bảng finance_*_month_snapshot*, các ảnh chụp đã ghi và mọi hàm giữ nguyên.
-- HỆ QUẢ: ảnh chụp chỉ lấy được đúng lúc, không dựng lại được. Tháng 12/2026 dừng ở bản tạm tính của lần chạy cuối.
-- LÙI LẠI: SELECT cron.schedule('finance_month_snapshot_daily_v1', '55 16 * * *',
--   $cron$SELECT app_private.run_finance_month_snapshot_job_v1();$cron$);
--   KHÔNG bật lại trong ba ngày đầu tháng: nếu tháng liền trước còn tạm tính, lượt chạy đầu sẽ xoá chi tiết phòng và
--   hợp đồng của tháng đó rồi đổi nó thành MISSED.
-- CHẠY LẠI: vô hại, không còn lịch thì không làm gì.

DO $tat_lich$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RETURN; -- môi trường diễn tập không có pg_cron
  END IF;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'finance_month_snapshot_daily_v1';
  IF EXISTS (SELECT 1 FROM cron.job WHERE command LIKE '%run_finance_month_snapshot_job_v1%') THEN
    RAISE EXCEPTION 'tat_lich_anh_chup_tai_chinh_thang: vẫn còn lịch gọi hàm chụp ảnh tháng' USING ERRCODE = '55000';
  END IF;
END
$tat_lich$;
