-- =====================================================================
-- Tuyến kiểm tra nhà, hàm lõi quyền, loại thu chi, loại việc, ô chọn phòng: trả lời nhanh hơn. KHÔNG đổi ai thấy gì.
--
-- VÌ SAO (đo ngày 23/12/2026)
--   1. v5_route_candidates: Postgres chép nội dung các bước CTE vào nhau nên một câu nhỏ thành 226 truy vấn con; riêng
--      việc lập kế hoạch đã mất 430–460 ms trên production, lặp lại ở quá nửa số lần gọi vì kết nối API rảnh 30 giây là đóng.
--      Giữ riêng bước «classified» (AS MATERIALIZED) còn 23 ms, cùng kết quả, cùng thứ tự.
--   2. Bốn hàm lõi quyền bị lập kế hoạch lại ở năm lần gọi đầu của MỖI kết nối (authorized_scope_v3: 13 ms mỗi lần trên
--      production) rồi mới dùng bản dùng chung. Ghim bản dùng chung ngay từ lần đầu; hai hàm tuyến cũng vậy.
--   3. Luật đọc loại thu chi, loại việc: hàm không tuỳ dòng nhưng chạy lại ở từng dòng. Bọc (SELECT …) để chạy một lần.
--   4. ie_form_rooms hỏi quyền theo toà thay vì theo phòng.
--
-- KHÔNG ĐỔI: chữ ký, quyền gọi hàm, điều kiện được xem. CHẠY LẠI: vô hại.
-- LÙI: đặt lại định nghĩa trước bản này (20261218224742, 20260801090000), ALTER FUNCTION … RESET plan_cache_mode, bỏ (SELECT …).
-- BẪY: migration sau dùng CREATE OR REPLACE cho hàm được ghim mà quên dòng SET plan_cache_mode thì mất ghim (chỉ chậm lại);
--      quyenVaTuyenNhanhHonMigration.test.ts canh chỗ này.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
DECLARE r record; than text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.v5_route_candidates(uuid)', '38a046191197dd0686f456efb9cf1218', 'ba1d71722635d3bbd6d834b2726561a0'),
    ('public.ie_form_rooms(uuid)', '957383e6b640c48609133e0c1b344c4d', 'd056be98452032b4f698f38b53290d61')
  ) AS t(ham, cu, moi) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO than FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(r.ham);
    IF than IS NULL OR than NOT IN (r.cu, r.moi) THEN
      RAISE EXCEPTION '% đang chạy khác bản đã rà ngày 23/12/2026 — lấy lại định nghĩa rồi rà lại, không đè', r.ham USING ERRCODE = '55000';
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('public.income_expense_types', 'income_expense_types_select_rbac', true, 'can_access_org_entity(''categories''::text, ''view''::text)', '( SELECT can_access_org_entity'),
    ('public.income_expense_types', 'income_expense_types_restricted_select', false, '((is_restricted = false) OR (user_id = auth.uid()) OR can_view_restricted_ie() OR can_create_restricted_ie())', '( SELECT can_view_restricted_ie'),
    ('public.job_types', 'job_types_select_rbac', true, 'can_access_org_entity(''task_types''::text, ''view''::text)', '( SELECT can_access_org_entity')
  ) AS t(bang, ten, cho_phep, cu, dau_moi) LOOP
    SELECT pg_get_expr(p.polqual, p.polrelid) INTO than FROM pg_catalog.pg_policy p
     WHERE p.polrelid = to_regclass(r.bang) AND p.polname = r.ten AND p.polcmd = 'r' AND p.polpermissive = r.cho_phep;
    IF than IS NULL OR (replace(than, 'public.', '') <> replace(r.cu, 'public.', '') AND position(r.dau_moi IN than) = 0) THEN
      RAISE EXCEPTION 'Luật %.% đang chạy khác bản đã rà ngày 23/12/2026', r.bang, r.ten USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$requires$;

