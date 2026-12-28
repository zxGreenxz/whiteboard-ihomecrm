-- Mỗi tín hiệu chỉ yêu cầu đọc lại dữ liệu theo quyền hiện hành.
-- BEGIN rt_preferences
-- Hai chuông dùng cổng công ty và cá nhân. Khung giờ chỉ giới hạn đẩy về máy.
SET LOCAL lock_timeout='5s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(app_private.notification_keys_v1()) k
    WHERE k NOT IN ('E1','E2','E3','E4','E5','E6','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT',
      'JOB_BLOCKED','ROUTE','CHECK','DEVICE','LEAVE','ATTENDANCE','BONUS','EXIT_HOLD','CAMERA','HERMES_SCHEDULE','ZALO',
      'SALE_DEPOSIT_INBOX','BANK_INCOMING')) THEN RAISE EXCEPTION 'Danh mục thông báo đã đổi'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION app_private.notification_keys_v1()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $keys$
  SELECT ARRAY['E1','E2','E3','E4','E5','E6','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT',
    'JOB_BLOCKED','ROUTE','CHECK','DEVICE','LEAVE','ATTENDANCE','BONUS','EXIT_HOLD','CAMERA','HERMES_SCHEDULE','ZALO',
    'SALE_DEPOSIT_INBOX','BANK_INCOMING'];
$keys$;

ALTER TABLE public.notification_preferences DROP CONSTRAINT IF EXISTS notification_preferences_event_key_ck;
ALTER TABLE public.notification_preferences ADD CONSTRAINT notification_preferences_event_key_ck
  CHECK (event_key IN ('E1','E2','E3','E4','E5','E6','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT',
    'JOB_BLOCKED','ROUTE','CHECK','DEVICE','LEAVE','ATTENDANCE','BONUS','EXIT_HOLD','CAMERA','HERMES_SCHEDULE','ZALO',
    'SALE_DEPOSIT_INBOX','BANK_INCOMING'));

