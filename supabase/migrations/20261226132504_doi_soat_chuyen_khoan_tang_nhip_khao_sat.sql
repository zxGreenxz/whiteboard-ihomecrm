-- Giữ một lịch. Phút chia hết cho 5 vẫn chạy cả giám sát, bù tin và thu hồi như trước.
-- Phút xen chỉ đánh thức khi có lô khảo sát, gắn sổ hoặc đọc lại đã tới lượt.
-- Bộ điều phối vẫn kiểm lại dưới khóa, giữ thứ tự chung và cấp tối đa 100 vé.
-- Khôi phục bằng migration mới đặt lại lịch bank-rec-dispatch của 20261226132501.
DO $cron$
BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('bank-rec-dispatch', '* * * * *', $tick$
      SELECT CASE
        WHEN extract(minute FROM now())::int % 5 = 0 THEN app_private.bank_rec_dispatch_v1()
        -- Khi nhàn chỉ kiểm hàng đợi. Không phụ thuộc thứ tự JOIN do bộ tối ưu chọn.
        WHEN NOT EXISTS (SELECT FROM app_private.bank_transaction_events
          WHERE state = 'queued' AND batch_id IS NOT NULL AND NOT paused
            AND attempts < 3 AND next_at <= now()) THEN 0
        WHEN EXISTS (SELECT FROM app_private.bank_transaction_events
          WHERE ticket IS NOT NULL AND ticket_until > now()) THEN 0
        WHEN EXISTS (SELECT FROM app_private.bank_transaction_events
          WHERE state = 'running' AND lease_until > now()) THEN 0
        WHEN EXISTS (
          SELECT FROM app_private.bank_transaction_events e
          JOIN app_private.bank_event_sources s ON s.id = e.source_id AND s.enabled AND s.revoked_at IS NULL
          JOIN app_private.bank_inbound_events raw ON raw.id = e.event_id
            AND raw.device_id = s.device_id AND raw.event_type <> 'gateway.test'
          WHERE e.batch_id IS NOT NULL AND e.state = 'queued' AND NOT e.paused
            AND e.attempts < 3 AND e.next_at <= now()
            -- Khảo sát được phép trước khi bật dò. Kiểm nguồn của lô khác một lần theo nguồn.
            AND (e.inspection OR e.source_id IN (
              SELECT src.id FROM app_private.bank_event_sources src
              WHERE app_private.bank_rec_enabled_source_v1(src.id)
            ))
        ) THEN app_private.bank_rec_dispatch_v1()
        ELSE 0
      END
    $tick$);
  END IF;
END
$cron$;
