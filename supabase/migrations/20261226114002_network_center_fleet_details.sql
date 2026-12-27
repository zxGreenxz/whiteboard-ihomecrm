-- Các hàm đọc phải kiểm tra quyền xem mạng và quyền xem tòa.
-- Giữ nguyên chữ ký, chủ sở hữu và ACL của cả hai hàm riêng. Không tạo
-- lại từ đầu nếu thiếu một trong hai hàm ở môi trường đích.
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_proc AS p
      WHERE p.oid IN (to_regprocedure('app_private.network_center_list_fleet_base_v1()'),
                      to_regprocedure('app_private.network_center_require_view_v1(uuid)'))
        AND p.prosecdef AND p.provolatile = 's'
        AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
        AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) <> 2 THEN
    RAISE EXCEPTION 'Unexpected Network Center read helper or privileges' USING ERRCODE = '55000';
  END IF;
END $preflight$;

-- Lọc theo quyền mạng trước. Chỉ kiểm quyền tòa với những dòng còn lại
-- và chỉ một lần, kể cả khi nhiều truy vấn con dùng cùng một dòng.
-- Giữ rào buildings_hide_sandbox_admin cả khi quản trị viên là thành
-- viên sandbox. Dùng WHERE để không nhận dòng khi điều kiện trả về NULL.
CREATE OR REPLACE FUNCTION app_private.network_center_list_fleet_base_v1()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $fn$
  WITH network_scope AS MATERIALIZED (
    SELECT building.id, building.organization_id, building.name,
           coalesce(building.total_rooms, 0) AS total_rooms
    FROM public.buildings building
    WHERE (SELECT auth.uid()) IS NOT NULL
      AND building.deleted_at IS NULL
      AND building.organization_id IS NOT NULL
      AND building.is_virtual = false
      AND NOT ((SELECT public.is_super_admin())
               AND building.organization_id = ANY ((SELECT public.sandbox_org_ids())::uuid[]))
      AND public.can_do_on_building('network_center', 'view', building.id)
  ), allowed AS MATERIALIZED (
    SELECT building.*
    FROM network_scope AS building
    WHERE public.can_access_building(building.id)
  ), rows AS (
    SELECT allowed.*,
      router.id AS router_id,
      router.display_name AS router_name,
      router.model AS router_model,
      router.desired_firmware,
      router.lifecycle_status,
      current_state.reachable,
      current_state.health_status,
      current_state.last_seen_at,
      current_state.routeros_version,
      current_state.cpu_pct,
      current_state.memory_used_bytes,
      current_state.memory_total_bytes,
      current_state.pppoe_state,
      current_state.connection_count,
      (SELECT count(*) FROM public.network_devices aruba
        WHERE aruba.organization_id = allowed.organization_id
          AND aruba.building_id = allowed.id
          AND aruba.device_kind = 'ARUBA' AND aruba.is_active) AS aruba_count,
      (SELECT count(*) FROM public.network_incidents incident
        WHERE incident.organization_id = allowed.organization_id
          AND incident.building_id = allowed.id
          AND incident.status <> 'RESOLVED') AS open_incidents,
      (SELECT count(*) FROM public.network_client_current client
        WHERE client.organization_id = allowed.organization_id
          AND client.building_id = allowed.id
          AND client.expires_at > statement_timestamp()) AS active_clients,
      (SELECT max(snapshot.created_at) FROM public.network_config_snapshots snapshot
        WHERE snapshot.organization_id = allowed.organization_id
          AND snapshot.building_id = allowed.id) AS last_backup_at,
      (SELECT sla.uptime_pct FROM public.network_sla_daily sla
        WHERE sla.organization_id = allowed.organization_id
          AND sla.building_id = allowed.id
        ORDER BY sla.sla_day DESC LIMIT 1) AS uptime_pct,
      (SELECT sla.mttr_seconds FROM public.network_sla_daily sla
        WHERE sla.organization_id = allowed.organization_id
          AND sla.building_id = allowed.id
        ORDER BY sla.sla_day DESC LIMIT 1) AS mttr_seconds,
      EXISTS (SELECT 1 FROM public.network_maintenance_windows maintenance
        WHERE maintenance.organization_id = allowed.organization_id
          AND maintenance.building_id = allowed.id
          AND maintenance.status IN ('SCHEDULED', 'ACTIVE')
          AND maintenance.starts_at <= statement_timestamp()
          AND maintenance.ends_at > statement_timestamp()) AS maintenance_active
    FROM allowed
    LEFT JOIN public.network_devices router
      ON router.organization_id = allowed.organization_id
     AND router.building_id = allowed.id
     AND router.device_kind = 'MIKROTIK' AND router.is_active
    LEFT JOIN public.network_device_current current_state ON current_state.device_id = router.id
  )
  SELECT jsonb_build_object(
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'buildingId', rows.id,
      'buildingName', rows.name,
      'roomsCount', rows.total_rooms,
      'routerId', rows.router_id,
      'routerIdentity', rows.router_name,
      'routerModel', rows.router_model,
      'targetFirmware', rows.desired_firmware,
      'lifecycleStatus', rows.lifecycle_status,
      'reachable', coalesce(rows.reachable, false),
      'healthStatus', coalesce(rows.health_status, 'UNKNOWN'),
      'lastSeenAt', rows.last_seen_at,
      'routerosVersion', rows.routeros_version,
      'cpuPercent', rows.cpu_pct,
      'memoryUsedBytes', rows.memory_used_bytes,
      'memoryTotalBytes', rows.memory_total_bytes,
      'pppoeState', rows.pppoe_state,
      'connectionCount', rows.connection_count,
      'arubaCount', rows.aruba_count,
      'openIncidents', rows.open_incidents,
      'activeClients', rows.active_clients,
      'lastBackupAt', rows.last_backup_at,
      'uptimePercent', rows.uptime_pct,
      'mttrSeconds', rows.mttr_seconds,
      'maintenanceActive', rows.maintenance_active
    ) ORDER BY rows.name, rows.id), '[]'::jsonb)
  ) FROM rows;
