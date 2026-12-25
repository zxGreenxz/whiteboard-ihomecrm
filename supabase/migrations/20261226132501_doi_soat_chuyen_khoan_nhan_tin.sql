-- Nhận tin. Dữ liệu gốc chỉ giải mã ở Edge. Mọi công tắc giữ nguyên.
ALTER TABLE app_private.bank_transaction_events
  ADD COLUMN IF NOT EXISTS effective_at timestamptz,
  ADD COLUMN IF NOT EXISTS inspection boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS prepared bytea;
ALTER TABLE app_private.bank_source_mappings ADD COLUMN IF NOT EXISTS scanned_event_at timestamptz;
-- Giữ đúng tin đã chọn để sửa sổ trước cả lần chạy nền đầu tiên.
ALTER TABLE app_private.bank_source_mappings ADD COLUMN IF NOT EXISTS observation_id uuid;
CREATE INDEX IF NOT EXISTS bank_rec_parser ON app_private.bank_transaction_events(parser_rev,mapping_id)
  WHERE reason='disabled' OR parser_rev<1;
CREATE INDEX IF NOT EXISTS bank_rec_pending ON app_private.bank_transaction_events(source_id,effective_day)
  WHERE state IN ('queued','running','failed','unmapped','unknown');
CREATE INDEX IF NOT EXISTS bank_rec_inspecting ON app_private.bank_transaction_events(next_at)
  WHERE inspection AND NOT paused AND state IN ('queued','running');
CREATE INDEX IF NOT EXISTS bank_rec_first ON app_private.bank_transaction_events(mapping_id,effective_day) WHERE state='done';
CREATE UNIQUE INDEX IF NOT EXISTS bank_rec_map_requests ON app_private.bank_event_audit((detail->>'requestId'))
  WHERE action='reconcile_map';

