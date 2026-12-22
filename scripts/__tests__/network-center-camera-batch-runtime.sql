-- Runtime proof of network_center_worker_camera_ingest_batch_v1: many recorders in one call behave exactly like the
-- same payloads sent one at a time to v1. Two buildings, three recorders; the worker may poll building 1 only at first.
BEGIN;
INSERT INTO public.network_workers(id,worker_key,display_name,status,capabilities)
VALUES('dddd7000-0000-4000-8000-0000000000d0','camera-batch-proof','Camera batch proof','ACTIVE',ARRAY['POLL','TELEMETRY']);
INSERT INTO public.network_worker_credentials(worker_id,secret_digest,fingerprint,not_before,expires_at)
VALUES('dddd7000-0000-4000-8000-0000000000d0',repeat('d',64),'sha256:dddddddddddddddddddddddd',now()-interval '1 minute',now()+interval '1 day');
INSERT INTO public.network_device_connections(id,organization_id,building_id,device_id,transport,management_ip,management_port,credential_ref,host_key_fingerprint,is_enabled)
SELECT v.id,d.organization_id,d.building_id,d.id,'ROUTEROS_SSH',v.ip::inet,22,v.credential,'SHA256:ddddddddddddddddddddddddddddddddddddddddddd',true
FROM (VALUES('dddd9000-0000-4000-8000-0000000000d1'::uuid,'dddd1000-0000-4000-8000-000000000001'::uuid,'10.92.0.1','router/camera-batch-a'),
            ('dddd9000-0000-4000-8000-0000000000d2'::uuid,'dddd1000-0000-4000-8000-000000000002'::uuid,'10.92.0.2','router/camera-batch-b')) v(id,building,ip,credential)
JOIN public.network_devices d ON d.building_id=v.building AND d.device_kind='MIKROTIK';
INSERT INTO public.network_worker_assignments(worker_id,organization_id,building_id,device_id,can_poll,active_from)
SELECT 'dddd7000-0000-4000-8000-0000000000d0',organization_id,building_id,id,true,now()-interval '1 minute'
FROM public.network_devices WHERE building_id='dddd1000-0000-4000-8000-000000000001' AND device_kind='MIKROTIK';
SELECT public.network_center_admin_enroll_camera_v1(r.id,'dddd0000-0000-4000-8000-000000000001',r.building,r.conn,r.name,'KBVISION',null,2,r.endpoint,r.credential,true)
FROM (VALUES('dddd8000-0000-4000-8000-0000000000d1'::uuid,'dddd1000-0000-4000-8000-000000000001'::uuid,'dddd9000-0000-4000-8000-0000000000d1'::uuid,'Batch A','http://10.92.0.11','camera/batch-a'),
            ('dddd8000-0000-4000-8000-0000000000d2'::uuid,'dddd1000-0000-4000-8000-000000000001'::uuid,'dddd9000-0000-4000-8000-0000000000d1'::uuid,'Batch B','http://10.92.0.12','camera/batch-b'),
            ('dddd8000-0000-4000-8000-0000000000d3'::uuid,'dddd1000-0000-4000-8000-000000000002'::uuid,'dddd9000-0000-4000-8000-0000000000d2'::uuid,'Batch C','http://10.92.0.13','camera/batch-c')) r(id,building,conn,name,endpoint,credential);

-- Enrollment holds each recorder's lock until its transaction ends; the cases below need it free. Throwaway cluster.
COMMIT;
BEGIN;