CREATE OR REPLACE FUNCTION app_private.notification_group_v1(p_event text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $group$
  SELECT CASE
    WHEN p_event IN ('E4','JOB_BLOCKED','ROUTE','CHECK','DEVICE') THEN 'work'
    WHEN p_event IN ('E1','E2','E2b','E2c','E3','BANK_INCOMING') THEN 'approval'
    WHEN p_event IN ('E5','E6','E6a','E6b','E6c') THEN 'cash'
    WHEN p_event IN ('LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT','EXIT_HOLD','SALE_DEPOSIT_INBOX') THEN 'rooms'
    WHEN p_event IN ('LEAVE','ATTENDANCE','BONUS') THEN 'staff'
    WHEN p_event IN ('CAMERA','HERMES_SCHEDULE','ZALO') THEN 'systems' END;
$group$;

CREATE OR REPLACE FUNCTION app_private.rt_bell_enabled_v1(p_org uuid,p_user uuid,p_kind text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $bell$
  WITH k AS (SELECT CASE p_kind WHEN 'sale' THEN 'SALE_DEPOSIT_INBOX' WHEN 'bank' THEN 'BANK_INCOMING' END AS event_key)
  SELECT k.event_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM app_private.notify_gate_v1(p_user,p_org,k.event_key,NULL) AS g
    WHERE g.g_in_app
  ) FROM k;
$bell$;
REVOKE ALL ON FUNCTION app_private.rt_bell_enabled_v1(uuid,uuid,text),
  app_private.notification_group_v1(text),app_private.notification_keys_v1()
  FROM PUBLIC, anon, authenticated, service_role;
-- END rt_preferences

-- BEGIN sale_deposit_bell
-- Giấy cọc: chỉ chuông trong ứng dụng. Chỉ lưu các chuông chưa ghi được,
-- không quét lại kho giấy cọc, không mang hồ sơ sang người mới nhận quyền.
CREATE TABLE IF NOT EXISTS app_private.sale_deposit_bell_retry (
  id uuid PRIMARY KEY,
  org uuid NOT NULL,
  recipient uuid NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '1 day'
);
ALTER TABLE app_private.sale_deposit_bell_retry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.sale_deposit_bell_retry FROM PUBLIC,anon,authenticated,service_role;

-- TRUE khi đã có chuông. Lỗi riêng một người không cản chủ khác nhận tin.
CREATE OR REPLACE FUNCTION app_private.sale_deposit_bell_write_v1(p_id uuid,p_org uuid,p_user uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog SET lock_timeout = '300ms'
AS $fn$
BEGIN
  INSERT INTO public.notifications(id,organization_id,user_id,type,channel,status,subject,content,metadata,push_state)
    VALUES(p_id,p_org,p_user,'CUSTOM','IN_APP','PENDING','Có giấy cọc mới','Mở Sale phòng → Giấy cọc để kiểm tra.',
      '{"event":"SALE_DEPOSIT_INBOX","url":"/sale-phong?tab=deposits"}'::jsonb,NULL)
    ON CONFLICT (id) DO NOTHING;
  RETURN FOUND OR EXISTS (SELECT FROM public.notifications n WHERE n.id=p_id AND n.organization_id=p_org AND n.user_id=p_user);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'sale_deposit_bell_write_v1: %', SQLSTATE;
  RETURN false;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.sale_deposit_bell_write_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.sale_deposit_bell_v1()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog SET lock_timeout = '300ms'
AS $fn$
DECLARE
  uuid_part constant text := '([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})';
  parts text[];
  org uuid;
  who uuid;
  bell uuid;
BEGIN
  -- sale-deposit-inbox/deposit.ts: org/room.request.nhãn. Bucket chỉ Edge được ghi.
  IF char_length(NEW.name) > 760 THEN RETURN NEW; END IF;
  parts := regexp_match(NEW.name, '^'||uuid_part||'/'||uuid_part||'[.]'||uuid_part||'[.][A-Za-z0-9_-]+$');
  IF parts IS NULL THEN RETURN NEW; END IF;
  org := parts[1]::uuid;
  IF NOT EXISTS (SELECT FROM public.rooms r WHERE r.id=parts[2]::uuid
    AND r.organization_id=org AND r.deleted_at IS NULL) THEN RETURN NEW; END IF;

  -- Mỗi chủ hiện hành nhận một lần, kể cả hai lần ghi đồng thời khác nhãn.
  -- Cùng phép kiểm chủ với list_building_duties_v1.can_edit khi mở hộp thư.
  FOR who IN SELECT recipient
    FROM app_private.notification_members_v1(org) AS t(recipient)
    WHERE app_private.ie_actor_is_company_owner_v1(org,recipient)
      AND app_private.rt_bell_enabled_v1(org,recipient,'sale')
  LOOP
    bell := md5('sale-deposit:'||parts[1]||':'||parts[2]||':'||parts[3]||':'||who::text)::uuid;
    IF app_private.sale_deposit_bell_write_v1(bell,org,who) THEN
      DELETE FROM app_private.sale_deposit_bell_retry WHERE id=bell;
    ELSE
      INSERT INTO app_private.sale_deposit_bell_retry(id,org,recipient)
        VALUES(bell,org,who) ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Chuông lỗi không làm hỏng việc nhận hồ sơ. Chỉ ghi mã lỗi, không ghi đường dẫn tệp.
  RAISE WARNING 'sale_deposit_bell_v1: %', SQLSTATE;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.sale_deposit_bell_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS sale_deposit_bell_v1 ON storage.objects;
CREATE TRIGGER sale_deposit_bell_v1 AFTER INSERT ON storage.objects
  FOR EACH ROW WHEN (NEW.bucket_id='sale-deposit-inbox-v1')
  EXECUTE FUNCTION app_private.sale_deposit_bell_v1();

-- Bù có giới hạn. Kiểm lại thành viên, quyền chủ và cài đặt của chính
-- người đã được xác định lúc nhận hồ sơ. Bỏ hẳn khi hết quyền hoặc tắt.
CREATE OR REPLACE FUNCTION app_private.sale_deposit_bell_retry_v1()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog SET lock_timeout = '300ms'
AS $fn$
DECLARE
  pending app_private.sale_deposit_bell_retry;
BEGIN
  FOR pending IN SELECT * FROM app_private.sale_deposit_bell_retry
      WHERE due_at<=now() ORDER BY due_at,id LIMIT 20 FOR UPDATE SKIP LOCKED
  LOOP
    IF pending.expires_at>now()
      AND pending.recipient IN (SELECT app_private.notification_members_v1(pending.org))
      AND app_private.ie_actor_is_company_owner_v1(pending.org,pending.recipient)
      AND app_private.rt_bell_enabled_v1(pending.org,pending.recipient,'sale') THEN
      IF NOT app_private.sale_deposit_bell_write_v1(pending.id,pending.org,pending.recipient) THEN
        UPDATE app_private.sale_deposit_bell_retry SET due_at=least(now()+interval '15 minutes',expires_at)
          WHERE id=pending.id;
        CONTINUE;
      END IF;
    END IF;
    DELETE FROM app_private.sale_deposit_bell_retry WHERE id=pending.id;
  END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.sale_deposit_bell_retry_v1() FROM PUBLIC,anon,authenticated,service_role;

DO $sale_cron$
BEGIN
  IF to_regclass('cron.job') IS NULL OR to_regclass('test_env.danh_dau') IS NOT NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT FROM cron.job WHERE jobname='rt-sale-deposit-retry-v1') THEN
    PERFORM cron.schedule('rt-sale-deposit-retry-v1','*/5 * * * *',
      $cmd$SET statement_timeout='10s'; SELECT app_private.sale_deposit_bell_retry_v1();$cmd$);
  END IF;
END
$sale_cron$;
-- END sale_deposit_bell

-- BEGIN bank_incoming_notice
-- Dùng lại kênh Realtime của chuông. Không cấp quyền đọc bảng ngân hàng
-- cho Realtime. Không dựng JWT và không tính lại điểm ghép dưới khóa nhận tin.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_incoming_pending
ON public.notifications(organization_id,user_id)
WHERE channel='IN_APP' AND status='PENDING' AND metadata->>'event'='BANK_INCOMING';

CREATE OR REPLACE FUNCTION app_private.bank_rec_incoming_notice_v1()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET lock_timeout='300ms' AS $fn$
DECLARE
  t app_private.bank_transactions;
  scope app_private.bank_ai_jobs;
  recipient uuid;
  stamp timestamptz := clock_timestamp();
  target constant jsonb := '{"event":"BANK_INCOMING","url":"/income-expense?doi-soat=phieu-thu"}';
BEGIN
  SELECT x.* INTO t FROM app_private.bank_transactions x
    JOIN app_private.bank_settings s ON s.organization_id=x.organization_id AND s.enabled
    JOIN app_private.bank_event_sources src ON src.id=NEW.source_id AND src.enabled AND src.revoked_at IS NULL
    WHERE x.id=NEW.tx_id AND x.state='active' AND x.direction='in' AND x.dup_state='single'
      AND x.received_at >= stamp-interval '1 day' AND x.effective_at >= stamp-interval '1 day'
      AND NOT EXISTS (SELECT FROM app_private.bank_links l
        WHERE l.organization_id=x.organization_id AND l.group_id=x.group_id AND l.closed_at IS NULL)
      AND EXISTS (SELECT FROM app_private.bank_rec_tx_v1(x.organization_id,ARRAY[x.account_id],ARRAY[x.id]));
  IF NOT FOUND THEN RETURN NEW; END IF;

  -- Chỉ dùng bộ kiểm quyền đọc của đối soát. Không tạo vé AI và không bật AI.
  scope.organization_id:=t.organization_id;
  scope.context:=jsonb_build_object('accountId',t.account_id);
  scope.kind:='rank';
  FOR recipient IN SELECT u FROM app_private.notification_members_v1(t.organization_id) u
    WHERE app_private.bank_rec_ai_owner_v1(t.organization_id,u)
  LOOP
    scope.actor_id:=recipient;
    IF app_private.bank_rec_ai_access_v1(scope) IS NOT TRUE THEN CONTINUE; END IF;
    IF app_private.rt_bell_enabled_v1(t.organization_id,recipient,'bank') IS NOT TRUE THEN CONTINUE; END IF;
    -- Một chuông chưa đọc mỗi chủ và công ty, dù tin đến cách nhau nhiều ngày.
    -- Trang đang xem đọc bù cuối nhịp 15 giây, không cần UPDATE cho từng tin trong nhịp.
    INSERT INTO public.notifications AS n(organization_id,user_id,type,channel,status,subject,content,metadata,push_state,created_at)
      VALUES(t.organization_id,recipient,'CUSTOM','IN_APP','PENDING','Có tiền vào chưa liên kết',
        'Xem gợi ý ở Phiếu thu. Nếu chưa có phiếu, chọn Tiền vào và sổ nhận.',target,NULL,stamp)
      ON CONFLICT (organization_id,user_id)
        WHERE channel='IN_APP' AND status='PENDING' AND metadata->>'event'='BANK_INCOMING'
      DO UPDATE SET created_at=EXCLUDED.created_at
        WHERE n.created_at<=EXCLUDED.created_at-interval '15 seconds';
  END LOOP;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Lỗi chuông không được làm hỏng giao dịch. Không ghi nội dung giao dịch vào log.
  RAISE WARNING 'bank_rec_incoming_notice_v1 (%)', SQLSTATE;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION app_private.bank_rec_incoming_notice_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_incoming_notice_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS zz_bank_rec_incoming_notice ON app_private.bank_transaction_events;
CREATE TRIGGER zz_bank_rec_incoming_notice AFTER UPDATE OF state ON app_private.bank_transaction_events
  FOR EACH ROW WHEN (OLD.state='running' AND NEW.state='done' AND OLD.tx_id IS NULL AND NEW.tx_id IS NOT NULL
    AND NOT OLD.inspection AND NEW.batch_id IS NULL AND NEW.reason IS NULL AND NEW.direction='in')
  EXECUTE FUNCTION app_private.bank_rec_incoming_notice_v1();
-- END bank_incoming_notice

-- Ảnh kiểm tra nhà. Kênh kín chỉ báo có việc. Ảnh, người và công ty không đi qua Realtime.
-- Nhịp 3 phút và quét bù 15 phút của work_ai_tick_v1 vẫn chạy khi tín hiệu rớt.
-- Tắt đường nhanh bằng cách tắt trigger. Không xoá việc đã xếp hoặc đổi lịch AI.
CREATE OR REPLACE FUNCTION app_private.work_ai_photo_enabled_v1(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM app_private.work_ai_settings cfg
    JOIN public.organizations o ON o.id=cfg.org
    WHERE cfg.org=p_org AND cfg.photos AND o.status='ACTIVE' AND o.is_demo IS FALSE
      AND NOT (cfg.org=ANY(public.sandbox_org_ids()))
  )
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_photo_enabled_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.work_ai_photo_signal_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '300ms'
AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND OLD.status='passed' THEN RETURN NULL; END IF;
  IF to_regclass('test_env.danh_dau') IS NOT NULL
     OR NOT app_private.work_ai_photo_enabled_v1(NEW.organization_id) THEN RETURN NULL; END IF;
  -- Không để Realtime chờ khoá làm hỏng giao dịch hoàn thành buổi kiểm tra.
  LOCK TABLE realtime.messages IN ROW EXCLUSIVE MODE NOWAIT;
  PERFORM realtime.send('{}'::jsonb,'work-photo','zalo-worker',true);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'work_ai_photo_signal_v1: %', SQLSTATE;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_photo_signal_v1() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE TRIGGER zz_work_ai_photo_signal
  AFTER INSERT OR UPDATE OF status ON public.inspection_sessions
  FOR EACH ROW WHEN (NEW.type='FULL' AND NEW.status='passed'
    AND NEW.ended_at BETWEEN now()-interval '4 minutes' AND now())
  EXECUTE FUNCTION app_private.work_ai_photo_signal_v1();

-- Worker không nhận hay chọn mã phiên. Xác minh lại trên dữ liệu đã commit, kể cả
-- phiên bắt đầu trước nửa đêm. Chỉ xếp ảnh đúng mục như work_ai_enqueue_v1.
-- Dùng khoá riêng để không chặn nhịp phát vé mỗi phút, không gọi AI trong RPC.
CREATE OR REPLACE FUNCTION public.work_ai_photo_wake_v1(p_instance_id uuid,p_org_ids uuid[] DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1s'
AS $fn$
DECLARE added integer;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM public.zalo_worker_lease
    WHERE id='singleton' AND instance_id=p_instance_id AND heartbeat_at>=now()-interval '30 seconds'
  ) OR NOT pg_try_advisory_xact_lock(hashtextextended('work_ai_photo_wake',0)) THEN RETURN 0; END IF;

  INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,building,area)
    SELECT s.organization_id,s.user_id,'photo',p.id,s.session_date,s.building_id,p.slot
    FROM public.inspection_sessions s
    JOIN public.inspection_photos p ON p.session_id=s.id AND p.organization_id=s.organization_id
    WHERE s.type='FULL' AND s.status='passed'
      AND s.ended_at BETWEEN now()-interval '4 minutes' AND now()
      AND (p_org_ids IS NULL OR s.organization_id=ANY(p_org_ids))
      AND app_private.work_ai_photo_enabled_v1(s.organization_id)
      AND app_private.org_active_member_v1(s.organization_id,s.user_id)
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.checklist) c WHERE c->>'key'=p.slot)
    ON CONFLICT (org,kind,ref,work_day) DO NOTHING;
  GET DIAGNOSTICS added=ROW_COUNT;
  RETURN added;