CREATE OR REPLACE FUNCTION app_private.bank_rec_channel_v1(kind text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT CASE kind WHEN 'notification.received' THEN 'app' WHEN 'sms.received' THEN 'sms' WHEN 'email.received' THEN 'email' END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_org_v1(o uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS (SELECT FROM public.organizations g WHERE g.id=o AND g.status='ACTIVE'
    AND NOT coalesce(g.is_demo,false) AND NOT coalesce(g.id=ANY(public.sandbox_org_ids()),false))
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_enabled_source_v1(sid uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS (SELECT FROM app_private.bank_source_mappings m
    JOIN app_private.bank_settings cfg ON cfg.organization_id=m.organization_id AND cfg.enabled
    JOIN app_private.bank_event_sources s ON s.id=m.source_id AND s.enabled AND s.revoked_at IS NULL
      AND (s.organization_id IS NULL OR s.organization_id=m.organization_id)
    WHERE m.source_id=sid AND m.revoked_at IS NULL AND app_private.bank_rec_org_v1(m.organization_id))
$fn$;

-- Cùng nguồn có thể có nhiều kênh. Tính cả receiver được xác minh qua kênh khác
-- và quan sát đang xử lý (chưa ghi vào events). Không tách tập khi đếm đuôi trùng.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ambiguous_v1(sid uuid,bank text,suffix text,span tstzrange,proposed text,tag bytea)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  WITH evidence AS (
    SELECT y.tail4,y.account_tag FROM app_private.bank_transaction_events y
    WHERE y.source_id=sid AND y.bank_code=bank AND (y.effective_at IS NULL OR span @> y.effective_at)
    UNION ALL
    SELECT r.tail4,r.account_tag FROM app_private.bank_source_mappings m
    JOIN app_private.bank_receivers r ON r.id=m.receiver_id AND r.organization_id=m.organization_id
    WHERE m.source_id=sid AND m.revoked_at IS NULL AND m.valid && span AND r.bank_code=bank
    UNION ALL SELECT proposed,tag
  )
  SELECT count(DISTINCT y.account_tag)>1 OR count(DISTINCT y.tail4) FILTER(WHERE length(y.tail4)=4)>1
  FROM evidence y WHERE app_private.bank_rec_tail_v1(y.tail4,suffix)
$fn$;

-- Lô gồm cả ngày cuối. Khoảng hiệu lực ánh xạ không gồm cận trên.
CREATE OR REPLACE FUNCTION app_private.bank_rec_queue_v1(sid uuid,span tstzrange,batch uuid,inspect boolean,automatic boolean)
RETURNS integer LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE n integer;
BEGIN
  INSERT INTO app_private.bank_transaction_events AS e(event_id,source_id,channel,parser_rev,batch_id,inspection)
  SELECT raw.id,sid,app_private.bank_rec_channel_v1(raw.event_type),1,batch,inspect
  FROM app_private.bank_inbound_events raw
  LEFT JOIN app_private.bank_transaction_events old ON old.event_id=raw.id
  WHERE raw.source_id=sid AND raw.event_type<>'gateway.test'
    AND (span @> old.effective_at OR (old.effective_at IS NULL AND (span @> raw.occurred_at OR span @> raw.received_at)))
    AND (NOT automatic OR old.event_id IS NULL OR old.state IN ('unmapped','obsolete','unknown'))
    AND (NOT inspect OR old.tx_id IS NULL)
  ORDER BY raw.id
  ON CONFLICT(event_id) DO UPDATE SET batch_id=batch,inspection=inspect,state='queued',paused=false,
    next_at=clock_timestamp(),attempts=0,reason=NULL,prepared=NULL,ticket=NULL,ticket_until=NULL,lease=NULL,lease_until=NULL
  WHERE e.state NOT IN ('queued','running') AND (NOT inspect OR e.tx_id IS NULL)
    AND (NOT automatic OR e.state IN ('unmapped','obsolete','unknown'));
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END
$fn$;

-- Khóa chung cả khi chưa có dòng ánh xạ và khi hai công ty cùng khai một nguồn.
CREATE OR REPLACE FUNCTION public.bank_rec_map_v1(q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Asia/Ho_Chi_Minh' AS $fn$
DECLARE
  actor uuid:=auth.uid(); op text:=x->>'action'; sid uuid; o uuid; a uuid; rid uuid; mid uuid;
  b uuid:=gen_random_uuid(); span tstzrange; lo timestamptz; hi timestamptz; n integer:=0; single_ac boolean;
  src app_private.bank_event_sources; receiver app_private.bank_receivers; obs app_private.bank_transaction_events; m app_private.bank_source_mappings;
  prior app_private.bank_event_audit; result jsonb; fingerprint text:=encode(sha256(convert_to(x::text,'UTF8')),'hex');
  groups_in uuid[]; new_rev bigint; reason_code text:=x->>'reason';
BEGIN
  IF actor IS NULL OR public.is_super_admin() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  IF q IS NULL OR NOT (x ?& ARRAY['sourceId','action']) THEN RAISE invalid_parameter_value; END IF;
  sid:=(x->>'sourceId')::uuid;
  IF op IN ('inspect','requeue','pause','resume') THEN
    PERFORM app_private.bank_rec_input_v1(x,'{action,sourceId,from,to}','{batchId}');
    IF (op IN ('pause','resume'))<>(x ? 'batchId') THEN RAISE invalid_parameter_value; END IF;
    IF (x->>'to')::date < (x->>'from')::date OR (x->>'to')::date-(x->>'from')::date>89 THEN RAISE invalid_parameter_value; END IF;
    span:=tstzrange((x->>'from')::date, (x->>'to')::date+1,'[)');
  ELSIF op IN ('bind','close','revoke') THEN
    PERFORM app_private.bank_rec_input_v1(x-ARRAY['singleAccount','from','to'],
      '{action,sourceId,orgId,accountId,rev,reason}','{receiverId,mappingId,observationId,channel,senderRule}');
    o:=(x->>'orgId')::uuid; a:=(x->>'accountId')::uuid;
    IF op<>'bind' AND (NOT x ? 'mappingId' OR x ?| ARRAY['receiverId','singleAccount','senderRule','channel','observationId','from']
      OR (op='revoke' AND x ? 'to')) THEN RAISE invalid_parameter_value; END IF;
    IF reason_code NOT IN ('verified','correction','ended','wrong_book','wrong_source')
      OR NOT app_private.bank_rec_org_v1(o) THEN RAISE insufficient_privilege; END IF;
    IF EXISTS (SELECT FROM jsonb_each_text(x) v WHERE key IN ('from','to') AND
        (value IS NULL OR value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2}))?$'))
      THEN RAISE invalid_parameter_value; END IF;
    lo:=(x->>'from')::timestamptz; hi:=(x->>'to')::timestamptz;
  ELSE RAISE invalid_parameter_value;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bank_rec_map_v1',0));
  -- Chỉ khóa công ty do quản trị viên truyền vào. Không chọn khóa theo chủ của nguồn.
  IF o IS NOT NULL AND app_private.lock_org_for_decision_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO src FROM app_private.bank_event_sources WHERE id=sid FOR UPDATE;
  IF NOT FOUND OR (src.organization_id IS NOT NULL AND (NOT app_private.bank_rec_org_v1(src.organization_id)
    OR src.organization_id<>o)) THEN RAISE insufficient_privilege; END IF;
  IF o IS NOT NULL AND NOT app_private.bank_rec_org_v1(o) THEN RAISE insufficient_privilege; END IF;
  IF public.is_super_admin() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO prior FROM app_private.bank_event_audit WHERE action='reconcile_map' AND detail->>'requestId'=q::text;
  IF FOUND THEN
    IF prior.actor_id<>actor OR prior.detail->>'hash'<>fingerprint THEN RAISE SQLSTATE 'PT409'; END IF;
    RETURN jsonb_build_object('ok',true,'data',(prior.detail->'result')||'{"replayed":true}'::jsonb);
  END IF;
  IF op IN ('inspect','requeue') THEN
    IF NOT src.enabled OR src.revoked_at IS NOT NULL OR x ? 'batchId' THEN RAISE invalid_parameter_value; END IF;
    IF op='requeue' AND NOT EXISTS (SELECT FROM app_private.bank_source_mappings z
      WHERE z.source_id=sid AND z.revoked_at IS NULL AND z.valid && span) THEN RAISE invalid_parameter_value; END IF;
    n:=app_private.bank_rec_queue_v1(sid,span,b,op='inspect',false);
  ELSIF op IN ('pause','resume') THEN
    b:=(x->>'batchId')::uuid;
    UPDATE app_private.bank_transaction_events e SET paused=(op='pause'),state='queued',
      attempts=greatest(0,e.attempts-CASE WHEN e.state='running' THEN 1 ELSE 0 END),
      ticket=NULL,ticket_until=NULL,lease=NULL,lease_until=NULL,prepared=NULL
    WHERE e.batch_id=b AND e.source_id=sid AND e.state IN ('queued','running');
    GET DIAGNOSTICS n=ROW_COUNT;
    IF n=0 THEN RAISE SQLSTATE 'PT409'; END IF;
  ELSIF op='bind' THEN
    IF NOT (x ?& ARRAY['observationId','channel','senderRule','singleAccount','from'])
      OR jsonb_typeof(x->'singleAccount')<>'boolean' OR (x->>'rev')::int<>0 OR x ? 'mappingId'
      OR NOT isfinite(lo) OR hi<=lo THEN RAISE invalid_parameter_value; END IF;
    single_ac:=(x->>'singleAccount')::boolean; span:=tstzrange(lo,hi,'[)');
    SELECT e.* INTO obs FROM app_private.bank_transaction_events e
    JOIN app_private.bank_inbound_events raw ON raw.id=e.event_id AND raw.source_id=sid
    WHERE e.event_id=(x->>'observationId')::uuid AND e.source_id=sid AND e.direction='in'
      AND e.channel=x->>'channel' AND e.sender_rule=x->>'senderRule' AND e.bank_code IS NOT NULL
      AND raw.device_id=src.device_id AND e.channel=app_private.bank_rec_channel_v1(raw.event_type)
      AND e.state IN ('unmapped','done','obsolete','queued','running') AND span @> e.effective_at;
    IF NOT FOUND OR NOT src.enabled OR src.revoked_at IS NOT NULL OR (obs.tail4 IS NULL AND NOT single_ac)
      THEN RAISE insufficient_privilege; END IF;
    PERFORM FROM public.accounts ac WHERE ac.organization_id=o AND ac.id=a AND NOT ac.is_virtual AND ac.deleted_at IS NULL
      AND (ac.stopped_at IS NULL OR hi<=ac.stopped_at) FOR SHARE NOWAIT;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    IF obs.account_tag IS NULL AND obs.tail4 IS NOT NULL AND
      app_private.bank_rec_ambiguous_v1(sid,obs.bank_code,obs.tail4,span,obs.tail4,NULL)
      THEN RAISE SQLSTATE 'PT409'; END IF;
    rid:=(x->>'receiverId')::uuid;
    IF rid IS NULL THEN
      INSERT INTO app_private.bank_receivers(organization_id,account_id,bank_code,tail4,account_tag,valid,verified_by)
        VALUES(o,a,obs.bank_code,obs.tail4,obs.account_tag,span,actor) RETURNING id INTO rid;
    ELSE
      SELECT r.* INTO receiver FROM app_private.bank_receivers r WHERE r.id=rid AND r.organization_id=o AND r.account_id=a
        AND r.bank_code=obs.bank_code AND (obs.tail4 IS NULL OR app_private.bank_rec_tail_v1(r.tail4,obs.tail4))
        AND (obs.account_tag IS NULL OR r.account_tag IS NULL OR obs.account_tag=r.account_tag) AND r.valid @> span FOR UPDATE;
      IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      -- Khi nối kênh, kiểm tra cả đuôi mới trên các nguồn cũ và đuôi cũ trên nguồn mới.
      IF obs.account_tag IS NULL AND obs.tail4 IS NOT NULL AND app_private.bank_rec_ambiguous_v1(
        sid,obs.bank_code,right(obs.tail4,least(length(obs.tail4),length(receiver.tail4))),span,
        receiver.tail4,receiver.account_tag) THEN RAISE SQLSTATE 'PT409'; END IF;
      IF obs.account_tag IS NOT NULL AND receiver.account_tag IS NULL THEN
        IF EXISTS (SELECT FROM app_private.bank_source_mappings z
          WHERE z.receiver_id=rid AND z.revoked_at IS NULL AND app_private.bank_rec_ambiguous_v1(
            z.source_id,obs.bank_code,receiver.tail4,z.valid,obs.tail4,obs.account_tag))
          THEN RAISE SQLSTATE 'PT409'; END IF;
        UPDATE app_private.bank_receivers SET account_tag=obs.account_tag,tail4=obs.tail4,rev=rev+1 WHERE id=rid;
      END IF;
    END IF;
    -- Chặn luật chồng kể cả hai nguồn/đơn vị cùng khai một tài khoản.
    IF EXISTS (SELECT FROM app_private.bank_source_mappings z JOIN app_private.bank_receivers r ON r.id=z.receiver_id
      WHERE z.revoked_at IS NULL AND z.valid && span AND (
        (z.source_id=sid AND ((z.single_account OR single_ac) AND z.receiver_id<>rid
          OR (z.channel=obs.channel AND z.sender_rule=obs.sender_rule AND r.bank_code=obs.bank_code
            AND (r.tail4 IS NULL OR obs.tail4 IS NULL OR app_private.bank_rec_tail_v1(r.tail4,obs.tail4))
            AND (r.account_tag IS NULL OR obs.account_tag IS NULL OR r.account_tag=obs.account_tag))))
        OR (r.id<>rid AND r.bank_code=obs.bank_code AND (r.account_tag=obs.account_tag
          OR (app_private.bank_rec_tail_v1(r.tail4,obs.tail4) AND (r.account_tag IS NULL OR obs.account_tag IS NULL)))))) THEN RAISE SQLSTATE 'PT409'; END IF;
    -- Một quan sát cũ đến trễ có thể nằm ngoài kỳ của ánh xạ trước. Không thêm
    -- luật chồng lên một giao dịch yếu đang dùng, kể cả của công ty khác.
    IF EXISTS (SELECT FROM app_private.bank_transaction_events y
      JOIN app_private.bank_transactions t ON t.id=y.tx_id AND t.state='active' AND t.receiver_id<>rid
      JOIN app_private.bank_receivers r ON r.id=t.receiver_id AND r.bank_code=obs.bank_code
      WHERE y.source_id=sid AND y.account_tag IS NULL AND span @> y.effective_at
        AND (y.tail4 IS NULL OR app_private.bank_rec_tail_v1(y.tail4,obs.tail4)))
      THEN RAISE SQLSTATE 'PT409'; END IF;
    IF single_ac AND EXISTS (SELECT FROM app_private.bank_transaction_events e JOIN app_private.bank_receivers ar ON ar.id=rid
        WHERE e.source_id=sid AND span @> e.effective_at AND e.direction='in' AND (e.bank_code<>ar.bank_code
        OR (e.tail4 IS NOT NULL AND app_private.bank_rec_tail_v1(e.tail4,ar.tail4) IS NOT TRUE) OR e.account_tag<>ar.account_tag))
      THEN RAISE SQLSTATE 'PT409'; END IF;
    INSERT INTO app_private.bank_source_mappings(organization_id,source_id,receiver_id,channel,sender_rule,single_account,valid,verified_by,monitored_device,observation_id)
      VALUES(o,sid,rid,obs.channel,obs.sender_rule,single_ac,span,actor,src.device_id,obs.event_id) RETURNING id,rev INTO mid,new_rev;
    n:=app_private.bank_rec_queue_v1(sid,span,b,false,true);
  ELSE
    mid:=(x->>'mappingId')::uuid;
    SELECT z.* INTO m FROM app_private.bank_source_mappings z JOIN app_private.bank_receivers r ON r.id=z.receiver_id
      WHERE z.id=mid AND z.source_id=sid AND z.organization_id=o AND r.account_id=a AND r.organization_id=o;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    IF m.rev<>(x->>'rev')::bigint OR m.revoked_at IS NOT NULL THEN RAISE SQLSTATE 'PT409'; END IF;
    IF op='close' AND (hi IS NULL OR hi<=lower(m.valid) OR hi>=upper(m.valid)) THEN RAISE invalid_parameter_value; END IF;
    rid:=m.receiver_id;
    groups_in:=ARRAY(SELECT DISTINCT t.group_id FROM app_private.bank_transactions t
      JOIN app_private.bank_transaction_events e ON e.tx_id=t.id WHERE e.mapping_id=mid AND t.organization_id=o
        AND (op='revoke' OR t.effective_at>=hi));
    PERFORM app_private.bank_rec_lock_v1(o,'{}',groups_in);
    PERFORM app_private.bank_rec_expire_v1(o,'{}',groups_in);
    UPDATE app_private.bank_source_mappings SET revoked_at=CASE WHEN op='revoke' THEN clock_timestamp() END,
      valid=CASE WHEN op='close' THEN tstzrange(lower(valid),hi,'[)') ELSE valid END,rev=rev+1 WHERE id=mid RETURNING rev INTO new_rev;
    UPDATE app_private.bank_transactions t SET state=CASE WHEN EXISTS(SELECT FROM app_private.bank_links l
        WHERE l.organization_id=o AND l.group_id=t.group_id AND l.closed_at IS NULL) THEN 'held' ELSE 'retired' END,rev=t.rev+1
      FROM app_private.bank_transaction_events e WHERE e.tx_id=t.id AND e.mapping_id=mid AND t.organization_id=o
        AND (op='revoke' OR t.effective_at>=hi);
    UPDATE app_private.bank_transaction_events e SET state='obsolete',reason='mapping_changed',
      ticket=NULL,ticket_until=NULL,lease=NULL,lease_until=NULL,prepared=NULL
      WHERE e.mapping_id=mid AND (op='revoke' OR e.effective_at>=hi);
  END IF;
  IF o IS NOT NULL THEN
    INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,input_hash,reason,after_rev)
      VALUES(o,actor,'map',mid,q,decode(fingerprint,'hex'),reason_code,new_rev);
  END IF;
  result:=jsonb_strip_nulls(jsonb_build_object('batchId',CASE WHEN op NOT IN ('revoke','close') THEN b END,
    'queued',n,'mappingId',mid,'receiverId',rid,'rev',new_rev,'replayed',false));
  INSERT INTO app_private.bank_event_audit(actor_id,action,source_id,detail)
    VALUES(actor,'reconcile_map',sid,jsonb_build_object('requestId',q,'hash',fingerprint,'result',result));
  RETURN jsonb_build_object('ok',true,'data',result);
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid input' USING ERRCODE='22023';
  WHEN unique_violation OR lock_not_available THEN RAISE SQLSTATE 'PT409';
END
$fn$;


-- Gộp N/K của cùng tài khoản có dấu chắc chắn, giữ quan sát riêng để duyệt từng kênh.
CREATE OR REPLACE FUNCTION public.bank_rec_sources_v1(f jsonb,c jsonb,n integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Asia/Ho_Chi_Minh' AS $fn$
DECLARE o uuid; sid uuid; lo date; hi date; data jsonb; ids uuid[]; token text; after_id uuid; batch uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_super_admin() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  PERFORM app_private.bank_rec_input_v1(f-ARRAY['onlyUnmapped','eventIds'],'{from,to}','{catalogOrgId,sourceId,batchId}');
  lo:=(f->>'from')::date; hi:=(f->>'to')::date; o:=(f->>'catalogOrgId')::uuid;
  sid:=(f->>'sourceId')::uuid; batch:=(f->>'batchId')::uuid;
  IF n IS NULL OR n NOT BETWEEN 1 AND 100 OR hi<lo OR hi-lo>89
    OR (f ? 'onlyUnmapped' AND jsonb_typeof(f->'onlyUnmapped')<>'boolean') THEN RAISE invalid_parameter_value; END IF;
  IF o IS NOT NULL AND NOT app_private.bank_rec_org_v1(o) THEN RAISE insufficient_privilege; END IF;
  IF f ? 'eventIds' THEN
    ids:=ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(f->'eventIds') v);
    IF cardinality(ids) NOT BETWEEN 1 AND 100 OR array_position(ids,NULL) IS NOT NULL THEN RAISE invalid_parameter_value; END IF;
  END IF;
  token:=encode(sha256(convert_to(f::text,'UTF8')),'hex');
  IF c IS NOT NULL THEN
    PERFORM app_private.bank_rec_input_v1(c,'{token,id}','{}');
    IF c->>'token'<>token THEN RAISE invalid_parameter_value; END IF;
    after_id:=(c->>'id')::uuid;
  END IF;
  WITH books AS MATERIALIZED (
    SELECT ac.id,ac.name FROM public.accounts ac WHERE ac.organization_id=o AND NOT ac.is_virtual
      AND ac.deleted_at IS NULL AND ac.stopped_at IS NULL
      AND EXISTS (SELECT FROM app_private.bank_rec_buildings_v1(o,ac.id))
  ), receipts AS MATERIALIZED (
    SELECT DISTINCT v.book,v.day,v.amount FROM app_private.bank_rec_receipts_v1(o,ARRAY(SELECT id FROM books),lo,hi) v
      WHERE o IS NOT NULL AND v.eligibility='eligible'
  ), visible AS (
    SELECT e.*,m.rev,m.receiver_id,m.revoked_at,m.valid,m.single_account,s.enabled AND s.revoked_at IS NULL AS live,
      s.last_seen_at,m.checked_at,m.monitor_at,raw.occurred_at,raw.received_at,
      -- Khóa ghép các kỳ 90 ngày. Không xuất dấu tài khoản, không nối theo đuôi.
      first_value(e.event_id) OVER (PARTITION BY e.source_id,e.bank_code,e.account_tag,e.tail4,
        CASE WHEN e.account_tag IS NULL THEN e.channel END,CASE WHEN e.account_tag IS NULL THEN e.sender_rule END
        ORDER BY e.effective_at,e.event_id) AS account_key
    FROM app_private.bank_transaction_events e JOIN app_private.bank_inbound_events raw ON raw.id=e.event_id AND raw.source_id=e.source_id
    JOIN app_private.bank_event_sources s ON s.id=e.source_id
    LEFT JOIN app_private.bank_source_mappings m ON m.id=e.mapping_id
    WHERE (sid IS NULL OR e.source_id=sid) AND (batch IS NULL OR e.batch_id=batch) AND (ids IS NULL OR e.event_id=ANY(ids))
      AND (s.organization_id IS NULL OR (app_private.bank_rec_org_v1(s.organization_id) AND (o IS NULL OR s.organization_id=o)))
      AND (o IS NULL OR m.organization_id IS NULL OR m.organization_id=o)
      AND (o IS NULL OR NOT EXISTS(SELECT FROM app_private.bank_receivers r JOIN app_private.bank_source_mappings z
        ON z.receiver_id=r.id AND z.revoked_at IS NULL AND z.valid @> e.effective_at
        WHERE z.organization_id<>o AND r.bank_code=e.bank_code AND (r.account_tag=e.account_tag OR
          (z.source_id=e.source_id AND (z.single_account OR app_private.bank_rec_tail_v1(r.tail4,e.tail4))))))
  ), scoped AS MATERIALIZED (
    SELECT * FROM visible e WHERE e.effective_day BETWEEN lo AND hi OR (e.effective_day IS NULL AND
      (e.occurred_at::date BETWEEN lo AND hi OR e.received_at::date BETWEEN lo AND hi))
  ), representatives AS (
    SELECT e.*,row_number() OVER (PARTITION BY source_id,bank_code,account_tag,tail4,mapping_id,channel,sender_rule ORDER BY event_id) AS rn
    FROM scoped e WHERE e.direction='in' AND e.state NOT IN ('unknown','failed','ignored') AND (NOT coalesce((f->>'onlyUnmapped')::boolean,false)
      OR e.mapping_id IS NULL OR e.revoked_at IS NOT NULL OR NOT e.valid @> e.effective_at)
  ), observations AS MATERIALIZED (
    SELECT (array_agg(e.event_id ORDER BY e.event_id))[1] AS id,e.source_id,e.bank_code,e.tail4,e.account_key,
      (array_agg(e.channel ORDER BY e.event_id))[1] AS channel,(array_agg(e.sender_rule ORDER BY e.event_id))[1] AS sender_rule,
      jsonb_agg(jsonb_build_object('channel',e.channel,'senderRule',e.sender_rule,'observationId',e.event_id)
        ORDER BY e.channel,e.sender_rule) FILTER(WHERE rn=1) AS channels,
      e.mapping_id,e.rev,e.receiver_id,e.revoked_at,e.valid,e.single_account,e.live,e.last_seen_at,e.checked_at,
      count(DISTINCT e.event_id) AS total,array_agg(e.event_id) AS events,min(e.effective_day) AS first_day,
      CASE WHEN e.revoked_at IS NOT NULL THEN 'revoked' WHEN bool_or(e.reason='ambiguous_account') THEN 'ambiguous_account'
        WHEN bool_or(e.reason='review_held') THEN 'review_held' WHEN e.mapping_id IS NOT NULL AND NOT bool_and(e.valid @> e.effective_at) THEN 'closed'
        WHEN e.mapping_id IS NOT NULL THEN 'mapped'
        WHEN e.tail4 IS NULL THEN 'no_tail' ELSE 'unmapped' END AS status
    FROM representatives e
    GROUP BY e.source_id,e.bank_code,e.tail4,e.account_tag,e.account_key,
      CASE WHEN e.account_tag IS NULL THEN e.channel END,CASE WHEN e.account_tag IS NULL THEN e.sender_rule END,e.mapping_id,e.rev,
      e.receiver_id,e.revoked_at,e.valid,e.single_account,e.live,e.last_seen_at,e.checked_at
  ), page AS (
    SELECT * FROM observations WHERE after_id IS NULL OR id>after_id ORDER BY id LIMIT n+1
  ), rows_out AS (
    SELECT p.id,jsonb_build_object('observationId',p.id,'accountKey',p.account_key,'sourceId',p.source_id,'bankCode',p.bank_code,'tail4',p.tail4,
      'channel',p.channel,'senderRule',p.sender_rule,'channels',p.channels,'firstDay',p.first_day,'n',p.total,'status',p.status,'active',p.live,
      'lastSeenAt',p.last_seen_at,'checkedAt',p.checked_at,'mappingId',p.mapping_id,'receiverId',p.receiver_id,'rev',coalesce(p.rev,0),
      'singleAccount',p.single_account,'from',lower(p.valid),'to',upper(p.valid),
      'books',coalesce((SELECT jsonb_agg(jsonb_build_object('accountId',k.id,'label',k.name,'k',k.matches)
        ORDER BY k.matches DESC,k.id) FROM (
          SELECT b.id,b.name,count(DISTINCT e.event_id) AS matches FROM books b
          LEFT JOIN receipts v ON v.book=b.id LEFT JOIN scoped e ON e.event_id=ANY(p.events)
            AND e.effective_day=v.day AND e.amount=v.amount GROUP BY b.id,b.name
        ) k),'[]'::jsonb)) AS row_data
    FROM page p ORDER BY p.id LIMIT n
  )
  SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(row_data ORDER BY id) FROM rows_out),'[]'::jsonb),
    'next',CASE WHEN (SELECT count(*) FROM page)>n THEN jsonb_build_object('token',token,'id',(SELECT id FROM rows_out ORDER BY id DESC LIMIT 1)) END,
    'remaining',count(*) FILTER(WHERE state IN ('queued','running')),
    'inspecting',count(*) FILTER(WHERE inspection AND NOT paused AND state IN ('queued','running')),
    'paused',count(*) FILTER(WHERE paused),'errors',count(*) FILTER(WHERE state IN ('failed','unknown') OR (state='done' AND reason IN ('timeout','source_changed'))),
    'reasons',coalesce((SELECT jsonb_object_agg(reason,num) FROM (SELECT reason,count(*) num FROM scoped WHERE reason IS NOT NULL GROUP BY reason) r),'{}'::jsonb))
  INTO data FROM scoped;
  -- Cho phép sửa ánh xạ ngay cả trước khi bật đối soát.
  IF o IS NOT NULL THEN
    data:=data||jsonb_build_object('mappings',coalesce((
      SELECT jsonb_agg(jsonb_build_object('sourceId',m.source_id,'mappingId',m.id,'rev',m.rev,'receiverId',r.id,
        'accountId',r.account_id,'label',ac.name,'observationId',m.observation_id,
        'bankCode',r.bank_code,'tail4',r.tail4,'channel',m.channel,'senderRule',m.sender_rule,
        'singleAccount',m.single_account,'from',lower(m.valid),'to',upper(m.valid),'checkedAt',m.checked_at,
        'seenAt',m.seen_at,'gap',g.reason) ORDER BY m.source_id,m.id)
      FROM app_private.bank_source_mappings m JOIN app_private.bank_receivers r ON r.id=m.receiver_id AND r.organization_id=o
      JOIN public.accounts ac ON ac.id=r.account_id AND ac.organization_id=o
      JOIN app_private.bank_event_sources s ON s.id=m.source_id AND (s.organization_id IS NULL OR s.organization_id=o)
      LEFT JOIN app_private.bank_source_gaps g ON g.mapping_id=m.id AND g.organization_id=o AND g.end_at IS NULL
      WHERE m.organization_id=o AND (sid IS NULL OR m.source_id=sid) AND m.revoked_at IS NULL
        AND m.valid && tstzrange(lo::timestamptz,(hi+1)::timestamptz,'[)')),'[]'::jsonb));
  END IF;
  INSERT INTO app_private.bank_event_audit(actor_id,action,source_id,detail)
    VALUES(auth.uid(),'reconcile_sources',sid,jsonb_build_object('orgId',o,'batchId',batch));
  RETURN jsonb_build_object('ok',true,'data',data);
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid input' USING ERRCODE='22023';
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_wake_v1(event_id uuid,source_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE issued uuid; fast boolean;
BEGIN
  IF NOT app_private.bank_rec_enabled_source_v1($2) THEN RETURN '{"queued":false}'; END IF;
  -- Cấp vé dùng chung một khóa ngắn với lịch. Quá hai suất thì chỉ xếp hàng.
  PERFORM pg_advisory_xact_lock(hashtextextended('bank_rec_ticket_v1',0));
  SELECT count(*)<2 AND NOT coalesce(bool_or(scheduled),false) INTO fast
    FROM app_private.bank_transaction_events
    WHERE ticket_until>clock_timestamp() OR lease_until>clock_timestamp();
  INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,parser_rev,ticket,ticket_until)
    SELECT r.id,r.source_id,app_private.bank_rec_channel_v1(r.event_type),1,
      CASE WHEN fast THEN gen_random_uuid() END,CASE WHEN fast THEN clock_timestamp()+interval '90 seconds' END
    FROM app_private.bank_inbound_events r JOIN app_private.bank_event_sources s ON s.id=r.source_id AND s.device_id=r.device_id
    WHERE r.id=$1 AND r.source_id=$2 AND r.event_type<>'gateway.test'
    ON CONFLICT DO NOTHING RETURNING ticket INTO issued;
  RETURN jsonb_strip_nulls(jsonb_build_object('queued',FOUND,'ticket',issued));
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_claim_v1(ticket uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE j app_private.bank_transaction_events; r app_private.bank_inbound_events;
BEGIN
  -- Đổi vé sang lease nguyên tử với kiểm tra suất của lịch, kể cả đúng lúc vé hết hạn.
  PERFORM pg_advisory_xact_lock(hashtextextended('bank_rec_ticket_v1',0));
  SELECT e.* INTO j FROM app_private.bank_transaction_events e
    WHERE e.ticket=$1 AND e.ticket_until>clock_timestamp() AND e.state='queued' AND NOT e.paused
      AND e.next_at<=clock_timestamp() AND e.attempts<3 AND (e.inspection OR app_private.bank_rec_enabled_source_v1(e.source_id))
    FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT raw.* INTO r FROM app_private.bank_inbound_events raw JOIN app_private.bank_event_sources s
    ON s.id=raw.source_id AND s.device_id=raw.device_id AND s.enabled AND s.revoked_at IS NULL
    WHERE raw.id=j.event_id AND raw.source_id=j.source_id AND raw.event_type<>'gateway.test'
      AND app_private.bank_rec_channel_v1(raw.event_type)=j.channel AND (s.kind='gmail')=(j.channel='email');
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE app_private.bank_transaction_events e SET state='running',attempts=attempts+1,ticket=NULL,ticket_until=NULL,
    lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '90 seconds',prepared=NULL
    WHERE e.event_id=j.event_id AND e.ticket=$1 RETURNING * INTO j;
  RETURN jsonb_build_object('kind','normalize','id',r.id,'lease',j.lease,'until',j.lease_until,'version','1',
    'input',jsonb_build_object('ciphertext',r.ciphertext,'keyId',r.key_id,'nonce',r.nonce,'payloadHash',r.payload_hash,
      'event',jsonb_build_object('externalId',r.external_id,'deviceId',r.device_id,'type',r.event_type,'occurredAt',r.occurred_at)));
END
$fn$;


-- Xác minh lại ở cả prepare và finish. Thời gian/mã nguồn luôn lấy từ inbox.
CREATE OR REPLACE FUNCTION app_private.bank_rec_route_v1(eid uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r app_private.bank_inbound_events; eff timestamptz; m record; tag bytea; tail text:=x->>'tail4'; hits integer:=0; result jsonb;
BEGIN
  IF (jsonb_typeof(x)='object' AND (x-ARRAY['channel','senderRule','bankCode','tail4','accountTag','direction',
      'amount','bankAt','precision','payerName','roomCode','balanceLabel','refType','refCode'])='{}' AND x->>'direction'='in'
      AND x->>'amount' ~ '^[1-9][0-9]{0,12}$' AND x->>'channel' IN ('app','sms','email')
      AND x->>'senderRule' ~ '^[a-z0-9._ -]{1,128}$' AND x->>'bankCode' ~ '^[A-Za-z ]{1,64}$'
      AND (tail IS NULL OR tail ~ '^[0-9]{3,4}$')
      AND (x->>'roomCode' IS NULL OR x->>'roomCode' ~ '^([A-Z]-?)?[0-9]{2,3}$')
      AND (x->>'balanceLabel' IS NULL OR x->>'balanceLabel' ~ '^(after|(sdc|sdkd|sd|so_du)(_(cuoi(_ky)?|hien_tai|kha_dung|moi))?|(available_)?balance)$')
      AND (x->>'accountTag' IS NULL OR (length(tail)=4 AND x->>'accountTag' ~ '^[0-9a-f]{64}$'))
      AND ((x->>'refCode' IS NULL AND x->>'refType' IS NULL) OR (x->>'refType' IN ('transaction','trace','reference')
        AND x->>'refCode' ~ '^[A-Z0-9._/-]{6,64}$'))
      AND ((x->>'bankAt' IS NULL AND x->>'precision'='device') OR (x->>'precision' IN ('minute','second')
        AND x->>'bankAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\+07:00$'))) IS NOT TRUE
    THEN RAISE invalid_parameter_value; END IF;
  SELECT raw.* INTO r FROM app_private.bank_inbound_events raw
    JOIN app_private.bank_event_sources s ON s.id=raw.source_id AND s.device_id=raw.device_id AND s.enabled AND s.revoked_at IS NULL
    JOIN app_private.bank_transaction_events e ON e.event_id=raw.id AND e.source_id=s.id AND e.channel=x->>'channel'
    WHERE raw.id=eid AND raw.event_type<>'gateway.test' AND app_private.bank_rec_channel_v1(raw.event_type)=e.channel;
  IF NOT FOUND THEN RETURN '{"reason":"source_changed"}'; END IF;
  eff:=coalesce((x->>'bankAt')::timestamptz,r.occurred_at);
  IF NOT isfinite(eff) OR eff>r.received_at+interval '10 minutes' OR abs(extract(epoch FROM eff-r.occurred_at))>86400
    THEN RETURN '{"reason":"clock"}'; END IF;
  tag:=decode(x->>'accountTag','hex');
  FOR m IN SELECT z.*,a.salt,a.account_id,a.tail4,cfg.rev AS settings_rev,cfg.enabled AS enabled
    FROM app_private.bank_source_mappings z JOIN app_private.bank_receivers a
      ON a.id=z.receiver_id AND a.organization_id=z.organization_id AND a.bank_code=x->>'bankCode'
    JOIN app_private.bank_event_sources s ON s.id=z.source_id AND (s.organization_id IS NULL OR s.organization_id=z.organization_id)
    JOIN public.accounts ac ON ac.id=a.account_id AND ac.organization_id=a.organization_id AND NOT ac.is_virtual
      AND ac.deleted_at IS NULL AND (ac.stopped_at IS NULL OR eff<ac.stopped_at)
    LEFT JOIN app_private.bank_settings cfg ON cfg.organization_id=z.organization_id
    WHERE z.source_id=r.source_id AND z.revoked_at IS NULL AND z.channel=x->>'channel' AND z.sender_rule=x->>'senderRule'
      AND (z.valid @> eff OR z.valid @> r.occurred_at) AND a.valid @> z.valid
      AND (app_private.bank_rec_tail_v1(tail,a.tail4) OR (tail IS NULL AND z.single_account)) AND (tag IS NULL OR a.account_tag=tag)
      AND app_private.bank_rec_org_v1(z.organization_id)
  LOOP
    IF NOT m.valid @> eff THEN RETURN '{"reason":"clock"}'; END IF;
    hits:=hits+1;
    IF m.enabled IS TRUE THEN
      result:=jsonb_build_object('mappingId',m.id,'mapRev',m.rev,'salt',m.salt,'settingsRev',m.settings_rev);
    ELSE result:=jsonb_build_object('reason','disabled','blockedId',m.id); END IF;
    IF tag IS NULL AND m.tail4 IS NOT NULL AND app_private.bank_rec_ambiguous_v1(
        r.source_id,x->>'bankCode',right(m.tail4,least(length(m.tail4),length(tail))),m.valid,tail,NULL)
      THEN RETURN '{"reason":"ambiguous_account"}'; END IF;
    IF tail IS NULL AND EXISTS (
      SELECT FROM app_private.bank_transaction_events y JOIN app_private.bank_receivers ar ON ar.id=m.receiver_id
      WHERE y.source_id=r.source_id AND y.direction='in' AND m.valid @> y.effective_at AND
        (y.bank_code<>ar.bank_code OR (y.tail4 IS NOT NULL AND app_private.bank_rec_tail_v1(y.tail4,ar.tail4) IS NOT TRUE)
          OR (y.account_tag IS NOT NULL AND ar.account_tag IS NOT NULL AND y.account_tag<>ar.account_tag)))
      THEN RETURN '{"reason":"ambiguous_account"}'; END IF;
  END LOOP;
  IF hits=0 THEN
    IF tag IS NULL AND tail IS NOT NULL AND app_private.bank_rec_ambiguous_v1(
      r.source_id,x->>'bankCode',tail,tstzrange(NULL,NULL),tail,NULL) THEN RETURN '{"reason":"ambiguous_account"}'; END IF;
    RETURN jsonb_build_object('reason',CASE WHEN tail IS NULL THEN 'no_tail' ELSE 'no_mapping' END);
  END IF;
  IF hits<>1 THEN RETURN '{"reason":"ambiguous_account"}'; END IF;
  RETURN result;
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_prepare_v1(id uuid,lease uuid,version text,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE route jsonb;
BEGIN
  IF version IS DISTINCT FROM '1' THEN RETURN NULL; END IF;
  PERFORM FROM app_private.bank_transaction_events e WHERE e.event_id=$1 AND e.state='running'
    AND e.lease=$2 AND e.lease_until>clock_timestamp() AND NOT e.paused FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  route:=app_private.bank_rec_route_v1($1,x);
  UPDATE app_private.bank_transaction_events e SET prepared=
    sha256(convert_to(x::text,'UTF8')) || sha256(convert_to(route::text,'UTF8'))
    WHERE e.event_id=$1;
  RETURN route;
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid observation' USING ERRCODE='22023';
END
$fn$;

-- Chỉ gọi sau khi đã khóa công ty và các nhóm liên quan.
CREATE OR REPLACE FUNCTION app_private.bank_rec_group_v1(t app_private.bank_transactions)
RETURNS app_private.bank_transactions LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE u app_private.bank_transactions; chosen uuid; strong boolean; same_ref boolean; near_time boolean;
  comparable boolean; separated boolean; collision boolean:=false; suspect boolean:=false; denied uuid[]:='{}'; touched uuid[]:='{}';
BEGIN
  FOR u IN SELECT a.* FROM app_private.bank_transactions a
    WHERE a.organization_id=t.organization_id AND a.receiver_id=t.receiver_id AND a.state<>'retired' AND a.id<>t.id
      AND (a.amount=t.amount OR (a.ref_type=t.ref_type AND a.ref_code=t.ref_code)) ORDER BY a.group_id,a.id
  LOOP
    same_ref:=coalesce(t.ref_type=u.ref_type AND t.ref_code=u.ref_code,false);
    near_time:=abs(extract(epoch FROM t.effective_at-u.effective_at))<=300
      OR ((t.bank_at IS NULL OR u.bank_at IS NULL) AND abs(extract(epoch FROM t.effective_at-u.effective_at))<=86400);
    comparable:=coalesce(t.balance_label=u.balance_label AND t.balance_scope=u.balance_scope,false);
    separated:=(comparable AND t.balance_tag<>u.balance_tag) OR coalesce(t.ref_type=u.ref_type AND t.ref_code<>u.ref_code,false);
    IF same_ref AND (t.amount<>u.amount OR separated) THEN
      collision:=true;
      UPDATE app_private.bank_transactions SET dup_state='conflict',rev=rev+1
        WHERE organization_id=t.organization_id AND group_id=u.group_id AND dup_state<>'conflict';
    ELSIF separated THEN
      denied:=array_append(denied,u.group_id);
    ELSIF same_ref OR near_time THEN
      touched:=array_append(touched,u.group_id);
      strong:=same_ref OR (comparable AND t.balance_tag=u.balance_tag AND abs(extract(epoch FROM t.effective_at-u.effective_at))<=300);
      IF chosen IS NOT NULL AND chosen<>u.group_id THEN collision:=true; END IF;
      chosen:=u.group_id;
      suspect:=suspect OR NOT strong OR u.dup_state='suspect';
      collision:=collision OR u.dup_state='conflict' OR u.state='held';
    END IF;
  END LOOP;
  IF collision OR chosen=ANY(denied) THEN
    t.dup_state:='conflict';
    -- Một tin nối hai nhóm đã xác nhận: giữ cả hai chỗ và ngừng học từ chúng.
    IF (SELECT count(*) FROM app_private.bank_links l WHERE l.organization_id=t.organization_id
        AND l.group_id=ANY(touched) AND l.closed_at IS NULL)>1 THEN
      UPDATE app_private.bank_transactions member_tx SET dup_state='conflict',rev=rev+1
        WHERE member_tx.organization_id=t.organization_id AND member_tx.group_id=ANY(touched) AND member_tx.state='active'
          AND member_tx.dup_state<>'conflict';
    END IF;
  ELSIF chosen IS NOT NULL THEN
    t.group_id:=chosen;
    t.dup_state:=CASE WHEN suspect THEN 'suspect' ELSE 'merged' END;
    UPDATE app_private.bank_transactions SET dup_state=t.dup_state,rev=rev+1
      WHERE organization_id=t.organization_id AND group_id=chosen AND state='active' AND dup_state<>t.dup_state;
  END IF;
  RETURN t;
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_finish_v1(id uuid,lease uuid,version text,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  e app_private.bank_transaction_events; r app_private.bank_inbound_events; m app_private.bank_source_mappings;
  a app_private.bank_receivers; t app_private.bank_transactions; old_tx app_private.bank_transactions;
  ob jsonb:=x->'observation'; route jsonb; before_lock jsonb; o uuid; gids uuid[]; target uuid;
  outcome text:=x->>'state'; why text:=x->>'reason'; eff timestamptz; changed boolean; held boolean:=false;
  reject constant jsonb:='{"accepted":false,"state":"obsolete"}';
  weak_ids uuid[]; affected uuid[]; org_id uuid;
  locked_groups jsonb:='{}';
BEGIN
  IF version IS DISTINCT FROM '1' OR outcome IS NULL OR outcome NOT IN ('done','unmapped','failed','unknown','ignored')
    OR x-ARRAY['state','reason','senderRule','observation','balanceTag','mappingId','mapRev','settingsRev']<>'{}' THEN RETURN reject; END IF;
  SELECT * INTO e FROM app_private.bank_transaction_events j WHERE j.event_id=$1 AND j.lease=$2
    AND j.state='running' AND NOT j.paused AND j.lease_until>clock_timestamp();
  IF NOT FOUND THEN RETURN reject; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bank_rec_map_v1',0));
  -- Chụp lại việc sau khi qua hàng đợi ánh xạ, chưa khóa nguồn khi chờ công ty.
  SELECT * INTO e FROM app_private.bank_transaction_events j WHERE j.event_id=$1 AND j.lease=$2
    AND j.state='running' AND NOT j.paused AND j.lease_until>clock_timestamp();
  IF NOT FOUND THEN RETURN reject; END IF;
  SELECT * INTO r FROM app_private.bank_inbound_events raw WHERE raw.id=$1 AND raw.source_id=e.source_id;
  IF NOT FOUND OR r.event_type='gateway.test' THEN RETURN reject; END IF;
  IF outcome IN ('done','unmapped') THEN
    before_lock:=app_private.bank_rec_route_v1($1,ob);
    SELECT * INTO m FROM app_private.bank_source_mappings z WHERE z.id=(before_lock->>'mappingId')::uuid;
    -- Tin cạnh tranh có thể vừa hoàn tất sau prepare. Chỉ cho hạ xuống cách ly,
    -- vẫn kiểm đúng quan sát, không dùng mapping hay dấu số dư từ lần chuẩn bị cũ.
    IF before_lock->>'reason'='ambiguous_account' THEN outcome:='unmapped'; END IF;
    IF outcome='done' AND (m.id IS NULL OR m.id IS DISTINCT FROM (x->>'mappingId')::uuid
      OR m.rev IS DISTINCT FROM (x->>'mapRev')::bigint OR (x->>'settingsRev') IS DISTINCT FROM (before_lock->>'settingsRev')
      OR (ob->>'balanceLabel' IS NULL)<>(x->>'balanceTag' IS NULL)
      OR (x->>'balanceTag' IS NOT NULL AND x->>'balanceTag' !~ '^[0-9a-f]{64}$')) THEN RETURN reject; END IF;
    IF outcome='unmapped' AND m.id IS NOT NULL THEN RETURN reject; END IF;
    why:=before_lock->>'reason';
    eff:=coalesce((ob->>'bankAt')::timestamptz,r.occurred_at);
  ELSIF x-ARRAY['state','reason','senderRule']<>'{}' OR why IS NULL OR NOT ((outcome='failed' AND why='decrypt') OR (outcome='ignored' AND why IN ('test','out','excluded','sender','no_amount'))
      OR (outcome='unknown' AND (why='metadata' OR (why IN ('ambiguous','unparsed')
        AND coalesce(x->>'senderRule','') ~ '^[a-z][a-z0-9._ -]{0,127}$')))) THEN RETURN reject;
  ELSE
    eff:=r.occurred_at;
  END IF;
  SELECT * INTO old_tx FROM app_private.bank_transactions u WHERE u.id=e.tx_id;
  -- Khi thấy tài khoản thứ hai, các tin chỉ dựa vào đuôi hoặc cam kết một tài khoản
  -- không còn là bằng chứng an toàn. Không chuyển liên kết sang tài khoản mới.
  IF ob->>'tail4' IS NOT NULL AND why IS DISTINCT FROM 'clock' AND why IS DISTINCT FROM 'source_changed' THEN
    WITH weak AS MATERIALIZED (
      SELECT u.id,z.valid,ar.bank_code,ar.tail4,y.tail4 IS NULL AS no_tail,
        right(ar.tail4,least(length(y.tail4),length(ar.tail4))) AS suffix
      FROM app_private.bank_transaction_events y
      JOIN app_private.bank_transactions u ON u.id=y.tx_id AND u.state='active'
      JOIN app_private.bank_source_mappings z ON z.id=y.mapping_id AND z.valid @> eff
      JOIN app_private.bank_receivers ar ON ar.id=u.receiver_id
      WHERE y.source_id=e.source_id AND y.account_tag IS NULL AND y.event_id<>e.event_id
    ), conflicts AS MATERIALIZED (
      SELECT k.* FROM (SELECT DISTINCT suffix,valid FROM weak WHERE bank_code=ob->>'bankCode') k
      WHERE app_private.bank_rec_tail_v1(k.suffix,ob->>'tail4') AND app_private.bank_rec_ambiguous_v1(
        e.source_id,ob->>'bankCode',k.suffix,k.valid,ob->>'tail4',decode(ob->>'accountTag','hex'))
    )
    SELECT array_agg(y.id) INTO weak_ids FROM weak y
    WHERE (y.no_tail AND (y.bank_code<>ob->>'bankCode' OR app_private.bank_rec_tail_v1(y.tail4,ob->>'tail4') IS NOT TRUE))
      OR (y.bank_code=ob->>'bankCode' AND (y.suffix,y.valid) IN (SELECT suffix,valid FROM conflicts));
  END IF;
  -- Khóa các công ty bị ảnh hưởng theo ID trước khi giữ nhóm. Không dời liên kết giữa công ty.
  o:=coalesce(old_tx.organization_id,m.organization_id);
  affected:=ARRAY(SELECT w.organization_id FROM app_private.bank_transactions w WHERE w.id=ANY(weak_ids)
    UNION SELECT o WHERE o IS NOT NULL
    UNION SELECT m.organization_id WHERE m.organization_id IS NOT NULL ORDER BY 1);
  FOREACH org_id IN ARRAY affected LOOP
    IF app_private.lock_org_for_decision_v1(org_id) IS NULL THEN RETURN reject; END IF;
  END LOOP;
  PERFORM FROM app_private.bank_event_sources s WHERE s.id=e.source_id FOR UPDATE;
  IF NOT FOUND THEN RETURN reject; END IF;
  -- Khi chờ, ingest có thể đã cập nhật nguồn. Tuyến, phiên bản và lease được
  -- kiểm lại dưới khóa ở dưới, trước mọi thay đổi giao dịch của tin này.
  FOREACH org_id IN ARRAY affected LOOP
    gids:=ARRAY(SELECT DISTINCT u.group_id FROM app_private.bank_transactions u WHERE u.organization_id=org_id
      AND u.state<>'retired' AND (u.group_id=old_tx.group_id OR u.id=ANY(weak_ids) OR (u.receiver_id=m.receiver_id AND
        (u.amount=(ob->>'amount')::numeric OR (u.ref_type=ob->>'refType' AND u.ref_code=ob->>'refCode')))));
    IF cardinality(gids)>0 THEN
      PERFORM app_private.bank_rec_lock_v1(org_id,'{}',gids);
      locked_groups:=locked_groups||jsonb_build_object(org_id,gids);
    ELSIF m.id IS NOT NULL AND m.organization_id=org_id THEN
      PERFORM FROM public.accounts ac JOIN app_private.bank_receivers ar ON ar.account_id=ac.id
        WHERE ar.id=m.receiver_id AND ac.organization_id=org_id FOR SHARE OF ac NOWAIT;
      PERFORM FROM app_private.bank_receivers ar WHERE ar.id=m.receiver_id FOR UPDATE;
      PERFORM FROM app_private.bank_source_mappings z WHERE z.id=m.id FOR UPDATE;
    END IF;
  END LOOP;
  SELECT * INTO old_tx FROM app_private.bank_transactions u WHERE u.id=e.tx_id;
  SELECT * INTO e FROM app_private.bank_transaction_events j WHERE j.event_id=$1 AND j.lease=$2
    AND j.source_id=r.source_id AND j.tx_id IS NOT DISTINCT FROM old_tx.id
    AND j.state='running' AND NOT j.paused AND j.lease_until>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN reject; END IF;
  IF before_lock IS NOT NULL THEN
    route:=app_private.bank_rec_route_v1($1,ob);
    IF before_lock<>route OR substring(e.prepared,1,32) IS DISTINCT FROM sha256(convert_to(ob::text,'UTF8'))
      OR (why IS DISTINCT FROM 'ambiguous_account' AND substring(e.prepared,33) IS DISTINCT FROM sha256(convert_to(route::text,'UTF8')))
      THEN RETURN reject; END IF;
    IF why IN ('clock','source_changed') THEN outcome:='unknown'; END IF;
  END IF;
  -- Lease hoặc tuyến đã đổi thì không được đóng cả liên kết cũ.
  FOREACH org_id IN ARRAY affected LOOP
    IF locked_groups ? org_id::text THEN
      gids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(locked_groups->org_id::text));
      PERFORM app_private.bank_rec_expire_v1(org_id,'{}',gids);
    END IF;
  END LOOP;
  IF outcome='failed' AND e.attempts<3 THEN
    UPDATE app_private.bank_transaction_events j SET state='queued',reason=why,lease=NULL,lease_until=NULL,prepared=NULL,
      next_at=clock_timestamp()+CASE WHEN e.attempts=1 THEN interval '1 minute' ELSE interval '5 minutes' END WHERE j.event_id=$1;
    RETURN '{"accepted":true,"state":"queued"}';
  END IF;
  IF weak_ids IS NOT NULL THEN
    UPDATE app_private.bank_transactions u SET state='held',rev=rev+1
      WHERE u.id=ANY(weak_ids) AND u.organization_id=ANY(affected) AND u.state='active';
    UPDATE app_private.bank_transaction_events j SET state='unmapped',reason='ambiguous_account',
      lease=NULL,lease_until=NULL,ticket=NULL,ticket_until=NULL,prepared=NULL
      WHERE j.tx_id IN (SELECT u.id FROM app_private.bank_transactions u WHERE u.organization_id=ANY(affected) AND u.id=ANY(weak_ids));
  END IF;
  IF why='disabled' AND old_tx.id IS NOT NULL AND old_tx.state='active' THEN
    UPDATE app_private.bank_transaction_events j SET state='done',reason=why,prepared=NULL,lease=NULL,lease_until=NULL
      WHERE j.event_id=$1;
    RETURN '{"accepted":true,"state":"done"}';
  END IF;
  IF outcome='done' THEN
    SELECT * INTO a FROM app_private.bank_receivers ar WHERE ar.id=m.receiver_id AND ar.organization_id=m.organization_id;
    t.id:=gen_random_uuid(); t.organization_id:=m.organization_id; t.account_id:=a.account_id; t.receiver_id:=a.id;
    t.group_id:=gen_random_uuid(); t.direction:='in'; t.amount:=(ob->>'amount')::numeric;
    t.bank_at:=(ob->>'bankAt')::timestamptz; t.occurred_at:=r.occurred_at; t.received_at:=r.received_at;
    t.effective_at:=eff; t.effective_day:=(eff AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
    t.time_basis:=CASE WHEN t.bank_at IS NULL THEN 'occurred' ELSE 'bank' END;
    t.precision_code:=ob->>'precision'; t.payer_name:=app_private.bank_rec_payer_v1(ob->>'payerName');
    t.room_code:=ob->>'roomCode'; t.balance_label:=ob->>'balanceLabel';
    IF t.balance_label IS NOT NULL THEN
      -- Chỉ nhãn sau giao dịch so được giữa các kênh.
      t.balance_scope:=CASE WHEN t.balance_label='after' THEN sha256('after')
        ELSE sha256(convert_to(jsonb_build_array(m.source_id,m.channel,m.sender_rule)::text,'UTF8')) END;
    END IF;
    t.ref_type:=ob->>'refType'; t.ref_code:=ob->>'refCode'; t.balance_tag:=decode(x->>'balanceTag','hex');
    t.dup_state:='single'; t.state:='active'; t.rev:=1;
  END IF;
  IF old_tx.id IS NOT NULL THEN
    changed:=outcome<>'done' OR old_tx.state<>'active' OR e.mapping_id<>m.id OR
      (old_tx.receiver_id,old_tx.account_id,old_tx.amount,old_tx.bank_at,old_tx.effective_at,old_tx.precision_code,
       old_tx.payer_name,old_tx.ref_type,old_tx.ref_code,old_tx.balance_tag,old_tx.balance_label,old_tx.balance_scope,old_tx.room_code) IS DISTINCT FROM
      (t.receiver_id,t.account_id,t.amount,t.bank_at,t.effective_at,t.precision_code,t.payer_name,t.ref_type,t.ref_code,t.balance_tag,t.balance_label,t.balance_scope,t.room_code);
    IF NOT changed THEN target:=old_tx.id;
    ELSE
      held:=EXISTS(SELECT FROM app_private.bank_links l WHERE l.organization_id=o AND l.group_id=old_tx.group_id AND l.closed_at IS NULL);
      UPDATE app_private.bank_transactions u SET state=CASE WHEN held THEN 'held' ELSE 'retired' END,rev=rev+1
        WHERE u.id=old_tx.id AND u.state IS DISTINCT FROM CASE WHEN held THEN 'held' ELSE 'retired' END;
      IF held THEN
        UPDATE app_private.bank_transaction_events j SET state='obsolete',reason='review_held',prepared=NULL,lease=NULL,lease_until=NULL
          WHERE j.event_id=$1;
        RETURN '{"accepted":true,"state":"obsolete"}';
      ELSIF m.organization_id<>o THEN
        UPDATE app_private.bank_transaction_events j SET state='queued',tx_id=NULL,mapping_id=NULL,map_rev=NULL,attempts=0,
          reason='mapping_changed',prepared=NULL,lease=NULL,lease_until=NULL WHERE j.event_id=$1;
        RETURN '{"accepted":true,"state":"queued"}';
      END IF;
    END IF;
  END IF;
  IF outcome='done' AND target IS NULL THEN
    t:=app_private.bank_rec_group_v1(t);
    INSERT INTO app_private.bank_transactions SELECT t.*;
    target:=t.id;
  END IF;
  UPDATE app_private.bank_transaction_events j SET state=outcome,reason=why,parser_rev=1,inspection=false,
    prepared=NULL,lease=NULL,lease_until=NULL,tx_id=target,mapping_id=coalesce(m.id,(route->>'blockedId')::uuid),map_rev=m.rev,
    bank_code=ob->>'bankCode',tail4=ob->>'tail4',account_tag=decode(ob->>'accountTag','hex'),
    sender_rule=CASE WHEN why IN ('ambiguous','unparsed') THEN x->>'senderRule' ELSE ob->>'senderRule' END,direction=CASE WHEN why='out' THEN 'out' ELSE ob->>'direction' END,
    amount=(ob->>'amount')::numeric,effective_at=eff,effective_day=(eff AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
  WHERE j.event_id=$1;
  RETURN jsonb_build_object('accepted',true,'state',outcome);
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Invalid observation' USING ERRCODE='22023';
  WHEN lock_not_available THEN
    -- Khối trên đã rollback. Trả đúng lease, không tính tranh chấp là lỗi giải mã.
    UPDATE app_private.bank_transaction_events j SET state='queued',lease=NULL,lease_until=NULL,prepared=NULL,
      attempts=greatest(0,j.attempts-1),next_at=clock_timestamp()
      WHERE j.event_id=$1 AND j.lease=$2 AND j.state='running' AND NOT j.paused AND j.lease_until>clock_timestamp();
    IF NOT FOUND THEN RETURN reject; END IF;
    RETURN '{"accepted":true,"state":"queued"}';
END
$fn$;


-- WorkManager 15 phút, Gmail khoảng 10 phút cả khi không có thư.
CREATE OR REPLACE FUNCTION app_private.bank_rec_beat_v1(s app_private.bank_event_sources,ch text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE hb timestamptz;
BEGIN
  IF NOT s.enabled OR s.revoked_at IS NOT NULL OR s.device_id IS NULL OR s.last_seen_at IS NULL OR NOT coalesce(CASE ch
    WHEN 'sms' THEN s.kind='android' AND s.heartbeat @> '{"smsEnabled":true,"smsPermission":true}'
    WHEN 'app' THEN s.kind='android' AND s.heartbeat @> '{"notificationsEnabled":true,"notificationAccess":true}'
    WHEN 'email' THEN s.kind='gmail' AND s.heartbeat @> '{"channel":"gmail"}' END,false) THEN RETURN NULL; END IF;
  hb:=(s.heartbeat->>'receivedAt')::timestamptz;
  IF hb IS NULL OR NOT isfinite(hb) OR hb>s.last_seen_at+interval '10 minutes' THEN RETURN NULL; END IF;
  RETURN least(s.last_seen_at,hb);
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_monitor_v1()
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE m record; tick timestamptz:=clock_timestamp(); threshold interval; since_at timestamptz; issue text;
BEGIN
  FOR m IN SELECT z.*,s.device_id,app_private.bank_rec_beat_v1(s,z.channel) AS beat,
      EXISTS (SELECT FROM app_private.bank_event_audit au WHERE au.source_id=z.source_id
        AND au.created_at>coalesce(z.checked_at,z.monitor_at) AND au.created_at<=tick
        AND (au.action IN ('set_source_enabled','revoke_source') OR (s.kind='gmail' AND au.action='rotate_source'))) AS changed
    FROM app_private.bank_source_mappings z JOIN app_private.bank_event_sources s ON s.id=z.source_id
    JOIN app_private.bank_settings cfg ON cfg.organization_id=z.organization_id AND cfg.enabled
    WHERE z.revoked_at IS NULL AND (upper_inf(z.valid) OR upper(z.valid)>coalesce(z.checked_at,z.monitor_at))
      AND (z.checked_at IS NULL OR z.checked_at<tick-interval '4 minutes')
    ORDER BY z.id FOR UPDATE OF z
  LOOP
    threshold:=CASE WHEN m.channel='email' THEN interval '30 minutes' ELSE interval '45 minutes' END;
    since_at:=greatest(m.monitor_at,coalesce(m.seen_at,m.monitor_at));
    issue:=CASE WHEN m.beat IS NULL OR m.changed OR m.monitored_device IS DISTINCT FROM m.device_id THEN 'channel_off'
      WHEN tick-m.beat>threshold OR m.beat-since_at>threshold THEN 'heartbeat_lost'
      WHEN tick-coalesce(m.checked_at,m.monitor_at)>interval '10 minutes' THEN 'schedule_lost' END;
    IF issue IS NOT NULL THEN
      INSERT INTO app_private.bank_source_gaps(organization_id,mapping_id,start_at,reason)
        VALUES(m.organization_id,m.id,since_at,issue) ON CONFLICT DO NOTHING;
      -- Mất quyền hoặc đổi thiết bị ngay trong lúc im lặng là lỗ thật.
      IF issue='channel_off' THEN
        UPDATE app_private.bank_source_gaps SET reason=issue WHERE mapping_id=m.id AND end_at IS NULL;
      END IF;
    END IF;
    IF m.beat IS NOT NULL AND tick-m.beat<=threshold THEN
      UPDATE app_private.bank_source_gaps SET end_at=m.beat,
        recover_at=CASE WHEN reason='heartbeat_lost' AND m.channel IN ('sms','email') THEN tick+interval '30 minutes' END
        WHERE mapping_id=m.id AND end_at IS NULL AND start_at<m.beat;
    END IF;
    UPDATE app_private.bank_source_mappings SET checked_at=tick,seen_at=greatest(seen_at,m.beat),
      monitored_device=m.device_id WHERE id=m.id;
  END LOOP;
END
$fn$;

-- Tính một lần theo sổ cho cả tập ngày của match. Cắt từng cửa sổ sau khi trừ lỗ và ngày tin lỗi.
CREATE OR REPLACE FUNCTION app_private.bank_rec_windows_v1(o uuid,a uuid,starts date[],ends date[])
RETURNS TABLE(day date,coverage jsonb) LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET timezone='Asia/Ho_Chi_Minh' SET plan_cache_mode=force_generic_plan AS $fn$
BEGIN
  RETURN QUERY
  WITH spans AS MATERIALIZED (
    SELECT lo,hi,tstzrange(lo::timestamptz,greatest(lo::timestamptz,least((hi+1)::timestamptz,statement_timestamp())),'[)') w
    FROM unnest(starts,ends) i(lo,hi)
  ), bounds AS (
    SELECT tstzrange(min(lower(w)),max(upper(w)),'[)') AS w FROM spans
  ), maps AS MATERIALIZED (
    SELECT m.*,r.bank_code,r.tail4,r.account_tag,m.valid * b.w AS period,
      CASE WHEN s.device_id=m.monitored_device THEN app_private.bank_rec_beat_v1(s,m.channel) END AS beat,
      CASE WHEN m.channel='email' THEN interval '30 minutes' ELSE interval '45 minutes' END AS threshold
    FROM app_private.bank_receivers r JOIN app_private.bank_source_mappings m ON m.receiver_id=r.id
      AND m.organization_id=o AND m.revoked_at IS NULL
    JOIN app_private.bank_event_sources s ON s.id=m.source_id AND (s.organization_id IS NULL OR s.organization_id=o)
    CROSS JOIN bounds b WHERE r.organization_id=o AND r.account_id=a AND m.valid && b.w
  ), waiting AS MATERIALIZED (
    SELECT raw.source_id,app_private.bank_rec_channel_v1(raw.event_type) AS channel,
      e.sender_rule,e.bank_code,e.tail4,e.account_tag,
      CASE WHEN e.reason='clock' THEN raw.occurred_at ELSE coalesce(e.effective_at,raw.occurred_at) END AS at_time
    FROM app_private.bank_inbound_events raw LEFT JOIN app_private.bank_transaction_events e ON e.event_id=raw.id
    WHERE raw.source_id IN (SELECT source_id FROM maps) AND raw.event_type<>'gateway.test'
      AND (e.event_id IS NULL OR e.state IN ('queued','running','unknown','failed','unmapped')
        OR e.reason IN ('timeout','review_held','source_changed'))
      AND e.reason IS DISTINCT FROM 'sender'
  ), pending AS (
    SELECT m.id,range_agg(tstzrange(p.at_time::date::timestamptz,(p.at_time::date+1)::timestamptz,'[)')) AS holes
    FROM maps m JOIN waiting p ON p.source_id=m.source_id AND p.channel=m.channel AND m.valid @> p.at_time
      AND (p.sender_rule IS NULL OR p.sender_rule=m.sender_rule)
      AND (p.bank_code IS NULL OR p.bank_code=m.bank_code)
      AND (p.tail4 IS NULL OR app_private.bank_rec_tail_v1(p.tail4,m.tail4))
      AND (p.account_tag IS NULL OR m.account_tag IS NULL OR p.account_tag=m.account_tag)
    GROUP BY m.id
  ), channels AS MATERIALIZED (
    SELECT m.receiver_id,m.period,m.monitor_at,f.first_day,
      (tstzmultirange(m.period) - coalesce((SELECT range_agg(tstzrange(g.start_at,CASE WHEN g.recover_at IS NULL THEN g.end_at END,'[)'))
         FROM app_private.bank_source_gaps g WHERE g.organization_id=o AND g.mapping_id=m.id
           AND (g.recover_at IS NULL OR g.recover_at>statement_timestamp())),'{}'::tstzmultirange)
       - coalesce(p.holes,'{}'::tstzmultirange))
      * CASE WHEN f.first_day IS NULL THEN '{}'::tstzmultirange
        ELSE tstzmultirange(tstzrange(f.first_day::timestamptz,
          CASE WHEN m.checked_at>=statement_timestamp()-interval '10 minutes'
            AND m.beat>=statement_timestamp()-m.threshold
            AND m.beat-greatest(m.monitor_at,m.seen_at)<=m.threshold
            THEN NULL ELSE greatest(f.first_day::timestamptz,m.monitor_at,least(m.seen_at,m.checked_at,m.beat)) END,'[)')) END AS healthy
    FROM maps m LEFT JOIN pending p ON p.id=m.id CROSS JOIN LATERAL (
      SELECT min(e.effective_day) AS first_day FROM app_private.bank_transaction_events e
        WHERE e.source_id=m.source_id AND e.mapping_id=m.id AND e.direction='in' AND e.state='done' AND m.valid @> e.effective_at
    ) f
  ), per_receiver AS MATERIALIZED (
    SELECT receiver_id,range_agg(period) expected,range_agg(healthy) good FROM channels GROUP BY receiver_id
  ), missing AS MATERIALIZED (
    SELECT tstzmultirange(b.w)-coalesce(range_agg(expected),'{}'::tstzmultirange)
      + coalesce(range_agg(expected-good),'{}'::tstzmultirange) AS holes
    FROM bounds b LEFT JOIN per_receiver ON true GROUP BY b.w
  ), sliced AS (
    SELECT s.*,tstzmultirange(s.w)*m.holes AS gaps FROM spans s CROSS JOIN missing m
  )
  SELECT lo,jsonb_build_object('mapped',v.mapped,'covered',NOT isempty(w) AND isempty(gaps),
    'from',lo,'to',least(hi,current_date),'firstDay',v.first_day,'estimated',coalesce(lower(w)<v.monitored,false),
    'missing',coalesce((SELECT jsonb_agg(jsonb_build_object('from',lower(g),'to',upper(g)) ORDER BY lower(g)) FROM unnest(gaps) g),'[]'::jsonb))
  FROM sliced CROSS JOIN LATERAL (
    SELECT count(*)>0 AS mapped,min(first_day) AS first_day,max(monitor_at) AS monitored FROM channels WHERE period && w
  ) v;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_coverage_v1(o uuid,a uuid,lo date,hi date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT coverage FROM app_private.bank_rec_windows_v1(o,a,ARRAY[lo],ARRAY[hi])
$fn$;

-- Cùng ref với work_ai_tick_v1. Có dấu TEST thì bắt buộc dùng đúng một ref TEST hợp lệ.
CREATE OR REPLACE FUNCTION app_private.bank_rec_dispatch_v1()
RETURNS integer LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE prod_ref constant text:='tryymsxyyckgbrmmvozx'; ref_id text; endpoint text; tickets jsonb;
  monitoring boolean; catch_up boolean; retry boolean; ready_now boolean;
BEGIN
  -- Một truy vấn khi nhàn rỗi. Không duyệt inbox cho tới khi last_event_at thay đổi.
  -- Chỉ lô inspect do quản trị viên tạo mới chạy được khi tất cả công tắc đang tắt.
  WITH live AS MATERIALIZED (
    SELECT m.id,m.source_id,m.checked_at,m.scanned_event_at,m.valid,m.monitor_at
    FROM app_private.bank_settings cfg JOIN app_private.bank_source_mappings m ON m.organization_id=cfg.organization_id
    WHERE cfg.enabled AND m.revoked_at IS NULL
  )
  SELECT EXISTS (SELECT FROM live WHERE (checked_at IS NULL OR checked_at<now()-interval '4 minutes')
        AND (upper_inf(valid) OR upper(valid)>coalesce(checked_at,monitor_at))),
    EXISTS (SELECT FROM live m JOIN app_private.bank_event_sources s ON s.id=m.source_id
      WHERE m.scanned_event_at IS DISTINCT FROM coalesce(s.last_event_at,s.created_at) AND s.enabled AND s.revoked_at IS NULL),
    EXISTS (SELECT FROM live) AND EXISTS (SELECT FROM app_private.bank_transaction_events e
      WHERE e.parser_rev<1 OR (e.reason='disabled' AND e.mapping_id IN (SELECT id FROM live))),
    CASE WHEN EXISTS (SELECT FROM live) THEN
      EXISTS (SELECT FROM app_private.bank_transaction_events WHERE state='queued' AND NOT paused
        AND next_at<=now() AND (ticket IS NULL OR ticket_until<=now()))
      OR EXISTS (SELECT FROM app_private.bank_transaction_events WHERE state='running' AND lease_until<=now())
    ELSE EXISTS(SELECT FROM app_private.bank_transaction_events WHERE inspection AND NOT paused AND state IN ('queued','running')) END
  INTO monitoring,catch_up,retry,ready_now;
  IF NOT (monitoring OR catch_up OR retry OR ready_now) THEN RETURN 0; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('bank_rec_map_v1',0)) THEN RETURN 0; END IF;
  IF monitoring THEN PERFORM app_private.bank_rec_monitor_v1(); END IF;
  IF NOT (catch_up OR retry OR ready_now) THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace=to_regnamespace('net') AND proname='http_post')
    THEN RETURN 0; END IF;
  IF to_regclass('test_env.danh_dau') IS NOT NULL THEN
    SELECT min(d.ref) INTO ref_id FROM test_env.danh_dau d HAVING count(*)=1;
    IF ref_id IS NULL OR ref_id !~ '^[a-z0-9]{20}$' OR ref_id=prod_ref THEN RETURN 0; END IF;
  ELSE ref_id:=prod_ref;
  END IF;
  endpoint:='https://'||ref_id||'.supabase.co/functions/v1/bank-reconcile-worker';
  IF NOT pg_try_advisory_xact_lock(hashtextextended('bank_rec_ticket_v1',0)) THEN RETURN 0; END IF;
  IF catch_up THEN
    -- Cùng snapshot với anti-join để không bỏ qua tin vừa commit.
    WITH changed AS (
      UPDATE app_private.bank_source_mappings z SET scanned_event_at=coalesce(s.last_event_at,s.created_at)
      FROM app_private.bank_event_sources s,app_private.bank_settings cfg
      WHERE s.id=z.source_id AND cfg.organization_id=z.organization_id AND cfg.enabled AND z.revoked_at IS NULL
        AND z.scanned_event_at IS DISTINCT FROM coalesce(s.last_event_at,s.created_at)
        AND app_private.bank_rec_enabled_source_v1(z.source_id)
      RETURNING z.source_id
    )
    INSERT INTO app_private.bank_transaction_events(event_id,source_id,channel,parser_rev)
    SELECT raw.id,raw.source_id,app_private.bank_rec_channel_v1(raw.event_type),1
    FROM (SELECT DISTINCT source_id FROM changed) m
    JOIN app_private.bank_inbound_events raw ON raw.source_id=m.source_id AND raw.event_type<>'gateway.test'
    LEFT JOIN app_private.bank_transaction_events e ON e.event_id=raw.id
    WHERE e.event_id IS NULL AND EXISTS(SELECT FROM app_private.bank_source_mappings z
      WHERE z.source_id=m.source_id AND z.revoked_at IS NULL
        AND (z.valid @> raw.occurred_at OR z.valid @> raw.received_at))
    ORDER BY raw.id ON CONFLICT DO NOTHING;
  END IF;
  IF retry THEN
    UPDATE app_private.bank_transaction_events e SET state='queued',parser_rev=1,attempts=0,next_at=clock_timestamp(),
      reason=NULL,ticket=NULL,ticket_until=NULL,prepared=NULL
      WHERE e.state NOT IN ('running','queued') AND (e.parser_rev<1 OR (e.reason='disabled' AND EXISTS(
        SELECT FROM app_private.bank_source_mappings m JOIN app_private.bank_settings cfg
          ON cfg.organization_id=m.organization_id AND cfg.enabled WHERE m.id=e.mapping_id AND m.revoked_at IS NULL)))
        AND app_private.bank_rec_enabled_source_v1(e.source_id);
  END IF;
  UPDATE app_private.bank_transaction_events e SET state=CASE WHEN e.tx_id IS NULL THEN 'unknown' ELSE 'done' END,
    reason='source_changed',lease=NULL,lease_until=NULL,ticket=NULL,ticket_until=NULL,prepared=NULL
    FROM app_private.bank_event_sources s,app_private.bank_inbound_events raw
    WHERE e.state IN ('queued','running') AND e.source_id=s.id AND raw.id=e.event_id
      AND (s.device_id IS DISTINCT FROM raw.device_id OR s.revoked_at IS NOT NULL OR NOT s.enabled);
  UPDATE app_private.bank_transaction_events e SET state=CASE WHEN attempts<3 THEN 'queued'
      WHEN tx_id IS NULL THEN 'failed' ELSE 'done' END,reason='timeout',lease=NULL,lease_until=NULL,prepared=NULL,
      next_at=lease_until+CASE WHEN attempts=1 THEN interval '1 minute' ELSE interval '5 minutes' END
    WHERE state='running' AND lease_until<=clock_timestamp();
  -- Giữ cả lô lịch cho tới khi hết vé và lease. Không cấp xen với đường wake.
  IF EXISTS (SELECT FROM app_private.bank_transaction_events
    WHERE ticket_until>clock_timestamp() OR lease_until>clock_timestamp()) THEN RETURN 0; END IF;
  WITH ready AS (
    SELECT j.event_id FROM app_private.bank_transaction_events j
    JOIN app_private.bank_inbound_events raw ON raw.id=j.event_id
    JOIN app_private.bank_event_sources s ON s.id=j.source_id AND s.device_id=raw.device_id AND s.enabled AND s.revoked_at IS NULL
    WHERE j.state='queued' AND NOT j.paused AND j.attempts<3 AND j.next_at<=clock_timestamp()
      AND (j.ticket IS NULL OR j.ticket_until<=clock_timestamp()) AND raw.event_type<>'gateway.test'
      AND (j.inspection OR app_private.bank_rec_enabled_source_v1(j.source_id))
    ORDER BY j.next_at,j.event_id LIMIT 100 FOR UPDATE OF j SKIP LOCKED
  ), issued AS (
    UPDATE app_private.bank_transaction_events e SET scheduled=true,ticket=gen_random_uuid(),ticket_until=clock_timestamp()+interval '6 minutes'
    FROM ready WHERE e.event_id=ready.event_id RETURNING e.ticket
  )
  SELECT jsonb_agg(ticket) INTO tickets FROM issued;
  IF tickets IS NULL THEN RETURN 0; END IF;
  PERFORM net.http_post(url:=endpoint,headers:='{"Content-Type":"application/json"}'::jsonb,
    body:=jsonb_build_object('tickets',tickets),timeout_milliseconds:=300000);
  RETURN jsonb_array_length(tickets);
END
$fn$;
DO $cron$
BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('bank-rec-dispatch','*/5 * * * *','SELECT app_private.bank_rec_dispatch_v1()');
  END IF;
END
$cron$;

ALTER FUNCTION app_private.bank_rec_ambiguous_v1(uuid,text,text,tstzrange,text,bytea) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_channel_v1(text) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_org_v1(uuid) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_enabled_source_v1(uuid) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_queue_v1(uuid,tstzrange,uuid,boolean,boolean) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_route_v1(uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_group_v1(app_private.bank_transactions) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_beat_v1(app_private.bank_event_sources,text) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_monitor_v1() OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_windows_v1(uuid,uuid,date[],date[]) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_coverage_v1(uuid,uuid,date,date) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_dispatch_v1() OWNER TO postgres;
ALTER FUNCTION public.bank_rec_map_v1(uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_sources_v1(jsonb,jsonb,integer) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_wake_v1(uuid,uuid) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_claim_v1(uuid) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_prepare_v1(uuid,uuid,text,jsonb) OWNER TO postgres;
ALTER FUNCTION public.bank_rec_finish_v1(uuid,uuid,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ambiguous_v1(uuid,text,text,tstzrange,text,bytea) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_channel_v1(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_org_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_enabled_source_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_queue_v1(uuid,tstzrange,uuid,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_route_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_group_v1(app_private.bank_transactions) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_beat_v1(app_private.bank_event_sources,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_monitor_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_windows_v1(uuid,uuid,date[],date[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_coverage_v1(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_dispatch_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_map_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_sources_v1(jsonb,jsonb,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_wake_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_claim_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_prepare_v1(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.bank_rec_finish_v1(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_map_v1(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_sources_v1(jsonb,jsonb,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_wake_v1(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_claim_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_prepare_v1(uuid,uuid,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_finish_v1(uuid,uuid,text,jsonb) TO service_role;
