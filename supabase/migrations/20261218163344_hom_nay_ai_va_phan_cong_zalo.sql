-- YC-28/34/44. Chỉ phân tích, không thay kết quả kiểm tra, công, lương hay tự gửi tin.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.work_ai_settings (
 org uuid PRIMARY KEY REFERENCES public.organizations(id),
 timeline boolean NOT NULL DEFAULT false,
 photos boolean NOT NULL DEFAULT false,
 zalo boolean NOT NULL DEFAULT false,
 revision bigint NOT NULL DEFAULT 1,
 changed_by uuid NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_private.work_ai_accounts (
 account uuid PRIMARY KEY REFERENCES public.zalo_accounts(id) ON DELETE CASCADE,
 org uuid NOT NULL REFERENCES public.organizations(id),
 manager uuid NOT NULL REFERENCES auth.users(id),
 binding uuid NOT NULL DEFAULT gen_random_uuid(),
 changed_by uuid NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_ai_account_owner ON app_private.work_ai_accounts(org,manager);
CREATE TABLE IF NOT EXISTS app_private.work_ai_queue (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org uuid NOT NULL REFERENCES public.organizations(id),
 actor uuid NOT NULL REFERENCES auth.users(id), kind text NOT NULL CHECK (kind IN ('day','photo','zalo')),
 work_day date NOT NULL, ref uuid NOT NULL, building uuid, area text, account uuid, binding uuid,
 source_ids uuid[] NOT NULL DEFAULT '{}', queued_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','done','failed','cancelled')),
 available_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
 lease uuid, result jsonb, metrics jsonb, model text, reviewed_at timestamptz,
 feedback text CHECK (feedback IN ('agree','wrong')), feedback_by uuid, redo_job uuid,
 UNIQUE (org,kind,ref,work_day)
);
CREATE INDEX IF NOT EXISTS work_ai_queue_ready ON app_private.work_ai_queue(available_at,queued_at) WHERE state IN ('pending','running');
CREATE INDEX IF NOT EXISTS work_ai_queue_member ON app_private.work_ai_queue(org,actor,work_day);
-- Lưu mã tin đã xếp thay vì sao chép lịch sử chat. Tin đến muộn có thể xếp tiếp ở lượt kế.
CREATE TABLE IF NOT EXISTS app_private.work_ai_seen (
 org uuid NOT NULL, account uuid NOT NULL, message_id uuid PRIMARY KEY,
 queued uuid NOT NULL REFERENCES app_private.work_ai_queue(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS app_private.work_ai_suggestions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), queued uuid NOT NULL REFERENCES app_private.work_ai_queue(id) ON DELETE CASCADE,
 org uuid NOT NULL, actor uuid NOT NULL, account uuid NOT NULL, binding uuid NOT NULL, source uuid NOT NULL,
 title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 160), reason text NOT NULL,
 state text NOT NULL DEFAULT 'new' CHECK(state IN ('new','created','resolved','ignored')),
 dismiss_reason text, job uuid, created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz,
 UNIQUE(org,source,title)
);
CREATE INDEX IF NOT EXISTS work_ai_suggestion_owner ON app_private.work_ai_suggestions(org,actor,state);
CREATE TABLE IF NOT EXISTS app_private.work_ai_dispatch (
 nonce uuid PRIMARY KEY DEFAULT gen_random_uuid(), expires timestamptz NOT NULL
);
ALTER TABLE app_private.work_ai_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.work_ai_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.work_ai_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.work_ai_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.work_ai_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.work_ai_dispatch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_ai_settings,app_private.work_ai_accounts,app_private.work_ai_queue,
 app_private.work_ai_seen,app_private.work_ai_suggestions,app_private.work_ai_dispatch FROM PUBLIC,anon,authenticated,service_role;

-- Lớp này chỉ thu hẹp quyền Chat Zalo sẵn có. Gán nick không tự cấp quyền Chat.
CREATE OR REPLACE FUNCTION app_private.work_ai_can_read_v1(p_org uuid,p_account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT NOT EXISTS (SELECT 1 FROM app_private.work_ai_accounts a WHERE a.account=p_account)
    OR (app_private.org_active_member_v1(p_org,auth.uid()) AND
      (app_private.ie_actor_is_company_owner_v1(p_org,auth.uid())
       OR EXISTS (SELECT 1 FROM app_private.work_ai_accounts a
                  WHERE a.org=p_org AND a.account=p_account AND a.manager=auth.uid())))
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_can_read_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.work_ai_can_read_v1(uuid,uuid) TO authenticated;
DROP POLICY IF EXISTS work_ai_account_scope ON public.zalo_accounts;
CREATE POLICY work_ai_account_scope ON public.zalo_accounts AS RESTRICTIVE FOR SELECT TO authenticated
 USING(app_private.work_ai_can_read_v1(organization_id,id));
DROP POLICY IF EXISTS work_ai_conversation_scope ON public.zalo_conversations;
CREATE POLICY work_ai_conversation_scope ON public.zalo_conversations AS RESTRICTIVE FOR SELECT TO authenticated
 USING(app_private.work_ai_can_read_v1(organization_id,account_id));
DROP POLICY IF EXISTS work_ai_message_scope ON public.zalo_messages;
CREATE POLICY work_ai_message_scope ON public.zalo_messages AS RESTRICTIVE FOR SELECT TO authenticated
 USING(app_private.work_ai_can_read_v1(organization_id,account_id));

-- Sự kiện ngày chỉ gồm giờ và loại nghiệp vụ, không gửi tiền, GPS hay tên khách.
CREATE OR REPLACE FUNCTION app_private.work_ai_day_v1(p_org uuid,p_actor uuid,p_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 WITH bounds AS (
  SELECT p_day::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' lo,
    (p_day+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' hi
 ), points AS (
  SELECT e->>'kind' k, (e->>'at')::timestamptz ts
  FROM jsonb_array_elements(app_private.staff_day_events_v1(p_actor,p_day,ARRAY(
     SELECT b.id FROM public.buildings b WHERE b.organization_id=p_org AND b.deleted_at IS NULL
   ))) e WHERE e->>'kind' IN ('session_open','session_photos','session_done','job_done','payment')
  UNION ALL
  SELECT 'crm_'||a.table_name,a.occurred_at FROM public.staff_activity_events a,bounds
   WHERE a.organization_id=p_org AND a.actor_id=p_actor AND NOT a.indirect AND a.occurred_at>=lo AND a.occurred_at<hi
 ), minutes AS (
   SELECT DISTINCT k,to_char(ts AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') t FROM points,bounds WHERE ts>=lo AND ts<hi
 ), day_jobs AS (
   SELECT j.status='COMPLETED' AND j.completion_time<hi AS finished,j.priority='URGENT' urgent
    FROM public.jobs j,bounds WHERE j.organization_id=p_org AND j.assignee_id=p_actor AND j.deadline>=lo AND j.deadline<hi
     AND j.held_reason IS NULL AND j.system_close_reason IS NULL AND j.created_at<hi
 )
 SELECT jsonb_build_object('day',p_day,'working',app_private.org_is_workday_v1(p_org,p_day),
   'leave',app_private.staff_on_leave_v1(p_actor,p_day),
   'plan',coalesce((SELECT jsonb_agg(jsonb_build_object('minute',r.first_min,'times',r.times,'gap',r.gap,'urgent',r.urgent) ORDER BY r.first_min) FROM app_private.day_plans r WHERE r.organization_id=p_org AND r.assignee=p_actor AND app_private.day_due_v1(r,p_day)),'[]'::jsonb),
   'due',(SELECT count(*) FROM day_jobs),'done',(SELECT count(*) FROM day_jobs WHERE finished),
   'urgent',(SELECT count(*) FROM day_jobs WHERE urgent),
   'events',coalesce((SELECT jsonb_agg(jsonb_build_array(t,k) ORDER BY t,k) FROM minutes),'[]'::jsonb))
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_day_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;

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
 IF cfg.zalo AND p_mode IN ('zalo','night') THEN
   FOR b IN SELECT a.* FROM app_private.work_ai_accounts a JOIN public.zalo_accounts z ON z.id=a.account AND z.organization_id=a.org
     WHERE a.org=p_org AND (p_actor IS NULL OR a.manager=p_actor) AND app_private.org_active_member_v1(a.org,a.manager)
     ORDER BY a.account FOR UPDATE OF a LOOP
     FOR grp IN
       WITH lines AS (
        SELECT m.id,m.conversation_id,m.sent_at,
          row_number() OVER(ORDER BY m.conversation_id,m.sent_at,m.id) rn
        FROM public.zalo_messages m JOIN public.zalo_conversations c ON c.id=m.conversation_id
          AND c.account_id=m.account_id AND c.organization_id=m.organization_id
        WHERE m.organization_id=p_org AND m.account_id=b.account AND m.hidden_at IS NULL
          AND m.sent_at>=lo AND m.sent_at<hi AND m.sent_at<=now()
          AND m.msg_type='text' AND length(btrim(m.body))>0 AND coalesce(m.status,'') NOT IN ('failed','recalled','deleted','revoked')
          AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_seen x WHERE x.message_id=m.id)
       )
       SELECT array_agg(id ORDER BY rn) ids FROM lines GROUP BY (rn-1)/25
     LOOP
       INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,account,binding,source_ids)
         VALUES(p_org,b.manager,'zalo',grp.ids[1],p_day,b.account,b.binding,grp.ids) RETURNING id INTO qid;
       INSERT INTO app_private.work_ai_seen(org,account,message_id,queued)
         SELECT p_org,b.account,unnest(grp.ids),qid;
       n:=n+1;
     END LOOP;
   END LOOP;
 END IF;
 RETURN n;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_enqueue_v1(uuid,date,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Sau khi đổi người phụ trách không được trả kết quả vào hộp người cũ.
CREATE OR REPLACE FUNCTION app_private.work_ai_eligible_v1(q app_private.work_ai_queue)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT coalesce(app_private.org_active_member_v1(q.org,q.actor) AND EXISTS(
    SELECT 1 FROM app_private.work_ai_settings s WHERE s.org=q.org AND
     CASE q.kind WHEN 'day' THEN s.timeline WHEN 'photo' THEN s.photos
      WHEN 'zalo' THEN s.zalo AND EXISTS(SELECT 1 FROM app_private.work_ai_accounts a
        JOIN public.zalo_accounts z ON z.id=a.account AND z.organization_id=a.org
        WHERE a.account=q.account AND a.org=q.org AND a.manager=q.actor AND a.binding=q.binding)
      ELSE false END),false)
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_eligible_v1(app_private.work_ai_queue) FROM PUBLIC,anon,authenticated,service_role;

-- Worker nhận một lần, một việc. Không có API tuỳ chọn công ty, truy vấn SQL hay địa chỉ ảnh.
CREATE OR REPLACE FUNCTION public.work_ai_claim_v1(p_nonce uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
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
 IF q.kind='day' THEN
   payload:=app_private.work_ai_day_v1(q.org,q.actor,q.work_day);
 ELSIF q.kind='photo' THEN
   SELECT jsonb_build_object('path',p.storage_path,'user',s.user_id,'session',s.id,'area',p.slot) INTO payload
    FROM public.inspection_photos p JOIN public.inspection_sessions s ON s.id=p.session_id AND s.organization_id=p.organization_id
    WHERE p.id=q.ref AND p.organization_id=q.org AND s.user_id=q.actor AND s.type='FULL' AND s.status='passed'
      AND s.building_id=q.building AND p.slot=q.area;
 ELSE
   SELECT jsonb_agg(jsonb_build_object('i',array_position(q.source_ids,m.id),'thread',t.thread_no,
       'side',m.direction,'time',to_char(m.sent_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI'),'body',m.body)
       ORDER BY m.conversation_id,m.sent_at,m.id) INTO payload
   FROM public.zalo_messages m JOIN (
     SELECT id,dense_rank() OVER (ORDER BY conversation_id) thread_no FROM public.zalo_messages
     WHERE organization_id=q.org AND account_id=q.account AND id=ANY(q.source_ids)
   ) t ON t.id=m.id JOIN public.zalo_conversations c ON c.id=m.conversation_id AND c.account_id=m.account_id AND c.organization_id=m.organization_id
    WHERE m.organization_id=q.org AND m.account_id=q.account AND m.hidden_at IS NULL AND m.msg_type='text'
      AND coalesce(m.status,'') NOT IN ('failed','deleted','recalled','revoked');
   SELECT coalesce(jsonb_agg(j.title),'[]'::jsonb) INTO jobs FROM
     (SELECT title FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor AND system_close_reason IS NULL
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') ORDER BY created_at DESC LIMIT 100) j;
   IF payload IS NOT NULL THEN payload:=jsonb_build_object('messages',payload,'existing',jobs); END IF;
 END IF;
 IF payload IS NULL THEN
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=q.id;
   RETURN NULL;
 END IF;
 UPDATE app_private.work_ai_queue SET state='running',lease=token,attempts=attempts+1,
    available_at=now()+interval '3 minutes',metrics=CASE WHEN q.kind='day' THEN payload END WHERE id=q.id;
 RETURN jsonb_build_object('id',q.id,'lease',token,'kind',q.kind,'input',payload);
END $fn$;
REVOKE ALL ON FUNCTION public.work_ai_claim_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_claim_v1(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.work_ai_finish_v1(p_id uuid,p_lease uuid,p_reply jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 q app_private.work_ai_queue%ROWTYPE; res jsonb:=p_reply->'result'; d jsonb; src uuid; t text; answer jsonb;
 ok boolean:=false; m text:=left(coalesce(p_reply->>'model','unavailable'),180); why text;
BEGIN
 SELECT * INTO q FROM app_private.work_ai_queue WHERE id=p_id AND state='running' AND lease=p_lease AND available_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT app_private.work_ai_eligible_v1(q) THEN
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=p_id;
   RETURN false;
 END IF;
 IF q.kind='zalo' AND jsonb_typeof(res->'items')='array' AND jsonb_array_length(res->'items')<=50 THEN
   -- Một quản lý có thể có nhiều nick. So trùng trong cùng giao dịch giữa các lô đó.
   PERFORM pg_advisory_xact_lock(hashtextextended('ai_suggest:'||q.org||':'||q.actor,0));
   FOR d IN SELECT value FROM jsonb_array_elements(res->'items') LOOP
     IF coalesce(d->>'i','') !~ '^[1-9][0-9]?$' THEN CONTINUE; END IF;
     src:=q.source_ids[(d->>'i')::int]; t:=left(btrim(d->>'title'),160); why:=left(btrim(d->>'why'),240);
     IF src IS NULL OR coalesce(length(t),0)<3 OR coalesce(length(why),0)<2 THEN CONTINUE; END IF;
     IF NOT EXISTS(SELECT 1 FROM public.zalo_messages WHERE id=src AND account_id=q.account AND organization_id=q.org
         AND hidden_at IS NULL AND coalesce(status,'') NOT IN ('failed','deleted','recalled','revoked')) THEN CONTINUE; END IF;
     IF EXISTS (SELECT 1 FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') AND lower(btrim(title))=lower(t))
       OR EXISTS(SELECT 1 FROM app_private.work_ai_suggestions WHERE org=q.org AND actor=q.actor AND lower(title)=lower(t)
          AND (state='new' OR created_at>now()-interval '7 days')) THEN CONTINUE; END IF;
     INSERT INTO app_private.work_ai_suggestions(queued,org,actor,account,binding,source,title,reason)
      VALUES(q.id,q.org,q.actor,q.account,q.binding,src,t,why) ON CONFLICT DO NOTHING;
   END LOOP;
   answer:=jsonb_build_object('count',(SELECT count(*) FROM app_private.work_ai_suggestions WHERE queued=p_id));
   ok:=true;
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
   available_at=now()+(interval '5 minutes'*attempts) WHERE id=p_id;
 RETURN ok;
END $fn$;
REVOKE ALL ON FUNCTION public.work_ai_finish_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_finish_v1(uuid,uuid,jsonb) TO service_role;

-- Tách khỏi Hermes. Mã ngẫu nhiên chỉ có giá trị cho đúng một lần nhận, hết hạn sau 90 giây.
CREATE OR REPLACE FUNCTION app_private.work_ai_tick_v1()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 local_now timestamp:=now() AT TIME ZONE 'Asia/Ho_Chi_Minh'; cfg record; ticket uuid; n int;
BEGIN
 IF to_regclass('test_env.danh_dau') IS NOT NULL OR NOT pg_try_advisory_xact_lock(hashtextextended('work_ai_tick',0)) THEN RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM app_private.work_ai_settings WHERE timeline OR photos OR zalo) THEN RETURN; END IF;
 DELETE FROM app_private.work_ai_dispatch WHERE expires<=now();
 UPDATE app_private.work_ai_queue SET state='failed',lease=NULL WHERE state='running' AND attempts>=4 AND available_at<=now();
 IF extract(minute FROM local_now)::int % 15 = 0 THEN
   FOR cfg IN SELECT * FROM app_private.work_ai_settings WHERE timeline OR photos OR zalo LOOP
     BEGIN
       IF cfg.photos THEN PERFORM app_private.work_ai_enqueue_v1(cfg.org,local_now::date,'photo'); END IF;
       IF local_now::time>=time '01:00' AND local_now::time<time '06:00' THEN
         PERFORM app_private.work_ai_enqueue_v1(cfg.org,local_now::date-1,'night');
       END IF;
     EXCEPTION WHEN OTHERS THEN
       PERFORM app_private.job_autogen_log_error_v1(cfg.org,'WORK_AI',now(),SQLSTATE,'Lỗi xếp hàng đánh giá',NULL);
     END;
   END LOOP;
 END IF;
 SELECT count(*) INTO n FROM (SELECT 1 FROM app_private.work_ai_queue x
   WHERE x.state IN ('pending','running') AND x.available_at<=now() AND x.attempts<4
     AND app_private.work_ai_eligible_v1(x)
     AND (SELECT count(*) FROM public.ai_usage_logs l WHERE l.organization_id=x.org AND l.feature='work_ai_'||x.kind
       AND l.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        < CASE x.kind WHEN 'photo' THEN 200 WHEN 'day' THEN 60 ELSE 240 END LIMIT 3) ready;
 FOR i IN 1..n LOOP
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '90 seconds') RETURNING nonce INTO ticket;
   PERFORM net.http_post(url:='https://tryymsxyyckgbrmmvozx.supabase.co/functions/v1/ai-review-worker',
     headers:=jsonb_build_object('Content-Type','application/json','x-work-dispatch',ticket::text),
     body:='{}'::jsonb,timeout_milliseconds:=60000);
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_tick_v1() FROM PUBLIC,anon,authenticated,service_role;
DO $cron$
BEGIN
 IF to_regclass('test_env.danh_dau') IS NULL THEN
   PERFORM cron.schedule('work-ai-dispatch','* * * * *','SELECT app_private.work_ai_tick_v1()');
 END IF;
END $cron$;

-- Ba thao tác trên gợi ý đều phải do chính người được gán chọn.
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
 IF NOT owner_ok AND p_action NOT IN ('zalo','create','resolved','ignored','day') THEN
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
 ELSIF p_action IN ('create','resolved','ignored') THEN
   SELECT x.* INTO s FROM app_private.work_ai_suggestions x JOIN app_private.work_ai_accounts a
     ON a.account=x.account AND a.manager=x.actor AND a.binding=x.binding AND a.org=x.org
     JOIN public.zalo_messages msg ON msg.id=x.source AND msg.organization_id=x.org AND msg.account_id=x.account
     WHERE x.org=p_org AND x.actor=u AND x.id=id_arg AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','deleted','revoked','recalled')
      FOR UPDATE OF x,a;
   IF NOT FOUND THEN RAISE EXCEPTION 'Gợi ý không còn thuộc bạn.' USING ERRCODE='42501'; END IF;
   IF s.state<>'new' THEN
     IF s.state='created' AND p_action='create' THEN RETURN jsonb_build_object('ok',true,'job',s.job); END IF;
     RAISE EXCEPTION 'Gợi ý đã xử lý.' USING ERRCODE='PT409';
   END IF;
   IF p_action='ignored' AND coalesce(length(why),0) NOT BETWEEN 1 AND 300 THEN
     RAISE EXCEPTION 'Chọn lý do bỏ qua.' USING ERRCODE='22023';
   END IF;
   IF p_action='create' THEN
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
REVOKE ALL ON FUNCTION public.work_ai_action_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_action_v1(uuid,text,jsonb) TO authenticated;

-- Chủ xem báo cáo cả công ty và số lượng gợi ý. Nội dung gợi ý chỉ hiện với người được giao.
CREATE OR REPLACE FUNCTION public.work_ai_board_v1(p_org uuid,p_day date,p_days integer DEFAULT 7)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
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
    WHERE x.org=p_org AND x.work_day BETWEEN lo AND p_day AND (own OR x.actor=u) AND x.state<>'cancelled'
     AND (x.kind<>'photo' OR (own OR app_private.duty_can_view_v1(u,x.building)))
     AND (x.kind<>'zalo' OR EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.binding=x.binding AND a.manager=x.actor))
    ),'[]'::jsonb),
  'suggestions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'account',z.name,'source_day',q.work_day,
      'title',s.title,'reason',s.reason,'state',s.state,'job',s.job) ORDER BY s.created_at DESC)
     FROM app_private.work_ai_suggestions s JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
     JOIN public.zalo_accounts z ON z.id=s.account AND z.organization_id=s.org
     JOIN public.zalo_messages msg ON msg.id=s.source AND msg.account_id=s.account AND msg.organization_id=s.org
     JOIN app_private.work_ai_queue q ON q.id=s.queued AND q.org=s.org
     WHERE s.org=p_org AND s.actor=u AND (s.state='new' OR q.work_day BETWEEN lo AND p_day)
       AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','recalled','deleted','revoked')),'[]'::jsonb),
  'stats',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM (
    SELECT s.state,coalesce(s.dismiss_reason,'') reason,count(*) n FROM app_private.work_ai_suggestions s
      JOIN app_private.work_ai_queue q ON q.org=s.org AND q.id=s.queued
      WHERE own AND s.org=p_org AND q.work_day BETWEEN lo AND p_day GROUP BY 1,2) v),'[]'::jsonb)
 );
END $fn$;
REVOKE ALL ON FUNCTION public.work_ai_board_v1(uuid,date,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_board_v1(uuid,date,integer) TO authenticated;
-- Tải một con số trên Hôm nay. Nội dung tin và kết quả AI chỉ được mở ở màn chuyên biệt.
CREATE OR REPLACE FUNCTION public.work_ai_unread_v1(p_org uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT count(*)::int FROM app_private.work_ai_suggestions s
  JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
  JOIN public.zalo_messages m ON m.id=s.source AND m.organization_id=s.org AND m.account_id=s.account
 WHERE auth.uid() IS NOT NULL AND s.org=p_org AND s.actor=auth.uid() AND s.state='new'
  AND p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,auth.uid())
  AND m.hidden_at IS NULL AND coalesce(m.status,'') NOT IN ('failed','recalled','revoked','deleted')
$fn$;
REVOKE ALL ON FUNCTION public.work_ai_unread_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_unread_v1(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
