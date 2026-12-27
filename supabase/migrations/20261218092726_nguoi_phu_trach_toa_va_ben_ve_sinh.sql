-- =============================================================================
-- Người phụ trách toà + bên vệ sinh theo toà (dự án «việc tự sinh vào Hôm nay», đợt 1, kế hoạch 1.2 / 5.2 / 5.9).
--
-- MỘT BẢNG DUY NHẤT cho «toà này của ai»: `building_duties` (mỗi toà thật một dòng: một quản lý, một bên vệ
-- sinh, cờ loại trừ). Mọi bộ sinh việc đọc qua `app_private.building_manager_v1`; tuyến kiểm tra nhà đọc
-- cùng bảng (migration 20261218092728). `staff_assignments` và `role_binding_scopes` GIỮ NGUYÊN: chúng vẫn
-- quyết định quyền xem toà.
--
-- BÊN VỆ SINH: chỉ bảng `cleaning_crews` (đợt 3 mới có link và app). Bốn bên tên tạm VS-1..VS-4; chủ sửa tên
-- hiển thị trên màn Cài đặt. Repo công khai nên không ghi tên thật.
--
-- DỮ LIỆU ĐẦU (chỉ chèn khi toà chưa có dòng; chạy lại không đổi gì, không ghi đè thay đổi của chủ):
--   * Mỗi toà không xoá mềm, không phải toà ảo, có một dòng.
--   * Quản lý = người DUY NHẤT vừa có `staff_assignments` của toà (gán thẳng toà hoặc qua khu vực), vừa thuộc
--     đội quản lý của công ty (`app_private.staff_day_member_ids_v1` — cùng định nghĩa «đội» mà tuyến kiểm
--     tra đang dùng). Không ai hoặc nhiều hơn một người ⇒ để trống (NULL), chủ chọn trên màn Cài đặt.
--     Không ghi tên hay mã người dùng nào vào file này. Đo production chỉ đọc 18/12/2026: mỗi toà có 2–3
--     dòng staff_assignments (chủ, cổ đông, quản lý); lọc theo đội còn đúng một người ở 16 toà, khớp bảng
--     phân công của kế hoạch; 224VL, 950NK không có ai.
--   * Toà 45/3 Trần Thái Tông: loại trừ (`excluded`), không quản lý, không bên vệ sinh. Tìm theo tên trong
--     đúng công ty, chỉ khi khớp đúng MỘT toà (khuôn của 20261217163902 với 481NVK).
--   * Bên vệ sinh: chỉ tạo VS-1..VS-4 cho công ty có đủ bốn toà mốc 331PHI, 111PVC, 44TL, 1392QT (mỗi mã
--     đúng một toà). VS-1: 331PHI, 111PVC · VS-2: 44TL · VS-3: 1392QT · VS-4: các toà còn lại (kể cả toà
--     chưa có quản lý), trừ toà loại trừ.
--
-- QUYỀN: bảng chỉ ghi qua RPC SECURITY DEFINER. `list_building_duties_v1` (chủ công ty hoặc super admin
-- thuộc công ty đọc), `set_building_duty_v1` và `rename_cleaning_crew_v1` (chỉ chủ công ty, có
-- `p_expected_version`, lệch ⇒ PT409). Lịch sử đổi người phụ trách ở `building_duty_events` (chỉ thêm).
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
BEGIN
  IF to_regclass('public.buildings') IS NULL
    OR to_regclass('public.staff_assignments') IS NULL
    OR to_regclass('public.area_buildings') IS NULL
    OR to_regclass('public.organization_memberships') IS NULL
    OR to_regclass('public.profiles') IS NULL
    OR to_regprocedure('app_private.staff_day_member_ids_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.ie_actor_is_company_owner_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.org_active_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('public.vn_local_date(timestamp with time zone)') IS NULL
    OR to_regprocedure('public.can_access_building(uuid)') IS NULL
    OR to_regprocedure('public.is_super_admin()') IS NULL THEN
    RAISE EXCEPTION 'nguoi_phu_trach_toa_requires_missing' USING ERRCODE = '55000';
  END IF;
END $requires$;

-- ---------------------------------------------------------------------------
-- 1. Bảng
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cleaning_crews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  -- Mã ổn định để dữ liệu đầu chạy lại không tạo trùng (VS-1..VS-4). Bên tạo sau trên màn có thể để trống.
  code text NULL CHECK (code IS NULL OR code ~ '^[A-Z0-9-]{1,16}$'),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 80),
  is_active boolean NOT NULL DEFAULT true,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cleaning_crews_org_code_key UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS public.building_duties (
  building_id uuid PRIMARY KEY REFERENCES public.buildings(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  -- NULL = chưa giao: việc của toà vào hộp chờ quyết của chủ (đợt sau).
  manager_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  cleaning_crew_id uuid NULL REFERENCES public.cleaning_crews(id) ON DELETE SET NULL,
  excluded boolean NOT NULL DEFAULT false,
  excluded_reason text NULL CHECK (excluded_reason IS NULL OR length(btrim(excluded_reason)) BETWEEN 1 AND 300),
  -- 0 = dòng giữ chỗ do lần ghi đầu (toà tạo sau migration) tạo trong cùng giao dịch.
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 0),
  updated_by uuid NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT building_duties_excluded_reason_chk CHECK (NOT excluded OR excluded_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS building_duties_manager_idx ON public.building_duties (manager_user_id) WHERE manager_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS building_duties_org_idx ON public.building_duties (organization_id);

CREATE TABLE IF NOT EXISTS public.building_duty_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  building_id uuid NOT NULL,
  actor uuid NULL,
  source text NOT NULL CHECK (source IN ('migration', 'owner')),
  version bigint NOT NULL,
  before_state jsonb NULL,
  after_state jsonb NOT NULL,
  reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS building_duty_events_building_idx
  ON public.building_duty_events (building_id, created_at DESC);

ALTER TABLE public.cleaning_crews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.building_duties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.building_duty_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cleaning_crews FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.building_duties FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.building_duty_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.cleaning_crews TO service_role;
GRANT SELECT ON public.building_duties TO service_role;
GRANT SELECT ON public.building_duty_events TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Helper cho bộ sinh việc (không cần JWT)
-- ---------------------------------------------------------------------------
-- can_access_building (1ededbc6) cho đích nhận, không thay JWT của người gọi.
-- is_admin = is_super_admin. Nhánh thường giữ nguyên truy vấn can_v3 (78cccfe4) với
-- p_manager thay cho auth.uid(). Kiểm lại đối chiếu khi đổi luật (test-nguoi-phu-trach-lich-live).
CREATE OR REPLACE FUNCTION app_private.duty_can_view_v1(p_manager uuid, p_building uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE STRICT SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  p_permission_key constant text := 'buildings.view';
  p_cashbook constant uuid := NULL;
BEGIN
  -- Lấy đúng công ty của toà. Tư cách thành viên đang hiệu lực cũng bao gồm điều kiện sandbox.
  IF NOT EXISTS (SELECT 1 FROM public.buildings b WHERE b.id = p_building
      AND app_private.org_active_member_v1(b.organization_id, p_manager)) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.super_admins WHERE user_id = p_manager) THEN
    RETURN NOT EXISTS (SELECT 1 FROM public.buildings b WHERE b.id = p_building
                       AND b.user_id = ANY (public.demo_user_ids()));
  END IF;
  RETURN (
    select exists (
      select 1
        from public.permission_definitions pd
        join public.organization_memberships m
          on m.user_id = p_manager
         and m.status = 'ACTIVE'
         and coalesce(m.valid_from, '-infinity'::timestamptz) <= now()
         and (m.valid_to is null or m.valid_to > now())
        join public.organizations o
          on o.id = m.organization_id and o.status = 'ACTIVE'
       where pd.key = p_permission_key
         and pd.permission_domain = 'TENANT'
         and pd.is_active
         and not ('BUILDING' = any(pd.required_dimensions) and p_building is null)
         and not ('CASHBOOK' = any(pd.required_dimensions) and p_cashbook is null)
         and (p_building is null or exists (
               select 1 from public.buildings b
                where b.id = p_building and b.organization_id = m.organization_id))
         and (p_cashbook is null or exists (
               select 1 from public.accounts a
                where a.id = p_cashbook and a.organization_id = m.organization_id
                  and a.deleted_at is null))
         and not exists (
           select 1 from app_private.tenant_emergency_denies d
            where d.organization_id = m.organization_id
              and (d.permission_key is null or d.permission_key = p_permission_key)
              and d.active_from <= now()
              and (d.expires_at is null or d.expires_at > now()))
         and not exists (
           select 1
             from public.member_permission_overrides ov
             join public.member_override_scopes mos on mos.override_id = ov.id
             join public.authorization_scopes s on s.id = mos.scope_id
            where ov.membership_id = m.id and ov.permission_key = p_permission_key
              and ov.effect = 'DENY' and ov.revoked_at is null
              and (ov.expires_at is null or ov.expires_at > now())
              and app_private.scope_covers_v3(s.scope_type, s.building_id, s.cashbook_id, s.area_id,
                                              m.organization_id, p_building, p_cashbook))
         and not exists (
           select 1
             from public.role_bindings rb
             join public.role_permissions rp
               on rp.role_id = rb.role_id and rp.organization_id = rb.organization_id
              and rp.permission_key = p_permission_key and rp.effect = 'DENY'
             join public.role_binding_scopes rbs on rbs.role_binding_id = rb.id
             join public.authorization_scopes s on s.id = rbs.scope_id
            where rb.membership_id = m.id and rb.valid_to is null
              and app_private.scope_covers_v3(s.scope_type, s.building_id, s.cashbook_id, s.area_id,
                                              m.organization_id, p_building, p_cashbook))
         and (not pd.requires_cashbook_possession or (
               p_cashbook is not null and exists (
                 select 1 from public.cashbook_possession_bindings cp
                  where cp.membership_id = m.id and cp.cashbook_id = p_cashbook
                    and cp.possession_kind = any(pd.accepted_possession_kinds)
                    and cp.valid_from <= now()
                    and (cp.valid_to is null or cp.valid_to > now()))))
         and (
           exists (
             select 1
               from public.member_permission_overrides ov
               join public.member_override_scopes mos on mos.override_id = ov.id
               join public.authorization_scopes s on s.id = mos.scope_id
              where ov.membership_id = m.id and ov.permission_key = p_permission_key
                and ov.effect = 'ALLOW' and ov.revoked_at is null
                and (ov.expires_at is null or ov.expires_at > now())
                and s.scope_type = any(pd.scope_kinds)
                and case when pd.requires_cashbook_possession
                         then s.scope_type = 'CASHBOOK' and s.cashbook_id = p_cashbook
                         else app_private.scope_covers_v3(s.scope_type, s.building_id, s.cashbook_id,
                                s.area_id, m.organization_id, p_building, p_cashbook) end)
           or exists (
             select 1
               from public.role_bindings rb
               join public.role_permissions rp
                 on rp.role_id = rb.role_id and rp.organization_id = rb.organization_id
                and rp.permission_key = p_permission_key and rp.effect = 'ALLOW'
               join public.organization_roles orl
                 on orl.id = rb.role_id and coalesce(orl.status,'ACTIVE') = 'ACTIVE'
               join public.role_binding_scopes rbs on rbs.role_binding_id = rb.id
               join public.authorization_scopes s on s.id = rbs.scope_id
              where rb.membership_id = m.id
                and coalesce(rb.valid_from, '-infinity'::timestamptz) <= now()
                and (rb.valid_to is null or rb.valid_to > now())
                and s.scope_type = any(pd.scope_kinds)
                and case when pd.requires_cashbook_possession
                         then s.scope_type = 'CASHBOOK' and s.cashbook_id = p_cashbook
                         else app_private.scope_covers_v3(s.scope_type, s.building_id, s.cashbook_id,
                                s.area_id, m.organization_id, p_building, p_cashbook) end)
         )
    )
  );
END
$fn$;
REVOKE ALL ON FUNCTION app_private.duty_can_view_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Người phụ trách toà. NULL khi chưa giao, toà loại trừ hoặc chưa có dòng.
CREATE OR REPLACE FUNCTION app_private.building_manager_v1(p_building uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT d.manager_user_id FROM public.building_duties d
  WHERE d.building_id = p_building AND NOT d.excluded
    AND app_private.org_active_member_v1(d.organization_id, d.manager_user_id)
    AND app_private.duty_can_view_v1(d.manager_user_id, d.building_id);
$fn$;

-- Toà loại trừ: không sinh việc nào, không ra lượt kiểm tra.
CREATE OR REPLACE FUNCTION app_private.building_excluded_v1(p_building uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT COALESCE((SELECT d.excluded FROM public.building_duties d WHERE d.building_id = p_building), false);
$fn$;

REVOKE ALL ON FUNCTION app_private.building_manager_v1(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.building_excluded_v1(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.building_manager_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.building_excluded_v1(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Dữ liệu đầu
-- ---------------------------------------------------------------------------
-- 3a. Bên vệ sinh tên tạm cho công ty có đủ bốn toà mốc.
WITH anchor AS (
  SELECT b.organization_id
  FROM public.buildings b
  WHERE b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)
    AND upper(regexp_replace(b.name, '\s', '', 'g')) IN ('331PHI', '111PVC', '44TL', '1392QT')
  GROUP BY b.organization_id
  HAVING count(*) = 4 AND count(DISTINCT upper(regexp_replace(b.name, '\s', '', 'g'))) = 4
)
INSERT INTO public.cleaning_crews (organization_id, code, display_name)
SELECT a.organization_id, c.code, c.code
FROM anchor a
CROSS JOIN (VALUES ('VS-1'), ('VS-2'), ('VS-3'), ('VS-4')) AS c(code)
ON CONFLICT (organization_id, code) DO NOTHING;

-- 3b. Mỗi toà thật một dòng. ON CONFLICT DO NOTHING: chạy lại không đụng dòng đã có (kể cả dòng chủ đã sửa).
WITH real_building AS (
  SELECT b.id, b.organization_id, upper(regexp_replace(b.name, '\s', '', 'g')) AS code,
         lower(normalize(regexp_replace(b.name, '\s', '', 'g'), NFC)) AS key_name
  FROM public.buildings b
  WHERE b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)
), excluded_one AS (
  -- Toà 45/3 Trần Thái Tông (YC-10): chỉ khi trong công ty khớp đúng một toà.
  SELECT (array_agg(r.id))[1] AS building_id
  FROM real_building r
  WHERE r.key_name = lower(normalize('45/3TrầnTháiTông', NFC))
  GROUP BY r.organization_id
  HAVING count(*) = 1
), candidate AS (
  SELECT r.id AS building_id,
         CASE WHEN count(DISTINCT x.staff_id) = 1 THEN (array_agg(DISTINCT x.staff_id))[1] END AS only_user
  FROM real_building r
  LEFT JOIN LATERAL (
    SELECT sa.staff_id FROM public.staff_assignments sa WHERE sa.building_id = r.id
    UNION
    SELECT sa.staff_id FROM public.staff_assignments sa
      JOIN public.area_buildings ab ON ab.area_id = sa.area_id
     WHERE sa.area_id IS NOT NULL AND ab.building_id = r.id
  ) x ON x.staff_id IN (SELECT app_private.staff_day_member_ids_v1(r.organization_id, public.vn_local_date(now())))
  GROUP BY r.id
), crew AS (
  SELECT c.organization_id, c.code, c.id FROM public.cleaning_crews c WHERE c.code IN ('VS-1', 'VS-2', 'VS-3', 'VS-4')
), seeded AS (
  INSERT INTO public.building_duties AS d
    (building_id, organization_id, manager_user_id, cleaning_crew_id, excluded, excluded_reason, version)
  SELECT r.id, r.organization_id,
         CASE WHEN e.building_id IS NULL AND app_private.duty_can_view_v1(c.only_user, r.id)
              THEN c.only_user END,
         CASE WHEN e.building_id IS NOT NULL THEN NULL
              ELSE (SELECT k.id FROM crew k WHERE k.organization_id = r.organization_id AND k.code =
                      CASE WHEN r.code IN ('331PHI', '111PVC') THEN 'VS-1'
                           WHEN r.code = '44TL' THEN 'VS-2'
                           WHEN r.code = '1392QT' THEN 'VS-3'
                           ELSE 'VS-4' END) END,
         e.building_id IS NOT NULL,
         CASE WHEN e.building_id IS NOT NULL THEN 'Chủ chốt bỏ toà ra ngoài: không giao, không sinh việc' END,
         1
  FROM real_building r
  JOIN candidate c ON c.building_id = r.id
  LEFT JOIN excluded_one e ON e.building_id = r.id
  ON CONFLICT (building_id) DO NOTHING
  RETURNING d.*
)
INSERT INTO public.building_duty_events (organization_id, building_id, actor, source, version, before_state, after_state, reason)
SELECT s.organization_id, s.building_id, NULL, 'migration', s.version, NULL,
       jsonb_build_object('manager_user_id', s.manager_user_id, 'cleaning_crew_id', s.cleaning_crew_id,
                          'excluded', s.excluded, 'excluded_reason', s.excluded_reason),
       'Dữ liệu đầu: quản lý lấy từ staff_assignments trong đội quản lý (một người thì giao, không ai hoặc nhiều người thì để trống)'
FROM seeded s;

-- ---------------------------------------------------------------------------
-- 4. RPC
-- ---------------------------------------------------------------------------
-- Đọc: chủ công ty, hoặc super admin là thành viên công ty. Trả toà thật (kể cả toà tạo sau migration,
-- version 0), các bên vệ sinh và danh sách người chọn được làm quản lý (thành viên đang làm, đội quản lý lên trước).
CREATE OR REPLACE FUNCTION public.list_building_duties_v1(p_org uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_owner boolean;
BEGIN
  IF v_uid IS NULL OR p_org IS NULL THEN
    RAISE EXCEPTION 'Không có quyền xem người phụ trách toà' USING ERRCODE = '42501';
  END IF;
  v_owner := app_private.ie_actor_is_company_owner_v1(p_org, v_uid);
  IF NOT v_owner AND NOT (public.is_super_admin() AND app_private.org_active_member_v1(p_org, v_uid)) THEN
    RAISE EXCEPTION 'Không có quyền xem người phụ trách toà' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'organization_id', p_org,
    'can_edit', v_owner,
    'buildings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'building_id', b.id,
          'building_name', b.name,
          'manager_user_id', d.manager_user_id,
          'cleaning_crew_id', d.cleaning_crew_id,
          'excluded', COALESCE(d.excluded, false),
          'excluded_reason', d.excluded_reason,
          'version', COALESCE(d.version, 0),
          'updated_at', d.updated_at)
        ORDER BY COALESCE(d.excluded, false), b.name, b.id)
      FROM public.buildings b
      LEFT JOIN public.building_duties d ON d.building_id = b.id
      WHERE b.organization_id = p_org AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)), '[]'::jsonb),
    'crews', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', c.id, 'code', c.code, 'display_name', c.display_name, 'is_active', c.is_active, 'version', c.version)
        ORDER BY c.code NULLS LAST, c.display_name, c.id)
      FROM public.cleaning_crews c WHERE c.organization_id = p_org), '[]'::jsonb),
    'people', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', p.full_name, 'team', m.team)
        ORDER BY m.team DESC, p.full_name NULLS LAST, m.user_id)
      FROM (
        SELECT DISTINCT om.user_id,
               om.user_id IN (SELECT app_private.staff_day_member_ids_v1(p_org, public.vn_local_date(now()))) AS team
        FROM public.organization_memberships om
        WHERE om.organization_id = p_org AND app_private.org_active_member_v1(p_org, om.user_id)
      ) m
      LEFT JOIN public.profiles p ON p.id = m.user_id), '[]'::jsonb));
