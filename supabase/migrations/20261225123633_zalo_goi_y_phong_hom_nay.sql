-- Tên gợi nhớ theo thẻ chỉ hiển thị qua quyền đọc hội thoại, không dùng như liên kết hồ sơ CRM.
ALTER TABLE public.zalo_conversations ADD COLUMN IF NOT EXISTS work_alias text,
  ADD COLUMN IF NOT EXISTS work_building text;
CREATE OR REPLACE FUNCTION app_private.work_ai_clear_directory_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
BEGIN
 UPDATE public.zalo_conversations SET work_alias=NULL,work_building=NULL
 WHERE organization_id=OLD.org AND account_id=OLD.account AND (work_alias IS NOT NULL OR work_building IS NOT NULL);
 RETURN OLD;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_clear_directory_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS work_ai_clear_directory ON app_private.work_ai_accounts;
CREATE TRIGGER work_ai_clear_directory AFTER DELETE OR UPDATE OF binding ON app_private.work_ai_accounts
FOR EACH ROW EXECUTE FUNCTION app_private.work_ai_clear_directory_v1();

CREATE OR REPLACE FUNCTION app_private.zalo_reset_work_alias_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path=''
AS $fn$
BEGIN
 IF TG_OP='INSERT' OR (NEW.organization_id,NEW.account_id,NEW.thread_type,NEW.thread_id,NEW.label_ids)
       IS DISTINCT FROM (OLD.organization_id,OLD.account_id,OLD.thread_type,OLD.thread_id,OLD.label_ids) THEN
   NEW.work_alias:=NULL; NEW.work_building:=NULL;
 ELSIF current_user IN ('anon','authenticated') THEN
   NEW.work_alias:=OLD.work_alias; NEW.work_building:=OLD.work_building;
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION app_private.zalo_reset_work_alias_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS zalo_reset_work_alias ON public.zalo_conversations;
CREATE TRIGGER zalo_reset_work_alias BEFORE INSERT OR UPDATE OF organization_id,account_id,thread_type,thread_id,label_ids,work_alias,work_building
ON public.zalo_conversations FOR EACH ROW EXECUTE FUNCTION app_private.zalo_reset_work_alias_v1();

-- Các RPC đặt cờ và liên kết trả nguyên hàng dưới quyền chủ hàm. Kiểm tra lại quyền theo nick
-- kể cả khi người gọi còn nhớ mã hội thoại sau khi đã đổi phân công.
CREATE OR REPLACE FUNCTION app_private.work_ai_guard_conversation_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
BEGIN
 IF (auth.role()='authenticated' OR auth.uid() IS NOT NULL)
    AND app_private.work_ai_can_read_v1(OLD.organization_id,OLD.account_id) IS NOT TRUE THEN
   RAISE EXCEPTION 'Bạn không còn quyền trên hội thoại này.' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_guard_conversation_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS work_ai_guard_conversation ON public.zalo_conversations;
CREATE TRIGGER work_ai_guard_conversation BEFORE UPDATE OF is_pinned,is_muted,marked_unread,is_sale_partner,customer_id,lead_id
ON public.zalo_conversations FOR EACH ROW EXECUTE FUNCTION app_private.work_ai_guard_conversation_v1();

