-- =====================================================================
-- Kiểm tra FULL tối đa 3 ngày một lần; danh sách Hôm nay chỉ còn toà đến hạn.
--
-- CHỦ CHỐT (28/12/2026)
--   1. Mỗi toà phải có FULL trong 3 ngày kể từ lần FULL gần nhất. Ngày kiểm là ngày 0: kiểm 28/12 thì hạn thứ Năm 31/12.
--      Hạn rơi Chủ nhật hoặc ngày công ty nghỉ thì kéo VỀ ngày làm liền trước (luật cũ: 6 ngày, đẩy TỚI ngày làm kế tiếp).
--      Nghỉ dài tới mức cả 3 ngày đều nghỉ thì hạn là ngày làm đầu tiên sau kỳ nghỉ. Ngày nghỉ khai muộn cũng vậy: chỉ kéo về
--      khi đã khai trước ngày hạn mới, để người đã làm đúng hạn không bị tính trễ ngược.
--   2. Toà chưa đến hạn không lên danh sách nữa: bỏ «nên ghé», «sắp đến nhịp», «ghép FULL». App chỉ hỏi «kiểm tra FULL luôn
--      hay để sau» lúc quản lý đóng một việc ngay tại toà có hạn là hôm nay hoặc ngày làm kế tiếp.
--   Chỉ áp cho đội vận hành của iHome (mã công ty bên dưới và staff_day_member_ids_v1). Người khác, công ty khác: không đổi.
--
-- CHUYỂN TIẾP: hạn mới rơi trước ngày bắt đầu (2026-12-29) thì hạn là ngày bắt đầu, không muộn hơn hạn cũ (FULL + 6 ngày, đẩy tới
--   ngày làm; nhịp công ty đang đặt 7 nên luật cũ luôn ra 6). Không ai bị tính trễ vì luật mới tính ngược về trước.
--   Ngày bắt đầu phải là ngày làm và là ngày làm đầu tiên SAU lúc áp bản này; nó nằm ở full_cycle_due_v1 và ở phần vá báo cáo.
--   Sau khi áp mà công ty khai nghỉ đúng ngày bắt đầu thì hạn dồn sang ngày làm kế tiếp.
--
-- SỬA
--   app_private.full_cycle_due_v1            MỚI, nguồn hạn duy nhất của đội vận hành.
--   app_private.inspection_full_interval_v1, app_private.inspection_due_buildings_v1   nguồn máy giao việc «kiểm tra nhà».
--   public.v5_route_candidates               toà chưa đến hạn luôn ở nhóm 3: full_upcoming = hạn không quá ngày làm kế tiếp,
--                                            full_later = hạn xa hơn.
--   app_private.staff_day_route_items_v1     thêm khoá full_open, quick_due: phiên còn dở và kiểm nhanh còn nợ (màn chủ).
--   app_private.full_ticket_follow_due_v1    MỚI, dời phiếu kiểm tra nhà đang mở tới hạn mới của kỳ khi chủ xoá ngày nghỉ.
--   app_private.job_holiday_shift_v1         lượt quét 15 phút gọi thêm hàm trên.
--   app_private.salary_holiday_removed_v1    MỚI, trigger trên salary_holidays: gọi hàm trên ngay trong thao tác xoá. Chỉ có
--                                            lượt quét thì không đủ: xoá sau lượt 23:45, sang ngày phiếu đã thành quá hạn.
--   app_private.job_autogen_inspection_due_v1   bước sinh phiếu giữ một khoá riêng với thao tác xoá ngày nghỉ, xem mục 5c.
--   public.staff_day_team_v1                 due_remaining: đã ghé toà không xoá FULL bắt buộc (Hermes đọc số này).
--   public.staff_period_report_v1            full_late_cycles: kỳ mới đếm khi qua hạn mới, kỳ cũ giữ cách đếm sang ngày 7.
--
-- KHÔNG ĐỔI: chữ ký, cột trả về, quyền gọi hàm, touch_sla_days và báo cáo ghé, cách tính công và lương.
-- CHẠY LẠI: vô hại. LÙI: đặt lại thân trước bản này (20261223024715, 20261218103059, 20261109042700, 20261218103101; hai hàm vá
--   thì đổi ngược đoạn thay), bỏ trigger z30_salary_holiday_removed.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $requires$
DECLARE r record; than text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.v5_route_candidates(uuid)', 'ba1d71722635d3bbd6d834b2726561a0', 'ca213bffe5dbfaf946cded9f8dbe9614'),
    ('app_private.inspection_full_interval_v1(uuid,uuid,date)', 'b2dc7b43d2d9470d33cdc62c1b583d13', 'f2480fa2fbcb7f61deaf97c7ca4ca215'),
    ('app_private.inspection_due_buildings_v1(uuid,date)', '42c048224249ce872dda84e4b0dc1a1b', '43cdb8e4bdd820a32d3561ee60f73da2'),
    ('app_private.staff_day_route_items_v1(uuid,date,uuid[])', 'dc9f5122c31bb5ae85696c318d37fab2', '2777ffe6f9f00f726ac6ebb8759ed75c'),
    ('app_private.job_holiday_shift_v1(uuid,timestamptz)', '6706759e921e55abd5ded9970cab2059', '60d6d71adfdc746bf10d4bfa9a625758'),
    ('app_private.job_autogen_inspection_due_v1(uuid,timestamptz)', '5c52de6208345a05eb807f63f24e26ac', 'c54ddd9a470fba2eca9ced9fbf287c9c')
  ) AS t(ham, cu, moi) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO than FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(r.ham);
    IF than IS NULL OR than NOT IN (r.cu, r.moi) THEN
      RAISE EXCEPTION '% đang chạy khác bản đã rà ngày 28/12/2026 — lấy lại định nghĩa rồi rà lại, không đè', r.ham USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$requires$;

