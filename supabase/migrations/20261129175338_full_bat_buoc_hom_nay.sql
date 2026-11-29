-- Chỉ thay đường đọc tuyến. Dừng khi hàm trên đích đã thay đổi ngoài bản được kiểm.
DO $guard$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.v5_route_candidates(uuid)'::regprocedure)
      NOT IN ('6daa65abf2d8165f2c5fd830109fae38', 'd71c77a59ff1ddcf19fb57ee81f1253f')
    OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.staff_day_team_v1(date,uuid)'::regprocedure)
      NOT IN ('1e764116e034ed5df64aeb21fd3db6ab', '626bf68e6490b8c4256c10581ce93a97') THEN
    RAISE EXCEPTION 'full_bat_buoc: source drift';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.v5_route_candidates(p_user UUID)
RETURNS TABLE (
  building_id UUID,
  building_name TEXT,
  cluster_id TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  street_address TEXT,
  ward TEXT,
  district TEXT,
  province TEXT,
  public_map_url TEXT,
  last_touch_date DATE,
  last_full_date DATE,
  days_since_touch INT,
  days_since_full INT,
  vacant_rooms BIGINT,
  rooms_total BIGINT,
  expiring_contracts BIGINT,
  open_jobs BIGINT,
  score NUMERIC,
  priority_bucket INT,
  priority_label TEXT,
  touch_sla_days INT,
  full_interval_days INT,
  checked_today BOOLEAN,
  last_full_by_name TEXT,
  color TEXT,
  reason TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_org uuid := app_private.v5_salary_org_of_user_v1(p_user);
  v_cfg JSONB := public.get_salary_v5_config(v_org);
  v_sla INT := COALESCE((v_cfg->'coverage_v5'->>'sla_days')::int, 4);
  v_sla_hot INT := COALESCE((v_cfg->'coverage_v5'->>'sla_hot_days')::int, 3);
  v_full_interval INT := COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 7);
  v_today DATE := public.vn_local_date(now());
  -- Chính sách vận hành của đội quản lý trong công ty triển khai.
  v_mandatory boolean := v_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid
    AND p_user IN (SELECT app_private.staff_day_member_ids_v1(v_org, v_today));
