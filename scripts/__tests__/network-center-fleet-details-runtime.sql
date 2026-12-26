-- Run only inside the runner's disposable database and rollback transaction.
INSERT INTO public.permission_definitions(key, resource, action, sensitivity, scope_kinds)
VALUES ('buildings.view', 'buildings', 'view', 'VIEW', ARRAY['ORGANIZATION', 'AREA', 'BUILDING']);

-- Owner: both grants. One staff member can view network only at A, the other
-- can view network everywhere in the org but has buildings.view only at B.
WITH grants AS (
  INSERT INTO public.member_permission_overrides
    (organization_id, membership_id, permission_key, effect, scope_mode)
  SELECT m.organization_id, m.id, p.key, 'ALLOW',
    CASE WHEN (m.user_id = 'dddd2000-0000-4000-8000-000000000001' AND p.key = 'network_center.view')
           OR (m.user_id = 'dddd2000-0000-4000-8000-000000000002' AND p.key = 'buildings.view')
      THEN 'SCOPED' ELSE 'ORGANIZATION' END
  FROM public.organization_memberships m
  CROSS JOIN (VALUES ('buildings.view'), ('network_center.view')) p(key)
  WHERE m.organization_id = 'dddd0000-0000-4000-8000-000000000001'
  RETURNING id, organization_id, permission_key, scope_mode
)
INSERT INTO public.member_override_scopes(organization_id, override_id, scope_id)
SELECT g.organization_id, g.id, s.id
FROM grants g JOIN public.authorization_scopes s ON s.organization_id = g.organization_id
WHERE (g.scope_mode = 'ORGANIZATION' AND s.scope_type = 'ORGANIZATION')
   OR (g.scope_mode = 'SCOPED' AND s.building_id = CASE g.permission_key
      WHEN 'network_center.view' THEN 'dddd1000-0000-4000-8000-000000000001'::uuid
      ELSE 'dddd1000-0000-4000-8000-000000000002'::uuid END);

INSERT INTO public.super_admins(user_id) VALUES ('90450d5f-29b6-4897-bdef-cdb5fb53f339');
INSERT INTO public.organizations(id, name, slug, status, is_demo, created_by)
VALUES ('cccc0000-0000-4000-8000-000000000001', 'Sandbox', 'sandbox', 'ACTIVE', false,
        '90450d5f-29b6-4897-bdef-cdb5fb53f339');
INSERT INTO public.buildings(id, user_id, organization_id, name)
VALUES ('cccc1000-0000-4000-8000-000000000001', '90450d5f-29b6-4897-bdef-cdb5fb53f339',
        'cccc0000-0000-4000-8000-000000000001', 'Sandbox');