-- 1. Tuyến kiểm tra. Chép nguyên thân đang chạy; chỉ thêm chữ MATERIALIZED ở bước classified và dòng SET plan_cache_mode.
CREATE OR REPLACE FUNCTION public.v5_route_candidates(p_user uuid)
 RETURNS TABLE(building_id uuid, building_name text, cluster_id text, latitude double precision, longitude double precision, street_address text, ward text, district text, province text, public_map_url text, last_touch_date date, last_full_date date, days_since_touch integer, days_since_full integer, vacant_rooms bigint, rooms_total bigint, expiring_contracts bigint, open_jobs bigint, score numeric, priority_bucket integer, priority_label text, touch_sla_days integer, full_interval_days integer, checked_today boolean, last_full_by_name text, color text, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
-- inspection-cycle-346-v1
-- building-duties-workday-v1
DECLARE
  v_org uuid := app_private.v5_salary_org_of_user_v1(p_user);
  v_cfg JSONB := public.get_salary_v5_config(v_org);
  v_cycle boolean := v_org='aaaa0000-0000-4000-8000-000000000001'::uuid
    AND p_user IN (SELECT app_private.staff_day_member_ids_v1(v_org,public.vn_local_date(now())));
  v_sla INT := COALESCE((v_cfg->'coverage_v5'->>'sla_days')::int, 4);
  v_sla_hot INT := COALESCE((v_cfg->'coverage_v5'->>'sla_hot_days')::int, 3);
  v_full_interval INT := CASE WHEN v_cycle THEN LEAST(6, COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 6))
    ELSE COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 7) END;
  v_today DATE := public.vn_local_date(now());
  -- Chủ nhật, ngày lễ của công ty: không toà nào đến hạn trong ngày.
  v_workday boolean := COALESCE(app_private.org_is_workday_v1(v_org, public.vn_local_date(now())), true);
  -- Người đang phụ trách ít nhất một toà (không loại trừ) thì tuyến theo building_duties; ai không phụ trách toà nào
  -- (chủ, tài khoản thấy mọi toà, người ngoài đội) giữ ĐÚNG phạm vi cũ của thân production.
  v_has_duty boolean := EXISTS (SELECT 1 FROM public.building_duties d WHERE d.organization_id = v_org AND d.manager_user_id = p_user AND NOT d.excluded);
