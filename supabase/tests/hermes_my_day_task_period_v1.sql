-- TEST only. No CRM fixture, writes, live binding or cross-tenant data required.
-- Run as the migration role, in a dedicated session after the forward migration.
BEGIN READ ONLY;

DO $acl$
DECLARE
  wrapper oid := 'public.hermes_my_day_v1(jsonb,text,jsonb)'::regprocedure;
  gate oid := 'app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text)'::regprocedure;
  reader oid := 'app_private.hermes_day_rows_v1(uuid,text,jsonb)'::regprocedure;
  fn oid;
BEGIN
  IF has_schema_privilege('authenticated','app_private','USAGE')
    OR has_schema_privilege('anon','app_private','USAGE')
  THEN RAISE EXCEPTION 'Private schema exposed'; END IF;
  FOREACH fn IN ARRAY ARRAY[wrapper,gate,reader] LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc p WHERE p.oid=fn
      AND p.proowner='postgres'::regrole AND p.prosecdef=(fn=gate) AND p.provolatile='v')
      OR NOT has_function_privilege('authenticated',fn,'EXECUTE')
      OR has_function_privilege('anon',fn,'EXECUTE')
      OR has_function_privilege('service_role',fn,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected my_day privileges or security mode'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT refobjid) FROM pg_catalog.pg_depend
      WHERE classid='pg_proc'::regclass AND objid=wrapper AND refclassid='pg_proc'::regclass
        AND refobjid IN (gate,reader)) <> 2
  THEN RAISE EXCEPTION 'my_day must resolve the existing private gate and reader'; END IF;
END
$acl$;

SET LOCAL ROLE authenticated;
DO $denied$
DECLARE
  actor constant text := '00000000-0000-4000-8000-000000000001';
  binding constant jsonb := jsonb_build_object(
    'connectionId',actor,'tokenDigest',repeat('0',64),'expectedEpoch',1,'expectedPolicyVersion',1,
    'expectedMembershipId',actor,'expectedAuthorizationVersion',1,'expectedSessionRevision',1);
  sample constant jsonb := '{"section":"task_period","fromDate":"2024-02-29","date":"2024-03-02","limit":40,"offset":0}';
  request jsonb;
  i integer := 0;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims','{}',true);
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Unexpected test identity'; END IF;
  BEGIN
    PERFORM public.hermes_my_day_v1('{}','my_day',sample);
    RAISE EXCEPTION 'No identity accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('request.jwt.claim.sub',actor,true);
  PERFORM set_config('request.jwt.claim.role','anon',true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','anon')::text,true);
  IF auth.uid() IS DISTINCT FROM actor::uuid OR auth.role() IS DISTINCT FROM 'anon'
  THEN RAISE EXCEPTION 'Synthetic identity missing'; END IF;

  -- Deliberately mismatch the JWT role. A valid request will reach the old
  -- report gate (42501) before any connection lookup. An empty binding would
  -- yield 22023 by itself and could mask missing task_period input checks.
  FOR request IN SELECT x FROM jsonb_array_elements(jsonb_build_array(
    sample, sample||'{"date":"2024-02-29","offset":100000,"limit":1}',
    sample||'{"date":"2024-03-06"}', (sample-'fromDate')||'{"section":"report"}'
  )) t(x) LOOP
    BEGIN
      PERFORM public.hermes_my_day_v1(binding,'my_day',request);
      RAISE EXCEPTION 'Mismatched identity accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- Invalid input must be rejected before the report admission or any data read.
  FOR request IN SELECT x FROM jsonb_array_elements(jsonb_build_array(
    sample-'fromDate', sample-'date', sample-'limit', sample-'offset',
    sample||'{"fromDate":null}', sample||'{"date":"2024-3-02"}',
    sample||'{"fromDate":"2024-02-30"}', sample||'{"date":"2024-03-02T00:00:00Z"}',
    sample||'{"date":"2024-02-28"}', sample||'{"date":"2024-03-07"}',
    sample||'{"fromDate":"2999-01-01","date":"2999-01-01"}',
    sample||'{"userId":null}', sample||jsonb_build_object('userId',actor),
    sample||'{"organizationId":null}', sample||'{"scope":"all"}',
    sample||'{"limit":0}', sample||'{"limit":41}', sample||'{"limit":"1"}',
    sample||'{"limit":1.5}', sample||'{"offset":-1}', sample||'{"offset":100001}',
    sample||'{"offset":"0"}'
  )) t(x) LOOP
    i := i+1;
    BEGIN
      PERFORM public.hermes_my_day_v1(binding,'my_day',request);
      RAISE EXCEPTION 'Invalid input accepted at case %',i;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
END
$denied$;

ROLLBACK;