CREATE FUNCTION pg_temp.item(p_recorder text,p_age interval,p_extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('recorderId','dddd8000-0000-4000-8000-0000000000'||p_recorder,
    'connectionId','dddd9000-0000-4000-8000-0000000000'||CASE p_recorder WHEN 'd3' THEN 'd2' ELSE 'd1' END,
    'observedAt',now()-p_age,'status','ONLINE',
    'channels','[{"channel":1,"state":"CONNECTED"},{"channel":2,"state":"EMPTY"}]'::jsonb,
    'storage','[{"slot":1,"state":"NORMAL","totalBytes":100,"usedBytes":100}]'::jsonb,
    'eventCoverage','EVENT_STREAM','issues','[]'::jsonb,'events','[]'::jsonb)||p_extra $$;
CREATE FUNCTION pg_temp.send(VARIADIC p_items jsonb[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.network_center_worker_camera_ingest_batch_v1(repeat('d',64),to_jsonb(p_items))->'results' $$;
CREATE FUNCTION pg_temp.events(p_recorder text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.camera_events WHERE recorder_id=('dddd8000-0000-4000-8000-0000000000'||p_recorder)::uuid $$;
CREATE FUNCTION pg_temp.status(p_recorder text) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM public.camera_recorder_current WHERE recorder_id=('dddd8000-0000-4000-8000-0000000000'||p_recorder)::uuid $$;

-- 0. Another session holds one recorder. That recorder is refused after a short wait and the other is stored; answers
-- keep the order sent. Rolled back to the savepoint, because this session must not hold the lock itself yet.
CREATE EXTENSION IF NOT EXISTS dblink;
SELECT dblink_connect('holder',format('host=%s port=%s dbname=%s user=%s',
  coalesce(host(inet_server_addr()),split_part(current_setting('unix_socket_directories'),',',1)),current_setting('port'),current_database(),current_user));
SELECT dblink_exec('holder','BEGIN');
SELECT * FROM dblink('holder',$$SELECT pg_advisory_xact_lock(hashtextextended('camera:dddd8000-0000-4000-8000-0000000000d1',0))::text$$) held(result text);
SAVEPOINT before_locked;
DO $locked$ DECLARE r jsonb; started timestamptz:=clock_timestamp();
BEGIN
  r:=pg_temp.send(pg_temp.item('d2','6 minutes'),pg_temp.item('d1','6 minutes'));
  IF r#>>'{0,snapshotApplied}' IS DISTINCT FROM 'true' OR r->1 IS DISTINCT FROM '{"accepted":false,"code":"55P03"}'::jsonb THEN RAISE EXCEPTION 'one locked recorder held up the batch: %',r; END IF;
  IF clock_timestamp()-started>interval '6 seconds' THEN RAISE EXCEPTION 'batch waited too long for a locked recorder'; END IF;
  PERFORM dblink_exec('holder','ROLLBACK');
  -- Sent d2 first, written d1 first: every caller takes recorders in the same order.
  r:=pg_temp.send(pg_temp.item('d2','5 minutes','{"status":"OFFLINE"}'),pg_temp.item('d1','5 minutes','{"status":"OFFLINE"}'));
  IF r#>>'{0,snapshotApplied}' IS DISTINCT FROM 'true' OR r#>>'{1,snapshotApplied}' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'recorder did not deliver after the lock: %',r; END IF;
  IF (SELECT array_agg(right(recorder_id::text,2) ORDER BY received_at) FROM public.camera_events
       WHERE kind='RECORDER' AND state='OFFLINE') IS DISTINCT FROM ARRAY['d1','d2'] THEN RAISE EXCEPTION 'batch did not take recorders in one fixed order'; END IF;
END $locked$;
ROLLBACK TO SAVEPOINT before_locked;
SELECT dblink_disconnect('holder');

DO $batch$
DECLARE r jsonb; before_a bigint; before_b bigint; first_batch jsonb[];
  loss jsonb:=jsonb_build_object('events',jsonb_build_array(jsonb_build_object('eventKey','batch:loss','code','VideoLoss','action','Start','channel',1,'observedAt',now()-interval '4 minutes')));
BEGIN
  -- 1. One recorder the key has no right to (building 2) fails alone; its neighbours in the same batch are stored.
  first_batch:=ARRAY[pg_temp.item('d1','5 minutes',loss),pg_temp.item('d3','5 minutes'),pg_temp.item('d2','5 minutes')];
  r:=pg_temp.send(VARIADIC first_batch);
  IF jsonb_array_length(r)<>3 OR r#>>'{0,snapshotApplied}' IS DISTINCT FROM 'true' OR r#>>'{2,snapshotApplied}' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'batch lost a healthy recorder: %',r; END IF;
  IF r->1 IS DISTINCT FROM '{"accepted":false,"code":"42501"}'::jsonb THEN RAISE EXCEPTION 'batch crossed building scope: %',r; END IF;
  IF pg_temp.status('d1')<>'ONLINE' OR pg_temp.status('d2')<>'ONLINE' THEN RAISE EXCEPTION 'batch snapshot missing'; END IF;
  IF pg_temp.status('d3') IS NOT NULL OR pg_temp.events('d3')<>0 THEN RAISE EXCEPTION 'batch stored an unauthorized recorder'; END IF;

  -- 2. The same batch again (lost acknowledgement) changes nothing.
  before_a:=pg_temp.events('d1'); before_b:=pg_temp.events('d2');
  IF before_a<>3 OR before_b<>2 THEN RAISE EXCEPTION 'batch baseline events differ from v1: % %',before_a,before_b; END IF;
  r:=pg_temp.send(VARIADIC first_batch);
  IF r#>>'{0,reason}' IS DISTINCT FROM 'STALE_OR_DUPLICATE' OR r#>>'{2,reason}' IS DISTINCT FROM 'STALE_OR_DUPLICATE' OR r#>>'{0,accepted}'<>'true' THEN RAISE EXCEPTION 'batch replay not recognised: %',r; END IF;
  IF pg_temp.events('d1')<>before_a OR pg_temp.events('d2')<>before_b THEN RAISE EXCEPTION 'batch replay created duplicate'; END IF;

  -- 3. A rejected item leaves no trace of itself, later items of that recorder wait for it, others are not held up.
  r:=pg_temp.send(
    pg_temp.item('d1','4 minutes',loss||'{"status":"OFFLINE","channels":[{"channel":1,"state":"BROKEN"}]}'),
    pg_temp.item('d2','4 minutes','{"status":"OFFLINE"}'),
    pg_temp.item('d1','3 minutes'),
    pg_temp.item('d2','3 minutes'));
  IF r->0 IS DISTINCT FROM '{"accepted":false,"code":"22023"}'::jsonb OR r->2 IS DISTINCT FROM '{"accepted":false,"code":"SKIPPED_AFTER_FAILURE"}'::jsonb THEN RAISE EXCEPTION 'batch did not hold a recorder behind its failure: %',r; END IF;
  IF pg_temp.events('d1')<>before_a OR (SELECT checked_at FROM public.camera_recorder_current WHERE recorder_id='dddd8000-0000-4000-8000-0000000000d1')<>now()-interval '5 minutes' THEN RAISE EXCEPTION 'batch kept part of a rejected item'; END IF;
  -- d2 went ONLINE -> OFFLINE -> ONLINE inside one batch: recorder, both disks states and both directions are recorded.
  IF pg_temp.status('d2')<>'ONLINE' OR (SELECT array_agg(previous_state||'>'||state ORDER BY observed_at) FROM public.camera_events
       WHERE recorder_id='dddd8000-0000-4000-8000-0000000000d2' AND kind='RECORDER' AND previous_state IS NOT NULL) IS DISTINCT FROM ARRAY['ONLINE>OFFLINE','OFFLINE>ONLINE'] THEN RAISE EXCEPTION 'batch lost a status transition'; END IF;

  -- 4. Items that are not payloads at all are refused one by one, in place.
  r:=pg_temp.send('null'::jsonb,'7'::jsonb,'{"malformed":true}'::jsonb,'{"recorderId":"dddd8000-0000-4000-8000-0000000000d1","malformed":true}'::jsonb,pg_temp.item('d2','2 minutes'));
  IF (SELECT array_agg(coalesce(value->>'code','ok') ORDER BY ordinality) FROM jsonb_array_elements(r) WITH ORDINALITY) IS DISTINCT FROM ARRAY['22023','22023','22023','22023','ok'] THEN RAISE EXCEPTION 'batch malformed items: %',r; END IF;

  -- 5. The whole request is refused when it is not a batch, or the credential is not valid; nothing is stored.
  FOR r IN SELECT * FROM unnest(ARRAY['[]'::jsonb,'{}'::jsonb,'null'::jsonb,(SELECT jsonb_agg('{}'::jsonb) FROM generate_series(1,51))]) LOOP
    BEGIN PERFORM public.network_center_worker_camera_ingest_batch_v1(repeat('d',64),r); RAISE EXCEPTION 'invalid batch accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END LOOP;
  BEGIN PERFORM public.network_center_worker_camera_ingest_batch_v1(repeat('d',64),NULL); RAISE EXCEPTION 'null batch accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.network_center_worker_camera_ingest_batch_v1(repeat('e',64),'[]'::jsonb); RAISE EXCEPTION 'unknown credential accepted'; EXCEPTION WHEN invalid_authorization_specification THEN NULL; END;

  -- 6. Granting building 2 later lets the recorder that was refused deliver the evidence it kept.
  INSERT INTO public.network_worker_assignments(worker_id,organization_id,building_id,device_id,can_poll,active_from)
  SELECT 'dddd7000-0000-4000-8000-0000000000d0',organization_id,building_id,id,true,now()-interval '1 minute'
  FROM public.network_devices WHERE building_id='dddd1000-0000-4000-8000-000000000002' AND device_kind='MIKROTIK';
  r:=pg_temp.send(pg_temp.item('d3','5 minutes'));
  IF r#>>'{0,snapshotApplied}' IS DISTINCT FROM 'true' OR pg_temp.status('d3')<>'ONLINE' THEN RAISE EXCEPTION 'batch did not recover after the grant: %',r; END IF;

  -- 7. An old worker calling v1 and a new worker calling the batch share one history.
  PERFORM public.network_center_worker_camera_ingest_v1(repeat('d',64),pg_temp.item('d3','1 minute'));
  r:=pg_temp.send(pg_temp.item('d3','1 minute'),pg_temp.item('d3','30 seconds'));
  IF r#>>'{0,reason}' IS DISTINCT FROM 'STALE_OR_DUPLICATE' OR r#>>'{1,snapshotApplied}' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'v1 and batch disagree: %',r; END IF;
END $batch$;

-- A credential revoked while the batch runs: the first item already succeeded, and must not stay.
CREATE FUNCTION pg_temp.revoke_midway() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  UPDATE public.network_worker_credentials SET revoked_at=clock_timestamp() WHERE secret_digest=repeat('d',64); RETURN NEW; END $$;
CREATE TRIGGER revoke_midway AFTER UPDATE ON public.camera_recorder_current FOR EACH ROW
  WHEN (NEW.recorder_id='dddd8000-0000-4000-8000-0000000000d2') EXECUTE FUNCTION pg_temp.revoke_midway();
DO $revoked$ DECLARE seen timestamptz;
BEGIN
  SELECT checked_at INTO seen FROM public.camera_recorder_current WHERE recorder_id='dddd8000-0000-4000-8000-0000000000d2';
  BEGIN PERFORM pg_temp.send(pg_temp.item('d2','20 seconds'),pg_temp.item('d3','20 seconds')); RAISE EXCEPTION 'batch survived a revoked credential';
  EXCEPTION WHEN invalid_authorization_specification THEN NULL; END;
  IF (SELECT checked_at FROM public.camera_recorder_current WHERE recorder_id='dddd8000-0000-4000-8000-0000000000d2')<>seen THEN RAISE EXCEPTION 'revoked batch kept its first item'; END IF;
END $revoked$;
DROP TRIGGER revoke_midway ON public.camera_recorder_current;

SET LOCAL ROLE authenticated;
DO $acl$ BEGIN
  BEGIN PERFORM public.network_center_worker_camera_ingest_batch_v1(repeat('d',64),'[]'); RAISE EXCEPTION 'browser batch ACL open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $acl$;
RESET ROLE;
ROLLBACK;
SELECT 'CAMERA_BATCH_PROOF_OK';