-- 1. Hạn FULL của đội vận hành. Chưa từng FULL ⇒ NULL (nơi gọi coi là bắt buộc ngay, không có số ngày trễ).
--    lui.ngay: ngày làm cuối cùng trong 3 ngày. Ngày nghỉ khai muộn (khai từ đúng ngày đó trở đi) thì không kéo hạn về ngày đã
--    qua: hạn sang ngày làm kế tiếp, trùng ngày máy dời phiếu đang mở. Chủ nhật ai cũng biết trước nên không xét.
CREATE OR REPLACE FUNCTION app_private.full_cycle_due_v1(p_org uuid, p_last_full date)
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH lui AS (
    SELECT max(p_last_full + n) AS ngay FROM generate_series(1, 3) n
     WHERE app_private.org_is_workday_v1(p_org, p_last_full + n)
  ), moi AS (
    SELECT CASE
      WHEN l.ngay IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.salary_holidays h
         WHERE h.organization_id = p_org AND h.holiday_date > l.ngay AND h.holiday_date <= p_last_full + 3
           AND EXTRACT(dow FROM h.holiday_date) <> 0
         GROUP BY h.holiday_date
        HAVING min(public.vn_local_date(h.created_at)) >= l.ngay)
      THEN l.ngay
      ELSE COALESCE(app_private.org_next_workday_v1(p_org, p_last_full + 4), p_last_full + 3) END AS han
      FROM lui l WHERE p_last_full IS NOT NULL
  )
  SELECT CASE WHEN han >= DATE '2026-12-29' THEN han
              ELSE app_private.org_next_workday_v1(p_org, LEAST(p_last_full + 6, DATE '2026-12-29')) END
    FROM moi;
