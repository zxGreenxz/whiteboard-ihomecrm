-- A private DM authorizes one expense statement. The worker proves the original message and
-- album, the broker binds the validated rows, and the financial RPC runs with the sender's JWT.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

INSERT INTO app_private.hermes_capabilities(capability,mode,enabled)
VALUES ('income_expenses.statement_create','action',true) ON CONFLICT (capability) DO NOTHING;
INSERT INTO app_private.hermes_action_policies(action,capability,crm_permission,action_class,confirm,private_only)
VALUES ('expense.statement_create','income_expenses.statement_create','income_expenses.create','money','always',true)
ON CONFLICT (action) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_private.hermes_expense_statement_orders (
  order_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, user_id uuid NOT NULL,
  connection_id uuid NOT NULL REFERENCES app_private.hermes_connections(id), connection_epoch bigint NOT NULL,
  binding_id uuid NOT NULL REFERENCES app_private.hermes_zalo_bindings(id), binding_epoch bigint NOT NULL,
  account_id uuid NOT NULL, message_id text NOT NULL, sent_ms bigint NOT NULL,
  command_text text NOT NULL, photos jsonb NOT NULL, evidence_key text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '24 hours'),
  bound_params jsonb, grant_key text, needs_resolution boolean NOT NULL DEFAULT false,
  CHECK ((bound_params IS NULL) = (grant_key IS NULL)),
  UNIQUE(account_id,message_id), UNIQUE(organization_id,user_id,evidence_key)
);
ALTER TABLE app_private.hermes_expense_statement_orders OWNER TO postgres;
ALTER TABLE app_private.hermes_expense_statement_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.hermes_expense_statement_orders FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
CREATE TABLE IF NOT EXISTS app_private.hermes_expense_statement_events (
  account_id uuid NOT NULL,message_id text NOT NULL,order_id uuid NOT NULL REFERENCES app_private.hermes_expense_statement_orders(order_id),
  sent_ms bigint NOT NULL,command_text text NOT NULL,photos jsonb NOT NULL,PRIMARY KEY(account_id,message_id)
);
ALTER TABLE app_private.hermes_expense_statement_events OWNER TO postgres;
ALTER TABLE app_private.hermes_expense_statement_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.hermes_expense_statement_events FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_photos_ok_v1(photos jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE photo jsonb;
BEGIN
  IF jsonb_typeof(photos) IS DISTINCT FROM 'array' OR jsonb_array_length(photos)<>2 THEN RETURN false; END IF;
  FOR photo IN SELECT value FROM jsonb_array_elements(photos) LOOP
    IF jsonb_typeof(photo) IS DISTINCT FROM 'object' OR photo-ARRAY['sha256','bytes','mime']<>'{}'::jsonb
      OR COALESCE(photo->>'sha256','') !~ '^[0-9a-f]{64}$'
      OR COALESCE(photo->>'mime','') NOT IN ('image/jpeg','image/png','image/webp')
      OR jsonb_typeof(photo->'bytes') IS DISTINCT FROM 'number' OR COALESCE(photo->>'bytes','') !~ '^[1-9][0-9]{0,6}$'
      THEN RETURN false; END IF;
    IF (photo->>'bytes')::int > 5242880 THEN RETURN false; END IF;
  END LOOP;
  RETURN photos#>>'{0,sha256}' <> photos#>>'{1,sha256}';
END $fn$;
ALTER FUNCTION app_private.hermes_statement_photos_ok_v1(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_photos_ok_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

CREATE OR REPLACE FUNCTION public.hermes_zalo_expense_statement_order_v1(
  p_account uuid,p_instance uuid,p_generation uuid,p_sender text,p_message text,p_sent_ms bigint,p_confirmation text,p_photos jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE x app_private.hermes_zalo_bindings; o app_private.hermes_expense_statement_orders; e app_private.hermes_expense_statement_events;
  now_at timestamptz:=clock_timestamp(); evidence text; canonical_photos jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'hermes_zalo_denied' USING ERRCODE='42501'; END IF;
  IF COALESCE(p_sender,'') !~ '^[1-9][0-9]{0,39}$' OR COALESCE(p_message,'') !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(btrim(COALESCE(p_confirmation,''))) NOT BETWEEN 1 AND 1600 OR p_sent_ms IS NULL
     OR p_sent_ms NOT BETWEEN floor(extract(epoch FROM now_at-interval '5 minutes')*1000) AND floor(extract(epoch FROM now_at+interval '30 seconds')*1000)
     OR NOT app_private.hermes_statement_photos_ok_v1(p_photos) THEN RETURN NULL; END IF;
  SELECT b.* INTO x FROM app_private.hermes_zalo_bindings b
    JOIN app_private.hermes_connections c ON c.id=b.connection_id AND c.epoch=b.connection_epoch AND c.state='ACTIVE'
      AND c.organization_id=b.organization_id AND c.user_id=b.user_id AND c.assistant_id=b.assistant_id
    JOIN app_private.hermes_org_policies policy ON policy.organization_id=c.organization_id AND policy.enabled
    JOIN public.zalo_accounts a ON a.id=b.account_id AND a.organization_id=b.organization_id AND a.kind='personal' AND a.status='connected'
    JOIN app_private.hermes_zalo_bots bot ON bot.account_id=a.id AND bot.organization_id=a.organization_id AND bot.enabled AND bot.version=b.bot_version
    JOIN app_private.hermes_zalo_ingress_sessions i ON i.account_id=a.id AND i.organization_id=a.organization_id AND i.own_uid=a.zalo_uid
      AND i.account_owner_id=a.user_id AND i.login_requested_at IS NOT DISTINCT FROM a.login_requested_at
    JOIN public.zalo_worker_lease lease ON lease.id='singleton' AND lease.instance_id=i.instance_id AND lease.heartbeat_at>now_at-interval '30 seconds'
    WHERE b.state='ACTIVE' AND a.id=p_account AND b.sender_uid=p_sender AND p_sender<>i.own_uid
      AND i.instance_id=p_instance AND i.generation=p_generation AND p_sent_ms >= floor(extract(epoch FROM greatest(i.registered_at,b.activated_at))*1000)
      AND ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'] <@ c.action_capabilities
      AND ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'] <@ policy.action_capabilities
    FOR SHARE OF b,c,policy;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Serialize even a secondary delivery ID, before reserving a new pair of files.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_account::text||':'||p_message,0));
  SELECT * INTO e FROM app_private.hermes_expense_statement_events WHERE account_id=p_account AND message_id=p_message;
  IF FOUND THEN
    IF e.sent_ms IS DISTINCT FROM p_sent_ms OR e.command_text IS DISTINCT FROM p_confirmation OR e.photos IS DISTINCT FROM p_photos THEN RETURN NULL; END IF;
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=e.order_id AND organization_id=x.organization_id
      AND user_id=x.user_id AND connection_id=x.connection_id AND connection_epoch=x.connection_epoch AND binding_id=x.id AND binding_epoch=x.epoch;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('orderId',o.order_id);
  END IF;
  SELECT string_agg(p->>'sha256', ':' ORDER BY p->>'sha256'), jsonb_agg(p ORDER BY p->>'sha256')
    INTO evidence, canonical_photos FROM jsonb_array_elements(p_photos) p;
  INSERT INTO app_private.hermes_expense_statement_orders(organization_id,user_id,connection_id,connection_epoch,binding_id,binding_epoch,
    account_id,message_id,sent_ms,command_text,photos,evidence_key)
    VALUES (x.organization_id,x.user_id,x.connection_id,x.connection_epoch,x.id,x.epoch,p_account,p_message,p_sent_ms,p_confirmation,canonical_photos,evidence)
    ON CONFLICT DO NOTHING RETURNING * INTO o;
  IF NOT FOUND THEN
    SELECT * INTO o FROM app_private.hermes_expense_statement_orders
      WHERE organization_id=x.organization_id AND user_id=x.user_id AND evidence_key=evidence FOR UPDATE;
    IF NOT FOUND OR o.connection_id<>x.connection_id OR o.connection_epoch<>x.connection_epoch OR o.binding_id<>x.id OR o.binding_epoch<>x.epoch
      OR o.account_id<>p_account OR o.photos IS DISTINCT FROM canonical_photos OR (o.message_id=p_message AND (o.sent_ms<>p_sent_ms OR o.command_text<>p_confirmation))
      OR EXISTS (SELECT 1 FROM app_private.hermes_expense_statement_orders old WHERE old.account_id=p_account AND old.message_id=p_message AND old.order_id<>o.order_id)
      THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO app_private.hermes_expense_statement_events(account_id,message_id,order_id,sent_ms,command_text,photos)
    VALUES(p_account,p_message,o.order_id,p_sent_ms,p_confirmation,p_photos);
  IF o.message_id<>p_message AND (o.needs_resolution OR o.expires_at<=now_at) AND NOT EXISTS(
    SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id AND r.request_id=o.order_id) THEN
    -- A fresh, trusted command with the same pair can correct an unresolved/expired batch.
    -- Re-delivery of an old message never renews or changes the plan.
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=NULL,grant_key=NULL,needs_resolution=false,
      expires_at=now_at+interval '24 hours' WHERE order_id=o.order_id;
  END IF;
  RETURN jsonb_build_object('orderId',o.order_id);
END $fn$;
ALTER FUNCTION public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb) TO service_role;

