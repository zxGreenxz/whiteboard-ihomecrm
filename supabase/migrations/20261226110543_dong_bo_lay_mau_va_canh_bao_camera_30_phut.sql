-- Lấy mẫu trạng thái mỗi 30 phút theo nhịp router. Không thay đổi khóa,
-- thời gian kết nối, quyền, trạng thái bật hay nơi nhận thông báo.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(20261226110543::bigint);

-- Cả đầu ghi mới và đầu ghi đang dùng nhịp mặc định. Giữ cấu hình riêng.
-- Chỉ coi dữ liệu đã cũ khi thiếu hai lần lấy mẫu.
ALTER TABLE public.camera_recorders ALTER COLUMN stale_after_seconds SET DEFAULT 3600;
ALTER TABLE app_private.camera_recorder_connections ALTER COLUMN poll_interval_seconds SET DEFAULT 1800;
WITH changed AS (
  UPDATE public.camera_recorders r SET stale_after_seconds = 3600
    FROM app_private.camera_recorder_connections c
   WHERE c.recorder_id = r.id AND c.poll_interval_seconds = 60 AND r.stale_after_seconds = 180
  RETURNING r.id
)
UPDATE app_private.camera_recorder_connections c SET poll_interval_seconds = 1800
  FROM changed WHERE c.recorder_id = changed.id;

-- Chỉ tra đợt đã khép khi có sự kiện tương tự. Chỉ mục hiện có của
-- camera_alert_events chỉ bao phủ lần mở hoặc mục đang chờ bản tin.
CREATE INDEX IF NOT EXISTS camera_alert_events_observed_window_idx
  ON app_private.camera_alert_events (organization_id, shadow, occurred_at DESC)
  WHERE kind = 'RESOLVED' AND payload ? 'observedWindow';