CREATE FUNCTION pg_temp.fleet_id(integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('dddd3000-0000-4000-8000-' || lpad($1::text, 12, '0'))::uuid
$$;
INSERT INTO public.buildings(id, user_id, organization_id, name, total_rooms, is_virtual, deleted_at)
SELECT pg_temp.fleet_id(n), 'de6f33f3-349f-4bec-bd3d-106192f6715e',
       'dddd0000-0000-4000-8000-000000000001', 'Fleet ' || n, n, n = 26, CASE WHEN n = 27 THEN now() END
FROM generate_series(1, 27) AS n;

-- Buildings 1–24 have a router. Building 25 has no inventory or settings.
INSERT INTO public.network_devices(organization_id, building_id, device_kind, external_key,
                                   display_name, vendor, model, lifecycle_status, desired_firmware)
SELECT 'dddd0000-0000-4000-8000-000000000001', pg_temp.fleet_id(n), 'MIKROTIK',
       'slot:primary', 'Name ' || n, 'MikroTik', 'Model ' || n, 'ONLINE', '7.21'
FROM generate_series(1, 24) AS n;
INSERT INTO public.network_site_settings(organization_id, building_id, rollout_state)
SELECT organization_id, building_id, 'READ_ONLY' FROM public.network_devices
WHERE building_id::text LIKE 'dddd3000-%';
INSERT INTO public.network_device_current(device_id, organization_id, building_id, observed_at,
      last_seen_at, reachable, health_status, identity_name, routeros_version, cpu_pct, memory_used_bytes, memory_total_bytes)
SELECT id, organization_id, building_id, now(), now(), true, 'DEGRADED',
       'Identity ' || display_name, '7.20', 13, 128, 512
FROM public.network_devices WHERE building_id::text LIKE 'dddd3000-%';
INSERT INTO public.network_interfaces(organization_id, building_id, device_id, interface_key, display_name,
                                      interface_role, is_protected, sort_order)
SELECT organization_id, building_id, id, 'port:' || n, 'Port ' || n,
       CASE WHEN n = 1 THEN 'WAN' ELSE 'LAN' END, n = 1, 4 - n
FROM public.network_devices CROSS JOIN generate_series(1, 4) AS n
WHERE building_id::text LIKE 'dddd3000-%';
INSERT INTO public.network_interface_current(interface_id, organization_id, building_id, device_id,
   observed_at, link_state, rx_bps, tx_bps, utilization_pct, error_count, discard_count, queue_drop_count)
SELECT id, organization_id, building_id, device_id, now(), 'UP', 300, 250, 12, 1, 2, 3
FROM public.network_interfaces WHERE interface_role = 'WAN';
INSERT INTO public.network_incidents(organization_id, building_id, device_id, fingerprint, incident_type,
   severity, status, title, summary, opened_at, last_observed_at, resolved_at)
SELECT organization_id, building_id, id, 'incident-' || n, 'ROUTER_DOWN',
       CASE WHEN n = 1 THEN 'CRITICAL' ELSE 'WARNING' END,
       CASE n WHEN 1 THEN 'OPEN' WHEN 2 THEN 'RECOVERING' ELSE 'RESOLVED' END,
       'Alert ' || n, 'Issue at ' || display_name, now() - n * interval '1 hour', now(),
       CASE WHEN n = 3 THEN now() END
FROM public.network_devices CROSS JOIN generate_series(1, 3) AS n
WHERE building_id::text LIKE 'dddd3000-%';
INSERT INTO public.network_maintenance_windows(organization_id, building_id, status, starts_at,
      ends_at, reason, created_by, request_hash, idempotency_key)
SELECT organization_id, building_id, CASE WHEN n = 0 THEN 'ACTIVE' ELSE 'SCHEDULED' END,
       now() + n * interval '1 day', now() + n * interval '1 day' + interval '30 minutes',
       'Maintenance ' || n, 'de6f33f3-349f-4bec-bd3d-106192f6715e', repeat('a', 64), 'window-' || n || id
FROM public.network_devices CROSS JOIN generate_series(0, 1) AS n
WHERE building_id::text LIKE 'dddd3000-%';

ANALYZE public.buildings, public.network_site_settings, public.network_devices,
        public.network_device_current, public.network_interfaces,
        public.network_interface_current, public.network_incidents, public.network_maintenance_windows;

-- Physical building visibility and network permissions are independent.
-- Each read RPC must enforce both, including for privileged callers.
CREATE FUNCTION pg_temp.check_network_reads(ids uuid[], expected uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $comparison$
DECLARE
  building uuid;
  list jsonb := public.network_center_list_fleet_v1()->'items';
  batch jsonb := public.network_center_fleet_details_v1(ids)->'items';
  detail jsonb;
  permitted boolean;
BEGIN
  FOREACH building IN ARRAY ids LOOP
    permitted := building = ANY(expected);
    IF EXISTS (SELECT FROM jsonb_array_elements(list) r WHERE r->>'buildingId' = building::text)
       IS DISTINCT FROM permitted THEN RAISE EXCEPTION 'Fleet list scope differs'; END IF;
    IF EXISTS (SELECT FROM jsonb_array_elements(batch) r WHERE r->>'buildingId' = building::text)
       IS DISTINCT FROM permitted THEN RAISE EXCEPTION 'Fleet details scope differs'; END IF;
    BEGIN
      detail := public.network_center_get_building_v1(building);
      IF NOT permitted OR detail->>'buildingId' IS DISTINCT FROM building::text THEN
        RAISE EXCEPTION 'Single building scope differs';
      END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      IF permitted THEN RAISE; END IF;
    END;
  END LOOP;
END $comparison$;

SET LOCAL ROLE authenticated;
DO $proof$
DECLARE
  a constant uuid := 'dddd1000-0000-4000-8000-000000000001';
  b constant uuid := 'dddd1000-0000-4000-8000-000000000002';
  foreign_id constant uuid := 'aaaa1000-0000-4000-8000-000000000001';
  sandbox constant uuid := 'cccc1000-0000-4000-8000-000000000001';
  rpc constant regprocedure := 'public.network_center_fleet_details_v1(uuid[])'::regprocedure;
  items jsonb;
BEGIN
  IF has_function_privilege('anon', rpc, 'EXECUTE')
     OR has_function_privilege('service_role', rpc, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', rpc, 'EXECUTE')
     OR NOT EXISTS (SELECT FROM pg_proc WHERE oid = rpc AND provolatile = 's'
                    AND proconfig @> ARRAY['search_path=pg_catalog']) THEN
    RAISE EXCEPTION 'Unsafe function privileges or volatility';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.network_center_fleet_details_v1(ARRAY[a]);
    RAISE EXCEPTION 'Missing identity accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub', 'dddd2000-0000-4000-8000-000000000001', true);
  items := public.network_center_fleet_details_v1(ARRAY[b, a, a, foreign_id])->'items';
  IF jsonb_array_length(items) IS DISTINCT FROM 1 OR items#>>'{0,buildingId}' IS DISTINCT FROM a::text THEN
    RAISE EXCEPTION 'Network scope violated';
  END IF;
  PERFORM pg_temp.check_network_reads(ARRAY[a, b, foreign_id, sandbox], ARRAY[a]);
  PERFORM set_config('request.jwt.claim.sub', 'dddd2000-0000-4000-8000-000000000002', true);
  items := public.network_center_fleet_details_v1(ARRAY[b, a, foreign_id])->'items';
  IF jsonb_array_length(items) IS DISTINCT FROM 1 OR items#>>'{0,buildingId}' IS DISTINCT FROM b::text THEN
    RAISE EXCEPTION 'Building scope violated';
  END IF;
  IF NOT public.can_do_on_building('network_center', 'view', a)
     OR EXISTS (SELECT FROM public.buildings WHERE id = a)
     OR NOT EXISTS (SELECT FROM public.buildings WHERE id = b) THEN
    RAISE EXCEPTION 'Expected actor with org-wide network view and only building B visible';
  END IF;
  PERFORM pg_temp.check_network_reads(ARRAY[a, b, foreign_id, sandbox], ARRAY[b]);
  PERFORM set_config('request.jwt.claim.sub', '90450d5f-29b6-4897-bdef-cdb5fb53f339', true);
  items := public.network_center_fleet_details_v1(ARRAY[a, sandbox, foreign_id])->'items';
  IF jsonb_array_length(items) IS DISTINCT FROM 1 OR items#>>'{0,buildingId}' IS DISTINCT FROM foreign_id::text THEN
    RAISE EXCEPTION 'Administrator crossed the sandbox or demo boundary';
  END IF;
  -- The admin can see their non-sandbox building through RLS even without a
  -- buildings.view grant, which accessible_building_ids alone would miss.
  IF EXISTS (SELECT FROM public.buildings WHERE id IN (a, b, sandbox))
     OR NOT EXISTS (SELECT FROM public.buildings WHERE id = foreign_id)
     OR foreign_id IN (SELECT public.accessible_building_ids())
     OR NOT public.can_access_building(foreign_id) THEN
    RAISE EXCEPTION 'Unexpected administrator scope';
  END IF;
  PERFORM pg_temp.check_network_reads(ARRAY[a, b, foreign_id, sandbox], ARRAY[foreign_id]);
  PERFORM set_config('request.jwt.claim.sub', 'de6f33f3-349f-4bec-bd3d-106192f6715e', true);
  PERFORM pg_temp.check_network_reads(ARRAY[a, b, foreign_id, sandbox], ARRAY[a, b]);
  IF public.network_center_fleet_details_v1(ARRAY[foreign_id, sandbox, pg_temp.fleet_id(26),
       pg_temp.fleet_id(27), pg_temp.fleet_id(28)]) IS DISTINCT FROM '{"items":[]}'::jsonb THEN
    RAISE EXCEPTION 'Foreign, virtual, deleted or missing buildings must be omitted';
  END IF;
  items := public.network_center_fleet_details_v1(ARRAY[b, a, b, pg_temp.fleet_id(25)])->'items';
  IF jsonb_array_length(items) IS DISTINCT FROM 3 OR items#>>'{0,buildingId}' IS DISTINCT FROM b::text
     OR items#>>'{1,buildingId}' IS DISTINCT FROM a::text OR items#>>'{2,rolloutState}' IS DISTINCT FROM 'OFF'
     OR items#>'{2,router}' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'Input ordering, deduplication or unprovisioned building changed';
  END IF;
  FOR i IN 1..5 LOOP
    BEGIN
      PERFORM public.network_center_fleet_details_v1(CASE i
        WHEN 1 THEN NULL WHEN 2 THEN ARRAY[]::uuid[] WHEN 3 THEN ARRAY[a, NULL]
        WHEN 4 THEN array_fill(a, ARRAY[25]) ELSE ARRAY[[a, b]] END);
      RAISE EXCEPTION 'Invalid batch % accepted', i;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
END $proof$;

RESET ROLE;
CREATE FUNCTION pg_temp.compare_fleet(ports integer, backups integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER AS $compare$
DECLARE
  ids uuid[] := ARRAY(SELECT pg_temp.fleet_id(n) FROM generate_series(1, 24) n ORDER BY n);
  items jsonb;
  expected jsonb;
  started timestamptz;
  single_ms numeric[] := '{}';
  batch_ms numeric[] := '{}';
  list_ms numeric[] := '{}';
  single_bytes integer;
  batch_bytes integer;
  probe record;
  explain_result json;
  before_counts jsonb;
  profiles jsonb := '{}';
BEGIN
  items := public.network_center_fleet_details_v1(ids)->'items';
  IF jsonb_array_length(items) IS DISTINCT FROM 24 THEN RAISE EXCEPTION 'Expected 24 buildings'; END IF;
  FOR i IN 1..24 LOOP
    expected := public.network_center_get_building_v1(ids[i]) - 'settings' - 'revisions';
    expected := jsonb_set(expected, '{router}', (expected->'router') - ARRAY[
      'externalKey', 'diskUsedBytes', 'diskTotalBytes', 'temperatureC', 'voltageV', 'pppoeState', 'connectionCount'
    ]);
    IF items->(i - 1) IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Building % differs from get_building', i;
    END IF;
  END LOOP;

  -- Compare the same warm connection. Timings are diagnostics only.
  PERFORM public.network_center_list_fleet_v1();
  FOR probe IN SELECT * FROM (VALUES
    ('list', 'SELECT public.network_center_list_fleet_v1()'),
    ('single', 'SELECT public.network_center_get_building_v1(id) FROM unnest($1) AS id'),
    ('batch', 'SELECT public.network_center_fleet_details_v1($1)')
  ) AS checks(label, statement) LOOP
    SELECT jsonb_object_agg(funcname, calls) INTO before_counts FROM pg_stat_xact_user_functions;
    EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' || probe.statement INTO explain_result USING ids;
    SELECT profiles || jsonb_build_object(probe.label, jsonb_build_object(
      'ms', explain_result#>'{0,Execution Time}', 'blocks', explain_result#>'{0,Plan,Shared Hit Blocks}',
      'calls', jsonb_object_agg(funcname, calls - coalesce((before_counts->>funcname)::bigint, 0))
    )) INTO profiles FROM pg_stat_xact_user_functions
    WHERE funcname IN ('can_v3', 'can_access_building', 'can_do_on_building',
                       'authorized_scope_v3', 'network_center_get_building_v1');
  END LOOP;
  FOR i IN 1..7 LOOP
    started := clock_timestamp();
    PERFORM public.network_center_list_fleet_v1();
    list_ms := array_append(list_ms, extract(epoch FROM clock_timestamp() - started) * 1000);
    started := clock_timestamp();
    SELECT sum(octet_length(public.network_center_get_building_v1(id)::text))
      INTO single_bytes FROM unnest(ids) AS id;
    single_ms := array_append(single_ms, extract(epoch FROM clock_timestamp() - started) * 1000);
    started := clock_timestamp();
    batch_bytes := octet_length(public.network_center_fleet_details_v1(ids)::text);
    batch_ms := array_append(batch_ms, extract(epoch FROM clock_timestamp() - started) * 1000);
  END LOOP;
  RETURN jsonb_build_object(
    'ports', ports, 'backups', backups,
    'profiles', profiles,
    'singleBytes', single_bytes, 'batchBytes', batch_bytes,
    'listMedianMs', (SELECT percentile_disc(.5) WITHIN GROUP (ORDER BY v) FROM unnest(list_ms) v),
    'listAndBatchMedianMs', (SELECT percentile_disc(.5) WITHIN GROUP (ORDER BY l + b)
                             FROM unnest(list_ms, batch_ms) AS t(l, b)),
    'listAndSingleMedianMs', (SELECT percentile_disc(.5) WITHIN GROUP (ORDER BY l + s)
                              FROM unnest(list_ms, single_ms) AS t(l, s)),
    'singleMedianMs', (SELECT percentile_disc(.5) WITHIN GROUP (ORDER BY v) FROM unnest(single_ms) v),
    'batchMedianMs', (SELECT percentile_disc(.5) WITHIN GROUP (ORDER BY v) FROM unnest(batch_ms) v)
  );
END $compare$;
SET LOCAL ROLE authenticated;
SELECT 'FLEET_STATS=' || pg_temp.compare_fleet(4, 0)::text;
RESET ROLE;

SAVEPOINT with_backups;
INSERT INTO public.network_interfaces(organization_id, building_id, device_id, interface_key, display_name)
SELECT organization_id, building_id, id, 'port:' || n, 'Port ' || n
FROM public.network_devices CROSS JOIN generate_series(5, 24) AS n
WHERE building_id::text LIKE 'dddd3000-%';
INSERT INTO public.network_config_snapshots(organization_id, building_id, device_id, source,
    schema_version, normalized_content, redacted_lines, content_hash, worker_id, created_at)
SELECT organization_id, building_id, id, 'SCHEDULED', 1, '{}', '[]',
       lpad(to_hex(n), 64, '0'), 'disposable', now() - n * interval '1 day'
FROM public.network_devices CROSS JOIN generate_series(1, 40) AS n
WHERE building_id::text LIKE 'dddd3000-%';
INSERT INTO public.network_interface_current(interface_id, organization_id, building_id, device_id,
   observed_at, link_state, rx_bps, tx_bps, utilization_pct, error_count, discard_count, queue_drop_count)
SELECT id, organization_id, building_id, device_id, now(), 'UP', 300, 250, 12, 1, 2, 3
FROM public.network_interfaces WHERE interface_role <> 'WAN';
ANALYZE public.network_config_snapshots, public.network_interfaces, public.network_interface_current;
SET LOCAL ROLE authenticated;
SELECT 'FLEET_STATS=' || pg_temp.compare_fleet(24, 40)::text;
RESET ROLE;
ROLLBACK TO SAVEPOINT with_backups;
RELEASE SAVEPOINT with_backups;

-- Boundary on the first building. The second and third overflow independently.
INSERT INTO public.network_interfaces(organization_id, building_id, device_id, interface_key, display_name)
SELECT organization_id, building_id, id, 'port:' || n, 'Port ' || n
FROM public.network_devices CROSS JOIN generate_series(5, 257) AS n
WHERE (building_id = pg_temp.fleet_id(1) AND n <= 256) OR building_id = pg_temp.fleet_id(2);
INSERT INTO public.network_incidents(organization_id, building_id, device_id, fingerprint, incident_type,
      severity, status, title, summary, opened_at, last_observed_at)
SELECT organization_id, building_id, id, 'additional-' || n, 'ROUTER_DOWN',
       'WARNING', 'OPEN', 'Alert ' || n, 'Additional issue', now(), now()
FROM public.network_devices CROSS JOIN generate_series(3, 501) AS n
WHERE (building_id = pg_temp.fleet_id(1) AND n <= 500) OR building_id = pg_temp.fleet_id(3);

SET LOCAL ROLE authenticated;
DO $bounds$
DECLARE
  items jsonb;
BEGIN
  items := public.network_center_fleet_details_v1(ARRAY[
    pg_temp.fleet_id(1), pg_temp.fleet_id(2), pg_temp.fleet_id(3), pg_temp.fleet_id(4)])->'items';
  IF jsonb_array_length(items#>'{0,interfaces}') IS DISTINCT FROM 256
     OR jsonb_array_length(items#>'{0,incidents}') IS DISTINCT FROM 500
     OR items#>>'{0,incidents,498,severity}' IS DISTINCT FROM 'CRITICAL' OR items->0 ? 'overflow' THEN
    RAISE EXCEPTION 'Lost data at the exact limit';
  END IF;
  IF items#>'{1,overflow}' IS DISTINCT FROM '{"interfaces":true,"incidents":false}'::jsonb
     OR items#>'{1,interfaces}' IS DISTINCT FROM '[]'::jsonb
     OR jsonb_array_length(items#>'{1,incidents}') IS DISTINCT FROM 2
     OR items#>'{2,overflow}' IS DISTINCT FROM '{"interfaces":false,"incidents":true}'::jsonb
     OR items#>'{2,incidents}' IS DISTINCT FROM '[]'::jsonb
     OR jsonb_array_length(items#>'{2,interfaces}') IS DISTINCT FROM 4
     OR items->3 ? 'overflow' OR jsonb_array_length(items#>'{3,incidents}') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Overflow was silent or affected unrelated data';
  END IF;
END $bounds$;
RESET ROLE;

UPDATE public.member_permission_overrides SET revoked_at = clock_timestamp()
WHERE membership_id = 'dddd5000-0000-4000-8000-000000000001' AND permission_key = 'network_center.view';
SET LOCAL ROLE authenticated;
DO $revoked$
BEGIN
  IF public.network_center_fleet_details_v1(ARRAY[pg_temp.fleet_id(4)]) IS DISTINCT FROM '{"items":[]}'::jsonb THEN
    RAISE EXCEPTION 'Stale grant after revocation';
  END IF;
  PERFORM pg_temp.check_network_reads(ARRAY[pg_temp.fleet_id(4)], ARRAY[]::uuid[]);
END $revoked$;
RESET ROLE;

-- A second membership does not export grants from the first organization.
INSERT INTO public.organization_memberships(id, organization_id, user_id, member_type, status, valid_from)
VALUES ('dddd5000-0000-4000-8000-000000000004', 'aaaa0000-0000-4000-8000-000000000001',
        'dddd2000-0000-4000-8000-000000000001', 'STAFF', 'ACTIVE', now());
WITH permission AS (
  INSERT INTO public.member_permission_overrides(organization_id, membership_id, permission_key, effect)
  VALUES ('aaaa0000-0000-4000-8000-000000000001', 'dddd5000-0000-4000-8000-000000000004',
          'network_center.view', 'ALLOW')
  RETURNING id, organization_id
)
INSERT INTO public.member_override_scopes(organization_id, override_id, scope_id)
SELECT p.organization_id, p.id, s.id FROM permission p JOIN public.authorization_scopes s
ON p.organization_id = s.organization_id AND s.scope_type = 'ORGANIZATION';

-- A super administrator can also be a member of a sandbox organization.
-- Its buildings must remain hidden just as in buildings_hide_sandbox_admin.
INSERT INTO public.organization_memberships(organization_id, user_id, member_type, status, valid_from)
VALUES ('cccc0000-0000-4000-8000-000000000001', '90450d5f-29b6-4897-bdef-cdb5fb53f339',
        'STAFF', 'ACTIVE', now());
SET LOCAL ROLE authenticated;
DO $sandbox$
DECLARE
  sandbox constant uuid := 'cccc1000-0000-4000-8000-000000000001';
  visible constant uuid := 'aaaa1000-0000-4000-8000-000000000001';
  in_list boolean;
  in_detail boolean := true;
  in_batch boolean;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '90450d5f-29b6-4897-bdef-cdb5fb53f339', true);
  IF NOT public.is_super_admin() OR NOT public.can_access_building(sandbox)
     OR EXISTS (SELECT FROM public.buildings WHERE id = sandbox) THEN
    RAISE EXCEPTION 'Unexpected sandbox membership or RLS fixture';
  END IF;
  SELECT EXISTS (SELECT FROM jsonb_array_elements(public.network_center_list_fleet_v1()->'items') i
                 WHERE i->>'buildingId' = sandbox::text) INTO in_list;
  BEGIN
    PERFORM public.network_center_get_building_v1(sandbox);
  EXCEPTION WHEN insufficient_privilege THEN in_detail := false;
  END;
  in_batch := public.network_center_fleet_details_v1(ARRAY[sandbox]) IS DISTINCT FROM '{"items":[]}'::jsonb;
  IF in_list OR in_detail OR in_batch THEN
    RAISE EXCEPTION 'Sandbox exposed to admin member (list %, get %, batch %)', in_list, in_detail, in_batch;
  END IF;
  PERFORM pg_temp.check_network_reads(ARRAY[sandbox, visible], ARRAY[visible]);
END $sandbox$;
RESET ROLE;

UPDATE public.organization_memberships SET status = 'SUSPENDED'
WHERE user_id = '90450d5f-29b6-4897-bdef-cdb5fb53f339';
SET LOCAL ROLE authenticated;
DO $membership$
DECLARE
  second_org constant uuid[] := ARRAY['aaaa1000-0000-4000-8000-000000000001'::uuid];
BEGIN
  PERFORM set_config('request.jwt.claim.sub', 'dddd2000-0000-4000-8000-000000000001', true);
  IF NOT public.can_do_on_building('network_center', 'view', second_org[1])
     OR public.can_access_building(second_org[1])
     OR public.network_center_fleet_details_v1(second_org) IS DISTINCT FROM '{"items":[]}'::jsonb THEN
    RAISE EXCEPTION 'Combined permissions from separate memberships';
  END IF;
  PERFORM pg_temp.check_network_reads(second_org, ARRAY[]::uuid[]);
  PERFORM set_config('request.jwt.claim.sub', '90450d5f-29b6-4897-bdef-cdb5fb53f339', true);
  IF public.network_center_fleet_details_v1(second_org) IS DISTINCT FROM '{"items":[]}'::jsonb THEN
    RAISE EXCEPTION 'Suspended administrator retained access';
  END IF;
  PERFORM pg_temp.check_network_reads(second_org, ARRAY[]::uuid[]);
END $membership$;
RESET ROLE;