-- The order contains the media identity from the worker. Transient cache references stay
-- out of the financial identity so a redelivery of the same bytes can recover a receipt.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_plan_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE rows jsonb:=p->'items'; sums jsonb:=p->'totals'; photos jsonb; row jsonb; photo jsonb; k text;
  last_no int:=0; total numeric:=0;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['orderId','items','photos','totals']<>'{}'::jsonb
     OR COALESCE(p->>'orderId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     OR jsonb_typeof(rows) IS DISTINCT FROM 'array' OR jsonb_array_length(rows) NOT BETWEEN 1 AND 30
     OR jsonb_typeof(p->'photos') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'photos')<>2
     OR jsonb_typeof(sums) IS DISTINCT FROM 'object' OR sums-ARRAY['count','expense','offset','paid']<>'{}'::jsonb
     THEN RETURN NULL; END IF;
  FOREACH k IN ARRAY ARRAY['count','expense','offset','paid'] LOOP
    IF jsonb_typeof(sums->k) IS DISTINCT FROM 'number' OR COALESCE(sums->>k,'') !~ '^-?(0|[1-9][0-9]{0,14})$' THEN RETURN NULL; END IF;
  END LOOP;
  FOR row IN SELECT value FROM jsonb_array_elements(rows) LOOP
    IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR row-ARRAY['sourceRow','buildingName','roomName','amount','content','category','payee','voucherDate','voucherDatePhrase','period','cashbook']<>'{}'::jsonb
       OR jsonb_typeof(row->'sourceRow') IS DISTINCT FROM 'number' OR COALESCE(row->>'sourceRow','') !~ '^[1-9][0-9]{0,5}$'
       OR jsonb_typeof(row->'amount') IS DISTINCT FROM 'number' OR COALESCE(row->>'amount','') !~ '^[1-9][0-9]{0,12}$'
       OR jsonb_typeof(row->'content') IS DISTINCT FROM 'string' OR length(btrim(row->>'content')) NOT BETWEEN 1 AND 200
       OR jsonb_typeof(row->'buildingName') IS DISTINCT FROM 'string' OR length(btrim(row->>'buildingName')) NOT BETWEEN 1 AND 120
       THEN RETURN NULL; END IF;
    FOREACH k IN ARRAY ARRAY['roomName','category','payee','voucherDate','voucherDatePhrase','period','cashbook'] LOOP
      IF row ? k AND (jsonb_typeof(row->k) IS DISTINCT FROM 'string' OR length(btrim(row->>k)) NOT BETWEEN 1 AND 200) THEN RETURN NULL; END IF;
    END LOOP;
    IF row ? 'voucherDate' AND row->>'voucherDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR row ? 'period' AND row->>'period' !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       OR row ? 'voucherDatePhrase' AND NOT row ? 'voucherDate' THEN RETURN NULL; END IF;
    IF (row->>'sourceRow')::int<=last_no THEN RETURN NULL; END IF;
    last_no:=(row->>'sourceRow')::int; total:=total+(row->>'amount')::numeric;
  END LOOP;
  IF (sums->>'count')::numeric<>jsonb_array_length(rows) OR (sums->>'expense')::numeric<>total
     OR (sums->>'offset')::numeric>0 OR (sums->>'paid')::numeric<0 OR (sums->>'paid')::numeric<>total+(sums->>'offset')::numeric
     THEN RETURN NULL; END IF;
  photos:='[]'::jsonb;
  FOR photo IN SELECT value FROM jsonb_array_elements(p->'photos') ORDER BY value->>'sha256' LOOP
    IF COALESCE(photo->>'photoRef','') !~ '^zimg_[a-f0-9]{32}$' THEN RETURN NULL; END IF;
    photos:=photos||jsonb_build_array(photo-'photoRef');
  END LOOP;
  IF NOT app_private.hermes_statement_photos_ok_v1(photos) OR p#>>'{photos,0,photoRef}'=p#>>'{photos,1,photoRef}' THEN RETURN NULL; END IF;
  RETURN jsonb_set(p,'{photos}',photos);