END;
$fn$;

-- Ghi: chỉ chủ công ty của toà. Sai phiên bản ⇒ PT409. Không đổi gì ⇒ trả dòng cũ, không tăng phiên bản.
CREATE OR REPLACE FUNCTION public.set_building_duty_v1(
  p_building uuid,
  p_manager uuid,
  p_crew uuid,
  p_excluded boolean,
  p_reason text,
  p_expected_version bigint)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_row public.building_duties%ROWTYPE;
  v_reason text := NULLIF(btrim(p_reason), '');
  v_excluded_reason text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  SELECT b.organization_id INTO v_org
  FROM public.buildings b
  WHERE b.id = p_building AND b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false);
  IF v_uid IS NULL OR v_org IS NULL OR NOT app_private.ie_actor_is_company_owner_v1(v_org, v_uid) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty được đổi người phụ trách toà' USING ERRCODE = '42501';
  END IF;
  IF p_excluded IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Thiếu cờ loại trừ hoặc phiên bản đang xem' USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;
  IF length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Lý do tối đa 300 ký tự' USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;
  IF p_manager IS NOT NULL AND NOT app_private.org_active_member_v1(v_org, p_manager) THEN
    RAISE EXCEPTION 'Người phụ trách phải là thành viên đang làm của công ty' USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;
  IF p_manager IS NOT NULL AND NOT app_private.duty_can_view_v1(p_manager, p_building) THEN
    RAISE EXCEPTION 'Người được chọn chưa có quyền xem toà này. Hãy cấp quyền hoặc chọn người khác.'
      USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;
  IF p_crew IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cleaning_crews c WHERE c.id = p_crew AND c.organization_id = v_org) THEN
    RAISE EXCEPTION 'Bên vệ sinh không thuộc công ty' USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;

  INSERT INTO public.building_duties (building_id, organization_id, version)
  VALUES (p_building, v_org, 0) ON CONFLICT (building_id) DO NOTHING;
  SELECT * INTO STRICT v_row FROM public.building_duties d WHERE d.building_id = p_building FOR UPDATE;
  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Người phụ trách toà vừa được đổi ở nơi khác — tải lại rồi sửa tiếp'
      USING ERRCODE = 'PT409', HINT = 'building_duty_stale',
            DETAIL = format('version %s, expected %s', v_row.version, p_expected_version);
  END IF;
  -- Chỉ từ chối khi CHỌN MỚI một bên đã ngừng; giữ nguyên bên đang gắn (kể cả đã ngừng) khi đổi người phụ trách
  -- hoặc bỏ/thôi loại trừ thì không chặn.
  IF p_crew IS DISTINCT FROM v_row.cleaning_crew_id AND p_crew IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cleaning_crews c WHERE c.id = p_crew AND c.is_active) THEN
    RAISE EXCEPTION 'Bên vệ sinh đã ngừng — chọn bên khác' USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;

  v_excluded_reason := CASE WHEN p_excluded THEN COALESCE(v_reason, v_row.excluded_reason) END;
  IF p_excluded AND v_excluded_reason IS NULL THEN
    RAISE EXCEPTION 'Ghi lý do khi bỏ toà ra ngoài' USING ERRCODE = '22023', HINT = 'building_duty_invalid';
  END IF;

  v_before := jsonb_build_object('manager_user_id', v_row.manager_user_id, 'cleaning_crew_id', v_row.cleaning_crew_id,
                                 'excluded', v_row.excluded, 'excluded_reason', v_row.excluded_reason);
  v_after := jsonb_build_object('manager_user_id', p_manager, 'cleaning_crew_id', p_crew,
                                'excluded', p_excluded, 'excluded_reason', v_excluded_reason);
  IF v_before = v_after AND v_row.version > 0 THEN
    RETURN jsonb_build_object('building_id', p_building, 'version', v_row.version, 'changed', false) || v_after;
  END IF;

  UPDATE public.building_duties d
     SET manager_user_id = p_manager, cleaning_crew_id = p_crew, excluded = p_excluded,
         excluded_reason = v_excluded_reason, version = v_row.version + 1, updated_by = v_uid, updated_at = now()
   WHERE d.building_id = p_building;
  INSERT INTO public.building_duty_events (organization_id, building_id, actor, source, version, before_state, after_state, reason)
  VALUES (v_org, p_building, v_uid, 'owner', v_row.version + 1,
          CASE WHEN v_row.version > 0 THEN v_before END, v_after, v_reason);

  RETURN jsonb_build_object('building_id', p_building, 'version', v_row.version + 1, 'changed', true) || v_after;
