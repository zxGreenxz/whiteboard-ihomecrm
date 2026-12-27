-- Báo chủ công ty khi chương trình giám sát mạng hoặc camera im quá một giờ, và khi khoá của chúng còn dưới 14 ngày.
--
-- LÝ DO: khoá hết hạn ngày 01/12/2026 làm hai chương trình dừng 8 ngày mà không ai hay. Sự cố mạng chỉ mở phiếu trong CRM, cảnh báo
--   camera chưa bật cho công ty nào.
-- CÁCH LÀM: mỗi giờ một lượt, chỉ đọc các mốc sẵn có, báo bằng chuông và báo đẩy cho chủ công ty. Mỗi lần ngừng nhắc tối đa một tin
--   mỗi ngày cho tới khi hết. Chạy trong database nên máy thuê chết vẫn báo được.
-- LÙI LẠI: SELECT cron.unschedule('canh-gac-may-ngoai-1h'); DROP FUNCTION app_private.canh_gac_may_ngoai_v1();
-- CHẠY LẠI: vô hại.

CREATE OR REPLACE FUNCTION app_private.canh_gac_may_ngoai_v1()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $fn$
DECLARE
  v     record;
  v_uid uuid;
  v_nid uuid;
  v_xep integer := 0;
BEGIN
  FOR v IN
    WITH noi AS (
      SELECT a.organization_id AS org, a.worker_id, min(a.active_from) AS tu
        FROM public.network_worker_assignments a
        JOIN public.network_workers w ON w.id = a.worker_id
       WHERE a.can_poll AND a.active_from <= now() AND (a.active_until IS NULL OR a.active_until > now())
         AND w.status IN ('ACTIVE', 'DRAINING')
       GROUP BY 1, 2
    ), moc AS (
      -- Chưa báo lần nào thì tính từ lúc giao việc. Lấy nhịp mới nhất của cả công ty: chia toà cho hai worker thì phải tính theo từng worker.
      SELECT n.org, 'mang_im' AS loai, coalesce(max(h.heartbeat_at), min(n.tu)) AS luc
        FROM noi n LEFT JOIN app_private.network_worker_release_heartbeats h USING (worker_id) GROUP BY n.org
      UNION ALL
      SELECT r.organization_id, 'camera_im', coalesce(max(c.received_at), min(r.created_at))
        FROM public.camera_recorders r LEFT JOIN public.camera_recorder_current c ON c.recorder_id = r.id
       WHERE r.enabled GROUP BY r.organization_id
      UNION ALL
      -- Mọi khoá máy đang dùng, không phải khoá dài hạn nhất: khoá mới cấp mà chưa cài thì vẫn phải nhắc. Mạng và camera đọc hai
      --   tệp khoá riêng nên có thể đang dùng hai khoá khác nhau: đổi một bên quên bên kia cũng phải nhắc.
      SELECT d.org, 'khoa_sap_het', min(d.het)
        FROM (SELECT n.org, k.expires_at AS het, k.last_used_at AS dung, max(k.last_used_at) OVER (PARTITION BY n.org, n.worker_id) AS cuoi
                FROM noi n JOIN public.network_worker_credentials k USING (worker_id) WHERE k.revoked_at IS NULL) d
       WHERE d.cuoi IS NULL OR d.dung > d.cuoi - interval '1 hour'
       GROUP BY d.org
    )
    SELECT m.org, m.loai, m.luc,
           CASE m.loai WHEN 'mang_im' THEN 'Giám sát mạng đã ngừng'
                       WHEN 'camera_im' THEN 'Giám sát camera đã ngừng'
                       ELSE 'Khoá giám sát mạng và camera sắp hết hạn' END AS tieu_de,
           CASE m.loai WHEN 'khoa_sap_het'
                  THEN 'Khoá hết hạn ngày ' || to_char(m.luc AT TIME ZONE 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY')
                       || '. Quá ngày đó thì giám sát mạng và camera dừng.'
                -- Hai chương trình chung một máy nên thường ngừng cùng lúc; báo đẩy gộp chỉ còn nội dung, nên tên phải nằm ở đây.
                ELSE CASE m.loai WHEN 'mang_im' THEN 'Giám sát mạng' ELSE 'Giám sát camera' END || ' không báo về từ '
                       || to_char(m.luc AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM') || '. Cần xem lại máy chạy chương trình này.' END AS noi_dung
      FROM moc m
     WHERE CASE m.loai WHEN 'khoa_sap_het' THEN m.luc < now() + interval '14 days' ELSE m.luc < now() - interval '1 hour' END
  LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.organization_id = v.org AND n.metadata->>'v5' = 'camera_alert' AND n.metadata->>'loai' = v.loai
         AND n.created_at > now() - interval '23 hours'
         -- Tin cũ hơn lần nhận tín hiệu cuối là của lần ngừng trước, không nén lần này.
         AND (v.loai = 'khoa_sap_het' OR n.created_at > v.luc));
    FOR v_uid IN
      SELECT DISTINCT m.user_id FROM public.organization_memberships m
       WHERE m.organization_id = v.org AND m.status = 'ACTIVE' AND app_private.ie_actor_is_company_owner_v1(v.org, m.user_id)
    LOOP
      INSERT INTO public.notifications (organization_id, user_id, type, channel, status, subject, content, metadata)
      VALUES (v.org, v_uid, 'CUSTOM', 'IN_APP', 'PENDING', v.tieu_de, v.noi_dung,
              jsonb_build_object('v5', 'camera_alert', 'loai', v.loai, 'url', '/network-center'))
      RETURNING id INTO v_nid;
      CONTINUE WHEN v_nid IS NULL; -- người này đã tắt loại Camera
      UPDATE public.notifications SET push_state = 'QUEUED' WHERE id = v_nid AND push_state IS NULL;
      IF FOUND THEN v_xep := v_xep + 1; END IF;
    END LOOP;
  END LOOP;
  RETURN v_xep;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.canh_gac_may_ngoai_v1() FROM PUBLIC, anon, authenticated, service_role;

DO $lich$
BEGIN
  -- Database diễn tập không có pg_cron; TEST không có chương trình nào báo về nên sẽ luôn «im».
  IF to_regclass('cron.job') IS NULL OR to_regclass('test_env.danh_dau') IS NOT NULL THEN
    RETURN;
  END IF;
  PERFORM cron.schedule('canh-gac-may-ngoai-1h', '37 * * * *', 'SELECT app_private.canh_gac_may_ngoai_v1();');
END
$lich$;