-- Bảng riêng không lưu tên, nội dung chat hay UID ngoài danh bạ.
CREATE TABLE IF NOT EXISTS app_private.work_ai_zalo_rooms (
 org uuid NOT NULL REFERENCES public.organizations(id),
 account uuid NOT NULL REFERENCES app_private.work_ai_accounts(account) ON DELETE CASCADE,
 binding uuid NOT NULL,
 conversation uuid PRIMARY KEY REFERENCES public.zalo_conversations(id) ON DELETE CASCADE,
 label_id bigint NOT NULL, building uuid NOT NULL, room uuid NOT NULL, lease_id uuid NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_ai_zalo_rooms_account ON app_private.work_ai_zalo_rooms(org,account,binding);
ALTER TABLE app_private.work_ai_zalo_rooms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.work_ai_zalo_rooms FROM PUBLIC,anon,authenticated,service_role;

-- Cùng điều kiện ở lúc xếp, lúc đọc tin và lúc nhận kết quả, kể cả khi đã đổi người thuê.
CREATE OR REPLACE FUNCTION app_private.work_ai_room_scope_v1(p_org uuid,p_account uuid,p_binding uuid)
RETURNS TABLE(conversation uuid,building uuid,code text,room text,valid_from timestamptz,checked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT x.conversation,b.id,b.name::text,r.name::text,
   greatest(a.changed_at,h.start_date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'),x.checked_at
 FROM app_private.work_ai_zalo_rooms x
 JOIN app_private.work_ai_accounts a ON a.account=x.account AND a.org=x.org AND a.binding=x.binding
 JOIN public.zalo_conversations c ON c.organization_id=x.org AND c.id=x.conversation AND c.account_id=x.account
 JOIN public.zalo_labels l ON l.organization_id=x.org AND l.account_id=x.account AND l.label_id=x.label_id
 JOIN public.buildings b ON b.id=x.building AND b.organization_id=x.org AND b.deleted_at IS NULL AND NOT b.is_virtual
 JOIN public.building_duties d ON d.building_id=b.id AND d.organization_id=x.org AND NOT d.excluded AND d.manager_user_id=a.manager
 JOIN public.rooms r ON r.organization_id=x.org AND r.building_id=b.id AND r.id=x.room AND r.deleted_at IS NULL
 JOIN public.contracts h ON h.organization_id=x.org AND h.room_id=r.id AND h.id=x.lease_id AND h.status='ACTIVE' AND h.deleted_at IS NULL
 WHERE x.org=p_org AND x.account=p_account AND x.binding=p_binding
   AND c.thread_type='user' AND NOT coalesce(c.is_sale_partner,false) AND c.label_ids=jsonb_build_array(x.label_id)
   AND c.work_alias IS NOT NULL AND c.work_building=b.name
   AND (upper(btrim(l.name))=upper(btrim(b.name))
       OR lower(btrim(l.name))=lower(btrim(split_part(b.street_address,',',1))))
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_room_scope_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.work_ai_room_current_v1(q app_private.work_ai_queue, msg uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT EXISTS(
   SELECT 1 FROM app_private.work_ai_room_scope_v1(q.org,q.account,q.binding) x
   JOIN public.zalo_messages m ON m.id=msg AND m.conversation_id=x.conversation
       AND m.account_id=q.account AND m.organization_id=q.org
   WHERE x.building=q.building AND x.room=q.area AND msg=ANY(q.source_ids) AND m.direction='in'
     AND m.msg_type IN ('text','image','voice','video') AND m.hidden_at IS NULL AND coalesce(m.status,'') NOT IN ('failed','recalled','deleted','revoked')
     AND coalesce(m.sent_at,m.created_at) BETWEEN x.valid_from AND now()
 )
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_room_current_v1(app_private.work_ai_queue,uuid) FROM PUBLIC,anon,authenticated,service_role;


CREATE OR REPLACE FUNCTION app_private.work_ai_enqueue_v1(p_org uuid,p_day date,p_mode text,p_actor uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 cfg app_private.work_ai_settings%ROWTYPE;
 b record; grp record; n integer:=0; k integer; qid uuid;
 lo timestamptz:=p_day::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
 hi timestamptz:=(p_day+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
BEGIN
 SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
 IF NOT FOUND THEN RETURN 0; END IF;
 IF cfg.timeline AND p_mode IN ('day','night') THEN
   INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day)
     SELECT DISTINCT p_org,m.user_id,'day',m.user_id,p_day
     FROM public.organization_memberships m WHERE m.organization_id=p_org AND m.status='ACTIVE'
      AND NOT app_private.ie_actor_is_company_owner_v1(p_org,m.user_id)
      AND (p_actor IS NULL OR m.user_id=p_actor)
      AND (EXISTS(SELECT 1 FROM public.building_duties d JOIN public.buildings h ON h.id=d.building_id
                   WHERE h.organization_id=p_org AND d.manager_user_id=m.user_id AND NOT d.excluded)
        OR EXISTS(SELECT 1 FROM public.jobs j WHERE j.organization_id=p_org AND j.assignee_id=m.user_id
          AND ((j.deadline>=lo AND j.deadline<hi) OR (j.completion_time>=lo AND j.completion_time<hi)))
        OR EXISTS(SELECT 1 FROM public.inspection_sessions x WHERE x.organization_id=p_org AND x.user_id=m.user_id AND x.session_date=p_day)
        OR EXISTS(SELECT 1 FROM public.staff_activity_events x WHERE x.organization_id=p_org AND x.actor_id=m.user_id AND x.occurred_at>=lo AND x.occurred_at<hi))
     ON CONFLICT (org,kind,ref,work_day) DO NOTHING;
   GET DIAGNOSTICS k=ROW_COUNT; n:=n+k;
 END IF;
 IF cfg.photos AND p_mode IN ('photo','night') THEN
   INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,building,area)
    SELECT p_org,s.user_id,'photo',p.id,s.session_date,s.building_id,p.slot
    FROM public.inspection_photos p JOIN public.inspection_sessions s ON p.session_id=s.id AND s.organization_id=p.organization_id
    WHERE p.organization_id=p_org AND s.type='FULL' AND s.status='passed' AND s.session_date=p_day
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.checklist) c WHERE c->>'key'=p.slot)
     AND (p_actor IS NULL OR s.user_id=p_actor)
    ON CONFLICT (org,kind,ref,work_day) DO NOTHING;
   GET DIAGNOSTICS k=ROW_COUNT; n:=n+k;
 END IF;
 IF cfg.zalo AND (p_mode IN ('zalo','night') OR p_mode LIKE 'zalo-live:%') THEN
   -- Tin đến trễ và lần khởi động đầu tiên: tối đa bảy ngày, không trước lần gán và hợp đồng.
   IF p_mode LIKE 'zalo-live:%' THEN lo:=lo-interval '6 days'; END IF;
   FOR b IN SELECT a.* FROM app_private.work_ai_accounts a JOIN public.zalo_accounts z ON z.id=a.account AND z.organization_id=a.org
     WHERE a.org=p_org AND (p_actor IS NULL OR a.manager=p_actor) AND app_private.org_active_member_v1(a.org,a.manager)
       AND (p_mode IN ('zalo','night') OR p_mode='zalo-live:'||a.account::text)
     ORDER BY a.account FOR UPDATE OF a LOOP
     FOR grp IN
       WITH lines AS (
        SELECT m.id,m.conversation_id,m.direction,x.building,x.room,coalesce(m.sent_at,m.created_at) AS at_time,
          count(*) FILTER(WHERE m.msg_type<>'text') OVER(PARTITION BY m.conversation_id ORDER BY coalesce(m.sent_at,m.created_at),m.id) AS media_n,
          row_number() OVER(PARTITION BY m.conversation_id ORDER BY coalesce(m.sent_at,m.created_at),m.id) rn
        FROM app_private.work_ai_room_scope_v1(p_org,b.account,b.binding) x
        JOIN public.zalo_messages m ON m.conversation_id=x.conversation AND m.organization_id=p_org AND m.account_id=b.account
        WHERE x.checked_at>now()-interval '45 minutes' AND m.hidden_at IS NULL AND m.direction='in'
          AND coalesce(m.sent_at,m.created_at)>=greatest(lo,x.valid_from)
          AND coalesce(m.sent_at,m.created_at)<hi AND coalesce(m.sent_at,m.created_at)<=now()
          AND ((m.msg_type='text' AND length(btrim(m.body))>0) OR m.msg_type IN ('image','voice','video'))
          AND coalesce(m.status,'') NOT IN ('failed','recalled','deleted','revoked')
          AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_seen xseen WHERE xseen.message_id=m.id)
       )
       SELECT array_agg(id ORDER BY rn) ids,building,room,
         (max(at_time) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS source_day
       FROM lines GROUP BY conversation_id,building,room,(rn-1)/25,greatest(media_n-1,0)/3
       ORDER BY max(at_time) DESC
     LOOP
       INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,account,binding,source_ids,building,area)
         VALUES(p_org,b.manager,'zalo',grp.ids[1],grp.source_day,b.account,b.binding,grp.ids,grp.building,grp.room) RETURNING id INTO qid;
       INSERT INTO app_private.work_ai_seen(org,account,message_id,queued)
         SELECT p_org,b.account,unnest(grp.ids),qid;
       n:=n+1;
     END LOOP;
   END LOOP;
 END IF;
 RETURN n;
END $fn$;

-- Chỉ worker đang phục vụ nick đã gán được gửi ảnh chụp các cặp phòng/thẻ.
-- Vòng đầu xin mã lần gán để không tải danh bạ nick ngoài phạm vi.
CREATE OR REPLACE FUNCTION public.work_ai_zalo_contacts_v1(
 p_org uuid,p_account uuid,p_uid text,p_binding uuid,p_rows jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 a app_private.work_ai_accounts%ROWTYPE; matched int; added int;
BEGIN
 SELECT x.* INTO a FROM app_private.work_ai_accounts x
 JOIN app_private.work_ai_settings s ON s.org=x.org AND s.zalo
 JOIN public.zalo_accounts z ON z.id=x.account AND z.organization_id=x.org
 WHERE x.org=p_org AND x.account=p_account AND z.status='connected' AND z.zalo_uid=p_uid AND p_uid<>''
   AND app_private.org_active_member_v1(x.org,x.manager)
 FOR UPDATE OF x;
 IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
 IF p_rows IS NULL AND p_binding IS NULL THEN RETURN jsonb_build_object('binding',a.binding); END IF;
 IF a.binding IS DISTINCT FROM p_binding OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_rows)>20000 THEN RAISE EXCEPTION 'Invalid directory' USING ERRCODE='22023'; END IF;
 -- Mọi liên hệ có đúng một thẻ khớp tòa đều hiện trong danh bạ. Chỉ tập hẹp hơn bên dưới được gửi AI.
 WITH tagged AS (
   SELECT c.id, min(b.name) AS code, min(nullif(btrim(left(v.alias,200)),'')) AS nickname
   FROM jsonb_to_recordset(p_rows) AS v(thread text,label bigint,tag text,alias text)
   JOIN public.zalo_conversations c ON c.organization_id=p_org AND c.account_id=p_account AND c.thread_type='user'
     AND c.thread_id=v.thread AND c.label_ids=jsonb_build_array(v.label)
   JOIN public.zalo_labels l ON l.organization_id=p_org AND l.account_id=p_account AND l.label_id=v.label AND l.name=v.tag
   JOIN public.buildings b ON b.organization_id=p_org AND b.deleted_at IS NULL AND NOT b.is_virtual
     AND (upper(btrim(l.name))=upper(btrim(b.name)) OR lower(btrim(l.name))=lower(btrim(split_part(b.street_address,',',1))))
   JOIN public.building_duties d ON d.organization_id=p_org AND d.building_id=b.id AND NOT d.excluded AND d.manager_user_id=a.manager
   GROUP BY c.id HAVING count(*)=1
 ), current_rows AS (
   SELECT c.id,t.nickname,t.code FROM public.zalo_conversations c LEFT JOIN tagged t ON t.id=c.id
   WHERE c.organization_id=p_org AND c.account_id=p_account
 )
 UPDATE public.zalo_conversations c SET work_alias=v.nickname,work_building=v.code
 FROM current_rows v WHERE c.id=v.id AND c.account_id=p_account AND c.organization_id=p_org
   AND (c.work_alias,c.work_building) IS DISTINCT FROM (v.nickname,v.code);
 DELETE FROM app_private.work_ai_zalo_rooms WHERE org=p_org AND account=p_account;
 WITH candidates AS (
  SELECT c.id AS conv,l.label_id,b.id AS building,r.id AS room,h.id AS lease_id,count(*) OVER(PARTITION BY c.id) AS hits
  FROM jsonb_to_recordset(p_rows) AS v(thread text,label bigint,tag text,building text,room text,alias text)
  JOIN public.zalo_conversations c ON c.organization_id=p_org AND c.account_id=p_account
      AND c.thread_type='user' AND NOT coalesce(c.is_sale_partner,false) AND c.thread_id=v.thread
      AND c.label_ids=jsonb_build_array(v.label) AND c.work_alias IS NOT NULL AND c.work_building=v.building
  JOIN public.zalo_labels l ON l.organization_id=p_org AND l.account_id=p_account AND l.label_id=v.label AND l.name=v.tag
  JOIN public.buildings b ON b.organization_id=p_org AND b.deleted_at IS NULL AND NOT b.is_virtual
    AND upper(btrim(b.name))=v.building AND (upper(btrim(l.name))=v.building
       OR lower(btrim(l.name))=lower(btrim(split_part(b.street_address,',',1))))
  JOIN public.building_duties d ON d.organization_id=p_org AND d.building_id=b.id AND NOT d.excluded AND d.manager_user_id=a.manager
  JOIN public.rooms r ON r.organization_id=p_org AND r.building_id=b.id AND r.deleted_at IS NULL AND upper(btrim(r.name))=v.room
  JOIN public.contracts h ON h.organization_id=p_org AND h.room_id=r.id AND h.deleted_at IS NULL AND h.status='ACTIVE'
  WHERE v.room ~ '^([A-Z]{0,3}[0-9]{1,4}|MB)$' AND v.building ~ '^[0-9]{1,5}[A-Z]{1,6}[0-9]{0,2}$'
 )
 INSERT INTO app_private.work_ai_zalo_rooms(org,account,binding,conversation,label_id,building,room,lease_id)
 SELECT p_org,p_account,a.binding,conv,label_id,building,room,lease_id FROM candidates WHERE hits=1;
 GET DIAGNOSTICS matched=ROW_COUNT;
 added:=app_private.work_ai_enqueue_v1(p_org,public.org_today_v1(p_org),'zalo-live:'||a.account::text,a.manager);
 RETURN jsonb_build_object('matched',matched,'added',added);
END $fn$;
REVOKE ALL ON FUNCTION public.work_ai_zalo_contacts_v1(uuid,uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_zalo_contacts_v1(uuid,uuid,text,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.work_ai_claim_v1(p_nonce uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 q app_private.work_ai_queue%ROWTYPE; payload jsonb; token uuid:=gen_random_uuid(); jobs jsonb;
BEGIN
 DELETE FROM app_private.work_ai_dispatch WHERE nonce=p_nonce AND expires>now();
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.* INTO q FROM app_private.work_ai_queue x
 WHERE x.state IN ('pending','running') AND x.available_at<=now() AND x.attempts<4
  AND app_private.work_ai_eligible_v1(x)
  AND (SELECT count(*) FROM public.ai_usage_logs l WHERE l.organization_id=x.org AND l.feature='work_ai_'||x.kind
       AND l.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        < CASE x.kind WHEN 'photo' THEN 200 WHEN 'day' THEN 60 ELSE 240 END
 ORDER BY x.attempts,x.queued_at,x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF q.kind='reason' THEN
   SELECT jsonb_build_object('reason',c.reason_text,'group',c.reason_group,'number',c.seq,'urgent',j.priority='URGENT',
     'delay_days',public.vn_local_date(c.new_deadline)-public.vn_local_date(c.old_deadline))
    INTO payload FROM public.job_deadline_changes c JOIN public.jobs j ON j.organization_id=q.org AND j.id=c.job_id
    WHERE c.id=q.ref AND c.organization_id=q.org AND c.actor_id=q.actor AND c.owner_decision IS NULL;
 ELSIF q.kind='day' THEN
   payload:=app_private.work_ai_day_v1(q.org,q.actor,q.work_day);
 ELSIF q.kind='photo' THEN
   SELECT jsonb_build_object('path',p.storage_path,'user',s.user_id,'session',s.id,'area',p.slot) INTO payload
    FROM public.inspection_photos p JOIN public.inspection_sessions s ON s.id=p.session_id AND s.organization_id=p.organization_id
    WHERE p.id=q.ref AND p.organization_id=q.org AND s.user_id=q.actor AND s.type='FULL' AND s.status='passed'
      AND s.building_id=q.building AND p.slot=q.area;
 ELSE
   -- Mỗi lô chỉ thuộc một hội thoại. Tin cũ và phản hồi sau lô để hiểu ngữ cảnh, không được lấy làm nguồn mới.
   WITH room AS (
     SELECT x.* FROM app_private.work_ai_room_scope_v1(q.org,q.account,q.binding) x
     JOIN public.zalo_messages first_msg ON first_msg.id=q.ref AND first_msg.account_id=q.account
       AND first_msg.organization_id=q.org AND first_msg.conversation_id=x.conversation
     WHERE x.building=q.building AND x.room=q.area AND x.checked_at>now()-interval '45 minutes'
   ), lines AS (
     SELECT m.id,m.direction,m.body,m.msg_type,m.media_url,coalesce(m.sent_at,m.created_at) AS at_time,
        CASE WHEN m.direction='in' THEN array_position(q.source_ids,m.id) END AS idx,room.code,room.room AS room_name
     FROM room JOIN public.zalo_messages m ON m.organization_id=q.org AND m.account_id=q.account AND m.conversation_id=room.conversation
     WHERE m.hidden_at IS NULL AND ((m.msg_type='text' AND length(btrim(m.body))>0) OR
       (m.direction='in' AND m.msg_type IN ('image','voice','video') AND m.id=ANY(q.source_ids)))
       AND coalesce(m.status,'') NOT IN ('failed','deleted','recalled','revoked')
       AND coalesce(m.sent_at,m.created_at) BETWEEN room.valid_from AND now()
       AND (m.id=ANY(q.source_ids) OR coalesce(m.sent_at,m.created_at)>=now()-interval '7 days')
     ORDER BY (m.id=ANY(q.source_ids)) DESC,at_time DESC,m.id DESC LIMIT 36
   )
   SELECT jsonb_agg(jsonb_build_object('i',coalesce(idx,0),'thread',1,'side',direction,
     'time',to_char(at_time AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI'),
     'building',code,'room',room_name,'kind',msg_type,'url',CASE WHEN msg_type<>'text' THEN media_url END,
     'body',left(coalesce(body,''),1400)) ORDER BY at_time,id)
   INTO payload FROM lines HAVING bool_or(idx IS NOT NULL AND direction='in');
   SELECT coalesce(jsonb_agg(j.title),'[]'::jsonb) INTO jobs FROM
     (SELECT title FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor AND system_close_reason IS NULL
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') ORDER BY created_at DESC LIMIT 100) j;
   IF payload IS NOT NULL THEN payload:=jsonb_build_object('messages',payload,'existing',jobs); END IF;
 END IF;
 IF payload IS NULL THEN
   IF q.kind='zalo' AND q.building IS NOT NULL THEN
     -- Đợi đồng bộ lại khi danh bạ tạm thời quá hạn.
     IF NOT EXISTS(SELECT 1 FROM app_private.work_ai_zalo_rooms x WHERE x.org=q.org AND x.account=q.account
       AND x.binding=q.binding AND x.checked_at>now()-interval '45 minutes') THEN
       UPDATE app_private.work_ai_queue SET state='pending',lease=NULL,available_at=now()+interval '15 minutes' WHERE id=q.id;
       RETURN NULL;
     END IF;
   END IF;
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=q.id;
   RETURN NULL;
 END IF;
 UPDATE app_private.work_ai_queue SET state='running',lease=token,attempts=attempts+1,
    available_at=now()+interval '3 minutes',metrics=CASE WHEN q.kind='day' THEN payload END WHERE id=q.id;
 RETURN jsonb_build_object('id',q.id,'lease',token,'kind',q.kind,'input',payload);
END $function$;

CREATE OR REPLACE FUNCTION public.work_ai_finish_v1(p_id uuid, p_lease uuid, p_reply jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 q app_private.work_ai_queue%ROWTYPE; res jsonb:=p_reply->'result'; d jsonb; src uuid; t text; answer jsonb;
 ok boolean:=false; m text:=left(coalesce(p_reply->>'model','unavailable'),180); why text;
 missed int[]; media_n int;
BEGIN
 SELECT * INTO q FROM app_private.work_ai_queue WHERE id=p_id AND state='running' AND lease=p_lease AND available_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT app_private.work_ai_eligible_v1(q) THEN
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=p_id;
   RETURN false;
 END IF;
 IF q.kind='zalo' THEN
   SELECT count(*),coalesce(array_agg(array_position(q.source_ids,z.id)) FILTER (
     WHERE (res->'unreadable') @> jsonb_build_array(array_position(q.source_ids,z.id))),'{}'::int[])
   INTO media_n,missed FROM public.zalo_messages z
   WHERE z.id=ANY(q.source_ids) AND z.account_id=q.account AND z.organization_id=q.org
     AND z.msg_type IN ('image','voice','video') AND z.hidden_at IS NULL
     AND coalesce(z.status,'') NOT IN ('failed','recalled','deleted','revoked');
 END IF;
 IF q.kind='zalo' AND jsonb_typeof(res->'items')='array' AND jsonb_array_length(res->'items')<=50
    AND (media_n=0 OR jsonb_typeof(res->'unreadable')='array') THEN
   -- Một quản lý có thể có nhiều nick. So trùng trong cùng giao dịch giữa các lô đó.
   PERFORM pg_advisory_xact_lock(hashtextextended('ai_suggest:'||q.org||':'||q.actor,0));
   FOR d IN SELECT value FROM jsonb_array_elements(res->'items') LOOP
     IF coalesce(d->>'i','') !~ '^[1-9][0-9]?$' THEN CONTINUE; END IF;
     src:=q.source_ids[(d->>'i')::int]; t:=left(btrim(d->>'title'),160); why:=left(btrim(d->>'why'),240);
     IF src IS NULL OR coalesce(length(t),0)<3 OR coalesce(length(why),0)<2 THEN CONTINUE; END IF;
     IF (d->>'i')::int=ANY(missed) OR NOT app_private.work_ai_room_current_v1(q,src) THEN CONTINUE; END IF;
     IF EXISTS(SELECT 1 FROM app_private.work_ai_suggestions WHERE queued=q.id AND source=src) THEN CONTINUE; END IF;
     -- Mã tòa, phòng do CRM xác định. Không dùng câu trả lời của AI để giao tòa.
     SELECT left('['||h.name||' · '||q.area||'] '||t,160) INTO t FROM public.buildings h
       WHERE h.id=q.building AND h.organization_id=q.org;
     IF t IS NULL THEN CONTINUE; END IF;
     IF EXISTS (SELECT 1 FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') AND lower(btrim(title))=lower(t))
       OR EXISTS(SELECT 1 FROM app_private.work_ai_suggestions WHERE org=q.org AND actor=q.actor AND lower(title)=lower(t)
          AND (state='new' OR created_at>now()-interval '7 days')) THEN CONTINUE; END IF;
     INSERT INTO app_private.work_ai_suggestions(queued,org,actor,account,binding,source,title,reason)
      VALUES(q.id,q.org,q.actor,q.account,q.binding,src,t,why) ON CONFLICT DO NOTHING;
   END LOOP;
   answer:=jsonb_build_object('count',(SELECT count(*) FROM app_private.work_ai_suggestions WHERE queued=p_id),
       'media',media_n,'unreadable',cardinality(missed));
   ok:=true;
 ELSIF q.kind='reason' AND res->>'verdict' IN ('hop_ly','can_xem','khong_hop_ly') AND length(btrim(res->>'note')) BETWEEN 3 AND 900 THEN
   UPDATE public.job_deadline_changes SET ai_verdict=res->>'verdict',ai_note=res->>'note',ai_at=now(),ai_model=m,ai_prompt_version='work-reason-v1'
    WHERE id=q.ref AND organization_id=q.org AND actor_id=q.actor AND owner_decision IS NULL AND ai_verdict IS NULL
     AND status IN ('APPLIED','PENDING_OWNER');
   ok:=FOUND;
   answer:=jsonb_build_object('verdict',res->>'verdict');
 ELSIF q.kind IN ('photo','day') AND length(btrim(res->>'note')) BETWEEN 3 AND 900 AND
    ((q.kind='day' AND res->>'verdict' IN ('on_track','attention','insufficient'))
      OR (q.kind='photo' AND res->>'verdict' IN ('pass','redo','unclear'))) THEN
   answer:=jsonb_build_object('verdict',res->>'verdict','note',res->>'note','action',left(res->>'action',240));
   ok:=true;
 END IF;
 INSERT INTO public.ai_usage_logs(organization_id,user_id,provider,model,feature,status,prompt_tokens,completion_tokens,latency_ms)
 VALUES(q.org,q.actor,left(coalesce(p_reply->>'provider','unavailable'),50),m,'work_ai_'||q.kind,
   CASE WHEN ok THEN 'ok' ELSE 'upstream_error' END,coalesce((p_reply->>'prompt')::int,0),coalesce((p_reply->>'completion')::int,0),coalesce((p_reply->>'ms')::int,0));
 UPDATE app_private.work_ai_queue SET state=CASE WHEN ok THEN 'done' WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
   result=answer,model=m,reviewed_at=CASE WHEN ok THEN now() END,lease=NULL,
   -- attempts là số lượt vừa dùng. Chờ 5 phút, 1 giờ rồi 4 giờ để nguồn AI trục trặc cả buổi vẫn còn lượt.
   available_at=now()+CASE attempts WHEN 1 THEN interval '5 minutes' WHEN 2 THEN interval '1 hour' ELSE interval '4 hours' END
   WHERE id=p_id;
 RETURN ok;
END $function$;

CREATE OR REPLACE FUNCTION public.work_ai_board_v1(p_org uuid, p_day date, p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE u uuid:=auth.uid(); own boolean; lo date:=p_day-p_days+1; cfg app_private.work_ai_settings%ROWTYPE;
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 31 OR p_day IS NULL OR p_day>public.org_today_v1(p_org) THEN
   RAISE EXCEPTION 'Khoảng ngày không hợp lệ.' USING ERRCODE='22023';
 END IF;
 own:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
 RETURN jsonb_build_object('owner',own,'revision',coalesce(cfg.revision,0),
  'settings',jsonb_build_object('zalo',coalesce(cfg.zalo,false),'photos',coalesce(cfg.photos,false),'timeline',coalesce(cfg.timeline,false)),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'name',z.name,'status',z.status,'manager',a.manager,'mine',coalesce(a.manager=u,false))
    ORDER BY z.name,z.id) FROM public.zalo_accounts z LEFT JOIN app_private.work_ai_accounts a ON a.org=z.organization_id AND a.account=z.id
     WHERE z.organization_id=p_org AND (own OR a.manager=u)),'[]'::jsonb),
  'people',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',coalesce(p.full_name,'Thành viên')) ORDER BY p.full_name,m.user_id)
     FROM public.organization_memberships m LEFT JOIN public.profiles p ON p.id=m.user_id
     WHERE own AND m.organization_id=p_org AND m.status='ACTIVE'),'[]'::jsonb),
  'buildings',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name)
     FROM public.buildings b WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT app_private.building_excluded_v1(b.id)
       AND b.id IN (SELECT public.accessible_building_ids())),'[]'::jsonb),
  'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'kind',x.kind,'name',p.full_name,'actor',x.actor,'day',x.work_day,
    'building',h.name,'area',x.area,'state',x.state,'answer',x.result,'metrics',x.metrics,'feedback',x.feedback,'redo',x.redo_job,
    'image',CASE WHEN x.kind='photo' AND x.state='done' THEN ph.storage_path END) ORDER BY x.work_day DESC,x.queued_at DESC,x.id)
    FROM app_private.work_ai_queue x LEFT JOIN public.profiles p ON p.id=x.actor
    LEFT JOIN public.buildings h ON h.id=x.building AND h.organization_id=x.org
    LEFT JOIN public.inspection_photos ph ON ph.id=x.ref AND ph.organization_id=x.org AND x.kind='photo'
    WHERE x.org=p_org AND x.work_day BETWEEN lo AND p_day AND (own OR x.actor=u) AND x.state<>'cancelled' AND x.kind<>'reason'
     AND (x.kind<>'photo' OR (own OR app_private.duty_can_view_v1(u,x.building)))
     AND (x.kind<>'zalo' OR EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.binding=x.binding AND a.manager=x.actor))
    ),'[]'::jsonb),
  'suggestions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'account',z.name,'source_day',public.vn_local_date(coalesce(msg.sent_at,msg.created_at)),
      'building_id',q.building,'room',q.area,'source_kind',msg.msg_type,
      'title',s.title,'reason',s.reason,'state',s.state,'job',s.job) ORDER BY s.created_at DESC)
     FROM app_private.work_ai_suggestions s JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
     JOIN public.zalo_accounts z ON z.id=s.account AND z.organization_id=s.org
     JOIN public.zalo_messages msg ON msg.id=s.source AND msg.account_id=s.account AND msg.organization_id=s.org
     JOIN app_private.work_ai_queue q ON q.id=s.queued AND q.org=s.org
     WHERE s.org=p_org AND s.actor=u AND (s.state='new' OR q.work_day BETWEEN lo AND p_day)
       AND (s.state<>'new' OR q.building IS NULL OR app_private.work_ai_room_current_v1(q,s.source))
       AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','recalled','deleted','revoked')),'[]'::jsonb),
  'stats',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM (
    SELECT s.state,coalesce(s.dismiss_reason,'') reason,count(*) n FROM app_private.work_ai_suggestions s
      JOIN app_private.work_ai_queue q ON q.org=s.org AND q.id=s.queued
      WHERE own AND s.org=p_org AND q.work_day BETWEEN lo AND p_day GROUP BY 1,2) v),'[]'::jsonb)
 );