END;
$fn$;

-- Đổi tên hiển thị bên vệ sinh: chỉ chủ công ty. Sai phiên bản ⇒ PT409.
CREATE OR REPLACE FUNCTION public.rename_cleaning_crew_v1(p_crew uuid, p_display_name text, p_expected_version bigint)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_row public.cleaning_crews%ROWTYPE;
  v_name text := btrim(p_display_name);
BEGIN
  -- Kiểm quyền trước khi khoá dòng: người ngoài công ty không giữ được khoá của bên vệ sinh.
  SELECT c.organization_id INTO v_org FROM public.cleaning_crews c WHERE c.id = p_crew;
  IF v_uid IS NULL OR v_org IS NULL OR NOT app_private.ie_actor_is_company_owner_v1(v_org, v_uid) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty được đổi tên bên vệ sinh' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT v_row FROM public.cleaning_crews c WHERE c.id = p_crew FOR UPDATE;
  IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Tên bên vệ sinh từ 1 đến 80 ký tự' USING ERRCODE = '22023', HINT = 'cleaning_crew_invalid';
  END IF;
  IF p_expected_version IS NULL OR v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Bên vệ sinh vừa được đổi ở nơi khác — tải lại rồi sửa tiếp'
      USING ERRCODE = 'PT409', HINT = 'cleaning_crew_stale',
            DETAIL = format('version %s, expected %s', v_row.version, p_expected_version);
  END IF;
  IF v_name = v_row.display_name THEN
    RETURN jsonb_build_object('id', v_row.id, 'display_name', v_row.display_name, 'version', v_row.version, 'changed', false);
  END IF;
  UPDATE public.cleaning_crews c
     SET display_name = v_name, version = v_row.version + 1, updated_by = v_uid, updated_at = now()
   WHERE c.id = p_crew;
  RETURN jsonb_build_object('id', v_row.id, 'display_name', v_name, 'version', v_row.version + 1, 'changed', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.list_building_duties_v1(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_building_duty_v1(uuid, uuid, uuid, boolean, text, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rename_cleaning_crew_v1(uuid, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_building_duties_v1(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_building_duty_v1(uuid, uuid, uuid, boolean, text, bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rename_cleaning_crew_v1(uuid, text, bigint) TO authenticated, service_role;

COMMIT;