END $fn$;
REVOKE ALL ON FUNCTION public.work_ai_photo_wake_v1(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_photo_wake_v1(uuid,uuid[]) TO service_role;
-- Hết phần ảnh kiểm tra nhà.

-- BEGIN camera_late_sample
-- Chỉ giữ dấu lần tốt, không phát lại dữ liệu trễ. Khôi phục bằng định nghĩa
-- network_link_snapshot_bell_v1 từ 20261227045024, không xoá sổ chuông.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('app_private.network_link_snapshot_bell_v1()')
      AND md5(replace(prosrc,chr(13),'')) IN ('1d0bc4c308f2328e1dfe06e2b118b8fd','c27935e44af60adaa1ceef09bb3ea507'))
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('app_private.network_link_bell_v1(uuid,uuid,uuid,integer,boolean,timestamptz)')
      AND md5(replace(prosrc,chr(13),''))='97d761554c24daed758e5fe77f399bd5') THEN
    RAISE EXCEPTION 'Định nghĩa chuông camera đã thay đổi' USING ERRCODE='55000';
  END IF;
END $guard$;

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
  -- Mẫu trễ chưa được phép phát chuông. Nhớ lần kết nối tốt ngay trước khi
  -- mất, để chính mẫu MỚI xác nhận nếu vẫn mất. Không suy từ kênh chưa có hình.
  IF OLD.status='ONLINE' AND NEW.status IN ('ONLINE','OFFLINE')
     AND NEW.checked_at < clock_timestamp()-interval '3 minutes'
     AND NOT EXISTS (SELECT FROM app_private.camera_alert_settings WHERE organization_id=NEW.organization_id)
     AND NOT EXISTS (SELECT FROM public.network_site_settings WHERE organization_id=NEW.organization_id
       AND building_id=NEW.building_id AND NOT monitoring_enabled)
     AND NOT EXISTS (SELECT FROM public.network_maintenance_windows WHERE organization_id=NEW.organization_id
       AND building_id=NEW.building_id AND status IN ('SCHEDULED','ACTIVE')
       AND starts_at<=clock_timestamp() AND ends_at>NEW.checked_at) THEN
    INSERT INTO app_private.network_link_bell_state(organization_id,building_id,source_id,slot,observed_at,down)
      SELECT NEW.organization_id,NEW.building_id,NEW.recorder_id,q.slot,OLD.checked_at,false
      FROM (
        SELECT 0 AS slot WHERE NEW.status='OFFLINE'
        UNION ALL
        SELECT (x.value->>'channel')::integer FROM jsonb_array_elements(NEW.channels) x
        WHERE NEW.status='ONLINE' AND x.value->>'state'='DISCONNECTED'
          AND EXISTS (SELECT FROM jsonb_array_elements(OLD.channels) y
            WHERE y.value->>'channel'=x.value->>'channel' AND y.value->>'state'='CONNECTED')
      ) q
      WHERE NOT EXISTS (SELECT FROM app_private.camera_alert_channel_mutes m
        WHERE m.organization_id=NEW.organization_id AND m.building_id=NEW.building_id
          AND m.recorder_id=NEW.recorder_id AND m.channel=q.slot AND (m.kind<>'SNOOZE' OR m.until_at>NEW.checked_at))
      ON CONFLICT DO NOTHING;
  END IF;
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
-- END camera_late_sample

NOTIFY pgrst, 'reload schema';