BEGIN
  RETURN QUERY
  WITH legacy_scope AS (
    SELECT sa.building_id
    FROM public.staff_assignments sa
    WHERE sa.staff_id = p_user
      AND sa.building_id IS NOT NULL
    UNION
    SELECT ab.building_id
    FROM public.staff_assignments sa
    JOIN public.area_buildings ab ON ab.area_id = sa.area_id
    WHERE sa.staff_id = p_user
      AND sa.area_id IS NOT NULL
    UNION
    SELECT b.id
    FROM public.staff_assignments sa
    JOIN public.buildings b ON b.user_id = sa.user_id
    WHERE sa.staff_id = p_user
      AND sa.building_id IS NULL
      AND sa.area_id IS NULL
  ), scope AS (
    -- Không phụ trách toà nào: phạm vi cũ nguyên vẹn.
    SELECT l.building_id
    FROM legacy_scope l
    WHERE NOT v_has_duty
    UNION
    -- Toà đã giao: chỉ người phụ trách (building_duties, cùng nguồn với app_private.building_manager_v1).
    SELECT d.building_id
    FROM public.building_duties d
    WHERE v_has_duty
      AND d.organization_id = v_org
      AND d.manager_user_id = p_user
      AND NOT d.excluded
      AND app_private.duty_can_view_v1(p_user, d.building_id)
    UNION
    -- Người phụ trách, toà chưa giao hoặc chưa có dòng: giữ phạm vi cũ. Toà loại trừ hoặc đã giao người khác: bỏ.
    SELECT l.building_id
    FROM legacy_scope l
    WHERE v_has_duty
      AND NOT EXISTS (
      SELECT 1 FROM public.building_duties d
      WHERE d.organization_id = v_org AND d.building_id = l.building_id
        AND (d.excluded OR d.manager_user_id IS NOT NULL))
  ), base AS (
    SELECT
      bc.building_id,
      bc.building_name,
      bc.cluster_id,
      b.latitude::double precision AS latitude,
      b.longitude::double precision AS longitude,
      b.street_address,
      b.ward,
      b.district,
      b.province,
      b.public_map_url,
      bc.last_touch_date,
      bc.last_full_date,
      bc.days_since_touch::int AS d_touch,
      bc.days_since_full::int AS d_full,
      CASE
        WHEN jsonb_typeof(
          v_cfg->'coverage_v5'->'building_overrides'->bc.building_id::text
        ) = 'object'
        THEN v_cfg->'coverage_v5'->'building_overrides'->bc.building_id::text
        ELSE '{}'::jsonb
      END AS building_override,
      bc.vacant_rooms,
      bc.rooms_total,
      (SELECT COUNT(*)
       FROM public.contracts c
       JOIN public.rooms r ON r.id = c.room_id
       WHERE r.building_id = bc.building_id
         AND r.deleted_at IS NULL
         AND c.status = 'ACTIVE'
         AND c.deleted_at IS NULL
         AND c.end_date BETWEEN v_today AND v_today + 30) AS expiring,
      (SELECT COUNT(*)
       FROM public.jobs j
       WHERE j.building_id = bc.building_id
      AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE) AND j.held_reason IS NULL
         AND j.status = 'IN_PROGRESS') AS open_jobs,
      lf.full_by_name
    FROM public.building_coverage bc
    JOIN scope s ON s.building_id = bc.building_id
    JOIN public.buildings b ON b.id = bc.building_id
    LEFT JOIN LATERAL (
      SELECT p.full_name AS full_by_name
      FROM public.inspection_sessions ins
      LEFT JOIN public.profiles p ON p.id = ins.user_id
      WHERE ins.building_id = bc.building_id
        AND ins.type = 'FULL'
        AND ins.status = 'passed'
      ORDER BY ins.session_date DESC, ins.ended_at DESC NULLS LAST,
               ins.started_at DESC, ins.id DESC
      LIMIT 1
    ) lf ON true
    WHERE bc.rooms_total > 0 AND (NOT coalesce(v_cycle,false) OR b.organization_id=v_org)
      AND b.deleted_at IS NULL
      AND COALESCE(b.is_virtual, false) = false
      AND b.status = 'ACTIVE'
  ), resolved AS (
    SELECT
      x.*,
      CASE
        WHEN jsonb_typeof(x.building_override->'is_hot') = 'boolean'
        THEN (x.building_override->>'is_hot')::boolean
        ELSE x.vacant_rooms > 0
      END AS is_hot,
      CASE
        WHEN jsonb_typeof(x.building_override->'sla_days') = 'number' THEN
          CASE
            WHEN (x.building_override->>'sla_days')::numeric >= 1
              AND (x.building_override->>'sla_days')::numeric <= 2147483647
              AND trunc((x.building_override->>'sla_days')::numeric)
                = (x.building_override->>'sla_days')::numeric
            THEN (x.building_override->>'sla_days')::int
          END
      END AS override_sla,
      -- Số ngày tới hạn FULL của kỳ này: hạn rơi Chủ nhật / ngày lễ thì sang ngày làm kế tiếp.
      CASE
        WHEN x.last_full_date IS NULL THEN v_full_interval
        ELSE GREATEST(v_full_interval, COALESCE(
          app_private.org_next_workday_v1(v_org, x.last_full_date + v_full_interval) - x.last_full_date,
          v_full_interval))
      END AS full_days
    FROM base x
  ), classified AS MATERIALIZED (
    SELECT
      x.*,
      COALESCE(
        x.override_sla,
        CASE WHEN x.is_hot THEN v_sla_hot ELSE v_sla END
      ) AS effective_sla,
      CASE WHEN v_cycle AND v_workday AND x.d_full BETWEEN 4 AND x.full_days-1 THEN
        CASE
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today AND n.early) THEN 'full_tomorrow'
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today-1 AND n.early) THEN 'full_return'
          WHEN EXISTS (
            SELECT 1 FROM public.jobs j WHERE j.organization_id=v_org AND j.building_id=x.building_id
      AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE) AND j.held_reason IS NULL
              AND j.assignee_id=p_user AND (
                (j.status='IN_PROGRESS' AND (j.deadline IS NULL OR public.vn_local_date(j.deadline)<=v_today))
                OR (j.status='COMPLETED' AND j.system_close_reason IS NULL
                    AND public.vn_local_date(j.completion_time)=v_today))
          ) OR EXISTS (
            SELECT 1 FROM app_private.day_plans a
            WHERE a.organization_id=v_org AND a.assignee=p_user
              AND app_private.day_due_v1(a,v_today)
              AND length(btrim(x.building_name))>0
              AND strpos(' '||regexp_replace(lower(a.title),'[^[:alnum:]]+',' ','g')||' ',
                ' '||regexp_replace(lower(btrim(x.building_name)),'[^[:alnum:]]+',' ','g')||' ')>0
              AND NOT EXISTS (SELECT 1 FROM app_private.day_actions z
                WHERE z.organization_id=v_org AND z.plan=a.id AND z.work_day=v_today AND z.state='cancelled')
          ) OR EXISTS (
            -- Ưu tiên người thực thu trên đợt V5. Tiền mặt là cơ hội ghép lịch,
            -- không cấp dấu ghé hoặc công khi thiếu GPS. Không gợi ý dựa vào chuyển khoản từ xa.
            SELECT 1 FROM public.income_expenses ie
            LEFT JOIN public.invoice_payment_collections pay ON pay.id=ie.payment_collection_id AND pay.organization_id=v_org
            LEFT JOIN public.invoices inv ON inv.id=pay.invoice_id AND inv.organization_id=v_org
            WHERE ie.organization_id=v_org AND ie.deleted_at IS NULL AND ie.reversal_of_income_expense_id IS NULL
              AND coalesce(ie.building_id,inv.building_id,(SELECT rm.building_id FROM public.rooms rm
                WHERE rm.id=coalesce(ie.room_id,inv.room_id) AND rm.organization_id=v_org))=x.building_id
              AND ie.created_at >= (v_today::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
              AND ie.created_at < ((v_today+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
              AND ((ie.payment_collection_id IS NULL AND ie.user_id=p_user AND ie.collect_geofence_status='ok')
                OR (pay.actor_id=p_user AND pay.status='ACTIVE' AND (
                  ie.collect_geofence_status='ok' OR (ie.collect_geofence_status IS DISTINCT FROM 'out_of_range'
                    AND pay.collection_date=v_today AND EXISTS (SELECT 1 FROM public.invoice_payment_tenders tender
                      WHERE tender.organization_id=v_org AND tender.collection_id=pay.id AND tender.voucher_id=ie.id
                        AND tender.payment_method='TM')))))
          ) OR EXISTS (
            SELECT 1 FROM app_private.gps_checkin_pings g WHERE g.organization_id=v_org AND g.user_id=p_user
              AND g.nearest_building_id=x.building_id AND g.nearest_distance_m<=70 AND NOT g.is_mock
              AND g.fix_status='fresh' AND public.vn_local_date(g.recorded_at)=v_today
          ) OR EXISTS (
            SELECT 1 FROM public.inspection_sessions s WHERE s.building_id=x.building_id AND s.user_id=p_user
              AND s.session_date=v_today AND s.status IN ('open','presence','quick_done')
          ) THEN 'full_bundle'
        END
      END AS paired,

      ROUND(
        LEAST(COALESCE(x.d_touch, 999), 60) * (1 + x.rooms_total / 20.0)
        + CASE WHEN x.is_hot THEN 10 ELSE 0 END
        + LEAST(5 * x.expiring, 10)
        + CASE WHEN x.open_jobs > 0 THEN 15 ELSE 0 END,
        1
      ) AS risk_score
    FROM resolved x
  ), prioritized AS (
    SELECT
      c.*,
      CASE
        WHEN c.last_full_date = v_today THEN 4
        WHEN c.last_full_date IS NULL OR c.d_full >= c.full_days THEN CASE WHEN v_workday THEN 0 ELSE 2 END
        WHEN c.paired IN ('full_bundle','full_return') THEN 1
        WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN CASE WHEN v_workday THEN 1 ELSE 2 END
        WHEN c.paired='full_tomorrow' THEN 3
        WHEN c.d_full >= GREATEST(c.full_days - 1, 0)
          OR c.d_touch >= GREATEST(c.effective_sla - 1, 0) THEN 2
        ELSE 3
      END AS bucket
    FROM classified c
  )
  SELECT
    p.building_id,
    p.building_name,
    p.cluster_id,
    p.latitude,
    p.longitude,
    p.street_address,
    p.ward,
    p.district,
    p.province,
    p.public_map_url,
    p.last_touch_date,
    p.last_full_date,
    p.d_touch,
    p.d_full,
    p.vacant_rooms,
    p.rooms_total,
    p.expiring,
    p.open_jobs,
    p.risk_score,
    p.bucket,
    CASE
      WHEN p.bucket=0 AND v_cycle THEN 'mandatory_full'
      WHEN p.bucket=0 THEN CASE WHEN p.last_full_date IS NULL THEN 'never_full' ELSE 'full_overdue' END
      WHEN p.paired IS NOT NULL THEN p.paired
      WHEN v_cycle AND p.d_full=p.full_days-1 AND p.bucket=2 THEN 'full_upcoming'
      WHEN p.bucket=1 THEN 'visit_due'
      WHEN p.bucket=2 THEN 'due_soon'
      WHEN p.bucket=4 THEN 'checked_today'
      ELSE 'fresh'
    END,
    p.effective_sla,
    p.full_days,
    COALESCE(p.last_full_date = v_today, false),
    p.full_by_name,
    CASE WHEN p.bucket IN (0, 1) THEN 'red' WHEN p.bucket = 2 THEN 'yellow' ELSE 'green' END,
    TRIM(BOTH ' ·' FROM CONCAT_WS(' · ',
      CASE WHEN p.last_full_date IS NULL THEN 'Chưa từng kiểm tra FULL'
           ELSE p.d_full || ' ngày chưa kiểm tra FULL' END,
      CASE WHEN p.last_touch_date IS NULL THEN 'Chưa có lần ghé được ghi nhận'
           WHEN p.last_touch_date IS DISTINCT FROM p.last_full_date
             THEN p.d_touch || ' ngày từ lần ghé gần nhất' END,
      CASE WHEN p.vacant_rooms > 0 THEN p.vacant_rooms || ' phòng đang chào khách' END,
      CASE WHEN p.expiring > 0 THEN p.expiring || ' HĐ sắp đáo hạn' END,
      CASE WHEN p.open_jobs > 0 THEN 'có việc đang mở' END
    ))
  FROM prioritized p
  ORDER BY
    p.bucket,
    CASE WHEN p.paired IN ('full_bundle','full_return') THEN 0 ELSE 1 END,
    CASE WHEN p.bucket = 0 OR p.paired IS NOT NULL THEN p.d_full ELSE p.d_touch END DESC NULLS FIRST,
    p.risk_score DESC,
    p.building_name,
    p.building_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.v5_route_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v5_route_candidates(uuid) TO service_role;

-- 2. Ghim kế hoạch dùng chung.
ALTER FUNCTION public.staff_day_team_v1(date,uuid) SET plan_cache_mode TO 'force_generic_plan';
ALTER FUNCTION app_private.authorized_scope_v3(text,uuid) SET plan_cache_mode TO 'force_generic_plan';
ALTER FUNCTION app_private.can_v3(text,uuid,uuid) SET plan_cache_mode TO 'force_generic_plan';
ALTER FUNCTION app_private.has_any_scope_v3(text) SET plan_cache_mode TO 'force_generic_plan';
ALTER FUNCTION app_private.duty_can_view_v1(uuid,uuid) SET plan_cache_mode TO 'force_generic_plan';

-- 3. Ô chọn phòng của form thu chi.
CREATE OR REPLACE FUNCTION public.ie_form_rooms(_building_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF rooms
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
  -- Hỏi quyền mỗi toà MỘT lần rồi mới lấy phòng; bản cũ hỏi lại ở từng phòng.
  WITH toa AS MATERIALIZED (
    SELECT b.id FROM public.buildings b
     WHERE (_building_id IS NULL OR b.id = _building_id)
       AND (public.can_access_building(b.id) OR public.ie_all_buildings_scope(b.id))
       -- ORG_ISOLATION_V1: giữ nguyên hai mệnh đề của bản cũ.
       AND NOT ((SELECT public.is_super_admin()) AND b.organization_id = ANY((SELECT public.sandbox_org_ids())::uuid[]))
       AND NOT (((SELECT public.is_super_admin()) OR (SELECT public.is_admin())) AND b.user_id = ANY((SELECT public.demo_user_ids())::uuid[]))
  )
  SELECT r.* FROM public.rooms r
  WHERE r.deleted_at IS NULL AND r.building_id IN (SELECT id FROM toa)
  ORDER BY r.created_at, r.id;
$function$;
REVOKE ALL ON FUNCTION public.ie_form_rooms(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ie_form_rooms(uuid) TO authenticated, service_role;

-- 4. Loại thu chi, loại việc.
ALTER POLICY income_expense_types_select_rbac ON public.income_expense_types
  USING ((SELECT public.can_access_org_entity('categories'::text, 'view'::text)));
ALTER POLICY income_expense_types_restricted_select ON public.income_expense_types
  USING ((is_restricted = false) OR (user_id = (SELECT auth.uid())) OR (SELECT public.can_view_restricted_ie()) OR (SELECT public.can_create_restricted_ie()));
ALTER POLICY job_types_select_rbac ON public.job_types
  USING ((SELECT public.can_access_org_entity('task_types'::text, 'view'::text)));

DO $check$
DECLARE r record;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_proc p WHERE 'plan_cache_mode=force_generic_plan' = ANY (p.proconfig)
       AND p.oid IN ('public.v5_route_candidates(uuid)'::regprocedure, 'public.staff_day_team_v1(date,uuid)'::regprocedure, 'app_private.authorized_scope_v3(text,uuid)'::regprocedure, 'app_private.can_v3(text,uuid,uuid)'::regprocedure, 'app_private.has_any_scope_v3(text)'::regprocedure, 'app_private.duty_can_view_v1(uuid,uuid)'::regprocedure)) <> 6 THEN
    RAISE EXCEPTION 'Thiếu ghim kế hoạch ở một trong 6 hàm';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = 'public.v5_route_candidates(uuid)'::regprocedure) <> 'ba1d71722635d3bbd6d834b2726561a0'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = 'public.ie_form_rooms(uuid)'::regprocedure) <> 'd056be98452032b4f698f38b53290d61' THEN
    RAISE EXCEPTION 'Thân hàm sau khi áp không phải bản đã thử';
  END IF;
  IF has_function_privilege('authenticated', 'public.v5_route_candidates(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.v5_route_candidates(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.ie_form_rooms(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.ie_form_rooms(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền gọi hàm bị đổi';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.income_expense_types', 'income_expense_types_select_rbac', '( SELECT can_access_org_entity'),
    ('public.income_expense_types', 'income_expense_types_restricted_select', '( SELECT can_view_restricted_ie'),
    ('public.job_types', 'job_types_select_rbac', '( SELECT can_access_org_entity')
  ) AS t(bang, ten, dau_moi) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = r.bang::regclass AND p.polname = r.ten
                     AND position(r.dau_moi IN pg_get_expr(p.polqual, p.polrelid)) > 0) THEN
      RAISE EXCEPTION 'Luật %.% chưa đổi', r.bang, r.ten;
    END IF;
  END LOOP;
END
$check$;

COMMIT;
