-- Tắt năm khoá Khách hẹn của Hermes (leads.view/create/edit/delete/convert) — chủ dự án duyệt
-- 23/12/2026 ("Tắt luôn"). Lý do: trang Khách hẹn (/leads) đã gỡ khỏi web (PR #711); bot còn
-- quyền thì vẫn tạo được khách hẹn mà không ai có chỗ xem hay xử lý.
-- Registry là trần toàn hệ. Khoá tắt thì connector không quảng bá crm_read_leads,
-- crm_lead_create/status, web_leads.*; và SQL từ chối ngay lúc gọi, kể cả khi connector còn nhớ
-- quyền cũ: hermes_customer_guard_v1 (tạo), hermes_web_action_step_v1 (sửa/xoá/chuyển đổi) và
-- hermes_domain_capabilities_v1 (đọc, do hermes_domain_read_v1 gọi) đều hỏi cột enabled. Trigger hermes_registry_projection_v2 tự chiếu lại kết nối inherit_crm.
-- Không khoá nào khác cần leads.*: hermes_web_requirements_v1 chỉ đòi chúng cho chính leads.*.
-- KHÔNG đụng bảng leads / lead_activities, permission_definitions, role_permissions, hàm SQL.
-- CHẶN TRƯỚC (mẫu 20261021162612, review #254 C1): gia hạn token kiểm khoá đã lưu với registry,
-- nên từ chối khi còn kết nối legacy_allowlist ACTIVE giữ một trong năm khoá. Production 23/12:
-- 0 kết nối như vậy (4 kết nối ACTIVE giữ khoá đều inherit_crm).
-- Bật lại: UPDATE … SET enabled=true bằng một forward migration khác.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $disable$
DECLARE missing text; legacy int;
BEGIN
  SELECT string_agg(w.capability||'/'||w.mode, ', ' ORDER BY w.capability) INTO missing
    FROM (VALUES ('leads.view','read'),('leads.create','action'),('leads.edit','action'),
                 ('leads.delete','action'),('leads.convert','action')) w(capability,mode)
   WHERE NOT EXISTS (SELECT 1 FROM app_private.hermes_capabilities c
                      WHERE c.capability=w.capability AND c.mode=w.mode);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'hermes_capabilities_disable_missing: %', missing;
  END IF;
  SELECT count(*) INTO legacy FROM app_private.hermes_connections h
   WHERE h.state='ACTIVE' AND h.permission_mode='legacy_allowlist'
     AND ('leads.view'=ANY(h.read_capabilities)
       OR h.action_capabilities && ARRAY['leads.create','leads.edit','leads.delete','leads.convert']::text[]);
  IF legacy>0 THEN
    RAISE EXCEPTION 'hermes_leads_disable_blocked: % kết nối legacy_allowlist ACTIVE còn giữ khoá leads.*', legacy
      USING HINT='Thu hẹp, chuyển inherit_crm hoặc thu hồi các kết nối đó trước; tắt registry sẽ làm gia hạn token của chúng thất bại.';
  END IF;
  UPDATE app_private.hermes_capabilities c SET enabled=false
   WHERE c.enabled AND ((c.mode='read' AND c.capability='leads.view')
      OR (c.mode='action' AND c.capability IN ('leads.create','leads.edit','leads.delete','leads.convert')));
END
$disable$;
COMMIT;
NOTIFY pgrst,'reload schema';