END $fn$;
ALTER FUNCTION app_private.hermes_statement_plan_v1(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_plan_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

CREATE OR REPLACE FUNCTION app_private.hermes_store_bind_expense_statement_v1(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE b jsonb:=payload->'binding'; plan jsonb:=app_private.hermes_statement_plan_v1(payload->'params');
  o app_private.hermes_expense_statement_orders; c app_private.hermes_connections; applied boolean; needed text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR payload-ARRAY['binding','requestId','params']<>'{}'::jsonb
    OR plan IS NULL OR plan->>'orderId' IS DISTINCT FROM payload->>'requestId' THEN RETURN jsonb_build_object('outcome','rejected','reason','invalid_params'); END IF;
  BEGIN
    c:=app_private.hermes_private_command_connection_v1(b->>'tokenDigest');
  EXCEPTION WHEN insufficient_privilege THEN RETURN jsonb_build_object('outcome','rejected','reason','not_allowed');
  END;
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=(plan->>'orderId')::uuid FOR UPDATE;
  IF NOT FOUND OR c.id::text IS DISTINCT FROM b->>'connectionId' OR c.epoch::text IS DISTINCT FROM b->>'expectedEpoch'
     OR c.state IS DISTINCT FROM 'ACTIVE' OR c.id IS DISTINCT FROM o.connection_id OR c.user_id IS DISTINCT FROM o.user_id
     OR c.organization_id IS DISTINCT FROM o.organization_id OR c.epoch IS DISTINCT FROM o.connection_epoch
     OR NOT COALESCE(needed<@c.action_capabilities,false)
     OR NOT EXISTS (SELECT 1 FROM app_private.hermes_org_policies po WHERE po.organization_id=o.organization_id AND po.enabled AND needed<@po.action_capabilities)
     OR NOT EXISTS (SELECT 1 FROM app_private.hermes_zalo_bindings x WHERE x.id=o.binding_id AND x.state='ACTIVE' AND x.epoch=o.binding_epoch AND x.connection_epoch=c.epoch AND x.connection_id=c.id)
     THEN RETURN jsonb_build_object('outcome','rejected','reason','not_allowed'); END IF;
  IF o.photos IS DISTINCT FROM plan->'photos' THEN RETURN jsonb_build_object('outcome','rejected','reason','evidence_required'); END IF;
  IF o.bound_params IS NOT NULL AND o.bound_params IS DISTINCT FROM plan THEN RETURN jsonb_build_object('outcome','rejected','reason','request_conflict'); END IF;
  SELECT EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=o.organization_id AND r.user_id=o.user_id
     AND r.connection_id=c.id AND r.request_id=o.order_id AND r.action='expense.statement_create' AND r.state='applied') INTO applied;
  IF NOT applied AND o.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('outcome','rejected','reason','evidence_required'); END IF;
  IF o.bound_params IS NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET bound_params=plan, grant_key=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')
      WHERE order_id=o.order_id RETURNING * INTO o;
  END IF;
  RETURN jsonb_build_object('grant',o.grant_key,'replay',applied);
END $fn$;
ALTER FUNCTION app_private.hermes_store_bind_expense_statement_v1(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_store_bind_expense_statement_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_store_bind_expense_statement_v1(jsonb) TO hermes_store_executor;

CREATE TABLE IF NOT EXISTS app_private.hermes_statement_service_categories (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id),
  category_id uuid NOT NULL REFERENCES public.income_expense_types(id)
);
ALTER TABLE app_private.hermes_statement_service_categories OWNER TO postgres;
ALTER TABLE app_private.hermes_statement_service_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.hermes_statement_service_categories FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

CREATE OR REPLACE FUNCTION public.hermes_set_statement_service_category_v1(p_org uuid,p_category_id uuid,p_expected_category_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE previous uuid;
BEGIN
  IF auth.uid() IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' OR p_org IS NULL
    THEN RAISE EXCEPTION 'hermes_not_permitted' USING ERRCODE='42501'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  PERFORM app_private.hermes_member_v1(auth.uid(),p_org);
  IF app_private.is_actor_offboarded_v1() THEN RAISE EXCEPTION 'hermes_not_permitted' USING ERRCODE='42501'; END IF;
  PERFORM app_private.require_perm_v1(p_org,'users.edit','quản lý hạng mục bảng kê Hermes');
  SELECT category_id INTO previous FROM app_private.hermes_statement_service_categories WHERE organization_id=p_org FOR UPDATE;
  IF previous IS DISTINCT FROM p_expected_category_id THEN RAISE EXCEPTION 'hermes_category_changed' USING ERRCODE='PT409'; END IF;
  IF p_category_id IS NULL THEN DELETE FROM app_private.hermes_statement_service_categories WHERE organization_id=p_org;
  ELSE
    PERFORM 1 FROM public.income_expense_types t WHERE t.organization_id=p_org AND t.id=p_category_id
      AND app_private.hermes_expense_category_ok_v1(p_org,t.id) FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'hermes_invalid_category' USING ERRCODE='22023'; END IF;
    INSERT INTO app_private.hermes_statement_service_categories VALUES(p_org,p_category_id)
      ON CONFLICT (organization_id) DO UPDATE SET category_id=EXCLUDED.category_id;
  END IF;
  IF previous IS DISTINCT FROM p_category_id THEN
    PERFORM app_private.append_authz_audit_v1(p_org,'HERMES_POLICY_CHANGED','hermes_statement_service_category',p_org,
      jsonb_build_object('categoryId',previous),jsonb_build_object('categoryId',p_category_id),'Quản trị viên cập nhật hạng mục bảng kê');
  END IF;
  RETURN jsonb_build_object('categoryId',p_category_id);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_options_v1(base jsonb,kind text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(base->>'organizationId')::uuid; key constant text:='income_expenses.statement_create';
  needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
  caps jsonb; paths text[]; common_ids uuid[]; selected uuid; choices jsonb; category_choices jsonb; scope_ids uuid[]; offered text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid()::text IS DISTINCT FROM base->>'userId' OR org IS NULL THEN
    RAISE EXCEPTION 'hermes_not_permitted' USING ERRCODE='42501'; END IF;
  IF kind='org' THEN
    PERFORM app_private.require_perm_v1(org,'users.edit','quản lý quyền trợ lý Hermes');
    SELECT x.category_id INTO selected FROM app_private.hermes_statement_service_categories x WHERE x.organization_id=org;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'label',t.name) ORDER BY t.name,t.id),'[]') INTO category_choices
      FROM public.income_expense_types t WHERE t.organization_id=org AND app_private.hermes_expense_category_ok_v1(org,t.id);
    IF jsonb_array_length(category_choices)>1000 THEN RAISE EXCEPTION 'hermes_too_many_categories' USING ERRCODE='22023'; END IF;
    base:=base||jsonb_build_object('statementServiceCategory',jsonb_build_object('categoryId',selected,'choices',category_choices));
    paths:=ARRAY['choices','action'];
    IF NOT EXISTS (SELECT 1 FROM app_private.hermes_capabilities h WHERE h.capability=key AND h.enabled AND h.mode='action') THEN RETURN base; END IF;
  ELSIF kind IN ('connection','context') THEN
    SELECT po.scope_ids INTO scope_ids FROM app_private.hermes_org_policies po WHERE po.organization_id=org AND po.enabled AND needed<@po.action_capabilities;
    IF NOT FOUND OR (kind='connection' AND base->'enabled' IS DISTINCT FROM 'true'::jsonb) THEN RETURN base; END IF;
    caps:=public.hermes_action_capabilities_v1(org);
    IF caps->>'authorizationVersion' IS DISTINCT FROM base->>'authorizationVersion' OR caps->>'policyVersion' IS DISTINCT FROM base->>'policyVersion'
      THEN RAISE EXCEPTION 'hermes_context_changed' USING ERRCODE='PT409'; END IF;
    IF EXISTS(SELECT 1 FROM unnest(needed) k WHERE caps->'permissions'->k->'allowed' IS DISTINCT FROM 'true'::jsonb) THEN RETURN base; END IF;
    SELECT ARRAY(SELECT b::uuid FROM jsonb_array_elements_text(caps->'permissions'->key->'buildingIds') b
      WHERE (caps#>'{permissions,income_expenses.create,buildingIds}') ? b AND (caps#>'{permissions,income_expenses.add_photo,buildingIds}') ? b) INTO common_ids;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('scopeId',s.id,'scopeType',s.scope_type,
      'label',CASE s.scope_type WHEN 'ORGANIZATION' THEN 'Toàn tổ chức' WHEN 'BUILDING' THEN 'Toà: '||COALESCE(b.name,'(chưa đặt tên)') ELSE 'Khu vực: '||COALESCE(a.name,'(chưa đặt tên)') END,
      'buildingId',s.building_id,'areaId',s.area_id,'cashbookId',NULL) ORDER BY s.id),'[]') INTO choices
      FROM public.authorization_scopes s LEFT JOIN public.buildings b ON b.id=s.building_id AND b.organization_id=org AND b.deleted_at IS NULL
      LEFT JOIN public.areas a ON a.id=s.area_id AND a.organization_id=org AND a.deleted_at IS NULL
      WHERE s.organization_id=org AND s.id=ANY(scope_ids) AND s.cashbook_id IS NULL AND (kind<>'context' OR base->'scopeIds' ? s.id::text)
        AND ((s.scope_type='ORGANIZATION' AND s.building_id IS NULL AND s.area_id IS NULL AND cardinality(common_ids)>0)
          OR (s.scope_type='BUILDING' AND b.id=ANY(common_ids) AND s.area_id IS NULL)
          OR (s.scope_type='AREA' AND a.id IS NOT NULL AND s.building_id IS NULL AND EXISTS(SELECT 1 FROM public.area_buildings ab
              WHERE ab.organization_id=org AND ab.area_id=a.id AND ab.building_id=ANY(common_ids))));
    IF jsonb_array_length(choices)=0 THEN RETURN base; END IF;
    IF kind='context' THEN
      IF NOT COALESCE(base#>'{restrictions,action}' ?& needed,false) OR NOT COALESCE(base#>'{companyCeilings,action}' ?& needed,false) THEN RETURN base; END IF;
      paths:=ARRAY['effective','action'];
    ELSE
      SELECT COALESCE(jsonb_agg(x.value ORDER BY x.value->>'scopeId'),'[]') INTO choices FROM (
        SELECT DISTINCT ON (value->>'scopeId') value FROM jsonb_array_elements((base->'scopes')||choices) ORDER BY value->>'scopeId') x;
      IF jsonb_array_length(choices)>256 THEN RAISE EXCEPTION 'hermes_too_many_scopes' USING ERRCODE='22023'; END IF;
      base:=jsonb_set(base,'{scopes}',choices); paths:=ARRAY['action'];
    END IF;
  ELSE RAISE EXCEPTION 'hermes_statement_invalid' USING ERRCODE='22023'; END IF;
  FOREACH offered IN ARRAY needed LOOP
    IF NOT (base#>paths ? offered) AND EXISTS(SELECT 1 FROM app_private.hermes_capabilities h WHERE h.capability=offered AND h.enabled AND h.mode='action') THEN
      base:=jsonb_set(base,paths,(base#>paths)||to_jsonb(offered),false);
    END IF;
  END LOOP;
  RETURN base;
END $fn$;
CREATE OR REPLACE FUNCTION public.hermes_org_policy_options_v10(p_org uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN RETURN app_private.hermes_statement_options_v1(public.hermes_org_policy_options_v9(p_org),'org'); END $fn$;
CREATE OR REPLACE FUNCTION public.hermes_connection_options_v10(p_org uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN RETURN app_private.hermes_statement_options_v1(public.hermes_connection_options_v9(p_org),'connection'); END $fn$;
CREATE OR REPLACE FUNCTION public.hermes_connection_context_v10(p_connection_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN RETURN app_private.hermes_statement_options_v1(public.hermes_connection_context_v9(p_connection_id),'context'); END $fn$;
ALTER FUNCTION public.hermes_set_statement_service_category_v1(uuid,uuid,uuid) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_options_v1(jsonb,text) OWNER TO postgres;
ALTER FUNCTION public.hermes_org_policy_options_v10(uuid) OWNER TO postgres;
ALTER FUNCTION public.hermes_connection_options_v10(uuid) OWNER TO postgres;
ALTER FUNCTION public.hermes_connection_context_v10(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_options_v1(jsonb,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
REVOKE ALL ON FUNCTION public.hermes_set_statement_service_category_v1(uuid,uuid,uuid),public.hermes_org_policy_options_v10(uuid),
  public.hermes_connection_options_v10(uuid),public.hermes_connection_context_v10(uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_set_statement_service_category_v1(uuid,uuid,uuid),public.hermes_org_policy_options_v10(uuid),
  public.hermes_connection_options_v10(uuid),public.hermes_connection_context_v10(uuid) TO authenticated;

-- Check the original worker proof before reading any business rows. The target and the
-- standard CRM permissions are both re-evaluated in this authenticated transaction.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_context_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb,p_expected_basis text,p_upload_id uuid,p_grant text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE plan jsonb:=app_private.hermes_statement_plan_v1(p_params); o app_private.hermes_expense_statement_orders;
  ctx jsonb; creation jsonb; photo_scope jsonb; org uuid; prior jsonb; input_rows jsonb:='[]'; item jsonb; folded text;
  service_category text; ids jsonb; needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF p_action IS DISTINCT FROM 'expense.statement_create' OR p_phase IS DISTINCT FROM 'auto' OR p_resolved IS NOT NULL OR p_expected_basis IS NOT NULL
    OR p_upload_id IS NULL OR plan IS NULL OR p_request_id::text IS DISTINCT FROM plan->>'orderId' OR COALESCE(p_grant,'') !~ '^[0-9a-f]{64}$'
    THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params'); END IF;
  PERFORM set_config('lock_timeout','3s',true);
  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  creation:=app_private.hermes_expense_scope_v1(p_binding,'expense.create');
  photo_scope:=app_private.hermes_action_guard_v1(p_binding,'expense.attach_photos');
  org:=(ctx->>'organizationId')::uuid;
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR o.organization_id<>org OR o.user_id IS DISTINCT FROM auth.uid() OR o.connection_id::text IS DISTINCT FROM p_binding->>'connectionId'
    OR o.connection_epoch::text IS DISTINCT FROM p_binding->>'expectedEpoch' OR o.grant_key IS DISTINCT FROM p_grant
    OR o.photos IS DISTINCT FROM plan->'photos' OR NOT EXISTS(SELECT 1 FROM app_private.hermes_org_policies po
      WHERE po.organization_id=org AND po.enabled AND needed<@po.action_capabilities)
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_zalo_bindings x WHERE x.id=o.binding_id AND x.state='ACTIVE'
      AND x.epoch=o.binding_epoch AND x.connection_id=o.connection_id AND x.connection_epoch=o.connection_epoch FOR SHARE)
    THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  IF o.bound_params IS DISTINCT FROM plan THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=org AND r.user_id=auth.uid() AND r.request_id=p_request_id) THEN
    prior:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,plan);
    IF prior->>'state'='replay' THEN RETURN prior->'result'; END IF;
    IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409';
  END IF;
  IF o.expires_at <=clock_timestamp() THEN RETURN jsonb_build_object('kind','rejected','reason','evidence_required'); END IF;
  SELECT COALESCE(jsonb_agg(x),'[]') INTO ids FROM jsonb_array_elements_text(ctx->'buildingIds') x
    WHERE (creation->'buildingIds') ? x AND (photo_scope->'buildingIds') ? x;
  SELECT t.name INTO service_category FROM app_private.hermes_statement_service_categories x
    JOIN public.income_expense_types t ON t.id=x.category_id AND t.organization_id=x.organization_id
    WHERE x.organization_id=org AND app_private.hermes_expense_category_ok_v1(org,t.id);
  FOR item IN SELECT value FROM jsonb_array_elements(plan->'items') LOOP
    folded:=public.hermes_name_fold_v1(item->>'content');
    IF (NOT item ? 'category' OR public.hermes_name_fold_v1(item->>'category')='dien may')
      AND folded ~ '\m(may (lanh|giat)|dieu hoa)\M' AND folded ~ '\m(sua|bao tri|ve sinh|vs)\M'
      AND folded !~ '\m(mua|thanh ly|ban may)\M' THEN
      IF service_category IS NULL THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=o.order_id;
        RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category',
          'wanted',COALESCE(item->>'category',item->>'content'),'why','not_visible','candidates','[]'::jsonb,'more',false); END IF;
      item:=item||jsonb_build_object('category',service_category);
    END IF;
    input_rows:=input_rows||jsonb_build_array(item);
  END LOOP;
  RETURN jsonb_build_object('kind','ready','organizationId',org,'buildingIds',ids,'items',input_rows);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_write_v1(p_binding jsonb,p_request_id uuid,p_params jsonb,p_upload_id uuid,context jsonb,resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(context->>'organizationId')::uuid; actor uuid:=auth.uid(); action constant text:='expense.statement_create';
  plan jsonb; item jsonb; target jsonb; f jsonb; saved public.income_expenses; stored storage.objects; stage_name text; issuer text;
  verified_refs jsonb:='[]'; vouchers jsonb:='[]'; result jsonb; receipt jsonb; n int; failed_item int; amount numeric; con text; previous_code text;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  IF resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    IF resolution->>'status'='unresolved' THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN (resolution-'status')||jsonb_build_object('kind','needs_input','reason','name_unresolved'); END IF;
    RETURN jsonb_build_object('kind','rejected','reason',COALESCE(resolution->>'reason','not_allowed'));
  END IF;
  plan:=app_private.hermes_statement_plan_v1(p_params);
  IF plan IS NULL OR jsonb_typeof(resolution#>'{resolved,items}') IS DISTINCT FROM 'array'
    OR jsonb_array_length(resolution#>'{resolved,items}')<>jsonb_array_length(plan->'items')
    THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params'); END IF;
  FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
    target:=resolution#>'{resolved,items}'->n; item:=context->'items'->n;
    IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false) OR target->>'typeId' IS NULL
      OR NOT COALESCE(app_private.hermes_expense_category_ok_v1(org,(target->>'typeId')::uuid),false)
      OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
        AND r.organization_id=org AND r.deleted_at IS NULL))
      OR target->>'cashbookId' IS NULL OR target->>'voucherDate' IS NULL OR target->>'periodStart' IS NULL OR target->>'periodEnd' IS NULL
      THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
    IF NOT COALESCE(app_private.hermes_expense_cashbook_ok_v1(org,actor,(target->>'cashbookId')::uuid),false)
      THEN RETURN jsonb_build_object('kind','rejected','reason','cashbook_not_held'); END IF;
    IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category','wanted',item->>'category',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',target->>'typeName')),'more',false); END IF;
    -- Re-entry from a legacy preview / web form has no statement receipt. Check each
    -- row against earlier active vouchers before inserting any of this batch's rows.
    SELECT ie.code INTO previous_code FROM public.income_expenses ie
      WHERE ie.organization_id=org AND ie.user_id=actor AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
        AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.account_id=(target->>'cashbookId')::uuid AND ie.voucher_date=(target->>'voucherDate')::date
        AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
        AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
          AND line.amount=(item->>'amount')::numeric AND line.start_date=(target->>'periodStart')::date AND line.end_date=(target->>'periodEnd')::date)
      ORDER BY ie.id LIMIT 1;
    IF FOUND THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','voucher','wanted',item->>'content',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',previous_code)),'more',false);
    END IF;
  END LOOP;
  PERFORM 1 FROM public.rooms r WHERE r.id IN (SELECT (v->>'roomId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,items}') v) ORDER BY r.id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,items}') v) ORDER BY a.id FOR SHARE NOWAIT;
  issuer:=auth.jwt()->>'iss';
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN RAISE EXCEPTION 'hermes_storage_origin_invalid' USING ERRCODE='22023'; END IF;
  BEGIN
    FOR f IN SELECT value FROM jsonb_array_elements(plan->'photos') LOOP
      stage_name:=actor::text||'/hermes-'||p_request_id::text||'-'||p_upload_id::text||'-'||(f->>'sha256')||
        CASE f->>'mime' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' ELSE '.webp' END;
      SELECT obj.* INTO stored FROM storage.objects obj WHERE obj.bucket_id='income-expense-attachments' AND obj.name=stage_name FOR UPDATE NOWAIT;
      IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text OR stored.archived_at IS NOT NULL
        OR COALESCE(stored.is_delete_marker,false) OR stored.metadata->>'mimetype' IS DISTINCT FROM f->>'mime'
        OR stored.metadata->>'size' IS DISTINCT FROM f->>'bytes' OR stored.user_metadata->>'sha256' IS DISTINCT FROM f->>'sha256'
        THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      UPDATE app_private.storage_object_links l SET organization_id=org,derivation='HERMES_VOUCHER_PHOTO'
        WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name AND l.owner_user_id=actor AND l.organization_id IS NULL;
      PERFORM 1 FROM app_private.storage_object_links l WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name
        AND l.owner_user_id=actor AND l.organization_id=org FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      verified_refs:=verified_refs||jsonb_build_array(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||stage_name);
    END LOOP;
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,action,p_request_id,plan);
    IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
    IF receipt->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409'; END IF;
    FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
      failed_item:=n+1;
      target:=resolution#>'{resolved,items}'->n; item:=plan->'items'->n; amount:=(item->>'amount')::numeric;
      saved:=public.create_income_expense_v1('EXPENSE',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
        item->>'payee',NULL,NULL,(target->>'cashbookId')::uuid,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
        jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
          'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
        'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow'));
      SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
        AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
      IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers) v WHERE v->>'voucherId'=saved.id::text)
        THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
      vouchers:=vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,'amount',amount,
        'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',2));
    END LOOP;
    result:=jsonb_build_object('kind','applied','link','/income-expense','result',jsonb_build_object('uploadId',p_upload_id,
      'voucherCount',jsonb_array_length(vouchers),'photoCount',2,'totals',plan->'totals','vouchers',vouchers));
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,result);
  EXCEPTION WHEN SQLSTATE 'HP001' THEN RETURN jsonb_build_object('kind','rejected','reason','evidence_required');
    WHEN SQLSTATE 'HS002' THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='PT409';
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS con=CONSTRAINT_NAME;
      RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(con,'')),'item',failed_item));
  END;
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_expense_statement_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL,p_upload_id uuid DEFAULT NULL,p_grant text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH c AS MATERIALIZED (SELECT app_private.hermes_statement_context_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis,p_upload_id,p_grant) ctx),
  r AS MATERIALIZED (SELECT ctx,CASE WHEN ctx->>'kind'='ready' THEN app_private.hermes_expense_resolve_core_v1((ctx->>'organizationId')::uuid,
    ARRAY(SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid),'expense.create',jsonb_build_object('items',ctx->'items')) END resolution FROM c)
  SELECT app_private.hermes_statement_write_v1(p_binding,p_request_id,p_params,p_upload_id,r.ctx,r.resolution) FROM r;
END;
ALTER FUNCTION app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text),
  app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb),public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text),
  app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb),public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text) TO authenticated;
-- The invoker wrapper binds private helpers by OID. No API principal may supply its
-- own resolver result to the internal writer even if a later grant changes the catalog.
DO $verify$
BEGIN
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE')
    OR has_function_privilege('hermes_store_executor','app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','app_private.hermes_store_bind_expense_statement_v1(jsonb)','EXECUTE')
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_action_policies WHERE action='expense.statement_create'
      AND capability='income_expenses.statement_create' AND crm_permission='income_expenses.create' AND action_class='money' AND confirm='always' AND private_only)
    THEN RAISE EXCEPTION 'hermes_statement_authority_contract'; END IF;
END $verify$;
COMMIT;
NOTIFY pgrst,'reload schema';