END $function$;

CREATE OR REPLACE FUNCTION public.work_ai_unread_v1(p_org uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT count(*)::int FROM app_private.work_ai_suggestions s
  JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
  JOIN public.zalo_messages m ON m.id=s.source AND m.organization_id=s.org AND m.account_id=s.account
  JOIN app_private.work_ai_queue q ON q.id=s.queued AND q.org=s.org
 WHERE (q.building IS NULL OR app_private.work_ai_room_current_v1(q,s.source))
  AND auth.uid() IS NOT NULL AND s.org=p_org AND s.actor=auth.uid() AND s.state='new'
  AND p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,auth.uid())
  AND m.hidden_at IS NULL AND coalesce(m.status,'') NOT IN ('failed','recalled','revoked','deleted')
$fn$;

CREATE OR REPLACE FUNCTION public.work_ai_action_v1(p_org uuid,p_action text,p_options jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 u uuid:=auth.uid(); owner_ok boolean; today date:=public.org_today_v1(p_org); d date:=coalesce((p_options->>'day')::date,today);
 account_id_arg uuid:=(p_options->>'account')::uuid; manager_arg uuid:=(p_options->>'manager')::uuid;
 id_arg uuid:=(p_options->>'id')::uuid; cnt int; cfg app_private.work_ai_settings%ROWTYPE;
 s app_private.work_ai_suggestions%ROWTYPE; q app_private.work_ai_queue%ROWTYPE; j uuid;
 why text:=nullif(btrim(p_options->>'reason'),''); bld uuid:=(p_options->>'building')::uuid; due date;
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 owner_ok:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 IF NOT owner_ok AND p_action NOT IN ('zalo','create','confirmed','resolved','ignored','day','retry_zalo') THEN
   RAISE EXCEPTION 'Chỉ chủ công ty.' USING ERRCODE='42501';
 END IF;
 IF p_action IN ('settings','assign') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('work_ai_settings:'||p_org,0));
   SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org FOR UPDATE;
   IF coalesce(cfg.revision,0) IS DISTINCT FROM (p_options->>'revision')::bigint THEN
     RAISE EXCEPTION 'Cài đặt đã thay đổi. Mở lại màn hình.' USING ERRCODE='PT409';
   END IF;
   IF p_action='settings' THEN
     IF NOT (p_options ?& ARRAY['timeline','photos','zalo']) THEN RAISE EXCEPTION 'Thiếu lựa chọn' USING ERRCODE='22023'; END IF;
     INSERT INTO app_private.work_ai_settings AS w(org,timeline,photos,zalo,changed_by)
       VALUES(p_org,(p_options->>'timeline')::boolean,(p_options->>'photos')::boolean,(p_options->>'zalo')::boolean,u)
       ON CONFLICT (org) DO UPDATE SET timeline=excluded.timeline,photos=excluded.photos,zalo=excluded.zalo,
        changed_at=now(),changed_by=u,revision=w.revision+1 RETURNING * INTO cfg;
   ELSE
     PERFORM 1 FROM public.zalo_accounts z WHERE z.id=account_id_arg AND z.organization_id=p_org FOR SHARE;
     IF NOT FOUND OR (manager_arg IS NOT NULL AND NOT coalesce(app_private.org_active_member_v1(p_org,manager_arg),false)) THEN
       RAISE EXCEPTION 'Không tìm thấy nick hoặc người nhận hợp lệ.' USING ERRCODE='42501';
     END IF;
     IF manager_arg IS NULL THEN
       DELETE FROM app_private.work_ai_accounts WHERE org=p_org AND account=account_id_arg;
     ELSE
       INSERT INTO app_private.work_ai_accounts AS a(org,account,manager,changed_by)
        VALUES(p_org,account_id_arg,manager_arg,u) ON CONFLICT(account) DO UPDATE
        SET manager=excluded.manager,binding=gen_random_uuid(),changed_at=now(),changed_by=u
        WHERE a.org=excluded.org AND a.manager IS DISTINCT FROM excluded.manager;
     END IF;
     UPDATE app_private.work_ai_queue x SET state='cancelled',lease=NULL WHERE x.org=p_org AND x.account=account_id_arg
       AND state IN ('pending','running','failed') AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_accounts a
         WHERE a.org=p_org AND a.account=account_id_arg AND a.binding=x.binding);
     INSERT INTO app_private.work_ai_settings AS w(org,changed_by) VALUES(p_org,u)
      ON CONFLICT(org) DO UPDATE SET changed_at=now(),changed_by=u,revision=w.revision+1 RETURNING * INTO cfg;
   END IF;
   RETURN jsonb_build_object('ok',true,'revision',cfg.revision);
 ELSIF p_action IN ('zalo','day','photo') THEN
   IF d>today OR d<today-90 OR (p_action='day' AND d=today) THEN
     RAISE EXCEPTION 'Chọn ngày hợp lệ. Đánh giá cả ngày sau khi hết ngày.' USING ERRCODE='22023';
   END IF;
   SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
   IF NOT FOUND OR NOT (CASE p_action WHEN 'zalo' THEN cfg.zalo WHEN 'day' THEN cfg.timeline ELSE cfg.photos END) THEN
      RAISE EXCEPTION 'Chủ chưa bật tính năng này.' USING ERRCODE='42501';
   END IF;
   IF p_action='zalo' AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.manager=u)
     THEN RAISE EXCEPTION 'Chưa có nick công việc được giao.' USING ERRCODE='42501'; END IF;
   cnt:=app_private.work_ai_enqueue_v1(p_org,d,p_action,CASE WHEN p_action='zalo' OR NOT owner_ok THEN u ELSE NULL END);
   RETURN jsonb_build_object('ok',true,'added',cnt);
 ELSIF p_action IN ('create','confirmed','resolved','ignored') THEN
   SELECT x.* INTO s FROM app_private.work_ai_suggestions x JOIN app_private.work_ai_accounts a
     ON a.account=x.account AND a.manager=x.actor AND a.binding=x.binding AND a.org=x.org
     JOIN public.zalo_messages msg ON msg.id=x.source AND msg.organization_id=x.org AND msg.account_id=x.account
     WHERE x.org=p_org AND x.actor=u AND x.id=id_arg AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','deleted','revoked','recalled')
      FOR UPDATE OF x,a;
   IF NOT FOUND THEN RAISE EXCEPTION 'Gợi ý không còn thuộc bạn.' USING ERRCODE='42501'; END IF;
   IF s.state<>'new' THEN
     IF s.state='confirmed' AND p_action='confirmed' THEN
       RETURN jsonb_build_object('ok',true,'confirmed',true);
     END IF;
     IF s.state='created' AND p_action='create' THEN RETURN jsonb_build_object('ok',true,'job',s.job); END IF;
     RAISE EXCEPTION 'Gợi ý đã xử lý.' USING ERRCODE='PT409';
   END IF;
   SELECT * INTO STRICT q FROM app_private.work_ai_queue WHERE id=s.queued AND org=p_org AND actor=u AND kind='zalo';
   IF q.building IS NOT NULL AND (NOT app_private.work_ai_room_current_v1(q,s.source)
       OR (p_action='create' AND bld IS NOT NULL AND bld<>q.building)) THEN
     RAISE EXCEPTION 'Phòng hoặc tòa đã thay đổi. Tải lại gợi ý.' USING ERRCODE='PT409';
   END IF;
   -- Nhân viên đã tự tạo ở màn khác. Chỉ đổi gợi ý thuộc nick hiện tại, không sửa việc hay chấm công.
   IF p_action='confirmed' THEN
     UPDATE app_private.work_ai_suggestions SET state='confirmed',decided_at=now() WHERE id=s.id;
     RETURN jsonb_build_object('ok',true,'confirmed',true);
   END IF;
   IF p_action='ignored' AND coalesce(length(why),0) NOT BETWEEN 1 AND 300 THEN
     RAISE EXCEPTION 'Chọn lý do bỏ qua.' USING ERRCODE='22023';
   END IF;
   IF p_action='create' THEN
     IF q.building IS NOT NULL THEN bld:=q.building; END IF;
     IF bld IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.buildings h WHERE h.id=bld AND h.organization_id=p_org
          AND h.deleted_at IS NULL AND NOT app_private.building_excluded_v1(h.id) AND app_private.duty_can_view_v1(u,h.id))
       THEN RAISE EXCEPTION 'Toà không hợp lệ.' USING ERRCODE='42501'; END IF;
     IF NOT coalesce(public.is_super_admin() OR CASE WHEN bld IS NULL THEN public.can_access_org_entity('tasks','create')
         ELSE bld=ANY(app_private.buildings_for_v3('tasks.create')) END,false) THEN
       RAISE EXCEPTION 'Bạn chưa có quyền tạo việc.' USING ERRCODE='42501';
     END IF;
     PERFORM pg_advisory_xact_lock(hashtextextended('ai_suggest:'||p_org||':'||u,0));
     SELECT id INTO j FROM public.jobs WHERE organization_id=p_org AND assignee_id=u AND status='IN_PROGRESS'
       AND lower(btrim(title))=lower(s.title) AND building_id IS NOT DISTINCT FROM bld ORDER BY created_at DESC LIMIT 1;
     IF NOT FOUND THEN
       due:=app_private.org_next_workday_v1(p_org,today);
       INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,building_id,deadline)
        VALUES(u,p_org,s.title,u,bld,(due+time '23:59:59') AT TIME ZONE 'Asia/Ho_Chi_Minh') RETURNING id INTO j;
     END IF;
   END IF;
   UPDATE app_private.work_ai_suggestions SET state=CASE WHEN p_action='create' THEN 'created' ELSE p_action END,
     dismiss_reason=CASE WHEN p_action='ignored' THEN why END,job=j,decided_at=now() WHERE id=s.id;
   RETURN jsonb_build_object('ok',true,'job',j);
 ELSIF p_action='retry_zalo' THEN
   SELECT * INTO q FROM app_private.work_ai_queue WHERE id=id_arg AND org=p_org AND actor=u AND kind='zalo' FOR UPDATE;
   IF NOT FOUND OR NOT app_private.work_ai_eligible_v1(q) THEN
     RAISE EXCEPTION 'Lượt đọc không thuộc bạn.' USING ERRCODE='42501';
   END IF;
   IF q.state='failed' OR (q.state='done' AND (q.result->>'unreadable')::int>0) THEN
     UPDATE app_private.work_ai_queue SET state='pending',attempts=0,available_at=now(),result=NULL WHERE id=q.id;
     RETURN jsonb_build_object('ok',true,'added',1);
   END IF;
   RAISE EXCEPTION 'Lượt đọc đã thay đổi.' USING ERRCODE='PT409';
 ELSIF p_action IN ('agree','wrong','redo','retry') THEN
   SELECT * INTO q FROM app_private.work_ai_queue WHERE id=id_arg AND org=p_org FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy lượt đánh giá' USING ERRCODE='42501'; END IF;
   IF p_action='retry' AND q.state='failed' AND app_private.work_ai_eligible_v1(q) THEN
     UPDATE app_private.work_ai_queue SET state='pending',attempts=0,available_at=now() WHERE id=q.id;
   ELSIF q.state='done' AND q.kind='photo' AND p_action IN ('agree','wrong') THEN
     UPDATE app_private.work_ai_queue SET feedback=p_action,feedback_by=u WHERE id=q.id;
   ELSIF q.state='done' AND q.kind='photo' AND p_action='redo' AND q.result->>'verdict'='redo' AND q.feedback IS DISTINCT FROM 'wrong' THEN
     IF q.redo_job IS NOT NULL THEN RETURN jsonb_build_object('ok',true,'job',q.redo_job); END IF;
     IF NOT coalesce(app_private.org_active_member_v1(p_org,q.actor) AND app_private.duty_can_view_v1(q.actor,q.building)
       AND NOT app_private.building_excluded_v1(q.building) AND (public.is_super_admin() OR q.building=ANY(app_private.buildings_for_v3('tasks.create'))),false)
       THEN RAISE EXCEPTION 'Kiểm lại quyền giao việc ở toà này.' USING ERRCODE='42501'; END IF;
     due:=app_private.org_next_workday_v1(p_org,today);
     INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,building_id,deadline,description)
       VALUES(u,p_org,'Kiểm tra lại khu vực '||left(q.area,65),q.actor,q.building,
         (due+time '23:59:59') AT TIME ZONE 'Asia/Ho_Chi_Minh',q.result->>'note') RETURNING id INTO j;
     INSERT INTO public.job_sources(organization_id,source_type,source_key,source_ref_id,job_id,state)
       VALUES(p_org,'AI_REDO','review:'||q.id,q.id,j,'OPEN');
     UPDATE app_private.work_ai_queue SET redo_job=j WHERE id=q.id;
   ELSE RAISE EXCEPTION 'Lượt đánh giá đã đổi.' USING ERRCODE='PT409';
   END IF;
   RETURN jsonb_build_object('ok',true,'job',j);
 END IF;
 RAISE EXCEPTION 'Thao tác không hợp lệ.' USING ERRCODE='22023';
END $fn$;

NOTIFY pgrst,'reload schema';
