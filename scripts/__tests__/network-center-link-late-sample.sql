-- Sau snapshot đến muộn, chỉ báo khi một phép đo mới vẫn thấy lỗi thật.
BEGIN;
DO $test$
DECLARE
  t timestamptz := clock_timestamp()-interval '1 minute';
  o uuid := 'dddd0000-0000-4000-8000-000000000001';
  a uuid := 'dddd1000-0000-4000-8000-000000000001';
BEGIN
  PERFORM pg_temp.expect(NOT EXISTS (
    SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r
      WHERE has_function_privilege(r,'app_private.network_link_snapshot_bell_v1()','EXECUTE')
  ), 'private snapshot trigger');

  -- R1: kênh 1 vẫn lỗi, kênh 2 đã lành, kênh 3 chưa từng có hình.
  -- R2: đầu ghi vẫn lỗi. R3: đầu ghi đã khôi phục trước khi xác minh.
  PERFORM pg_temp.snap(1,t-interval '60 minutes','ONLINE',ARRAY[3]);
  PERFORM pg_temp.snap(1,t-interval '30 minutes','ONLINE',ARRAY[1,2,3]);
  FOR i IN 2..3 LOOP
    PERFORM pg_temp.snap(i,t-interval '60 minutes','ONLINE');
    PERFORM pg_temp.snap(i,t-interval '30 minutes','OFFLINE');
  END LOOP;
  PERFORM pg_temp.expect(pg_temp.n_bell()=0,'no stale notifications');
  PERFORM pg_temp.snap(3,t,'ONLINE');
  PERFORM pg_temp.snap(1,t,'ONLINE',ARRAY[1,3]);
  PERFORM pg_temp.expect(pg_temp.n_bell()=2 AND (SELECT bool_and(content LIKE 'TOA-A%NVR-1%Kênh 1%'
     AND user_id=ANY(app_private.network_center_alert_recipient_ids_v1(o,a))
     AND metadata->>'kind'='OPENED') FROM public.notifications),'confirm fresh channel only');
  PERFORM pg_temp.snap(2,t,'OFFLINE');
  PERFORM pg_temp.snap(1,t+interval '1s','ONLINE',ARRAY[1,3]);
  PERFORM pg_temp.snap(2,t+interval '1s','OFFLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=4,'confirm recorder once');
  PERFORM pg_temp.snap(1,t+interval '2s','ONLINE');
  PERFORM pg_temp.snap(2,t+interval '2s','ONLINE');
  PERFORM pg_temp.snap(1,t+interval '3s','ONLINE');
  PERFORM pg_temp.snap(2,t+interval '3s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=8 AND (SELECT count(*)=4 FROM public.notifications
    WHERE metadata->>'kind'='RESOLVED') AND pg_temp.n_jobs()=0,'recover once');
END $test$;
ROLLBACK;

BEGIN;
DO $quiet$
DECLARE
  t timestamptz := clock_timestamp()-interval '1 minute';
  o uuid := 'dddd0000-0000-4000-8000-000000000001';
  a uuid := 'dddd1000-0000-4000-8000-000000000001';
  owner_id uuid := 'de6f33f3-349f-4bec-bd3d-106192f6715e';
BEGIN
  INSERT INTO app_private.camera_alert_channel_mutes(recorder_id,channel,organization_id,building_id,kind,set_by)
    VALUES (pg_temp.rec(1),2,o,a,'IGNORE',owner_id);
  PERFORM pg_temp.snap(1,t-interval '60 minutes','ONLINE');
  PERFORM pg_temp.snap(1,t-interval '30 minutes','ONLINE',ARRAY[1,2]);
  DELETE FROM app_private.camera_alert_channel_mutes WHERE recorder_id=pg_temp.rec(1);
  INSERT INTO app_private.camera_alert_channel_mutes(recorder_id,channel,organization_id,building_id,kind,set_by)
    VALUES (pg_temp.rec(1),1,o,a,'IGNORE',owner_id);
  PERFORM pg_temp.snap(1,t,'ONLINE',ARRAY[1,2]);
  PERFORM pg_temp.snap(1,t+interval '1s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=0,'mute at loss or when confirmed');

  INSERT INTO public.network_maintenance_windows(organization_id,building_id,status,starts_at,ends_at,
    reason,created_by,request_hash,idempotency_key)
    VALUES(o,a,'ACTIVE',t-interval '40 minutes',t+interval '10 minutes','maintenance',
      owner_id,repeat('a',64),'camera-late-maintenance');
  PERFORM pg_temp.snap(2,t-interval '60 minutes','ONLINE');
  PERFORM pg_temp.snap(2,t-interval '30 minutes','OFFLINE');
  PERFORM pg_temp.snap(2,t,'OFFLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=0,'no maintenance alert');

  PERFORM pg_temp.live('SHADOW');
  UPDATE app_private.camera_alert_settings SET enabled=false WHERE organization_id=o;
  PERFORM pg_temp.snap(3,t-interval '60 minutes','ONLINE');
  PERFORM pg_temp.snap(3,t-interval '30 minutes','ONLINE',ARRAY[1]);
  PERFORM pg_temp.snap(3,t,'ONLINE',ARRAY[1]);
  PERFORM pg_temp.expect(pg_temp.n_bell()=0 AND pg_temp.n_jobs()=0 AND NOT EXISTS(
    SELECT FROM app_private.network_link_bell_state WHERE source_id=pg_temp.rec(3)
  ),'do not wake configured sites');
END $quiet$;
ROLLBACK;
