-- Lưu trữ theo nick cho mọi thành viên đang hoạt động. DEMO có mật khẩu
-- công khai. Không thay đổi chủ mục, đường dẫn tệp hoặc vé chia sẻ.
-- Đường lùi: khôi phục điều kiện chủ công ty của 20261222152352.
CREATE OR REPLACE FUNCTION app_private.personal_box_can_use_v1()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT (SELECT auth.uid()) IS NOT NULL
     AND (COALESCE(public.is_super_admin(), false)
          OR EXISTS (
            SELECT 1
              FROM public.organization_memberships m
              JOIN public.organizations o ON o.id = m.organization_id
             WHERE m.user_id = (SELECT auth.uid())
               AND o.status = 'ACTIVE'
               AND o.is_demo IS FALSE
               AND app_private.org_active_member_v1(m.organization_id, m.user_id)))
$fn$;

REVOKE ALL ON FUNCTION app_private.personal_box_can_use_v1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_private.personal_box_can_use_v1() TO authenticated;