$fn$;

CREATE OR REPLACE FUNCTION app_private.network_center_require_view_v1(p_building_id uuid)
RETURNS TABLE (organization_id uuid, building_name text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $fn$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR p_building_id IS NULL THEN
    RAISE EXCEPTION 'Network Center view permission is required' USING ERRCODE = '42501';
  END IF;

  SELECT building.organization_id, building.name
  INTO organization_id, building_name
  FROM public.buildings building
  WHERE building.id = p_building_id
    AND building.deleted_at IS NULL
    AND building.is_virtual = false
    AND NOT ((SELECT public.is_super_admin())
             AND building.organization_id = ANY ((SELECT public.sandbox_org_ids())::uuid[]));

  IF organization_id IS NULL
     OR NOT coalesce(public.can_do_on_building('network_center', 'view', p_building_id), false)
     OR NOT coalesce(public.can_access_building(p_building_id), false) THEN
    RAISE EXCEPTION 'Network Center view permission is required' USING ERRCODE = '42501';
  END IF;

  RETURN NEXT;
END;
$fn$;

-- Bảng chung chỉ cần trạng thái hiện tại. Không đọc cấu hình, bản sao lưu
-- hoặc dữ liệu lịch sử của từng tòa như khi mở trang chi tiết.
CREATE OR REPLACE FUNCTION public.network_center_fleet_details_v1(p_building_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  v_result jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Network Center view permission is required' USING ERRCODE = '42501';
  END IF;
  IF array_ndims(p_building_ids) IS DISTINCT FROM 1
     OR cardinality(p_building_ids) NOT BETWEEN 1 AND 24
     OR EXISTS (SELECT 1 FROM unnest(p_building_ids) AS supplied(id) WHERE id IS NULL) THEN
    RAISE EXCEPTION 'Expected 1 to 24 building IDs' USING ERRCODE = '22023';
  END IF;

  -- Lọc quyền trên từng tòa thực, kể cả khi quyền đã thay đổi sau khi
  -- tải danh sách. Không phân biệt tòa không tồn tại với tòa bị từ chối.
  WITH ids AS (
    SELECT id, min(position) AS position
    FROM unnest(p_building_ids) WITH ORDINALITY AS supplied(id, position)
    GROUP BY id
  ), requested AS MATERIALIZED (
    SELECT b.id, b.organization_id, b.name, b.total_rooms, ids.position
    FROM ids
    JOIN public.buildings AS b ON b.id = ids.id
    WHERE b.deleted_at IS NULL AND NOT b.is_virtual AND b.organization_id IS NOT NULL
      AND NOT ((SELECT public.is_super_admin())
               AND b.organization_id = ANY ((SELECT public.sandbox_org_ids())::uuid[]))
  ), network_scope AS MATERIALIZED (
    -- Chỉ kiểm quyền sau khi đã thu hẹp còn tối đa 24 tòa. Không để
    -- planner đẩy phép kiểm vào vòng lặp JOIN với bảng thiết bị/cổng.
    SELECT requested.*
    FROM requested
    WHERE public.can_do_on_building('network_center', 'view', requested.id)
  ), allowed AS MATERIALIZED (
    SELECT requested.*
    FROM network_scope AS requested
    WHERE public.can_access_building(requested.id)
  )
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(
    jsonb_build_object(
      'buildingId', b.id,
      'buildingName', b.name,
      'roomsCount', coalesce(b.total_rooms, 0),
      'rolloutState', coalesce(settings.rollout_state, 'OFF'),
      'router', CASE WHEN router.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', router.id,
        'identity', coalesce(state.identity_name, router.display_name),
        'model', router.model,
        'firmware', state.routeros_version,
        'targetFirmware', router.desired_firmware,
        'lifecycleStatus', router.lifecycle_status,
        'reachable', coalesce(state.reachable, false),
        'healthStatus', coalesce(state.health_status, 'UNKNOWN'),
        'lastSeenAt', state.last_seen_at,
        'cpuPercent', state.cpu_pct,
        'memoryUsedBytes', state.memory_used_bytes,
        'memoryTotalBytes', state.memory_total_bytes
      ) END,
      'interfaces', CASE WHEN ports.overflow THEN '[]'::jsonb ELSE ports.items END,
      'incidents', CASE WHEN incidents.overflow THEN '[]'::jsonb ELSE incidents.items END,
      'maintenance', maintenance.item
    ) || CASE WHEN ports.overflow OR incidents.overflow
      THEN jsonb_build_object('overflow', jsonb_build_object(
        'interfaces', ports.overflow, 'incidents', incidents.overflow
      ))
      ELSE '{}'::jsonb END ORDER BY b.position
  ), '[]'::jsonb)) INTO v_result
  FROM allowed AS b
  LEFT JOIN public.network_site_settings AS settings
    ON settings.organization_id = b.organization_id AND settings.building_id = b.id
  LEFT JOIN public.network_devices AS router
    ON router.organization_id = b.organization_id AND router.building_id = b.id
   AND router.device_kind = 'MIKROTIK' AND router.is_active
  LEFT JOIN public.network_device_current AS state
    ON state.organization_id = b.organization_id AND state.building_id = b.id AND state.device_id = router.id
  -- Đọc thêm một dòng so với giới hạn DTO. Không trình bày một phần danh
  -- sách như thể đã đủ, đặc biệt khi sự cố bị thiếu có thể là CRITICAL.
  CROSS JOIN LATERAL (
    -- Đọc trạng thái một lần cho mỗi router. FK đảm bảo mỗi mẫu ứng
    -- với đúng một cổng, nên chỉ có thể vượt giới hạn khi cổng cũng vượt.
    WITH current_ports AS MATERIALIZED (
      SELECT c.interface_id, c.link_state, c.rx_bps, c.tx_bps, c.utilization_pct,
             c.error_count, c.discard_count, c.queue_drop_count
      FROM public.network_interface_current AS c
      WHERE c.organization_id = b.organization_id AND c.building_id = b.id AND c.device_id = router.id
      LIMIT 257
    )
    SELECT count(*) > 256 AS overflow, coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.display_name, 'key', p.interface_key, 'role', p.interface_role,
      'protected', p.is_protected, 'enabled', p.is_enabled, 'linkState', s.link_state,
      'rxBps', s.rx_bps, 'txBps', s.tx_bps, 'utilizationPercent', s.utilization_pct,
      'errors', s.error_count, 'discards', s.discard_count, 'queueDrops', s.queue_drop_count
    ) ORDER BY p.sort_order, p.id), '[]'::jsonb) AS items
    FROM (
      SELECT i.id, i.sort_order, i.display_name, i.interface_key, i.interface_role,
             i.is_protected, i.is_enabled
      FROM public.network_interfaces AS i
      WHERE i.organization_id = b.organization_id AND i.building_id = b.id AND i.device_id = router.id
      LIMIT 257
    ) AS p
    LEFT JOIN current_ports AS s ON s.interface_id = p.id
  ) AS ports
  CROSS JOIN LATERAL (
    SELECT count(*) > 500 AS overflow, coalesce(jsonb_agg(jsonb_build_object(
      'id', i.id, 'title', i.title, 'detail', i.summary,
      'severity', i.severity, 'status', i.status,
      'openedAt', i.opened_at, 'acknowledgedAt', i.acknowledged_at
    ) ORDER BY i.opened_at DESC, i.id DESC), '[]'::jsonb) AS items
    FROM (
      SELECT n.id, n.title, n.summary, n.severity, n.status, n.opened_at, n.acknowledged_at
      FROM public.network_incidents AS n
      WHERE n.organization_id = b.organization_id AND n.building_id = b.id AND n.status <> 'RESOLVED'
      LIMIT 501
    ) AS i
  ) AS incidents
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object(
      'id', m.id, 'reason', m.reason, 'startsAt', m.starts_at,
      'endsAt', m.ends_at, 'status', m.status
    ) AS item
    FROM public.network_maintenance_windows AS m
    WHERE m.organization_id = b.organization_id AND m.building_id = b.id
      AND m.status IN ('SCHEDULED', 'ACTIVE')
    ORDER BY m.starts_at, m.id
    LIMIT 1
  ) AS maintenance ON true;

  RETURN v_result;
END;
$fn$;

REVOKE ALL ON FUNCTION public.network_center_fleet_details_v1(uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.network_center_fleet_details_v1(uuid[]) TO authenticated;