$fn$;
ALTER FUNCTION app_private.full_cycle_due_v1(uuid, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.full_cycle_due_v1(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- 2. Nguồn máy giao việc «kiểm tra nhà». Thân cũ, chỉ đổi nhịp và hạn của đội vận hành.
CREATE OR REPLACE FUNCTION app_private.inspection_full_interval_v1(p_org uuid, p_user uuid, p_day date)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_cfg jsonb := app_private.v5_salary_config_for_org_v1(p_org);
  v_cycle boolean := p_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid
    AND (p_user IS NULL OR p_user IN (SELECT app_private.staff_day_member_ids_v1(p_org, p_day)));
BEGIN
  RETURN CASE WHEN v_cycle THEN 3
              ELSE COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::integer, 7) END;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.inspection_due_buildings_v1(p_org uuid, p_day date)
RETURNS TABLE(building_id uuid, building_name text, manager_user_id uuid, last_full_date date, full_days integer,
              days_since_full integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
#variable_conflict use_column
DECLARE
  -- Đội vận hành, kể cả toà chưa có người phụ trách: hạn 3 ngày. Người ngoài đội và công ty khác giữ luật cũ.
  v_cycle_org constant boolean := p_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid;
  v_team constant uuid[] := CASE WHEN v_cycle_org THEN ARRAY(SELECT app_private.staff_day_member_ids_v1(p_org, p_day)) END;
BEGIN
  IF p_org IS NULL OR p_day IS NULL OR NOT COALESCE(app_private.org_is_workday_v1(p_org, p_day), true) THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH base AS (
    SELECT b.id AS bid,
           b.name::text AS bname,
           app_private.building_manager_v1(b.id) AS duty_manager,
           (SELECT max(s.session_date) FROM public.inspection_sessions s
             WHERE s.building_id = b.id AND s.type = 'FULL' AND s.status = 'passed' AND s.session_date <= p_day) AS last_full
      FROM public.buildings b
     WHERE b.organization_id = p_org
       AND b.deleted_at IS NULL
       AND COALESCE(b.is_virtual, false) = false
       AND b.status::text = 'ACTIVE'
       AND EXISTS (SELECT 1 FROM public.rooms r WHERE r.building_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM public.building_duties d WHERE d.building_id = b.id AND d.excluded)
  ), assigned AS (
    SELECT x.*,
           CASE WHEN x.duty_manager IS NOT NULL AND app_private.org_active_member_v1(p_org, x.duty_manager)
                THEN x.duty_manager END AS mgr
      FROM base x
  ), sized AS (
    SELECT a.*,
           CASE WHEN a.last_full IS NOT NULL AND v_cycle_org AND (a.mgr IS NULL OR a.mgr = ANY (v_team))
                THEN app_private.full_cycle_due_v1(p_org, a.last_full) - a.last_full
                ELSE app_private.inspection_full_days_v1(p_org, a.last_full,
                  app_private.inspection_full_interval_v1(p_org, a.mgr, p_day)) END AS fd
      FROM assigned a
  )
  SELECT z.bid, z.bname, z.mgr, z.last_full, z.fd, (p_day - z.last_full)::integer
    FROM sized z
   WHERE z.last_full IS NULL OR (p_day - z.last_full) >= z.fd
   ORDER BY (p_day - z.last_full) DESC NULLS FIRST, z.bname, z.bid;
END
$fn$;

-- 3. Tuyến kiểm tra. Thân cũ (20261223024715): đổi hạn, bỏ khối ghép FULL và bỏ lần ghé khỏi cách chia nhóm của đội vận hành.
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
  v_full_interval INT := CASE WHEN v_cycle THEN 3
    ELSE COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 7) END;
  v_today DATE := public.vn_local_date(now());
  -- Chủ nhật, ngày lễ của công ty: không toà nào đến hạn trong ngày.
  v_workday boolean := COALESCE(app_private.org_is_workday_v1(v_org, public.vn_local_date(now())), true);
  -- Đội vận hành, trong ngày làm: ngày làm kế tiếp. Toà có hạn tới ngày này mang nhãn full_upcoming.
  v_next_workday DATE := CASE WHEN v_cycle AND v_workday THEN app_private.org_next_workday_v1(v_org, v_today + 1) END;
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
      -- Số ngày tới hạn FULL của kỳ này. Đội vận hành: hạn lấy ở full_cycle_due_v1. Người khác giữ luật cũ: hạn rơi
      -- Chủ nhật / ngày lễ thì sang ngày làm kế tiếp.
      CASE
        WHEN x.last_full_date IS NULL THEN v_full_interval
        WHEN v_cycle THEN app_private.full_cycle_due_v1(v_org, x.last_full_date) - x.last_full_date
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
        -- Đội vận hành chỉ theo hạn FULL: chưa đến hạn thì không lên danh sách, không tính lần ghé.
        WHEN v_cycle THEN 3
        WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN CASE WHEN v_workday THEN 1 ELSE 2 END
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
      -- App hỏi «kiểm tra FULL luôn hay để sau» khi đóng một việc tại toà mang nhãn này hoặc mandatory_full.
      WHEN p.bucket=3 AND p.last_full_date + p.full_days <= v_next_workday THEN 'full_upcoming'
      WHEN p.bucket=3 AND v_cycle THEN 'full_later'
      WHEN p.bucket=1 THEN 'visit_due'
      WHEN p.bucket=2 THEN 'due_soon'
      WHEN p.bucket=4 THEN 'checked_today'
      ELSE 'fresh'
    END,
    p.effective_sla,
    p.full_days,
    COALESCE(p.last_full_date = v_today, false),
    p.full_by_name,
    -- Đội vận hành: ngày nghỉ không tô vàng, để bản tin sáng ngày lễ không nhắc toà.
    CASE WHEN p.bucket IN (0, 1) THEN 'red' WHEN p.bucket = 2 AND v_cycle IS NOT TRUE THEN 'yellow' ELSE 'green' END,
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
    CASE WHEN p.bucket = 0 OR v_cycle THEN p.d_full ELSE p.d_touch END DESC NULLS FIRST,
    p.risk_score DESC,
    p.building_name,
    p.building_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.v5_route_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v5_route_candidates(uuid) TO service_role;

-- 4. Tuyến gửi cho màn chủ. Thân cũ (20261109042700), thêm hai khoá full_open và quick_due.
CREATE OR REPLACE FUNCTION app_private.staff_day_route_items_v1(p_user uuid, p_today date, p_buildings uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
  WITH visited AS (
    SELECT DISTINCT (e->>'building_id')::uuid AS building_id
    FROM jsonb_array_elements(app_private.staff_day_events_v1(p_user, p_today, p_buildings)) e
    WHERE e->>'kind' IN ('session_open', 'session_done', 'job_done')
      AND e->>'building_id' IS NOT NULL
  ), con_do AS (
    -- Đội vận hành: việc còn dở hôm nay ở toà chưa đến hạn cũng phải hiện cho chủ như ở màn của người đó. Gồm phiên chưa
    -- xong (kể cả FULL tạm dừng) và kiểm nhanh còn nợ sau thu tiền (cùng nguồn với pending_checks của get_my_day_summary).
    SELECT s.building_id, s.type = 'FULL' AS la_full FROM public.inspection_sessions s
    WHERE s.user_id = p_user AND s.session_date = p_today AND s.status IN ('open', 'presence')
    UNION ALL
    SELECT (e->>'building_id')::uuid, false FROM public.salary_attendance_day a, jsonb_array_elements(a.evidence) e
    WHERE a.user_id = p_user AND a.work_date = p_today AND a.status = 'pending_check' AND e->>'kind' = 'pending_check'
  ), doi AS (
    SELECT p_user IN (SELECT app_private.staff_day_member_ids_v1('aaaa0000-0000-4000-8000-000000000001'::uuid, p_today)) AS trong_doi
  )
  SELECT COALESCE(jsonb_agg(
    (to_jsonb(c) - 'ordinality') || jsonb_build_object('visited_today', c.building_id IN (SELECT building_id FROM visited))
      || CASE WHEN (SELECT trong_doi FROM doi) THEN jsonb_build_object(
        'full_open', EXISTS (SELECT 1 FROM con_do d WHERE d.building_id = c.building_id AND d.la_full),
        'quick_due', EXISTS (SELECT 1 FROM con_do d WHERE d.building_id = c.building_id AND NOT d.la_full)) ELSE '{}'::jsonb END
    ORDER BY ord
  ), '[]'::jsonb)
  FROM public.v5_route_candidates(p_user) WITH ORDINALITY AS c
  CROSS JOIN LATERAL (SELECT c.ordinality AS ord) o
  WHERE c.building_id = ANY (p_buildings);
$fn$;

-- 5. Hạn của kỳ được kéo về trước ngày nghỉ. Chủ xoá ngày nghỉ đó sau khi máy đã giao phiếu thì hạn của kỳ lùi ra sau; phiếu
--    chưa ai dời tay phải đi theo, nếu không người làm đúng hạn mới vẫn bị tính bỏ việc. Chỉ dời tới: đã báo hạn muộn hơn thì
--    không rút lại, và phiếu theo luật cũ (hạn luôn muộn hơn full_cycle_due_v1) không bị đụng tới. Điều kiện chọn phiếu nằm trọn
--    trong câu khoá: phiếu không dời ở đây thì không giữ, để lượt quét còn dời nó khỏi ngày nghỉ.
CREATE OR REPLACE FUNCTION app_private.full_ticket_follow_due_v1(p_org uuid, p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT j.id, j.deadline, (j.deadline AT TIME ZONE v_tz)::date AS d, h.han
      FROM public.job_sources s
      JOIN public.jobs j ON j.id = s.job_id
      CROSS JOIN LATERAL (SELECT app_private.full_cycle_due_v1(p_org, (s.meta->>'last_full')::date) AS han) h
     WHERE p_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid
       AND s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
       AND j.organization_id = p_org AND j.status = 'IN_PROGRESS'
       AND j.deadline >= (v_day::timestamp AT TIME ZONE v_tz)
       AND h.han > (j.deadline AT TIME ZONE v_tz)::date
       AND NOT EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = j.id AND c.kind <> 'HOLIDAY_SHIFT')
     ORDER BY j.id
       FOR UPDATE OF j SKIP LOCKED
  LOOP
    IF app_private.job_deadline_shift_v1(
         r.id, app_private.job_deadline_on_day_v1(p_org, r.deadline, r.han), 'HOLIDAY_SHIFT', NULL, 'HOLIDAY',
         'Công ty bỏ ngày nghỉ, hạn kiểm tra FULL chuyển từ ' || to_char(r.d, 'DD/MM/YYYY') || ' sang ' || to_char(r.han, 'DD/MM/YYYY') || '.') THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END
$fn$;
ALTER FUNCTION app_private.full_ticket_follow_due_v1(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.full_ticket_follow_due_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- 5b. Lượt quét 15 phút dời hạn việc máy giao theo lịch nghỉ. Thân cũ (20261218103101), thêm bước trên.
CREATE OR REPLACE FUNCTION app_private.job_holiday_shift_v1(p_org uuid, p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  r record;
  v_next date;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT j.id, j.deadline, (j.deadline AT TIME ZONE v_tz)::date AS d
      FROM public.jobs j
     WHERE j.organization_id = p_org
       AND j.status = 'IN_PROGRESS'
       AND j.source_kind = 'SYSTEM'
       AND j.deadline >= (v_day::timestamp AT TIME ZONE v_tz)
       AND j.deadline < ((v_day + 400)::timestamp AT TIME ZONE v_tz)
     ORDER BY j.id
       FOR UPDATE OF j SKIP LOCKED
  LOOP
    IF NOT COALESCE(app_private.org_is_workday_v1(p_org, r.d), true) THEN
      v_next := app_private.org_next_workday_v1(p_org, r.d);
      IF v_next IS NOT NULL AND v_next > r.d THEN
        IF app_private.job_deadline_shift_v1(
             r.id, app_private.job_deadline_on_day_v1(p_org, r.deadline, v_next), 'HOLIDAY_SHIFT', NULL, 'HOLIDAY',
             'Hạn rơi ngày nghỉ ' || to_char(r.d, 'DD/MM/YYYY') || ', máy dời sang ' || to_char(v_next, 'DD/MM/YYYY') || '.') THEN
          v_n := v_n + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;
  -- Phiếu kiểm tra nhà của đội vận hành còn phải theo hạn của kỳ, kể cả khi ngày nghỉ vừa bị xoá.
  RETURN v_n + app_private.full_ticket_follow_due_v1(p_org, p_now);
END
$fn$;

-- 5c. Thao tác xoá ngày nghỉ và bước sinh phiếu kiểm tra nhà của lượt quét không chạy chồng nhau, vì bên này chưa thấy thứ bên kia
--     chưa ghi xong. Khoá riêng, không phải khoá của cả lượt quét: giữ khoá đó qua lượt 23:45 thì việc máy giao khác mất lần dời hạn
--     cuối ngày. Thân cũ (20261218103059), thêm đoạn lấy khoá trước khi sinh.
CREATE OR REPLACE FUNCTION app_private.job_autogen_inspection_due_v1(p_org uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  v_type uuid;
  v_deadline timestamptz;
  v_mgr uuid;
  v_hold text;
  r record;
  v_spawn record;
  v_due integer := 0;
  v_created integer := 0;
  v_held integer := 0;
  v_done integer := 0;
  v_closed integer := 0;
  v_assigned integer := 0;
BEGIN
  IF p_org IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'job_autogen_inspection_due_args' USING ERRCODE = '22023';
  END IF;

  -- (a)
  v_done := app_private.inspection_jobs_complete_v1(p_org, NULL);

  -- (b) Toà loại trừ / xoá mềm / toà ảo / ngừng hoạt động / sang công ty khác.
  FOR r IN
    SELECT s.id AS sid, j.id AS jid
      FROM public.job_sources s
      JOIN public.jobs j ON j.id = s.job_id
      LEFT JOIN public.buildings b ON b.id = s.source_ref_id
     WHERE s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
       AND j.status = 'IN_PROGRESS'
       AND (b.id IS NULL OR b.organization_id IS DISTINCT FROM p_org OR b.deleted_at IS NOT NULL
            OR COALESCE(b.is_virtual, false) OR b.status::text IS DISTINCT FROM 'ACTIVE'
            OR app_private.building_excluded_v1(b.id))
     ORDER BY j.id
       FOR UPDATE OF s, j SKIP LOCKED
  LOOP
    UPDATE public.jobs
       SET status = 'COMPLETED', held_reason = NULL, held_at = NULL, exclude_from_salary = true,
           system_close_reason = 'SOURCE_GONE', system_closed_at = pg_catalog.now()
     WHERE id = r.jid AND status <> 'COMPLETED';
    UPDATE public.job_sources SET state = 'SYSTEM_CLOSED', close_reason = 'SOURCE_GONE' WHERE id = r.sid;
    v_closed := v_closed + 1;
  END LOOP;

  -- (c) Toà vừa được giao người phụ trách ⇒ giao người đó. Giữ LEAVE theo đúng luật của lượt quét phép: chỉ khi người đó
  --     nghỉ vào NGÀY HẠN của việc (việc quá hạn từ hôm trước không bị giữ vì người đó nghỉ hôm nay).
  FOR r IN
    SELECT j.id AS jid, s.source_ref_id AS bid, j.deadline
      FROM public.job_sources s
      JOIN public.jobs j ON j.id = s.job_id
     WHERE s.organization_id = p_org AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
       AND j.status = 'IN_PROGRESS' AND j.held_reason = 'UNASSIGNED' AND j.assignee_id IS NULL
     ORDER BY j.id
       FOR UPDATE OF j SKIP LOCKED
  LOOP
    v_mgr := app_private.building_manager_v1(r.bid);
    IF v_mgr IS NOT NULL AND app_private.org_active_member_v1(p_org, v_mgr) THEN
      v_hold := CASE WHEN r.deadline IS NOT NULL
                       AND app_private.staff_on_leave_v1(v_mgr, (r.deadline AT TIME ZONE v_tz)::date) THEN 'LEAVE' END;
      UPDATE public.jobs
         SET assignee_id = v_mgr,
             assignee_name = (SELECT p.full_name FROM public.profiles p WHERE p.id = v_mgr),
             held_reason = v_hold,
             held_at = CASE WHEN v_hold IS NOT NULL THEN pg_catalog.now() END
       WHERE id = r.jid;
      v_assigned := v_assigned + 1;
    END IF;
  END LOOP;

  -- (d) Sinh việc. Ngày nghỉ (Chủ nhật, ngày lễ của công ty) không sinh: hạn luôn là ngày làm.
  IF NOT COALESCE(app_private.org_is_workday_v1(p_org, v_day), true) THEN
    RETURN jsonb_build_object('day', v_day, 'workday', false, 'due', 0, 'created', 0, 'held', 0,
                              'completed', v_done, 'closed', v_closed, 'assigned', v_assigned);
  END IF;
  v_type := app_private.job_system_type_id_v1(p_org, 'kiem_tra_nha');
  IF v_type IS NULL THEN
    -- Công ty chưa có loại việc hệ thống (không có chủ, hoặc tên trùng bị bỏ qua ở D1B): nguồn tự dừng.
    RETURN jsonb_build_object('day', v_day, 'workday', true, 'skipped', 'no_job_type', 'completed', v_done,
                              'closed', v_closed, 'assigned', v_assigned);
  END IF;
  v_deadline := (v_day::timestamp + interval '23:59:59.999') AT TIME ZONE v_tz;

  -- Chủ đang xoá ngày nghỉ (salary_holiday_removed_v1 giữ khoá này): lịch sắp đổi mà ở đây chưa thấy, nên lượt này chưa sinh,
  -- 15 phút sau làm lại. Lấy được khoá thì giữ tới hết giao dịch, để ai xoá ngày nghỉ sau đó đợi các phiếu vừa sinh ghi xong.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('full_ticket_v1:' || p_org::text, 0)) THEN
    RETURN jsonb_build_object('day', v_day, 'workday', true, 'skipped', 'busy', 'completed', v_done,
                              'closed', v_closed, 'assigned', v_assigned);
  END IF;

  FOR r IN SELECT * FROM app_private.inspection_due_buildings_v1(p_org, v_day) LOOP
    v_due := v_due + 1;
    v_hold := CASE WHEN r.manager_user_id IS NULL THEN 'UNASSIGNED'
                   WHEN app_private.staff_on_leave_v1(r.manager_user_id, v_day) THEN 'LEAVE' END;
    SELECT * INTO v_spawn FROM app_private.job_source_spawn_v1(
      p_org,
      'INSPECTION_DUE',
      'building:' || r.building_id::text || ':' || COALESCE(to_char(r.last_full_date, 'YYYY-MM-DD'), 'none'),
      v_type,
      'Kiểm tra nhà ' || r.building_name,
      r.building_id,
      r.building_id,
      NULL,
      r.manager_user_id,
      v_deadline,
      'NORMAL',
      CASE WHEN r.last_full_date IS NULL THEN 'Toà chưa có lần kiểm tra FULL nào.'
           ELSE 'Đến hạn kiểm tra FULL (lần gần nhất ' || to_char(r.last_full_date, 'DD/MM/YYYY') || ').' END,
      v_hold,
      jsonb_build_object('last_full', r.last_full_date, 'due_day', v_day, 'full_days', r.full_days));
    IF v_spawn.o_created THEN
      v_created := v_created + 1;
      IF v_hold IS NOT NULL THEN
        v_held := v_held + 1;
      END IF;
      IF r.manager_user_id IS NOT NULL THEN
        UPDATE public.jobs SET assignee_name = (SELECT p.full_name FROM public.profiles p WHERE p.id = r.manager_user_id)
         WHERE id = v_spawn.o_job_id AND assignee_name IS NULL;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('day', v_day, 'workday', true, 'due', v_due, 'created', v_created, 'held', v_held,
                            'completed', v_done, 'closed', v_closed, 'assigned', v_assigned);
END
$fn$;

-- 5d. Xoá ngày nghỉ: dời phiếu kiểm tra nhà ngay trong thao tác xoá, để lịch sử đổi hạn mang đúng ngày xoá (máy chấm việc đọc theo
--     ngày đó). Không đụng việc máy giao khác: chúng vẫn chỉ theo lượt quét.
CREATE OR REPLACE FUNCTION app_private.salary_holiday_removed_v1()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_het constant timestamptz := pg_catalog.clock_timestamp() + interval '5 seconds';
  v_tz text;
  v_day date;
  v_state text;
  v_msg text;
  v_ctx text;
BEGIN
  IF app_private.org_work_flag_v1(OLD.organization_id, 'autogen') THEN
    v_tz := app_private.org_timezone_v1(OLD.organization_id);
    v_day := (pg_catalog.now() AT TIME ZONE v_tz)::date;
    -- Đợi lượt quét vừa sinh phiếu ghi xong (khoá ở mục 5c).
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('full_ticket_v1:' || OLD.organization_id::text, 0));
    -- Rồi đợi người đang thao tác nhả phiếu: bỏ qua phiếu đang khoá thì sau 23:45 không còn lượt quét nào kịp làm lại trong ngày.
    -- Chỉ lấy đúng những phiếu hàm trên sẽ dời, và phải lấy được cả lượt: giữ phiếu này mà đợi phiếu kia thì lượt quét bỏ qua nó.
    LOOP
      BEGIN
        PERFORM 1
          FROM public.job_sources s
          JOIN public.jobs j ON j.id = s.job_id
          CROSS JOIN LATERAL (SELECT app_private.full_cycle_due_v1(OLD.organization_id, (s.meta->>'last_full')::date) AS han) h
         WHERE s.organization_id = OLD.organization_id AND s.source_type = 'INSPECTION_DUE' AND s.state = 'OPEN'
           AND j.organization_id = OLD.organization_id AND j.status = 'IN_PROGRESS'
           AND j.deadline >= (v_day::timestamp AT TIME ZONE v_tz)
           AND h.han > (j.deadline AT TIME ZONE v_tz)::date
           AND NOT EXISTS (SELECT 1 FROM public.job_deadline_changes c WHERE c.job_id = j.id AND c.kind <> 'HOLIDAY_SHIFT')
         ORDER BY j.id
           FOR UPDATE OF j NOWAIT;
        EXIT;
      EXCEPTION WHEN lock_not_available THEN
        IF pg_catalog.clock_timestamp() >= v_het THEN RAISE; END IF;
      END;
      PERFORM pg_catalog.pg_sleep(0.1);
    END LOOP;
    PERFORM app_private.full_ticket_follow_due_v1(OLD.organization_id, pg_catalog.now());
  END IF;
  RETURN NULL;
EXCEPTION
  -- Đợi quá 5 giây thì dừng: chưa xoá ngày nghỉ, màn cài đặt báo chủ đợi rồi xoá lại.
  WHEN lock_not_available OR deadlock_detected THEN RAISE;
  -- Lỗi khác thì vẫn xoá được ngày nghỉ: ghi nhật ký như lượt quét, 15 phút sau máy làm lại.
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(OLD.organization_id, 'HOLIDAY_SHIFT', pg_catalog.now(), v_state, v_msg, v_ctx);
    RETURN NULL;
END
$fn$;
ALTER FUNCTION app_private.salary_holiday_removed_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.salary_holiday_removed_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS z30_salary_holiday_removed ON public.salary_holidays;
CREATE TRIGGER z30_salary_holiday_removed AFTER DELETE ON public.salary_holidays
  FOR EACH ROW WHEN (OLD.organization_id = 'aaaa0000-0000-4000-8000-000000000001'::uuid)
  EXECUTE FUNCTION app_private.salary_holiday_removed_v1();

-- 6. Hai hàm còn lại vá trên thân đang chạy (thân này do nhiều bản vá ghép thành, không có trọn vẹn trong kho).
DO $va$
DECLARE r record; than text; ddl text; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.staff_day_team_v1(date,uuid)', '3dd28765e8457bf91950f219dcdfab34', '71b63e11be98144939897c89cb620c32', ARRAY[
ARRAY[$cu$        WHERE (r->>'priority_bucket')::int IN (0, 1)
          AND NOT (r->>'visited_today')::boolean
$cu$,
$moi$        WHERE (r->>'priority_bucket')::int IN (0, 1)
          -- Ghé toà không thay cho FULL bắt buộc. Xem ngày cũ thì đếm như trước, vì tuyến luôn là của hôm nay.
          AND ((v_date = v_today AND r->>'priority_label'='mandatory_full') OR NOT (r->>'visited_today')::boolean)
$moi$]]),
    ('public.staff_period_report_v1(date,date,uuid)', 'b9b5fcfa48ec65cd5ca02b164cc6af1d', 'db70f8ec3edb1cd381d5026679ad860c', ARRAY[
ARRAY[$cu$          SELECT count(DISTINCT (s.building_id,s.session_date))
          FROM public.inspection_sessions s
          WHERE s.type='FULL' AND s.status='passed' AND s.building_id=ANY(v_buildings)
$cu$,
$moi$          SELECT count(DISTINCT (s.building_id,s.session_date))
          FROM public.inspection_sessions s
          -- han: ngày cuối còn đúng hạn. Kỳ đã sang ngày 7 trước khi có luật 3 ngày thì giữ cách đếm cũ.
          CROSS JOIN LATERAL (SELECT CASE WHEN s.session_date+7 < date '2026-12-29' THEN s.session_date+6
            ELSE app_private.full_cycle_due_v1(v_org,s.session_date) END AS han) h
          WHERE s.type='FULL' AND s.status='passed' AND s.building_id=ANY(v_buildings)
            AND s.session_date>=greatest(p_from,date '2026-12-18')-373 -- org_next_workday_v1 dò tối đa 366 ngày sau FULL+4
$moi$],
ARRAY[$cu$            AND s.session_date+7 BETWEEN greatest(p_from,date '2026-12-18') AND v_to
$cu$,
$moi$            AND h.han+1 BETWEEN greatest(p_from,date '2026-12-18') AND v_to
$moi$],
ARRAY[$cu$AND z.session_date BETWEEN s.session_date+1 AND s.session_date+6)$cu$,
$moi$AND z.session_date BETWEEN s.session_date+1 AND h.han)$moi$]])
  ) AS t(ham, cu, moi, cap) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')), replace(pg_get_functiondef(p.oid), chr(13), '')
      INTO than, ddl FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(r.ham);
    CONTINUE WHEN than = r.moi;
    IF than IS DISTINCT FROM r.cu THEN
      RAISE EXCEPTION '% đang chạy khác bản đã rà ngày 28/12/2026 — lấy lại định nghĩa rồi rà lại, không đè', r.ham USING ERRCODE = '55000';
    END IF;
    FOR i IN 1..array_length(r.cap, 1) LOOP
      n := (length(ddl) - length(replace(ddl, replace(r.cap[i][1], chr(13), ''), ''))) / length(replace(r.cap[i][1], chr(13), ''));
      IF n <> 1 THEN RAISE EXCEPTION '%: đoạn % cần thay xuất hiện % lần', r.ham, i, n USING ERRCODE = '55000'; END IF;
      ddl := replace(ddl, replace(r.cap[i][1], chr(13), ''), replace(r.cap[i][2], chr(13), ''));
    END LOOP;
    EXECUTE ddl;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO than FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(r.ham);
    IF than IS DISTINCT FROM r.moi THEN RAISE EXCEPTION '%: thân sau khi vá khác bản đã rà (%)', r.ham, than USING ERRCODE = '55000'; END IF;
  END LOOP;
END
$va$;

COMMIT;