-- Giữ luồng xử lý của 20261124171943, gồm phân quyền, chế độ thử, ngưỡng,
-- chống lặp và giới hạn gửi. Bổ sung đối chiếu thay đổi giữa hai lượt.
CREATE OR REPLACE FUNCTION app_private.camera_alert_evaluate_org_v1(
  p_settings app_private.camera_alert_settings, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $fn$
DECLARE
  c_blocking constant text[] := ARRAY['CAMERA_RECORDER_OFFLINE', 'CAMERA_RECORDER_AUTH_DENIED', 'CAMERA_MONITOR_STALE'];
  c_dependent constant text[] := ARRAY['CAMERA_STORAGE_ERROR', 'CAMERA_CHANNEL_LOST', 'CAMERA_RECORDER_UNKNOWN'];
  c_grace constant integer := 90;
  c_fresh_min constant integer := 300;
  v_org uuid := p_settings.organization_id;
  v_live boolean := p_settings.mode = 'LIVE';
  v_shadow boolean := p_settings.mode <> 'LIVE';
  v_baseline boolean := p_settings.baseline_pending;
  v_types jsonb := app_private.camera_alert_types_v1(p_settings.types);
  v_tz text := app_private.org_timezone_v1(p_settings.organization_id);
  v_local timestamp := p_now AT TIME ZONE app_private.org_timezone_v1(p_settings.organization_id);
  v_local_date date;
  v_local_time time;
  v_night_day date;
  v_digest_day date;
  v_in_night boolean;
  v_channel_threshold integer;
  rec record;
  obs record;
  cond app_private.camera_alert_conditions;
  inc public.network_incidents%ROWTYPE;
  v_found boolean;
  v_verdict text;
  v_route text;
  v_mute text;
  v_fresh boolean;
  v_stale_limit integer;
  v_age integer;
  v_maint boolean;
  v_blocked boolean;
  v_due boolean;
  v_ctx jsonb;
  v_observed jsonb;
  v_edges jsonb;
  v_changes public.camera_events[];
  v_span jsonb;
  v_since timestamptz;
  v_until timestamptz;
  v_window app_private.camera_alert_conditions;
  v_unmuted jsonb;
  v_tracked text[];
  v_past_windows text[];
  v_cause jsonb;
  v_ev jsonb;
  v_events jsonb := '[]'::jsonb;
  v_due_subjects text[];
  v_configured integer;
  v_lost integer;
  v_severity text;
  v_monitored integer := 0;
  v_decision text;
  v_zalo_items jsonb := '[]'::jsonb;
  v_night_items jsonb := '[]'::jsonb;
  v_bell_items jsonb := '[]'::jsonb;
  v_suppressed jsonb := '[]'::jsonb;
  v_lines jsonb;
  v_body text;
  v_ids uuid[];
  v_sent jsonb;
  v_event_ids uuid[];
  v_known_ids jsonb;
  v_round text;
  v_n_opened integer := 0;
  v_n_resolved integer := 0;
  v_n_retired integer := 0;
  v_dispatch jsonb := '[]'::jsonb;
BEGIN
  v_local_date := v_local::date;
  v_local_time := v_local::time;
  v_in_night := CASE WHEN p_settings.night_start < p_settings.night_end
    THEN v_local_time >= p_settings.night_start AND v_local_time < p_settings.night_end
    ELSE v_local_time >= p_settings.night_start OR v_local_time < p_settings.night_end END;
  v_channel_threshold := app_private.camera_alert_threshold_v1(v_types, 'CAMERA_CHANNEL_LOST');
  v_round := v_org::text || ':' || floor(extract(epoch FROM p_now))::bigint::text;

  -- Tạm ẩn hết hạn: tự theo dõi lại (spec §3.1).
  WITH expired AS (
    DELETE FROM app_private.camera_alert_channel_mutes m
     WHERE m.organization_id = v_org AND m.kind = 'SNOOZE' AND m.until_at <= p_now
    RETURNING m.recorder_id, m.channel, m.until_at
  ), released AS (
    SELECT recorder_id::text || ':channel:' || channel AS target, until_at FROM expired
    UNION ALL
    SELECT (a.target ->> 'recorderId') || ':channel:' || (a.target ->> 'channel'), a.created_at
      FROM app_private.camera_alert_audit a
     WHERE a.organization_id = v_org AND a.action = 'CHANNEL_MUTE_CLEARED'
       AND a.created_at > greatest(p_settings.last_evaluated_at, p_now - interval '30 minutes')
       AND a.created_at <= p_now AND a.target ->> 'recorderId' IS NOT NULL AND a.target ->> 'channel' IS NOT NULL
  )
  SELECT jsonb_object_agg(target, until_at ORDER BY until_at) INTO v_unmuted FROM released;

  FOR rec IN
    SELECT r.id, r.organization_id, r.building_id, r.display_name, r.enabled, r.channel_count,
      r.stale_after_seconds, r.created_at, bl.name AS building_name,
      (r.enabled AND bl.deleted_at IS NULL AND coalesce(s.monitoring_enabled, true)
        AND coalesce(n.is_enabled, true)) AS monitored,
      (d.id IS NOT NULL AND d.is_active AND d.device_kind = 'MIKROTIK'
        AND d.organization_id = r.organization_id AND d.building_id = r.building_id) AS device_ok,
      n.device_id, conn.poll_interval_seconds,
      cur.status, cur.checked_at, cur.received_at, cur.channels, cur.storage,
      (SELECT count(*) FROM public.camera_recorders r2 WHERE r2.building_id = r.building_id AND r2.enabled)::integer AS in_building
    FROM public.camera_recorders r
    JOIN public.buildings bl ON bl.id = r.building_id
    LEFT JOIN app_private.camera_recorder_connections conn ON conn.recorder_id = r.id
    LEFT JOIN public.network_device_connections n ON n.id = conn.router_connection_id
    LEFT JOIN public.network_devices d ON d.id = n.device_id
    LEFT JOIN public.network_site_settings s
      ON s.organization_id = r.organization_id AND s.building_id = r.building_id
    LEFT JOIN public.camera_recorder_current cur ON cur.recorder_id = r.id
    WHERE r.organization_id = v_org
    ORDER BY r.id
  LOOP
    -- Đầu ghi bị tắt theo dõi: không xét, đóng lặng mọi sự cố (DISABLED).
    IF NOT rec.monitored THEN
      FOR cond IN SELECT * FROM app_private.camera_alert_conditions c WHERE c.recorder_id = rec.id FOR UPDATE LOOP
        PERFORM app_private.camera_alert_retire_v1(cond, 'DISABLED', p_now);
        v_n_retired := v_n_retired + 1;
      END LOOP;
      CONTINUE;
    END IF;
    -- Router của connection đã gỡ: device_id NOT NULL nên không mở được sự cố.
    IF NOT rec.device_ok THEN
      FOR cond IN SELECT * FROM app_private.camera_alert_conditions c WHERE c.recorder_id = rec.id FOR UPDATE LOOP
        PERFORM app_private.camera_alert_retire_v1(cond, 'ROUTER_UNAVAILABLE', p_now);
        v_n_retired := v_n_retired + 1;
      END LOOP;
      CONTINUE;
    END IF;
    v_monitored := v_monitored + 1;

    -- Độ mới: lần muộn hơn giữa giờ đo và giờ CRM nhận (đồng hồ VPS chậm không
    -- được biến mọi đầu ghi thành mất dữ liệu); không nhỏ hơn 5 phút, hạn cũ của
    -- đầu ghi và hai chu kỳ poll.
    v_stale_limit := greatest(rec.stale_after_seconds, c_fresh_min, 2 * coalesce(rec.poll_interval_seconds, 60));
    v_age := CASE WHEN rec.checked_at IS NULL THEN floor(extract(epoch FROM p_now - rec.created_at))::integer
                  ELSE floor(extract(epoch FROM p_now - greatest(rec.checked_at, rec.received_at)))::integer END;
    v_fresh := rec.checked_at IS NOT NULL AND v_age < v_stale_limit;
    -- Kiểm tra theo chỉ mục toà + giờ. Khi không có thay đổi thì bỏ qua
    -- toàn bộ phép sắp xếp, ghép khoảng thời gian và việc đọc lại từng kênh.
    -- Chỉ đọc thay đổi của các mẫu đã chấp nhận trong một chu kỳ liền kề.
    -- Bỏ tín hiệu DEVICE, không suy diễn qua lần mất dữ liệu hay lúc mới bật.
    v_edges := NULL;
    v_changes := NULL;
    IF v_fresh AND NOT v_baseline AND p_settings.last_evaluated_at >= p_now - interval '30 minutes' THEN
      -- Cho phép mẫu đo sát mốc đến muộn. Chỉ đọc lùi thêm một phút,
      -- không quét hàng đợi cũ khi thiết bị gửi bù.
      SELECT array_agg(e) INTO v_changes FROM public.camera_events e
       WHERE e.organization_id = v_org AND e.building_id = rec.building_id AND e.recorder_id = rec.id
         AND e.observed_at > p_settings.last_evaluated_at - interval '1 minute'
         AND e.observed_at <= least(p_now, rec.checked_at)
         AND (e.observed_at > p_settings.last_evaluated_at OR e.received_at > p_settings.last_evaluated_at)
         AND e.kind IN ('RECORDER', 'CHANNEL', 'STORAGE') AND e.event_key LIKE 'snapshot:%';
    END IF;
    IF v_changes IS NOT NULL THEN
      WITH changes AS MATERIALIZED (
        SELECT e.observed_at AS at_time, e.kind, e.channel, e.slot, e.state
          FROM unnest(v_changes) e
      ), edges AS (
        SELECT 'channel:' || e.channel AS target, e.at_time,
               e.state = 'DISCONNECTED' AS bad, e.state IN ('CONNECTED', 'EMPTY') AS good
          FROM changes e WHERE e.kind = 'CHANNEL' AND e.channel IS NOT NULL
        UNION ALL
        SELECT 'storage:' || e.slot, e.at_time, e.state = 'ERROR', e.state = 'NORMAL'
          FROM changes e WHERE e.kind = 'STORAGE' AND e.slot IS NOT NULL
        UNION ALL
        SELECT k.target, e.at_time, e.state = k.bad_state, e.state = 'ONLINE'
          FROM changes e CROSS JOIN (VALUES ('recorder:offline', 'OFFLINE'), ('recorder:auth', 'AUTH_DENIED'),
            ('recorder:unknown', 'UNKNOWN')) AS k(target, bad_state)
         WHERE e.kind = 'RECORDER'
      ), paired AS (
        -- Ghép với lần thấy xấu ở cuối chu kỳ trước nếu vẫn đang đếm.
        -- UNKNOWN không phải một lần khôi phục.
        SELECT x.target, x.at_time, x.bad, lead(x.at_time) OVER w AS next_at, lead(x.good) OVER w AS next_good
          FROM (
            SELECT * FROM edges
            UNION ALL
            SELECT c.subject, c.first_seen_at, true, false FROM app_private.camera_alert_conditions c
             WHERE c.recorder_id = rec.id AND c.organization_id = v_org AND c.building_id = rec.building_id
               AND c.opened_at IS NULL AND c.last_seen_at = p_settings.last_evaluated_at
               -- Một lần đo xấu đơn lẻ không chứng minh cả nửa giờ bị mất.
               AND (c.observed ->> 'sampledAt')::timestamptz > c.first_seen_at
               AND EXISTS (SELECT 1 FROM edges e WHERE e.target = c.subject)
          ) x WINDOW w AS (PARTITION BY x.target ORDER BY x.at_time)
      ), spans AS (
        -- Nếu chập chờn, giữ đợt đang mất hoặc đợt đã khôi phục dài nhất.
        SELECT DISTINCT ON (target) target, at_time, next_at
          FROM paired WHERE bad AND (next_good OR next_at IS NULL)
         ORDER BY target, next_at - at_time DESC NULLS FIRST, at_time DESC
      )
      SELECT jsonb_object_agg(target, jsonb_build_object(
               'since', s.at_time, 'until', s.next_at, 'interruptedAt', b.interrupted_at))
        INTO v_edges
        FROM (SELECT target, max(at_time) FILTER (WHERE NOT good) AS interrupted_at FROM edges GROUP BY target) b
        LEFT JOIN spans s USING (target);
    END IF;

    -- Đầu ghi khoẻ, không thay đổi và không có việc đang xử lý. Tránh
    -- tra điều kiện và trạng thái tắt báo cho từng kênh ở lượt rỗng.
    SELECT array_agg(c.subject) INTO v_tracked FROM app_private.camera_alert_conditions c WHERE c.recorder_id = rec.id;
    IF v_edges IS NULL AND v_tracked IS NULL AND v_fresh AND rec.status = 'ONLINE'
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rec.channels) ch WHERE ch.value ->> 'state' = 'DISCONNECTED')
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rec.storage) d WHERE d.value ->> 'state' = 'ERROR')
    THEN
      CONTINUE;
    END IF;
    v_maint := EXISTS (
      SELECT 1 FROM public.network_maintenance_windows w
       WHERE w.organization_id = rec.organization_id AND w.building_id = rec.building_id
         AND w.status IN ('SCHEDULED', 'ACTIVE') AND w.starts_at <= p_now AND w.ends_at > p_now);
    v_blocked := NULL;
    v_ctx := jsonb_build_object('recorderName', rec.display_name, 'buildingName', rec.building_name,
      'recordersInBuilding', greatest(rec.in_building, 1), 'maintenance', v_maint, 'baseline', v_baseline);

    FOR obs IN
      SELECT x.ord, x.subject, x.code, x.verdict, x.detail FROM (
        SELECT 1 AS ord, 'monitor'::text AS subject, 'CAMERA_MONITOR_STALE'::text AS code,
          CASE WHEN rec.checked_at IS NULL THEN
                 CASE WHEN v_age >= v_stale_limit THEN 'BAD' ELSE 'HOLD' END
               WHEN v_fresh THEN 'GOOD' ELSE 'BAD' END AS verdict,
          jsonb_build_object('checkedAt', rec.checked_at, 'staleAfterSeconds', v_stale_limit) AS detail
        UNION ALL
        -- C2 đang MỞ thì hết khi đầu ghi kết nối lại được (kể cả UNKNOWN /
        -- AUTH_DENIED); chưa mở thì chỉ ONLINE mới xoá bộ đếm (plan 01/11 §4.2).
        SELECT 2, 'recorder:offline', 'CAMERA_RECORDER_OFFLINE',
          CASE WHEN NOT v_fresh THEN 'HOLD' WHEN rec.status = 'OFFLINE' THEN 'BAD'
               WHEN rec.status = 'ONLINE' THEN 'GOOD'
               WHEN rec.status IN ('UNKNOWN', 'AUTH_DENIED') THEN 'GOOD_IF_OPEN' ELSE 'HOLD' END,
          jsonb_build_object('status', rec.status)
        UNION ALL
        SELECT 3, 'recorder:auth', 'CAMERA_RECORDER_AUTH_DENIED',
          CASE WHEN NOT v_fresh THEN 'HOLD' WHEN rec.status = 'AUTH_DENIED' THEN 'BAD'
               WHEN rec.status = 'ONLINE' THEN 'GOOD'
               WHEN rec.status = 'UNKNOWN' THEN 'GOOD_IF_OPEN' ELSE 'HOLD' END,
          jsonb_build_object('status', rec.status)
        UNION ALL
        SELECT 4, 'recorder:unknown', 'CAMERA_RECORDER_UNKNOWN',
          CASE WHEN NOT v_fresh THEN 'HOLD' WHEN rec.status = 'UNKNOWN' THEN 'BAD'
               WHEN rec.status = 'ONLINE' THEN 'GOOD' ELSE 'HOLD' END,
          jsonb_build_object('status', rec.status)
        UNION ALL
        -- B1: ổ lỗi / kênh mất thì đầu ghi VẪN ONLINE ⇒ đọc từng phần tử.
        -- B2: đầu ghi khác ONLINE thì server ép kênh/ổ thành UNKNOWN ⇒ HOLD.
        SELECT 5, 'storage:' || (disk.value ->> 'slot'), 'CAMERA_STORAGE_ERROR',
          CASE WHEN NOT v_fresh OR rec.status IS DISTINCT FROM 'ONLINE' THEN 'HOLD'
               WHEN disk.value ->> 'state' = 'ERROR' THEN 'BAD'
               WHEN disk.value ->> 'state' = 'NORMAL' THEN 'GOOD' ELSE 'HOLD' END,
          jsonb_build_object('slot', (disk.value ->> 'slot')::integer, 'state', disk.value ->> 'state')
        FROM jsonb_array_elements(coalesce(rec.storage, '[]'::jsonb)) disk
        UNION ALL
        SELECT 6, 'channel:' || (ch.value ->> 'channel'), 'CAMERA_CHANNEL_LOST',
          CASE WHEN NOT v_fresh OR rec.status IS DISTINCT FROM 'ONLINE' THEN 'HOLD'
               WHEN ch.value ->> 'state' = 'DISCONNECTED' THEN 'BAD'
               WHEN ch.value ->> 'state' IN ('CONNECTED', 'EMPTY') THEN 'GOOD' ELSE 'HOLD' END,
          jsonb_build_object('channel', (ch.value ->> 'channel')::integer,
            'channelName', ch.value ->> 'name', 'state', ch.value ->> 'state')
        FROM jsonb_array_elements(coalesce(rec.channels, '[]'::jsonb)) ch
        UNION ALL
        -- Ổ/kênh đang theo dõi mà không còn trong snapshot.
        SELECT CASE WHEN c.subject LIKE 'storage:%' THEN 5 ELSE 6 END, c.subject, c.condition_code,
          CASE WHEN v_fresh AND rec.status = 'ONLINE' THEN 'GOOD' ELSE 'HOLD' END, c.observed
        FROM app_private.camera_alert_conditions c
        WHERE c.recorder_id = rec.id
          AND (c.subject LIKE 'storage:%' OR c.subject LIKE 'channel:%')
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(rec.storage, '[]'::jsonb)) d2
                           WHERE 'storage:' || (d2.value ->> 'slot') = c.subject)
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(rec.channels, '[]'::jsonb)) c2
                           WHERE 'channel:' || (c2.value ->> 'channel') = c.subject)
      ) x
      ORDER BY x.ord, x.subject
    LOOP
      -- Kênh và ổ bình thường, không có sự cố đang giữ hoặc vừa khép.
      CONTINUE WHEN obs.ord >= 5 AND obs.verdict <> 'BAD'
        AND NOT coalesce(obs.subject = ANY(v_tracked), false)
        AND NOT coalesce(v_edges ? obs.subject, false);
      SELECT * INTO cond FROM app_private.camera_alert_conditions c
       WHERE c.recorder_id = rec.id AND c.subject = obs.subject FOR UPDATE;
      v_found := FOUND;

      -- Loại bị tắt: không theo dõi, đóng lặng.
      v_route := app_private.camera_alert_route_v1(v_types, obs.code);
      IF v_route = 'DISABLED' THEN
        IF v_found THEN
          PERFORM app_private.camera_alert_retire_v1(cond, 'TYPE_DISABLED', p_now);
          v_n_retired := v_n_retired + 1;
        END IF;
        CONTINUE;
      END IF;
      -- Kênh tắt báo IGNORE/SNOOZE: bỏ hẳn (spec §3.1).
      v_mute := NULL;
      IF obs.code = 'CAMERA_CHANNEL_LOST' THEN
        SELECT m.kind INTO v_mute FROM app_private.camera_alert_channel_mutes m
         WHERE m.recorder_id = rec.id AND 'channel:' || m.channel = obs.subject
           AND (m.kind <> 'SNOOZE' OR m.until_at > p_now);
        IF v_mute IN ('IGNORE', 'SNOOZE') THEN
          IF v_found THEN
            PERFORM app_private.camera_alert_retire_v1(cond, 'MUTED', p_now);
            v_n_retired := v_n_retired + 1;
          END IF;
          CONTINUE;
        END IF;
      END IF;

      -- Loại trừ B2: C2/C3/C4 đang mở thì không mở, không giữ C1/C5/C6.
      IF obs.ord >= 4 AND v_blocked IS NULL THEN
        v_blocked := EXISTS (
          SELECT 1 FROM app_private.camera_alert_conditions c
           WHERE c.recorder_id = rec.id AND c.condition_code = ANY(c_blocking) AND c.opened_at IS NOT NULL);
        IF v_blocked THEN
          FOR cond IN
            SELECT * FROM app_private.camera_alert_conditions c
             WHERE c.recorder_id = rec.id AND c.condition_code = ANY(c_dependent) FOR UPDATE
          LOOP
            PERFORM app_private.camera_alert_retire_v1(cond, 'SUPERSEDED', p_now);
            v_n_retired := v_n_retired + 1;
          END LOOP;
        END IF;
        SELECT * INTO cond FROM app_private.camera_alert_conditions c
         WHERE c.recorder_id = rec.id AND c.subject = obs.subject FOR UPDATE;
        v_found := FOUND;
      END IF;
      CONTINUE WHEN obs.ord >= 4 AND v_blocked;

      v_verdict := CASE WHEN obs.verdict = 'GOOD_IF_OPEN'
        THEN CASE WHEN v_found AND cond.opened_at IS NOT NULL THEN 'GOOD' ELSE 'HOLD' END
        ELSE obs.verdict END;
      v_ctx := v_ctx || jsonb_build_object('knownBroken', coalesce(v_mute = 'KNOWN_BROKEN', false));
      -- Một mẫu không phải hai lượt xác nhận. Lưu giờ đo của mẫu gần
      -- nhất cùng điều kiện, kể cả lần đầu thấy tốt. Khi thiếu mẫu vẫn
      -- xét điều kiện mất dữ liệu giám sát và không bỏ qua lượt bật lại.
      v_observed := obs.detail || jsonb_build_object('sampledAt', rec.checked_at);
      IF (NOT v_baseline OR v_verdict = 'GOOD') AND v_found AND (obs.ord <> 1 OR v_verdict = 'GOOD')
         AND rec.checked_at IS NOT NULL AND (cond.observed ->> 'sampledAt')::timestamptz = rec.checked_at
      THEN
        v_verdict := 'HOLD';
      END IF;
      v_span := v_edges -> obs.subject;
      v_since := (v_span ->> 'since')::timestamptz;
      v_until := (v_span ->> 'until')::timestamptz;
      -- Nếu thời gian tạm ẩn vừa hết, không tính lại sự cố trong lúc tạm ẩn.
      IF v_since IS NOT NULL AND (v_unmuted ->> (rec.id::text || ':' || obs.subject))::timestamptz > v_since THEN
        v_since := CASE WHEN v_verdict = 'BAD' THEN p_now END;
      END IF;
      -- Không lấy thời gian chờ đến lượt xét làm bằng chứng kéo dài sự cố.
      -- Ví dụ một mẫu lỗi lúc 10:01, đến 10:30 vẫn chưa có mẫu xác nhận.
      IF v_verdict = 'BAD' AND v_since IS NOT NULL THEN
        IF v_until IS NOT NULL OR rec.checked_at <= v_since THEN
          v_since := p_now;
        ELSIF p_now - v_since >= make_interval(secs => app_private.camera_alert_threshold_v1(v_types, obs.code))
          AND rec.checked_at - v_since < make_interval(secs => app_private.camera_alert_threshold_v1(v_types, obs.code))
        THEN
          v_since := p_now - (rec.checked_at - v_since);
        END IF;
      END IF;

      IF v_verdict = 'BAD' THEN
        -- Một kênh đã xác nhận hỏng không tham gia xếp mức khẩn cấp.
        -- Giữ mẫu mới ở camera_recorder_current, chỉ cập nhật sổ cảnh báo
        -- tối đa mỗi 30 phút khi vẫn hỏng y như cũ. Mẫu tốt, tái lỗi,
        -- đổi cấu hình, ra khỏi bảo trì và trạng thái bị đóng vẫn xử lý.
        IF v_mute = 'KNOWN_BROKEN' AND v_found AND cond.opened_at IS NOT NULL
           AND NOT v_baseline AND cond.clear_streak = 0 AND cond.recovering_at IS NULL
           AND cond.last_seen_at > p_now - interval '30 minutes'
           AND (cond.observed - 'sampledAt') = obs.detail
           AND ((v_shadow AND cond.incident_id IS NULL) OR (v_live AND EXISTS (
             SELECT 1 FROM public.network_incidents i WHERE i.id = cond.incident_id
               AND i.organization_id = v_org AND i.building_id = rec.building_id
               AND i.status IN ('OPEN', 'ACKNOWLEDGED')
               AND (v_maint OR NOT coalesce((i.observed_values ->> 'maintenance')::boolean, false))
           )))
        THEN
          CONTINUE;
        END IF;
        IF NOT v_found THEN
          INSERT INTO app_private.camera_alert_conditions (
            recorder_id, subject, organization_id, building_id, condition_code, severity,
            first_seen_at, last_seen_at, observed)
          VALUES (rec.id, obs.subject, rec.organization_id, rec.building_id, obs.code,
            CASE WHEN obs.code IN ('CAMERA_CHANNEL_LOST', 'CAMERA_RECORDER_UNKNOWN') THEN 'WARNING' ELSE 'CRITICAL' END,
            coalesce(v_since, p_now), p_now, v_observed)
          RETURNING * INTO cond;
        ELSE
          UPDATE app_private.camera_alert_conditions c
             SET last_seen_at = greatest(c.last_seen_at, p_now),
                 -- Lượt bị gián đoạn: chưa vượt ngưỡng thì đếm lại, không coi là liên tục.
                 first_seen_at = CASE WHEN c.opened_at IS NOT NULL THEN c.first_seen_at
                                      WHEN c.last_seen_at < p_now - interval '30 minutes' THEN p_now
                                      ELSE greatest(c.first_seen_at, v_since) END,
                 clear_streak = 0,
                 recovering_at = NULL,
                 observed = v_observed
           WHERE c.recorder_id = rec.id AND c.subject = obs.subject
          RETURNING * INTO cond;

          IF cond.incident_id IS NOT NULL THEN
            SELECT * INTO inc FROM public.network_incidents i WHERE i.id = cond.incident_id;
            IF NOT FOUND OR inc.status = 'RESOLVED' THEN
              -- Sự cố bị đóng ngoài bộ này mà lỗi vẫn còn: mở lại ở dưới.
              UPDATE app_private.camera_alert_conditions c SET incident_id = NULL, opened_at = NULL
               WHERE c.recorder_id = rec.id AND c.subject = obs.subject
              RETURNING * INTO cond;
            ELSE
              IF inc.status = 'RECOVERING' THEN
                PERFORM app_private.camera_alert_transition_v1(inc.id, 'RELAPSE', p_now, '{}'::jsonb);
              END IF;
              -- Mở trong bảo trì thì chưa báo; hết bảo trì mà lỗi còn thì báo một lần.
              IF coalesce((inc.observed_values ->> 'maintenance')::boolean, false) AND NOT v_maint THEN
                UPDATE public.network_incidents i
                   SET observed_values = i.observed_values || jsonb_build_object('maintenance', false),
                       version = i.version + 1
                 WHERE i.id = inc.id;
                v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
                  'OPENED', cond, inc.id, v_ctx || jsonb_build_object('maintenance', false, 'baseline', false), p_now));
              END IF;
            END IF;
          END IF;
        END IF;

        -- Kênh mất mở ở bước gom bên dưới để tính mức theo tỷ lệ kênh.
        IF obs.code <> 'CAMERA_CHANNEL_LOST' THEN
          v_due := CASE WHEN v_live
            THEN cond.incident_id IS NULL AND (cond.opened_at IS NOT NULL OR v_baseline
              OR CASE WHEN obs.code = 'CAMERA_MONITOR_STALE'
                   -- Ngưỡng của mất dữ liệu tính theo tuổi dữ liệu, cộng một
                   -- khoảng chờ 90 s kể từ lượt đầu thấy cũ (bật lại theo dõi
                   -- một đầu ghi còn snapshot cũ không thành CRITICAL giả).
                   THEN v_age >= app_private.camera_alert_threshold_v1(v_types, obs.code)
                        AND p_now - cond.first_seen_at >= make_interval(secs => c_grace)
                   ELSE p_now - cond.first_seen_at >= make_interval(secs => app_private.camera_alert_threshold_v1(v_types, obs.code)) END)
            ELSE cond.opened_at IS NULL AND (v_baseline
              OR CASE WHEN obs.code = 'CAMERA_MONITOR_STALE'
                   THEN v_age >= app_private.camera_alert_threshold_v1(v_types, obs.code)
                        AND p_now - cond.first_seen_at >= make_interval(secs => c_grace)
                   ELSE p_now - cond.first_seen_at >= make_interval(secs => app_private.camera_alert_threshold_v1(v_types, obs.code)) END)
          END;
          IF v_due THEN
            v_cause := '{}'::jsonb;
            IF obs.code = 'CAMERA_RECORDER_OFFLINE' THEN
              v_cause := app_private.camera_alert_router_cause_v1(rec.organization_id, rec.building_id, rec.device_id, cond.first_seen_at);
            END IF;
            v_ev := app_private.camera_alert_open_v1(cond, cond.severity, v_live, rec.device_id,
              v_ctx || v_cause, app_private.camera_alert_threshold_v1(v_types, obs.code), v_tz, p_now);
            IF v_ev IS NOT NULL THEN
              v_events := v_events || jsonb_build_array(v_ev);
              v_n_opened := v_n_opened + 1;
            END IF;
          END IF;
        END IF;

      ELSIF v_verdict = 'GOOD' THEN
        IF v_found AND (cond.recovering_at < p_now - interval '30 minutes'
             OR (v_span ->> 'interruptedAt')::timestamptz > cond.recovering_at) THEN
          cond.clear_streak := 0;
        END IF;
        -- Đã vượt ngưỡng rồi khôi phục giữa hai lượt: chỉ thêm một dòng
        -- vào bản tin, không mở sự cố đang mất hoặc gửi thêm tin riêng.
        IF v_until IS NOT NULL AND v_since IS NOT NULL AND (NOT v_found OR cond.opened_at IS NULL)
           AND v_mute IS DISTINCT FROM 'KNOWN_BROKEN'
           AND v_until - v_since >= make_interval(secs => app_private.camera_alert_threshold_v1(v_types, obs.code))
           AND NOT EXISTS (
             SELECT 1 FROM public.network_maintenance_windows w
              WHERE w.organization_id = v_org AND w.building_id = rec.building_id
                AND w.starts_at < v_until
                AND least(w.ends_at, w.cancelled_at) > greatest(w.starts_at, v_since))
        THEN
          v_window.recorder_id := rec.id;
          v_window.organization_id := v_org;
          v_window.building_id := rec.building_id;
          v_window.subject := obs.subject;
          v_window.condition_code := obs.code;
          v_window.severity := CASE WHEN obs.code IN ('CAMERA_CHANNEL_LOST', 'CAMERA_RECORDER_UNKNOWN')
            THEN 'WARNING' ELSE 'CRITICAL' END;
          v_window.first_seen_at := v_since;
          v_window.recovering_at := v_until;
          v_window.observed := obs.detail;
          v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
            'RESOLVED', v_window, NULL, v_ctx || jsonb_build_object('observedWindow', true), p_now));
        END IF;
        IF v_found THEN
          IF cond.opened_at IS NULL THEN
            -- Chưa vượt ngưỡng (rớt vài giây): bỏ, không báo gì.
            DELETE FROM app_private.camera_alert_conditions c
             WHERE c.recorder_id = rec.id AND c.subject = obs.subject;
          ELSIF cond.clear_streak + 1 >= 2 THEN
            -- Lượt tốt thứ hai liên tiếp: đóng hẳn.
            IF cond.incident_id IS NOT NULL THEN
              IF app_private.camera_alert_transition_v1(cond.incident_id, 'RESOLVED', p_now,
                   jsonb_build_object('reason', 'RECOVERED')) THEN
                v_n_resolved := v_n_resolved + 1;
                v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
                  'RESOLVED', cond, cond.incident_id, v_ctx, p_now));
              END IF;
            ELSIF v_shadow THEN
              v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
                'RESOLVED', cond, NULL, v_ctx, p_now));
            END IF;
            -- Kênh "đã biết hỏng" có lại: ghi "đã sửa" vào bản tin, tự xoá dấu.
            IF v_mute = 'KNOWN_BROKEN' AND (cond.incident_id IS NOT NULL OR v_shadow) THEN
              v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
                'FIXED', cond, cond.incident_id, v_ctx, p_now));
              IF v_live THEN
                DELETE FROM app_private.camera_alert_channel_mutes m
                 WHERE m.recorder_id = rec.id AND 'channel:' || m.channel = obs.subject AND m.kind = 'KNOWN_BROKEN';
              END IF;
            END IF;
            DELETE FROM app_private.camera_alert_conditions c
             WHERE c.recorder_id = rec.id AND c.subject = obs.subject;
          ELSE
            -- Lượt tốt đầu tiên: RECOVERING, chưa báo.
            UPDATE app_private.camera_alert_conditions c
               SET clear_streak = 1, recovering_at = p_now,
                   observed = c.observed || jsonb_build_object('sampledAt', rec.checked_at)
             WHERE c.recorder_id = rec.id AND c.subject = obs.subject;
            IF cond.incident_id IS NOT NULL THEN
              PERFORM app_private.camera_alert_transition_v1(cond.incident_id, 'RECOVERING', p_now, '{}'::jsonb);
            END IF;
          END IF;
        END IF;

      ELSE
        -- HOLD: không có bằng chứng tốt hay xấu ⇒ không đếm lượt khôi phục.
        IF v_found AND cond.clear_streak <> 0 THEN
          UPDATE app_private.camera_alert_conditions c SET clear_streak = 0, recovering_at = NULL
           WHERE c.recorder_id = rec.id AND c.subject = obs.subject;
        END IF;
      END IF;
    END LOOP;

    -- C5: mở kênh vừa đủ ngưỡng. Mức theo tỷ lệ kênh cùng mất trên số kênh đang
    -- theo dõi (≥ 50 % ⇒ CRITICAL). Kênh IGNORE/SNOOZE/KNOWN_BROKEN không tính.
    IF NOT coalesce(v_blocked, false) AND app_private.camera_alert_route_v1(v_types, 'CAMERA_CHANNEL_LOST') <> 'DISABLED' THEN
      SELECT coalesce(array_agg(c.subject ORDER BY c.subject), '{}'::text[]) INTO v_due_subjects
        FROM app_private.camera_alert_conditions c
       WHERE c.recorder_id = rec.id AND c.condition_code = 'CAMERA_CHANNEL_LOST'
         AND c.last_seen_at = p_now
         AND CASE WHEN v_live
               THEN c.incident_id IS NULL AND (c.opened_at IS NOT NULL OR v_baseline
                 OR p_now - c.first_seen_at >= make_interval(secs => v_channel_threshold))
               ELSE c.opened_at IS NULL AND (v_baseline OR p_now - c.first_seen_at >= make_interval(secs => v_channel_threshold))
             END;
      SELECT count(*) INTO v_configured
        FROM jsonb_array_elements(coalesce(rec.channels, '[]'::jsonb)) ch
       WHERE ch.value ->> 'state' IN ('CONNECTED', 'DISCONNECTED')
         AND NOT EXISTS (SELECT 1 FROM app_private.camera_alert_channel_mutes m
                          WHERE m.recorder_id = rec.id AND m.channel = (ch.value ->> 'channel')::integer
                            AND (m.kind <> 'SNOOZE' OR m.until_at > p_now));
      SELECT count(*) INTO v_lost
        FROM app_private.camera_alert_conditions c
       WHERE c.recorder_id = rec.id AND c.condition_code = 'CAMERA_CHANNEL_LOST'
         AND c.last_seen_at = p_now AND c.clear_streak = 0
         AND (c.opened_at IS NOT NULL OR c.subject = ANY(v_due_subjects))
         AND NOT EXISTS (SELECT 1 FROM app_private.camera_alert_channel_mutes m
                          WHERE m.recorder_id = rec.id AND 'channel:' || m.channel = c.subject);
      v_severity := CASE WHEN v_configured > 0 AND v_lost * 2 >= v_configured THEN 'CRITICAL' ELSE 'WARNING' END;

      FOR cond IN
        SELECT * FROM app_private.camera_alert_conditions c
         WHERE c.recorder_id = rec.id AND c.subject = ANY(v_due_subjects)
         ORDER BY c.subject FOR UPDATE
      LOOP
        SELECT m.kind INTO v_mute FROM app_private.camera_alert_channel_mutes m
         WHERE m.recorder_id = rec.id AND 'channel:' || m.channel = cond.subject;
        v_ev := app_private.camera_alert_open_v1(cond,
          CASE WHEN v_mute = 'KNOWN_BROKEN' THEN 'WARNING' ELSE v_severity END, v_live, rec.device_id,
          v_ctx || jsonb_build_object('knownBroken', v_mute IS NOT DISTINCT FROM 'KNOWN_BROKEN'),
          v_channel_threshold, v_tz, p_now);
        IF v_ev IS NOT NULL THEN
          v_events := v_events || jsonb_build_array(v_ev);
          v_n_opened := v_n_opened + 1;
        END IF;
      END LOOP;

      IF v_severity = 'CRITICAL' THEN
        FOR cond IN
          SELECT * FROM app_private.camera_alert_conditions c
           WHERE c.recorder_id = rec.id AND c.condition_code = 'CAMERA_CHANNEL_LOST'
             AND c.opened_at IS NOT NULL AND c.severity = 'WARNING'
             AND c.last_seen_at = p_now AND c.clear_streak = 0
             AND NOT (c.subject = ANY(v_due_subjects))
             AND NOT EXISTS (SELECT 1 FROM app_private.camera_alert_channel_mutes m
                              WHERE m.recorder_id = rec.id AND 'channel:' || m.channel = c.subject)
           ORDER BY c.subject FOR UPDATE
        LOOP
          UPDATE app_private.camera_alert_conditions c SET severity = 'CRITICAL'
           WHERE c.recorder_id = cond.recorder_id AND c.subject = cond.subject
          RETURNING * INTO cond;
          IF cond.incident_id IS NOT NULL THEN
            IF app_private.camera_alert_transition_v1(cond.incident_id, 'ESCALATE', p_now, '{}'::jsonb) THEN
              v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
                'ESCALATED', cond, cond.incident_id, v_ctx || jsonb_build_object('knownBroken', false), p_now));
            END IF;
          ELSIF v_shadow THEN
            v_events := v_events || jsonb_build_array(app_private.camera_alert_event_v1(
              'ESCALATED', cond, NULL, v_ctx || jsonb_build_object('knownBroken', false), p_now));
          END IF;
        END LOOP;
      END IF;
    END IF;
  END LOOP;

  -- ---------------------------------------------------------------------------
  -- Quyết định từng mục (spec §3.3–§3.5, D3, D6).
  -- ---------------------------------------------------------------------------
  FOR v_ev IN SELECT value FROM jsonb_array_elements(v_events) LOOP
    v_route := CASE WHEN v_ev ->> 'kind' IN ('RESOLVED', 'FIXED')
                    THEN coalesce(v_ev ->> 'openRoute', app_private.camera_alert_route_v1(v_types, v_ev ->> 'code'))
                    ELSE app_private.camera_alert_route_v1(v_types, v_ev ->> 'code') END;
    IF v_route NOT IN ('ZALO', 'DIGEST', 'BELL', 'OFF') THEN v_route := 'OFF'; END IF;
    IF v_ev ->> 'kind' = 'OPENED' OR v_ev ? 'observedWindow' THEN
      -- Lọc mục đã khôi phục trong 24 giờ một lần cho cả lượt. Không chặn lần mất mới đang diễn ra.
      IF v_ev ? 'observedWindow' AND v_past_windows IS NULL THEN
        SELECT coalesce(array_agg(DISTINCT e.fingerprint), '{}'::text[]) INTO v_past_windows
          FROM app_private.camera_alert_events e
         WHERE e.organization_id = v_org AND e.shadow = v_shadow AND e.kind = 'RESOLVED'
           AND e.occurred_at > p_now - interval '24 hours' AND e.occurred_at < p_now
           AND e.decision IN ('ZALO', 'NIGHT', 'DIGEST', 'BELL') AND e.payload ? 'observedWindow';
      END IF;
      v_decision := CASE
        WHEN v_route = 'OFF' THEN 'OFF'
        WHEN (v_ev ->> 'maintenance')::boolean THEN 'MAINTENANCE'
        WHEN (v_ev ->> 'knownBroken')::boolean THEN 'KNOWN_BROKEN'
        WHEN (v_ev ->> 'baseline')::boolean THEN 'BASELINE'
        WHEN v_ev ? 'observedWindow' AND v_ev ->> 'fingerprint' = ANY(v_past_windows) THEN 'REPEAT_24H'
        WHEN EXISTS (
          SELECT 1 FROM app_private.camera_alert_events e
           WHERE e.organization_id = v_org AND e.fingerprint = v_ev ->> 'fingerprint' AND e.kind = 'OPENED'
             AND e.shadow = v_shadow AND e.decision IN ('ZALO', 'NIGHT', 'DIGEST', 'BELL', 'BASELINE')
             AND e.occurred_at > p_now - interval '24 hours' AND e.occurred_at < p_now) THEN 'REPEAT_24H'
        WHEN v_route = 'BELL' THEN 'BELL'
        WHEN v_route = 'DIGEST' THEN 'DIGEST'
        WHEN v_ev ->> 'severity' <> 'CRITICAL' AND v_in_night THEN 'NIGHT'
        ELSE 'ZALO' END;
      IF v_ev ->> 'kind' = 'OPENED' THEN
        UPDATE app_private.camera_alert_conditions c
           SET announced = v_decision IN ('ZALO', 'NIGHT', 'DIGEST', 'BELL')
                           OR (v_decision = 'BASELINE' AND v_route IN ('ZALO', 'DIGEST')),
               open_route = v_route
         WHERE c.recorder_id = (v_ev ->> 'recorderId')::uuid AND c.subject = v_ev ->> 'subject';
      END IF;
    ELSIF v_ev ->> 'kind' = 'ESCALATED' THEN
      v_decision := CASE
        WHEN NOT coalesce((v_ev ->> 'announced')::boolean, false) OR (v_ev ->> 'knownBroken')::boolean
          OR (v_ev ->> 'maintenance')::boolean THEN 'SILENT'
        WHEN v_route = 'OFF' THEN 'OFF'
        WHEN v_route = 'ZALO' THEN 'ZALO'
        ELSE 'BELL' END;
    ELSIF v_ev ->> 'kind' = 'FIXED' THEN
      v_decision := CASE WHEN v_route IN ('ZALO', 'DIGEST') THEN 'DIGEST' WHEN v_route = 'OFF' THEN 'OFF' ELSE 'SILENT' END;
    ELSE
      -- Khôi phục: chỉ khi lần mở đã được báo; Zalo chỉ cho CRITICAL (D6), kênh
      -- lẻ khôi phục vào bản tin sáng.
      v_decision := CASE
        WHEN NOT coalesce((v_ev ->> 'announced')::boolean, false) OR (v_ev ->> 'knownBroken')::boolean THEN 'SILENT'
        WHEN (v_ev ->> 'maintenance')::boolean THEN 'MAINTENANCE'
        WHEN v_route = 'OFF' THEN 'OFF'
        WHEN v_ev ->> 'severity' = 'CRITICAL' THEN v_route
        WHEN v_route IN ('ZALO', 'DIGEST') THEN 'DIGEST'
        ELSE 'SILENT' END;
    END IF;
    v_ev := v_ev || jsonb_build_object('decision', v_decision, 'route', v_route,
      'eventId', gen_random_uuid());
    INSERT INTO app_private.camera_alert_events (
      id, organization_id, building_id, recorder_id, subject, fingerprint, incident_id, code, severity,
      kind, route, decision, shadow, payload, occurred_at, digest_state)
    VALUES ((v_ev ->> 'eventId')::uuid, v_org, (v_ev ->> 'buildingId')::uuid, (v_ev ->> 'recorderId')::uuid,
      v_ev ->> 'subject', v_ev ->> 'fingerprint', nullif(v_ev ->> 'incidentId', '')::uuid, v_ev ->> 'code',
      coalesce(v_ev ->> 'severity', 'WARNING'), v_ev ->> 'kind', v_route, v_decision, v_shadow,
      v_ev - 'decision' - 'route' - 'eventId', p_now,
      CASE WHEN v_decision = 'DIGEST' THEN 'PENDING' END);

    IF v_decision = 'ZALO' THEN v_zalo_items := v_zalo_items || jsonb_build_array(v_ev); END IF;
    IF v_decision = 'NIGHT' THEN v_night_items := v_night_items || jsonb_build_array(v_ev); END IF;
    IF v_decision = 'REPEAT_24H' THEN v_suppressed := v_suppressed || jsonb_build_array(v_ev); END IF;
    IF ((v_ev ->> 'kind' IN ('OPENED', 'ESCALATED') OR v_ev ? 'observedWindow') AND v_decision IN ('ZALO', 'NIGHT', 'DIGEST', 'BELL'))
       OR (v_ev ->> 'kind' = 'RESOLVED' AND v_ev ->> 'severity' = 'CRITICAL' AND v_decision IN ('ZALO', 'DIGEST', 'BELL')) THEN
      v_bell_items := v_bell_items || jsonb_build_array(v_ev);
    END IF;
  END LOOP;

  -- Mục bị chặn lặp: mỗi mục một dòng sổ, không gửi.
  FOR v_ev IN SELECT value FROM jsonb_array_elements(v_suppressed) LOOP
    v_lines := app_private.camera_alert_lines_v1(jsonb_build_array(v_ev), v_tz, p_now, 'EVENT', v_monitored);
    INSERT INTO app_private.camera_alert_deliveries (
      organization_id, kind, channel, shadow, status, reason, body, building_ids, dedup_key, local_date, result, created_at)
    VALUES (v_org, 'OPENED', CASE WHEN v_ev ->> 'route' IN ('ZALO', 'DIGEST') THEN 'ZALO' ELSE 'IN_APP' END, v_shadow,
      CASE WHEN v_shadow THEN 'SHADOW' ELSE 'SUPPRESSED' END, 'REPEAT_24H',
      left(coalesce(v_lines -> 0 ->> 'text', v_ev ->> 'code'), 6000), ARRAY[(v_ev ->> 'buildingId')::uuid],
      CASE WHEN v_shadow THEN 'SHADOW:' ELSE '' END || 'REPEAT:' || (v_ev ->> 'eventId'), v_local_date,
      jsonb_build_object('eventId', v_ev ->> 'eventId', 'fingerprint', v_ev ->> 'fingerprint'), p_now);
  END LOOP;

  -- Tin của lượt: tối đa MỘT tin Zalo cho nhóm (spec §3.3).
  IF jsonb_array_length(v_zalo_items) > 0 THEN
    v_lines := app_private.camera_alert_lines_v1(v_zalo_items, v_tz, p_now, 'EVENT', v_monitored);
    v_body := app_private.camera_alert_compose_v1(
      CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE l.value ->> 'kind' <> 'RESOLVED')
        THEN '⚠ Camera — ' || (SELECT count(*) FROM jsonb_array_elements(v_lines) l WHERE l.value ->> 'kind' <> 'RESOLVED') || ' sự cố mới'
          || CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE l.value ->> 'kind' = 'RESOLVED')
               THEN ', ' || (SELECT count(*) FROM jsonb_array_elements(v_lines) l WHERE l.value ->> 'kind' = 'RESOLVED') || ' đã khôi phục' ELSE '' END
        ELSE '✅ Camera — ' || jsonb_array_length(v_lines) || ' sự cố đã khôi phục' END,
      v_lines,
      CASE WHEN v_lines -> 0 ->> 'kind' = 'RESOLVED' THEN '✅' ELSE '⚠' END);
    SELECT array_agg(DISTINCT (x.value ->> 'buildingId')::uuid), array_agg((x.value ->> 'eventId')::uuid)
      INTO v_ids, v_event_ids FROM jsonb_array_elements(v_zalo_items) x;
    v_sent := app_private.camera_alert_send_zalo_v1(p_settings, v_shadow,
      CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_zalo_items) x WHERE x.value ->> 'kind' <> 'RESOLVED') THEN 'OPENED' ELSE 'RESOLVED' END,
      v_body, v_ids, 'ROUND:' || v_round, true, p_now, jsonb_build_object('eventIds', to_jsonb(v_event_ids)));
    UPDATE app_private.camera_alert_events e SET delivery_id = (v_sent ->> 'deliveryId')::uuid
     WHERE e.id = ANY(v_event_ids);
    v_dispatch := v_dispatch || jsonb_build_array(v_sent || jsonb_build_object('kind', 'ROUND'));
  END IF;

  -- Mục ban đêm: một dòng DEFERRED chờ tin 07:00 (D3).
  IF jsonb_array_length(v_night_items) > 0 THEN
    v_lines := app_private.camera_alert_lines_v1(v_night_items, v_tz, p_now, 'EVENT', v_monitored);
    SELECT array_agg(DISTINCT (x.value ->> 'buildingId')::uuid), array_agg((x.value ->> 'eventId')::uuid)
      INTO v_ids, v_event_ids FROM jsonb_array_elements(v_night_items) x;
    INSERT INTO app_private.camera_alert_deliveries (
      organization_id, kind, channel, shadow, status, reason, body, building_ids, dedup_key, local_date,
      pending_release, zalo_account_id, zalo_conversation_id, result, created_at)
    VALUES (v_org, 'OPENED', 'ZALO', v_shadow, CASE WHEN v_shadow THEN 'SHADOW' ELSE 'DEFERRED' END, 'NIGHT',
      app_private.camera_alert_compose_v1('🌙 Dồn tin 07:00', v_lines, NULL), v_ids,
      CASE WHEN v_shadow THEN 'SHADOW:' ELSE '' END || 'NIGHT:' || v_round, v_local_date, true,
      p_settings.zalo_account_id, p_settings.zalo_conversation_id,
      jsonb_build_object('eventIds', to_jsonb(v_event_ids)), p_now)
    RETURNING jsonb_build_object('deliveryId', id) INTO v_sent;
    UPDATE app_private.camera_alert_events e SET delivery_id = (v_sent ->> 'deliveryId')::uuid
     WHERE e.id = ANY(v_event_ids);
  END IF;

  -- Chuông: một thông báo mỗi người cho cả lượt (D9), không theo giờ đêm/trần.
  IF jsonb_array_length(v_bell_items) > 0 THEN
    PERFORM app_private.camera_alert_send_bell_v1(p_settings, v_shadow,
      CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_bell_items) x WHERE x.value ->> 'kind' <> 'RESOLVED') THEN 'OPENED' ELSE 'RESOLVED' END,
      app_private.camera_alert_lines_v1(v_bell_items, v_tz, p_now, 'EVENT', v_monitored),
      'IN_APP:ROUND:' || v_round, p_now);
  END IF;

  -- Tin hiện trạng khi bật (spec §3.2): MỘT tin, mọi điều kiện xấu đang có.
  IF v_baseline THEN
    -- Mọi điều kiện đã mở (kể cả từ trước), trừ kênh "đã biết hỏng" (ghi riêng
    -- một dòng bên dưới). Nguyên nhân của "không gọi tới được" lấy từ mục mở.
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'kind', 'OPENED', 'code', c.condition_code, 'severity', c.severity,
             'buildingId', c.building_id, 'buildingName', b.name,
             'recorderId', c.recorder_id, 'recorderName', r.display_name,
             'recordersInBuilding', greatest((SELECT count(*) FROM public.camera_recorders r2 WHERE r2.building_id = c.building_id AND r2.enabled), 1),
             'channel', c.observed -> 'channel', 'channelName', c.observed -> 'channelName', 'slot', c.observed -> 'slot',
             'lastDataAt', c.observed -> 'checkedAt', 'firstSeenAt', c.first_seen_at, 'at', p_now,
             'cause', coalesce(ev.payload ->> 'cause', 'UNKNOWN'), 'causeAt', ev.payload -> 'causeAt')
             ORDER BY b.name, c.recorder_id, c.subject), '[]'::jsonb)
      INTO v_zalo_items
      FROM app_private.camera_alert_conditions c
      JOIN public.camera_recorders r ON r.id = c.recorder_id
      JOIN public.buildings b ON b.id = c.building_id
      LEFT JOIN LATERAL (
        SELECT e.payload FROM app_private.camera_alert_events e
         WHERE e.organization_id = v_org AND e.fingerprint = 'camera:' || c.recorder_id::text || ':' || c.subject
           AND e.kind = 'OPENED' AND e.shadow = v_shadow
         ORDER BY e.occurred_at DESC LIMIT 1) ev ON true
     WHERE c.organization_id = v_org AND c.opened_at IS NOT NULL
       AND app_private.camera_alert_route_v1(v_types, c.condition_code) IN ('ZALO', 'DIGEST')
       AND NOT EXISTS (
         SELECT 1 FROM app_private.camera_alert_channel_mutes m
          WHERE m.recorder_id = c.recorder_id AND 'channel:' || m.channel = c.subject AND m.kind = 'KNOWN_BROKEN');
    v_lines := app_private.camera_alert_lines_v1(v_zalo_items, v_tz, p_now, 'BASELINE', v_monitored);
    IF jsonb_array_length(v_lines) = 0 THEN
      v_lines := jsonb_build_array(jsonb_build_object('kind', 'SECTION', 'buildingIds', '[]'::jsonb,
        'text', '• Không có sự cố nào đang mở (' || v_monitored || ' đầu ghi đang theo dõi).'));
    END IF;
    -- Dòng này nêu tên toà ⇒ mang đủ id toà để sổ gửi chỉ hiện cho người xem
    -- được mọi toà đó.
    SELECT string_agg(y.line, '; ' ORDER BY y.line), jsonb_agg(DISTINCT y.building_id)
      INTO v_body, v_known_ids
      FROM (
        SELECT x.building_id, x.building_name || ' ' || string_agg(x.part, '; ' ORDER BY x.recorder_name) AS line
          FROM (
            SELECT b.name AS building_name, m.building_id, r.display_name AS recorder_name,
                   CASE WHEN (SELECT count(*) FROM public.camera_recorders r2 WHERE r2.building_id = m.building_id AND r2.enabled) > 1
                        THEN 'đầu ghi "' || r.display_name || '" ' ELSE '' END
                   || 'kênh ' || string_agg(m.channel::text, ', ' ORDER BY m.channel) AS part
              FROM app_private.camera_alert_channel_mutes m
              JOIN public.camera_recorders r ON r.id = m.recorder_id AND r.enabled
              JOIN public.buildings b ON b.id = m.building_id
             WHERE m.organization_id = v_org AND m.kind = 'KNOWN_BROKEN'
               AND app_private.camera_alert_route_v1(v_types, 'CAMERA_CHANNEL_LOST') IN ('ZALO', 'DIGEST')
             GROUP BY b.name, m.building_id, r.id, r.display_name
          ) x
         GROUP BY x.building_name, x.building_id
      ) y;
    IF v_body IS NOT NULL THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('kind', 'SECTION', 'buildingIds', v_known_ids,
        'text', 'Đã biết hỏng (nhắc thứ Hai): ' || v_body || '.'));
    END IF;
    SELECT array_agg(DISTINCT b.value #>> '{}') INTO v_ids
      FROM jsonb_array_elements(v_lines) l, jsonb_array_elements(l.value -> 'buildingIds') b;
    v_body := app_private.camera_alert_compose_v1(
      '📋 Hiện trạng camera lúc bật cảnh báo (' || to_char(v_local, 'DD/MM HH24:MI') || ')', v_lines, NULL);
    v_sent := app_private.camera_alert_send_zalo_v1(p_settings, v_shadow, 'BASELINE', v_body, v_ids,
      'BASELINE:' || v_org::text || ':' || floor(extract(epoch FROM coalesce(p_settings.live_since, p_now)))::bigint::text
        || ':' || p_settings.version::text,
      false, p_now, '{}'::jsonb);
    v_dispatch := v_dispatch || jsonb_build_array(v_sent || jsonb_build_object('kind', 'BASELINE'));
  END IF;

  -- Bản tin 07:00 (night_end) và 08:00 (digest_at), mỗi ngày một lần.
  -- Giờ không tròn nửa tiếng, ví dụ 23:58, đến lượt lúc 00:00 ngày kế tiếp.
  v_night_day := v_local_date - CASE WHEN v_local_time < p_settings.night_end THEN 1 ELSE 0 END;
  v_digest_day := v_local_date - CASE WHEN v_local_time < p_settings.digest_at THEN 1 ELSE 0 END;
  IF p_settings.last_night_digest_on IS DISTINCT FROM v_night_day
     AND v_local >= v_night_day + p_settings.night_end
     AND v_local < v_night_day + p_settings.night_end + interval '1 hour' THEN
    -- Nếu vừa gửi sau nửa đêm rồi quản trị viên đổi giờ trong cùng ngày,
    -- không đánh dấu các mục mới đã xong bằng tin có sẵn.
    v_sent := CASE WHEN NOT EXISTS (
      SELECT 1 FROM app_private.camera_alert_deliveries d WHERE d.dedup_key =
        CASE WHEN v_shadow THEN 'SHADOW:' ELSE '' END || 'NIGHT_DIGEST:' || v_org::text || ':' || v_local_date::text)
      THEN app_private.camera_alert_night_digest_v1(p_settings, v_shadow, p_now, v_monitored) END;
    IF v_sent IS NOT NULL THEN v_dispatch := v_dispatch || jsonb_build_array(v_sent || jsonb_build_object('kind', 'NIGHT_DIGEST')); END IF;
    UPDATE app_private.camera_alert_settings st SET last_night_digest_on = v_night_day WHERE st.organization_id = v_org;
  END IF;
  IF p_settings.last_digest_on IS DISTINCT FROM v_digest_day
     AND v_local >= v_digest_day + p_settings.digest_at
     AND v_local < v_digest_day + p_settings.digest_at + interval '1 hour' THEN
    v_sent := CASE WHEN NOT EXISTS (
      SELECT 1 FROM app_private.camera_alert_deliveries d WHERE d.dedup_key =
        CASE WHEN v_shadow THEN 'SHADOW:' ELSE '' END || 'DIGEST:' || v_org::text || ':' || v_local_date::text)
      THEN app_private.camera_alert_morning_digest_v1(p_settings, v_shadow, p_now, v_monitored) END;
    IF v_sent IS NOT NULL THEN v_dispatch := v_dispatch || jsonb_build_array(v_sent || jsonb_build_object('kind', 'DIGEST')); END IF;
    UPDATE app_private.camera_alert_settings st SET last_digest_on = v_digest_day WHERE st.organization_id = v_org;
  END IF;

  UPDATE app_private.camera_alert_settings st
     SET baseline_pending = false, last_evaluated_at = p_now
   WHERE st.organization_id = v_org;

  RETURN jsonb_build_object('organizationId', v_org, 'mode', p_settings.mode, 'baseline', v_baseline,
    'recorders', v_monitored, 'events', jsonb_array_length(v_events), 'opened', v_n_opened,
    'resolved', v_n_resolved, 'retired', v_n_retired, 'dispatch', v_dispatch);
END
$fn$;

REVOKE ALL ON FUNCTION app_private.camera_alert_evaluate_org_v1(app_private.camera_alert_settings, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION app_private.camera_alert_evaluate_v1(timestamptz) IS
  'Một lượt cảnh báo camera (pg_cron camera-alert-evaluate, */30). Chỉ xét các công ty đã bật.';

-- Cùng tên và chủ lịch. Chốt mốc 00/30 để độ trễ khởi động cron vài
-- giây không ngắt chuỗi đếm. Khóa và last_evaluated_at ngăn chạy trùng.
DO $camera$
DECLARE
  v_name constant text := 'camera-alert-evaluate';
  v_schedule constant text := '*/30 * * * *';
  v_command constant text := $job$SET statement_timeout = '10s'; SELECT app_private.camera_alert_evaluate_v1(pg_catalog.date_bin(interval '30 minutes', statement_timestamp(), timestamptz '2000-01-01 00:00:00+00'));$job$;
  v_old constant text := $job$SET statement_timeout = '10s'; SELECT app_private.camera_alert_evaluate_v1();$job$;
  v_current record;
BEGIN
  -- Môi trường dựng lại không cài pg_cron. Tuyệt đối không đăng ký thêm lịch
  -- khi chưa có lịch cũ hoặc lịch đó đã bị quản trị viên tắt.
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'Không có pg_cron, bỏ qua đổi lịch camera.';
    RETURN;
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = v_name) <> 1 THEN
    RAISE EXCEPTION 'Cần đúng một lịch camera-alert-evaluate trước khi đổi nhịp.';
  END IF;
  SELECT jobid, schedule, command, active INTO STRICT v_current FROM cron.job WHERE jobname = v_name;
  IF NOT v_current.active THEN
    RAISE EXCEPTION 'Lịch cảnh báo camera đang tắt, giữ nguyên.';
  END IF;
  IF v_current.schedule = v_schedule AND v_current.command = v_command THEN RETURN; END IF;
  IF v_current.schedule <> '*/2 * * * *' OR v_current.command <> v_old THEN
    RAISE EXCEPTION 'Lịch cảnh báo camera đã được tùy chỉnh, cần rà soát trước.';
  END IF;
  IF to_regprocedure('app_private.camera_alert_evaluate_v1(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Thiếu hàm xét cảnh báo camera.';
  END IF;
  PERFORM cron.schedule(v_name, v_schedule, v_command);
  IF (SELECT count(*) FROM cron.job WHERE jobname = v_name) <> 1 OR NOT EXISTS (
    SELECT 1 FROM cron.job WHERE jobid = v_current.jobid AND jobname = v_name
      AND active AND schedule = v_schedule AND command = v_command
  ) THEN
    RAISE EXCEPTION 'Chưa cập nhật được đúng lịch cảnh báo camera.';
  END IF;
END
$camera$;
COMMIT;
