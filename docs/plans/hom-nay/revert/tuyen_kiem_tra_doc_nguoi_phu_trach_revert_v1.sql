-- LÙI của 20261218092728_tuyen_kiem_tra_doc_nguoi_phu_trach.sql (D1A, Hôm nay đợt 1) — viết sẵn 18/12/2026, KHÔNG phải
-- migration (docs/plans/hom-nay/revert/, như docs/plans/hermes-crm/revert/). Trả public.v5_route_candidates(uuid) về ĐÚNG thân
-- production đọc bằng pg_get_functiondef ngày 18/12/2026 (md5(replace(prosrc, chr(13), '')) = 3b07d555e6de5acf2d22a2396d276a2a,
-- bản #620 «inspection-cycle-346-v1»). Chữ ký, kiểu trả về, chủ sở hữu, quyền (postgres + service_role) giữ nguyên.
--
-- DÙNG KHI: sau khi áp D1A, ảnh chụp tuyến (scripts/tests/tuyen-kiem-tra-truoc-sau.sql) lệch ngoài dự báo của
-- scripts/tests/tuyen-kiem-tra-du-bao-d1a.sql, hoặc quản lý báo mất/thừa toà trên tuyến kiểm tra.
-- KHÔNG LÙI: bảng building_duties, cleaning_crews, lịch ngày làm (20261218092724/092726) và mọi thứ của D1B/D1C/D1D — chúng
-- không đọc v5_route_candidates. Sau khi lùi: tuyến lại theo staff_assignments, hạn FULL rơi Chủ nhật/ngày lễ lại báo
-- «quá hạn» đúng ngày đó, Chủ nhật lại có toà bucket 0/1. Bộ sinh việc kiểm tra nhà của D1C (inspection_due_buildings_v1)
-- vẫn theo luật ngày làm ⇒ trên Chủ nhật/ngày lễ tuyến có thể báo đến hạn mà Hôm nay không có việc (lệch có biết trước).
-- v5_route_candidates_self() không đổi (chỉ gọi v5_route_candidates(auth.uid())).
--
-- CÁCH ÁP (lane đã review, không chạy tay trên production):
--   1. node scripts/tao-ten-migration.mjs tuyen_kiem_tra_doc_nguoi_phu_trach_revert_v1 → chép file này sang
--      supabase/migrations/<tên đó>.sql; sinh lại provenance như migration thường.
--   2. TEST: npm run test-env:thu-sql -- supabase/migrations/<tên>.sql (ROLLBACK) rồi theo lane TEST.
--   3. Production qua migrate:forward như migration thường; chụp lại tuyến bằng tuyen-kiem-tra-truoc-sau.sql.
-- $requires$ chỉ nhận thân D1A (ce144cb9…, bản đã sửa sau review 18/12) hoặc thân production cũ (3b07d555…, chạy lại = không đổi); thân khác ⇒ dừng.
-- Idempotent (CREATE OR REPLACE, quyền khẳng định lại).
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
DECLARE
  v_md5 text;
BEGIN
  IF to_regprocedure('public.v5_route_candidates(uuid)') IS NULL
    OR to_regprocedure('public.v5_route_candidates_self()') IS NULL
    OR to_regclass('public.building_coverage') IS NULL
    OR to_regclass('app_private.full_visit_notes') IS NULL
    OR to_regclass('app_private.day_plans') IS NULL
    OR to_regprocedure('app_private.staff_day_member_ids_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.v5_salary_org_of_user_v1(uuid)') IS NULL THEN
    RAISE EXCEPTION 'tuyen_kiem_tra_revert_requires_missing' USING ERRCODE = '55000';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_proc p
   WHERE p.oid = 'public.v5_route_candidates(uuid)'::regprocedure;
  IF v_md5 <> ALL (ARRAY['ce144cb9b6ad55eb0508f83184ffb2bf', '3b07d555e6de5acf2d22a2396d276a2a']) THEN
    RAISE EXCEPTION 'v5_route_candidates khác thân D1A và thân production cũ — dừng, đọc lại thân đang chạy (md5 %)', v_md5
      USING ERRCODE = '55000';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_proc p
   WHERE p.oid = 'public.v5_route_candidates_self()'::regprocedure;
  IF v_md5 <> '3c25426193eb78b840725b603518ab51' THEN
    RAISE EXCEPTION 'v5_route_candidates_self khác bản đã rà — dừng (md5 %)', v_md5 USING ERRCODE = '55000';
  END IF;
END $requires$;

-- Thân production 18/12/2026, nguyên văn từ pg_get_functiondef.
CREATE OR REPLACE FUNCTION public.v5_route_candidates(p_user uuid)
 RETURNS TABLE(building_id uuid, building_name text, cluster_id text, latitude double precision, longitude double precision, street_address text, ward text, district text, province text, public_map_url text, last_touch_date date, last_full_date date, days_since_touch integer, days_since_full integer, vacant_rooms bigint, rooms_total bigint, expiring_contracts bigint, open_jobs bigint, score numeric, priority_bucket integer, priority_label text, touch_sla_days integer, full_interval_days integer, checked_today boolean, last_full_by_name text, color text, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- inspection-cycle-346-v1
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
BEGIN
  RETURN QUERY
  WITH scope AS (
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
      END AS override_sla
    FROM base x
  ), classified AS (
    SELECT
      x.*,
      COALESCE(
        x.override_sla,
        CASE WHEN x.is_hot THEN v_sla_hot ELSE v_sla END
      ) AS effective_sla,
      CASE WHEN v_cycle AND x.d_full BETWEEN 4 AND v_full_interval-1 THEN
        CASE
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today AND n.early) THEN 'full_tomorrow'
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today-1 AND n.early) THEN 'full_return'
          WHEN EXISTS (
            SELECT 1 FROM public.jobs j WHERE j.organization_id=v_org AND j.building_id=x.building_id
              AND j.assignee_id=p_user AND (
                (j.status='IN_PROGRESS' AND (j.deadline IS NULL OR public.vn_local_date(j.deadline)<=v_today))
                OR (j.status='COMPLETED' AND public.vn_local_date(j.completion_time)=v_today))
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
        WHEN c.last_full_date IS NULL OR c.d_full >= v_full_interval THEN 0
        WHEN c.paired IN ('full_bundle','full_return') THEN 1
        WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN 1
        WHEN c.paired='full_tomorrow' THEN 3
        WHEN c.d_full >= GREATEST(v_full_interval - 1, 0)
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
      WHEN v_cycle AND p.d_full=v_full_interval-1 AND p.bucket=2 THEN 'full_upcoming'
      WHEN p.bucket=1 THEN 'visit_due'
      WHEN p.bucket=2 THEN 'due_soon'
      WHEN p.bucket=4 THEN 'checked_today'
      ELSE 'fresh'
    END,
    p.effective_sla,
    v_full_interval,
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

DO $verify$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = 'public.v5_route_candidates(uuid)'::regprocedure) <> '3b07d555e6de5acf2d22a2396d276a2a' THEN
    RAISE EXCEPTION 'v5_route_candidates chưa về đúng thân production cũ' USING ERRCODE = '55000';
  END IF;
END $verify$;

COMMIT;
