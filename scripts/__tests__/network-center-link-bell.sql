-- Dùng sau fixture cảnh báo camera. Mọi ca tự hoàn tác.
BEGIN;
CREATE FUNCTION pg_temp.signal(p_at timestamptz, p_action text, p_ch integer DEFAULT 2) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.camera_events(recorder_id,organization_id,building_id,event_key,kind,channel,state,code,action,observed_at)
    SELECT r.id,r.organization_id,r.building_id,'device:'||gen_random_uuid(),'DEVICE',p_ch,p_action,'VideoLoss',p_action,p_at
    FROM public.camera_recorders r WHERE id=pg_temp.rec(1)
$$;
DO $cases$
DECLARE
  t timestamptz := clock_timestamp()-interval '2 minutes';
  a uuid := 'dddd1000-0000-4000-8000-000000000001';
  o uuid := 'dddd0000-0000-4000-8000-000000000001';
  i uuid;
BEGIN
  PERFORM pg_temp.expect(NOT has_function_privilege('authenticated',
    'app_private.network_link_bell_v1(uuid,uuid,uuid,integer,boolean,timestamptz)','EXECUTE')
    AND NOT has_table_privilege('authenticated','app_private.network_link_bell_state','SELECT')
    AND NOT has_table_privilege('anon','app_private.network_link_bell_state','INSERT'),'private link state');
  PERFORM pg_temp.snap(1,t,'ONLINE');
  PERFORM pg_temp.snap(1,t+interval '1s','ONLINE');
  PERFORM pg_temp.signal(t-interval '10s','Start');
  PERFORM pg_temp.signal(t+interval '2s','Pulse');
  PERFORM pg_temp.expect(pg_temp.n_bell()=0 AND NOT EXISTS(SELECT FROM app_private.network_link_bell_state),'healthy and late');
  PERFORM pg_temp.signal(t+interval '3s','Start');
  PERFORM pg_temp.expect(pg_temp.n_bell()=2 AND (SELECT count(DISTINCT user_id)=2 AND bool_and(
    organization_id=o AND content LIKE 'TOA-A%NVR-1%Kênh 2%' AND metadata->>'url'='/network-center/buildings/'||a||'?tab=cameras'
    AND user_id=ANY(app_private.network_center_alert_recipient_ids_v1(o,a)) AND push_state IS NULL) FROM public.notifications),
    'tenant bell scope');
  PERFORM pg_temp.signal(t+interval '4s','Start');
  PERFORM pg_temp.signal(t+interval '2s','Stop');
  PERFORM pg_temp.snap(1,t+interval '5s','ONLINE',ARRAY[2]);
  PERFORM pg_temp.expect(pg_temp.n_bell()=2,'no duplicate open');
  PERFORM pg_temp.signal(t+interval '7s','Stop');
  PERFORM pg_temp.signal(t+interval '8s','Stop');
  PERFORM pg_temp.snap(1,t+interval '9s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=4 AND (SELECT count(*)=2 FROM public.notifications WHERE metadata->>'kind'='RESOLVED'),'one recovery');
  PERFORM pg_temp.signal(t+interval '10s','Start');
  PERFORM pg_temp.snap(1,t+interval '11s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=8,'reconcile missing Stop');
  PERFORM pg_temp.snap(1,t+interval '12s','ONLINE',ARRAY[1]);
  PERFORM pg_temp.snap(1,t+interval '13s','ONLINE',ARRAY[1]);
  PERFORM pg_temp.snap(1,t+interval '14s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=12,'snapshot only');
  PERFORM pg_temp.snap(1,t+interval '15s','OFFLINE');
  PERFORM pg_temp.snap(1,t+interval '16s','UNKNOWN');
  PERFORM pg_temp.snap(1,t+interval '17s','OFFLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=14,'recorder state');
  PERFORM pg_temp.snap(1,t+interval '18s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=16,'recorder recovery');

  INSERT INTO public.network_incidents(organization_id,building_id,device_id,fingerprint,incident_type,severity,title,summary,opened_at,last_observed_at)
    SELECT o,a,d.id,'unreachable:fixture','ROUTER_UNREACHABLE','CRITICAL','Router A','Test',t,t
    FROM public.network_devices d WHERE d.organization_id=o AND d.building_id=a AND d.device_kind='MIKROTIK'
    RETURNING id INTO i;
  INSERT INTO public.network_incident_events(organization_id,building_id,incident_id,event_seq,event_kind,severity,occurred_at,worker_id,external_event_key)
    VALUES (o,a,i,1,'OPENED','CRITICAL',t+interval '20s','proof','proof:link:1'),
           (o,a,i,2,'OBSERVED','CRITICAL',t+interval '21s','proof','proof:link:2');
  PERFORM pg_temp.snap(1,t+interval '22s','OFFLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=18 AND (SELECT count(*)=2 FROM public.notifications WHERE metadata->>'url'='/network-center/buildings/'||a),'router incident');
  UPDATE public.network_incidents SET status='RESOLVED',resolved_at=t+interval '23s' WHERE id=i;
  INSERT INTO public.network_incident_events(organization_id,building_id,incident_id,event_seq,event_kind,severity,occurred_at,worker_id,external_event_key)
    VALUES (o,a,i,3,'RESOLVED','CRITICAL',t+interval '23s','proof','proof:link:3');
  PERFORM pg_temp.snap(1,t+interval '24s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=20,'router recovery');

  INSERT INTO app_private.camera_alert_channel_mutes(recorder_id,channel,organization_id,building_id,kind,set_by)
  VALUES (pg_temp.rec(1),2,o,a,'IGNORE','de6f33f3-349f-4bec-bd3d-106192f6715e');
  PERFORM pg_temp.signal(t+interval '26s','Start');
  DELETE FROM app_private.camera_alert_channel_mutes WHERE recorder_id=pg_temp.rec(1);
  PERFORM pg_temp.signal(t+interval '27s','Stop');
  PERFORM pg_temp.expect(pg_temp.n_bell()=20,'muted channel');
  -- Chưa có dấu kênh, mất đầu ghi rồi nối lại với kênh vẫn hỏng.
  PERFORM pg_temp.snap(3,t+interval '30s','ONLINE');
  PERFORM pg_temp.snap(3,t+interval '31s','OFFLINE');
  PERFORM pg_temp.snap(3,t+interval '32s','ONLINE',ARRAY[4]);
  PERFORM pg_temp.expect(pg_temp.n_bell()=26,'channel lost while recorder offline');
  -- Lúc mạng trở lại chỉ báo đầu ghi nếu vẫn biết chắc còn mất.
  INSERT INTO public.network_incidents(organization_id,building_id,device_id,fingerprint,incident_type,severity,title,summary,opened_at,last_observed_at)
    SELECT o,a,d.id,'unreachable:fixture','ROUTER_UNREACHABLE','CRITICAL','Router A','Test',t,t
    FROM public.network_devices d WHERE d.organization_id=o AND d.building_id=a AND d.device_kind='MIKROTIK'
    RETURNING id INTO i;
  INSERT INTO public.network_incident_events(organization_id,building_id,incident_id,event_seq,event_kind,severity,occurred_at,worker_id,external_event_key)
    VALUES (o,a,i,1,'OPENED','CRITICAL',t+interval '40s','proof','proof:link:4');
  PERFORM pg_temp.snap(1,t+interval '41s','OFFLINE');
  UPDATE public.network_incidents SET status='RESOLVED',resolved_at=t+interval '42s' WHERE id=i;
  INSERT INTO public.network_incident_events(organization_id,building_id,incident_id,event_seq,event_kind,severity,occurred_at,worker_id,external_event_key)
    VALUES (o,a,i,2,'RESOLVED','CRITICAL',t+interval '42s','proof','proof:link:5');
  PERFORM pg_temp.expect(pg_temp.n_bell()=30,'no stale child alert');
  PERFORM pg_temp.snap(1,t+interval '43s','OFFLINE');
  PERFORM pg_temp.snap(1,t+interval '44s','ONLINE');
  PERFORM pg_temp.expect(pg_temp.n_bell()=34,'fresh child outage after router restored');
  PERFORM pg_temp.live('SHADOW');
  PERFORM pg_temp.signal(t+interval '48s','Start');
  UPDATE app_private.camera_alert_settings SET enabled=false WHERE organization_id=o;
  PERFORM pg_temp.signal(t+interval '49s','Start',3);
  PERFORM pg_temp.expect(pg_temp.n_bell()=34 AND pg_temp.n_jobs()=0,'no external messages or disabled alerts');
END $cases$;
ROLLBACK;
SELECT 'LINK_BELL_OK' AS verdict;
