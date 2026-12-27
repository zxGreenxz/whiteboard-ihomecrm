-- Chuông trong CRM. Không đặt lịch mới, không đổi nhịp thu mẫu, không xếp tin ra ngoài.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(20261227045024::bigint);

-- Một dòng cho mỗi nguồn từng chuyển trạng thái. Giữ mốc cuối để loại sự
-- kiện gửi lại sau khi đã khôi phục. -1 là router, 0 là đầu ghi, 1..256 là kênh.
CREATE TABLE IF NOT EXISTS app_private.network_link_bell_state (
  organization_id uuid NOT NULL,
  building_id uuid NOT NULL,
  source_id uuid NOT NULL,
  slot integer NOT NULL CHECK (slot BETWEEN -1 AND 256),
  observed_at timestamptz NOT NULL,
  down boolean NOT NULL,
  waiting_for_parent boolean NOT NULL DEFAULT false,
  recipients uuid[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (organization_id, building_id, source_id, slot),
  FOREIGN KEY (organization_id, building_id) REFERENCES public.buildings(organization_id,id) ON DELETE CASCADE
);
REVOKE ALL ON app_private.network_link_bell_state FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE app_private.network_link_bell_state ENABLE ROW LEVEL SECURITY;

-- Không mở quyền RPC cho trình duyệt hoặc worker. Chỉ nhận dữ liệu từ
-- giao dịch đã xác thực worker, kiểm quyền từng toà lại khi phát chuông.
CREATE OR REPLACE FUNCTION app_private.network_link_bell_v1(
  p_org uuid, p_building uuid, p_source uuid, p_slot integer, p_down boolean, p_at timestamptz)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_old app_private.network_link_bell_state;
  v_router uuid;
  v_building text;
  v_recorder text;
  v_allowed boolean;
  v_wait boolean := false;
  v_users uuid[] := '{}';
  v_subject text;
  v_body text;
  v_url text := '/network-center/buildings/' || p_building;
BEGIN
  IF p_at IS NULL OR NOT isfinite(p_at) OR p_at > v_now + interval '1 minute'
     OR (p_at < v_now - interval '3 minutes' AND (p_down OR p_slot <> -1)) THEN RETURN; END IF;

  IF p_slot = -1 THEN
    v_router := p_source;
  ELSE
    SELECT n.device_id, r.display_name INTO v_router, v_recorder
      FROM public.camera_recorders r
      JOIN app_private.camera_recorder_connections c ON c.recorder_id = r.id
      JOIN public.network_device_connections n ON n.id = c.router_connection_id
       AND n.organization_id = r.organization_id AND n.building_id = r.building_id AND n.is_enabled
     WHERE r.organization_id = p_org AND r.building_id = p_building AND r.id = p_source
       AND r.enabled AND p_slot BETWEEN 0 AND r.channel_count;
    IF NOT FOUND THEN RETURN; END IF;
    -- Cài đặt camera đã lưu (kể cả tắt hoặc chạy thử) luôn ưu tiên.
    -- Không để hai bộ gửi chuông cùng xử lý một camera.
    IF EXISTS (SELECT FROM app_private.camera_alert_settings s WHERE s.organization_id = p_org)
    THEN RETURN; END IF;
    v_url := v_url || '?tab=cameras';
  END IF;

  SELECT b.name INTO v_building FROM public.buildings b
    JOIN public.network_devices d ON d.organization_id = b.organization_id AND d.building_id = b.id
   WHERE b.id = p_building AND b.organization_id = p_org AND b.deleted_at IS NULL
     AND d.id = v_router AND d.device_kind = 'MIKROTIK' AND d.is_active
     AND EXISTS (SELECT FROM public.network_device_connections n
       WHERE n.device_id = d.id AND n.organization_id = p_org AND n.building_id = p_building AND n.is_enabled);
  IF NOT FOUND THEN RETURN; END IF;

  -- Chỉ khoá ở cạnh lên/xuống, không ghi trạng thái khi kiểm tra bình thường.
  INSERT INTO app_private.network_link_bell_state
    (organization_id,building_id,source_id,slot,observed_at,down)
    VALUES (p_org,p_building,p_source,p_slot,'-infinity',false)
    ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT v_old FROM app_private.network_link_bell_state
   WHERE organization_id=p_org AND building_id=p_building AND source_id=p_source AND slot=p_slot
   FOR UPDATE;
  IF p_at <= v_old.observed_at THEN RETURN; END IF;
  IF v_old.down = p_down AND NOT v_old.waiting_for_parent THEN
    UPDATE app_private.network_link_bell_state SET observed_at=p_at
     WHERE organization_id=p_org AND building_id=p_building AND source_id=p_source AND slot=p_slot;
    RETURN;
  END IF;

  v_allowed := p_at >= v_now - interval '3 minutes'
    AND NOT EXISTS (SELECT FROM public.network_site_settings s
    WHERE s.organization_id=p_org AND s.building_id=p_building AND NOT s.monitoring_enabled)
    AND NOT EXISTS (SELECT FROM public.network_maintenance_windows w
      WHERE w.organization_id=p_org AND w.building_id=p_building AND w.status IN ('SCHEDULED','ACTIVE')
        AND w.starts_at <= greatest(p_at,v_now) AND w.ends_at > least(p_at,v_now))
    AND NOT EXISTS (SELECT FROM app_private.camera_alert_channel_mutes m
      WHERE m.organization_id=p_org AND m.building_id=p_building AND m.recorder_id=p_source
        AND m.channel=p_slot AND (m.kind <> 'SNOOZE' OR m.until_at > least(v_now,p_at)));
  -- Không báo thêm mất đầu ghi hoặc mất từng kênh do đường mạng đã mất.
  IF v_allowed AND p_down AND p_slot >= 0 AND EXISTS (
    SELECT FROM app_private.network_link_bell_state s WHERE s.organization_id=p_org AND s.building_id=p_building
       AND s.down AND ((s.source_id=v_router AND s.slot=-1) OR (p_slot>0 AND s.source_id=p_source AND s.slot=0))
  ) THEN v_allowed := false; v_wait := true; END IF;
  IF v_allowed AND (p_down OR cardinality(v_old.recipients)>0) THEN
    SELECT coalesce(array_agg(u), '{}') INTO v_users
      FROM unnest(app_private.network_center_alert_recipient_ids_v1(p_org,p_building)) AS t(u)
     WHERE p_down OR u = ANY(v_old.recipients);
  END IF;

  IF cardinality(v_users) > 0 THEN
    v_subject := CASE
      WHEN p_slot=-1 THEN CASE WHEN p_down THEN 'Mất kết nối tới router' ELSE 'Đã kết nối lại router' END
      WHEN p_slot=0 THEN CASE WHEN p_down THEN 'Mất kết nối tới đầu ghi' ELSE 'Đã kết nối lại đầu ghi' END
      ELSE CASE WHEN p_down THEN 'Camera mất hình' ELSE 'Camera đã có hình lại' END END;
    v_body := concat_ws(' · ',v_building,v_recorder,CASE WHEN p_slot>0 THEN 'Kênh '||p_slot END,
      to_char(p_at AT TIME ZONE app_private.org_timezone_v1(p_org),'HH24:MI DD/MM'));
    INSERT INTO public.notifications (organization_id,user_id,type,channel,status,subject,content,metadata)
      SELECT p_org,u,'CUSTOM','IN_APP','PENDING',v_subject,v_body,
        jsonb_build_object('v5','network_link','kind',CASE WHEN p_down THEN 'OPENED' ELSE 'RESOLVED' END,
          'buildingId',p_building,'url',v_url)
      FROM unnest(v_users) AS t(u);
  END IF;
  UPDATE app_private.network_link_bell_state SET observed_at=p_at,down=p_down,waiting_for_parent=v_wait,
    recipients=CASE WHEN p_down THEN v_users ELSE '{}'::uuid[] END
   WHERE organization_id=p_org AND building_id=p_building AND source_id=p_source AND slot=p_slot;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.network_link_bell_v1(uuid,uuid,uuid,integer,boolean,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.network_link_event_bell_v1()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  v_router uuid;
BEGIN
  IF TG_TABLE_NAME='network_incident_events' THEN
    SELECT i.device_id INTO v_router FROM public.network_incidents i
      WHERE i.organization_id=NEW.organization_id AND i.building_id=NEW.building_id AND i.id=NEW.incident_id
        AND i.incident_type='ROUTER_UNREACHABLE' AND (i.status='RESOLVED')=(NEW.event_kind='RESOLVED');
    IF FOUND THEN
      PERFORM app_private.network_link_bell_v1(NEW.organization_id,NEW.building_id,v_router,-1,
        NEW.event_kind='OPENED',NEW.occurred_at);
    END IF;
  ELSE
    -- Không để sự kiện đến muộn ghi đè mẫu mới hơn.
    IF EXISTS (SELECT FROM public.camera_recorder_current c
       WHERE c.recorder_id=NEW.recorder_id AND c.organization_id=NEW.organization_id
         AND c.building_id=NEW.building_id AND c.checked_at < NEW.observed_at AND c.status IN ('ONLINE','UNKNOWN')) THEN
      PERFORM app_private.network_link_bell_v1(NEW.organization_id,NEW.building_id,NEW.recorder_id,
        NEW.channel,NEW.action='Start',NEW.observed_at);
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.network_link_event_bell_v1() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.network_link_snapshot_bell_v1()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  r record;
BEGIN
  -- Chỉ xét mẫu thật đã được ingest chấp nhận. Không suy mất hình từ
  -- UNKNOWN/EMPTY, từ đầu ghi mất mạng hoặc từ việc thiếu dữ liệu.
  IF NEW.checked_at <= OLD.checked_at THEN RETURN NEW; END IF;
  IF NEW.status IN ('ONLINE','OFFLINE') AND
     (NEW.status IS DISTINCT FROM OLD.status OR EXISTS (
        SELECT FROM app_private.network_link_bell_state s WHERE s.organization_id=NEW.organization_id
        AND s.building_id=NEW.building_id AND s.source_id=NEW.recorder_id AND s.slot=0
        AND (s.waiting_for_parent OR s.down <> (NEW.status='OFFLINE')))) THEN
    PERFORM app_private.network_link_bell_v1(NEW.organization_id,NEW.building_id,NEW.recorder_id,
      0,NEW.status='OFFLINE',NEW.checked_at);
  END IF;
  -- Giữ dấu kênh có hình trước khi mất đầu ghi để nhận ra kênh vẫn
  -- mất hình sau khi đầu ghi hoạt động trở lại. Không gửi khi chưa rõ.
  IF OLD.status='ONLINE' AND (NEW.status <> 'ONLINE' OR NEW.channels IS DISTINCT FROM OLD.channels) THEN
    INSERT INTO app_private.network_link_bell_state
      (organization_id,building_id,source_id,slot,observed_at,down)
      SELECT NEW.organization_id,NEW.building_id,NEW.recorder_id,(y.value->>'channel')::integer,OLD.checked_at,false
      FROM jsonb_array_elements(OLD.channels) y
      WHERE y.value->>'state'='CONNECTED'
        AND (NEW.status <> 'ONLINE' OR EXISTS (SELECT FROM jsonb_array_elements(NEW.channels) x
          WHERE x.value->>'channel'=y.value->>'channel' AND x.value->>'state'='UNKNOWN'))
      ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.status <> 'ONLINE' THEN RETURN NEW; END IF;
  -- Đối chiếu cả trường hợp mất Stop: trạng thái mẫu trước và sau có thể
  -- giống hệt nhau dù đã có một VideoLoss ở giữa.
  FOR r IN
    SELECT (x.value->>'channel')::integer AS channel, x.value->>'state'='DISCONNECTED' AS down
      FROM jsonb_array_elements(NEW.channels) x
      LEFT JOIN app_private.network_link_bell_state s ON s.organization_id=NEW.organization_id
       AND s.building_id=NEW.building_id AND s.source_id=NEW.recorder_id AND s.slot=(x.value->>'channel')::integer
     WHERE x.value->>'state' IN ('CONNECTED','DISCONNECTED') AND
       ((s.waiting_for_parent OR s.down IS DISTINCT FROM (x.value->>'state'='DISCONNECTED')) AND
         (s.slot IS NOT NULL OR (x.value->>'state'='DISCONNECTED' AND EXISTS (
            SELECT FROM jsonb_array_elements(OLD.channels) y WHERE y.value->>'channel'=x.value->>'channel'
              AND y.value->>'state'='CONNECTED'))))
     ORDER BY 1
  LOOP
    PERFORM app_private.network_link_bell_v1(NEW.organization_id,NEW.building_id,NEW.recorder_id,
      r.channel,r.down,NEW.checked_at);
  END LOOP;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.network_link_snapshot_bell_v1() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE TRIGGER network_link_router_bell
AFTER INSERT ON public.network_incident_events FOR EACH ROW
WHEN (NEW.event_kind IN ('OPENED','RESOLVED') AND NEW.worker_id IS NOT NULL AND NEW.external_event_key IS NOT NULL)
EXECUTE FUNCTION app_private.network_link_event_bell_v1();
CREATE OR REPLACE TRIGGER network_link_video_bell
AFTER INSERT ON public.camera_events FOR EACH ROW
WHEN (NEW.kind='DEVICE' AND NEW.code='VideoLoss' AND NEW.channel IS NOT NULL AND NEW.action IN ('Start','Stop'))
EXECUTE FUNCTION app_private.network_link_event_bell_v1();
CREATE OR REPLACE TRIGGER network_link_snapshot_bell
AFTER UPDATE ON public.camera_recorder_current FOR EACH ROW
EXECUTE FUNCTION app_private.network_link_snapshot_bell_v1();
COMMIT;