BEGIN
  RETURN QUERY
  WITH manager_scope AS (
    SELECT s.building_id, s.area_id, s.scope_type
    FROM public.organization_memberships m
    JOIN public.role_bindings rb ON rb.membership_id=m.id AND rb.organization_id=m.organization_id
    JOIN app_private.manager_collaboration_roles cfg ON cfg.source_role_id=rb.role_id AND cfg.organization_id=m.organization_id
    JOIN public.organization_roles role ON role.id=rb.role_id AND role.organization_id=m.organization_id AND role.status='ACTIVE'
    JOIN public.role_binding_scopes rs ON rs.role_binding_id=rb.id AND rs.organization_id=m.organization_id
    JOIN public.authorization_scopes s ON s.id=rs.scope_id AND s.organization_id=m.organization_id
    WHERE v_mandatory AND m.organization_id=v_org AND m.user_id=p_user AND m.status='ACTIVE'
      AND coalesce(m.valid_from,'-infinity') <= now() AND (m.valid_to IS NULL OR m.valid_to>now())
      AND rb.inherited_from_binding_id IS NULL
      AND coalesce(rb.valid_from,'-infinity') <= now() AND (rb.valid_to IS NULL OR rb.valid_to>now())
      AND s.scope_type IN ('BUILDING','AREA')
  ), scope AS (
    -- Only operational scopes of the configured building-manager role. Company-wide
    -- and cashbook grants authorize other duties and are not inspection assignments.
    SELECT m.building_id FROM manager_scope m WHERE m.scope_type='BUILDING'
    UNION
    SELECT ab.building_id FROM manager_scope m JOIN public.area_buildings ab
      ON m.scope_type='AREA' AND ab.area_id=m.area_id AND ab.organization_id=v_org
    UNION
    SELECT sa.building_id
    FROM public.staff_assignments sa
    WHERE NOT coalesce(v_mandatory,false) AND sa.staff_id = p_user
      AND sa.building_id IS NOT NULL
    UNION
    SELECT ab.building_id
    FROM public.staff_assignments sa
    JOIN public.area_buildings ab ON ab.area_id = sa.area_id
    WHERE NOT coalesce(v_mandatory,false) AND sa.staff_id = p_user
      AND sa.area_id IS NOT NULL
    UNION
    SELECT b.id
    FROM public.staff_assignments sa
    JOIN public.buildings b ON b.user_id = sa.user_id
    WHERE NOT coalesce(v_mandatory,false) AND sa.staff_id = p_user
      AND sa.building_id IS NULL
      AND sa.area_id IS NULL
  ), base AS (
    SELECT
      bc.building_id,
      bc.building_name,
      bc.cluster_id,
      (v_mandatory AND b.organization_id = v_org) AS mandatory,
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
    WHERE (NOT coalesce(v_mandatory,false) OR (b.organization_id=v_org AND
           ((SELECT auth.uid()) IS NULL OR b.id IN (SELECT public.accessible_building_ids()))))
      AND bc.rooms_total > 0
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
      CASE WHEN x.mandatory THEN LEAST(4, v_full_interval) ELSE v_full_interval END AS full_days,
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
        WHEN c.last_full_date IS NULL OR c.d_full >= c.full_days THEN 0
        WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN 1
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
    CASE p.bucket
      WHEN 0 THEN CASE WHEN p.mandatory THEN 'mandatory_full' WHEN p.last_full_date IS NULL THEN 'never_full' ELSE 'full_overdue' END
      WHEN 1 THEN 'visit_due'
      WHEN 2 THEN 'due_soon'
      WHEN 4 THEN 'checked_today'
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
    CASE WHEN p.bucket = 0 THEN p.d_full ELSE p.d_touch END DESC NULLS FIRST,
    p.risk_score DESC,
    p.building_name,
    p.building_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.staff_day_team_v1(p_date date DEFAULT NULL, p_org uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_org uuid;
  v_today date := public.vn_local_date(now());
  v_date date := COALESCE(p_date, v_today);
  v_buildings uuid[];
  v_member record;
  v_events jsonb;
  v_route jsonb;
  v_gps jsonb;
  v_last jsonb;
  v_prev_date date;
  v_members jsonb := '[]'::jsonb;
  v_overdue jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;

  v_org := app_private.staff_day_viewer_org_v1(p_org);

  IF v_date > v_today THEN
    RAISE EXCEPTION 'staff_day_future_date' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(b.id), '{}'::uuid[]) INTO v_buildings
  FROM public.buildings b
  WHERE b.organization_id = v_org
    AND b.id IN (SELECT public.accessible_building_ids());

  FOR v_member IN
    SELECT x.user_id, app_private.staff_day_user_v1(x.user_id) AS u
    FROM app_private.staff_day_member_ids_v1(v_org, v_date) AS x(user_id)
    ORDER BY app_private.staff_day_user_v1(x.user_id) ->> 'name', x.user_id
  LOOP
    v_events := app_private.staff_day_events_v1(v_member.user_id, v_date, v_buildings);
    v_route := app_private.staff_day_route_items_v1(v_member.user_id, v_today, v_buildings);
    v_gps := app_private.gps_checkin_day_v1(v_org, v_member.user_id, v_date);

    SELECT e INTO v_last
    FROM jsonb_array_elements(v_events) WITH ORDINALITY AS t(e, n)
    WHERE e->>'kind' <> 'session_photos'
    ORDER BY n DESC
    LIMIT 1;

    IF v_last IS NULL THEN
      SELECT max(d) INTO v_prev_date
      FROM (
        SELECT max(s.session_date) AS d
        FROM public.inspection_sessions s
        WHERE s.user_id = v_member.user_id
          AND s.session_date < v_date
          AND s.session_date >= v_date - 30
          AND s.status <> 'cancelled'
          AND s.building_id = ANY (v_buildings)
        UNION ALL
        SELECT max(public.vn_local_date(j.completion_time))
        FROM public.jobs j
        WHERE j.assignee_id = v_member.user_id
          AND j.status = 'COMPLETED'
          AND j.completion_time < (v_date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
          AND j.completion_time >= ((v_date - 30)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
          AND j.building_id = ANY (v_buildings)
      ) candidates;

      IF v_prev_date IS NOT NULL THEN
        SELECT e INTO v_last
        FROM jsonb_array_elements(
          app_private.staff_day_events_v1(v_member.user_id, v_prev_date, v_buildings)
        ) WITH ORDINALITY AS t(e, n)
        WHERE e->>'kind' <> 'session_photos'
        ORDER BY n DESC
        LIMIT 1;
      END IF;
    END IF;

    v_members := v_members || jsonb_build_array(jsonb_build_object(
      'user', v_member.u,
      'buildings_assigned', jsonb_array_length(v_route),
      'day', app_private.staff_day_tick_info_v1(v_member.user_id, v_date),
      'now', CASE WHEN v_date = v_today
                  THEN app_private.staff_day_now_v1(v_member.user_id, v_date, v_buildings) END,
      'visited_today', (
        SELECT count(DISTINCT e->>'building_id')
        FROM jsonb_array_elements(v_events) e
        WHERE e->>'kind' IN ('session_open', 'session_done', 'job_done')
          AND e->>'building_id' IS NOT NULL
      ),
      'due_remaining', (
        SELECT count(*)
        FROM jsonb_array_elements(v_route) r
        WHERE r->>'priority_label' = 'mandatory_full'
           OR ((r->>'priority_bucket')::int IN (0, 1) AND NOT (r->>'visited_today')::boolean)
      ),
      'jobs_done', (
        SELECT count(*) FROM jsonb_array_elements(v_events) e WHERE e->>'kind' = 'job_done'
      ),
      'payments', (
        SELECT count(*) FROM jsonb_array_elements(v_events) e WHERE e->>'kind' = 'payment'
      ),
      'last_event', v_last,
      'gps', (v_gps - 'slots') || jsonb_build_object('last_ok', (
        SELECT s
        FROM jsonb_array_elements(v_gps->'slots') WITH ORDINALITY AS t(s, n)
        WHERE s->>'status' IN ('ok', 'ok_stationary')
        ORDER BY n DESC
        LIMIT 1
      ))
    ));

    v_overdue := v_overdue || COALESCE((
      SELECT jsonb_agg(r || jsonb_build_object('manager_name', v_member.u->>'name'))
      FROM jsonb_array_elements(v_route) r
      WHERE r->>'priority_label' = 'mandatory_full'
         OR (NOT (r->>'visited_today')::boolean AND (
          r->>'last_touch_date' IS NULL
          OR (r->>'days_since_touch')::int > (r->>'touch_sla_days')::int
          OR r->>'last_full_date' IS NULL
          OR (r->>'days_since_full')::int > (r->>'full_interval_days')::int
        ))
    ), '[]'::jsonb);

    v_last := NULL;
    v_prev_date := NULL;
  END LOOP;

  RETURN jsonb_build_object(
    'date', v_date,
    'is_today', v_date = v_today,
    'as_of', now(),
    'organization_id', v_org,
    'members', v_members,
    'overdue_buildings', (
      SELECT COALESCE(jsonb_agg(o ORDER BY kind_order, (o->>'days')::int DESC NULLS FIRST, name), '[]'::jsonb)
      FROM (
        SELECT jsonb_build_object(
                 'building_id', r->>'building_id',
                 'building_name', max(r->>'building_name'),
                 'mandatory_interval', min((r->>'full_interval_days')::int) FILTER (WHERE mandatory),
                 'kind', CASE WHEN bool_or(mandatory) THEN 'full' WHEN bool_or(is_touch) THEN 'touch' ELSE 'full' END,
                 'days', CASE WHEN bool_or(mandatory) THEN max((r->>'days_since_full')::int) FILTER (WHERE mandatory)
                              WHEN bool_or(is_touch)
                              THEN max((r->>'days_since_touch')::int)
                              ELSE max((r->>'days_since_full')::int) END,
                 'managers', jsonb_agg(DISTINCT r->>'manager_name')
               ) AS o,
               CASE WHEN bool_or(mandatory) THEN -1 WHEN bool_or(is_touch) THEN 0 ELSE 1 END AS kind_order,

               max(r->>'building_name') AS name
        FROM (
          SELECT r, r->>'priority_label' = 'mandatory_full' AS mandatory,
                 (r->>'last_touch_date' IS NULL
                  OR (r->>'days_since_touch')::int > (r->>'touch_sla_days')::int) AS is_touch
          FROM jsonb_array_elements(v_overdue) r
        ) flagged
        GROUP BY r->>'building_id'
      ) grouped
    )
  );
END;
$fn$;

-- The scheduled digest runs without a user session. Before choosing three stops,
-- check each recipient's current permission, including explicit building denies.
DO $digest$
DECLARE
  signature constant regprocedure := 'public.v5_run_digest()'::regprocedure;
  original constant text := $old$FOR v_m IN SELECT * FROM public.v5_daily_missions(v_staff.staff_id) WHERE color IN ('red','yellow') LIMIT 3 LOOP$old$;
  guarded constant text := $new$v_org := app_private.v5_salary_org_of_user_v1(v_staff.staff_id);
      IF v_org IS NULL THEN CONTINUE; END IF;
      IF app_private.lock_org_for_decision_v1(v_org) IS NULL THEN CONTINUE; END IF;
      FOR v_m IN
        SELECT candidate.*
        FROM public.v5_daily_missions(v_staff.staff_id) WITH ORDINALITY candidate
        JOIN public.buildings b ON b.id=candidate.building_id AND b.organization_id=v_org
        WHERE candidate.color IN ('red','yellow')
          AND EXISTS (SELECT 1 FROM app_private.authorize_tenant_action_v3(
            v_staff.staff_id, b.organization_id, 'buildings.view', b.id, NULL) decision WHERE decision.allowed)
        ORDER BY candidate.ordinality LIMIT 3
      LOOP$new$;
  definition text := pg_get_functiondef(signature);
BEGIN
  IF position(guarded IN definition)>0 THEN RETURN; END IF;
  IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_proc WHERE oid=signature) <> 'aa756fca2a302e728a331629e8a6e2d3'
     OR (length(definition)-length(replace(definition,original,''))) <> length(original) THEN
    RAISE EXCEPTION 'full_bat_buoc: digest source drift';
  END IF;
  EXECUTE replace(definition,original,guarded);
END $digest$;
