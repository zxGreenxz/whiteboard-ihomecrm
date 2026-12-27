-- Keep the existing tenant, action and connection guards. Restrict each result to buildings visible on the web.
-- CREATE OR REPLACE retains ownership and grants. Reject changed function bodies before editing them.
DO $verify$
DECLARE target record; fn pg_proc;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('app_private.hermes_web_building_ids_v1(uuid)'))
     IS DISTINCT FROM 'b2d79a218e3f389295151ca9a10c6ce5'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('app_private.hermes_task_follow_grant_v1(app_private.hermes_task_follows)'))
     IS DISTINCT FROM '689441d09c72fda81b77b7528e6b50dc'
  THEN RAISE EXCEPTION 'Expected the reviewed web scope and task notification guards'; END IF;
  FOR target IN SELECT * FROM (VALUES
    ('public.hermes_scope_buildings_v1(text,uuid)','fe9ae34d4fa2cf1c5bc2d4793ce9bafb','df1d3767011fdd98a012a71b8c5671fb'),
    ('app_private.hermes_task_input_guard_v1(jsonb,jsonb)','b71ec696270eff44ac492ed2ae78b1a9','f608065f185d36c5c68b84a40fed2865'),
    ('public.hermes_expense_capabilities_v1(uuid)','bdcbd320c7a1eae9198e05961bddf07c','17ca5ad6200951a0ff2fec3b53e482f6'),
    ('public.hermes_room_pass_capabilities_v1(uuid)','4653cf6d18f8bdcdee758fbab7405769','e5ab478b028d36c26b500d35f88ccb28'),
    ('public.hermes_task_create_capabilities_v1(uuid)','678cfe54d65dd0dca0d7dd983f0a09b4','0dd66bf0a141d19a636e939222472a13'),
    ('public.hermes_task_follow_capabilities_v1(uuid)','d8f47da8bc58b0f4c60c5f6dc15e4b70','fcd00126d0b7f7ab90faf6885c220ab2')
  ) AS t(signature,previous_hash,next_hash) LOOP
    SELECT * INTO STRICT fn FROM pg_proc WHERE oid=to_regprocedure(target.signature);
    IF md5(fn.prosrc) NOT IN (target.previous_hash,target.next_hash)
       OR NOT fn.prosecdef OR fn.proowner <> 'postgres'::regrole
       OR fn.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, app_private']
       OR has_function_privilege('anon',fn.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected Hermes function %', target.signature; END IF;
  END LOOP;
END $verify$;

CREATE OR REPLACE FUNCTION public.hermes_scope_buildings_v1(p_permission_key text,p_organization_id uuid)
RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_actor uuid:=auth.uid(); v_now timestamptz:=now(); v_scope uuid[];
BEGIN
  -- Chỉ khoá Hermes cần; thêm khoá phải qua migration có review.
  IF p_permission_key IS NULL OR p_permission_key<>'rooms.view' THEN
    RAISE EXCEPTION 'hermes_scope_invalid' USING ERRCODE='22023'; END IF;
  IF p_organization_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.organizations o
      WHERE o.id=p_organization_id AND o.status='ACTIVE') THEN
    RAISE EXCEPTION 'organization_required' USING ERRCODE='22023'; END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'not_permitted' USING ERRCODE='42501'; END IF;
  -- Cổng thành viên độc lập với phép giải quyền: thu hồi/hết hiệu lực là từ chối cứng.
  IF NOT EXISTS(SELECT 1 FROM public.organization_memberships m
      WHERE m.organization_id=p_organization_id AND m.user_id=v_actor AND m.status='ACTIVE' AND m.revoked_at IS NULL
        AND COALESCE(m.valid_from,'-infinity'::timestamptz)<=v_now AND (m.valid_to IS NULL OR m.valid_to>v_now)) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE='42501'; END IF;
  -- building_ids của bộ giải chung đã trừ mọi DENY; không nới theo org_wide.
  SELECT COALESCE(array_agg(b.id ORDER BY b.id),'{}'::uuid[]) INTO v_scope
    FROM app_private.authorized_scope_v3(p_permission_key,p_organization_id) s
    CROSS JOIN LATERAL unnest(COALESCE(s.building_ids,'{}'::uuid[])) allowed(building_id)
    JOIN public.buildings b ON b.id=allowed.building_id AND b.organization_id=p_organization_id AND b.deleted_at IS NULL
      AND b.id=ANY((SELECT app_private.hermes_web_building_ids_v1(p_organization_id))::uuid[]);
  -- Rỗng là kết quả hợp lệ, không ngụ ý quyền toàn công ty.
  RETURN COALESCE(v_scope,'{}'::uuid[]);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_task_input_guard_v1(p_binding jsonb,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE c app_private.hermes_connections;s app_private.hermes_sessions;policy app_private.hermes_org_policies;
 member jsonb;context jsonb;k text;v_building uuid;v_cursor uuid;v_limit bigint;v_buildings uuid[];
BEGIN
 PERFORM app_private.hermes_request_v1(p_binding,ARRAY['connectionId','tokenDigest','expectedEpoch','expectedPolicyVersion','expectedMembershipId','expectedAuthorizationVersion','expectedSessionRevision']);
 PERFORM app_private.hermes_request_v1(p_input,ARRAY['kind','buildingId','query','limit','cursor']);
 IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501';END IF;
 IF jsonb_typeof(p_input->'kind') IS DISTINCT FROM 'string' OR p_input->>'kind' NOT IN ('buildings','rooms','jobTypes','assignees')
  OR jsonb_typeof(p_input->'query') IS DISTINCT FROM 'string' OR length(p_input->>'query')>100 THEN RAISE EXCEPTION 'hermes_task_invalid' USING ERRCODE='22023';END IF;
 IF p_input->>'kind'='buildings' THEN
  IF p_input->'buildingId' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'hermes_task_invalid' USING ERRCODE='22023';END IF;
 ELSIF p_input->>'kind' IN ('jobTypes','assignees') AND p_input->'buildingId'='null'::jsonb THEN v_building:=NULL;
 ELSE v_building:=app_private.hermes_uuid_v1(p_input->'buildingId');END IF;
 IF p_input->'cursor'<>'null'::jsonb THEN v_cursor:=app_private.hermes_uuid_v1(p_input->'cursor');END IF;
 v_limit:=app_private.hermes_integer_v1(p_input->'limit');IF v_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'hermes_task_invalid' USING ERRCODE='22023';END IF;
 PERFORM app_private.hermes_uuid_v1(p_binding->'connectionId');PERFORM app_private.hermes_uuid_v1(p_binding->'expectedMembershipId');
 FOREACH k IN ARRAY ARRAY['expectedEpoch','expectedAuthorizationVersion','expectedSessionRevision'] LOOP
  IF app_private.hermes_integer_v1(p_binding->k)<1 THEN RAISE EXCEPTION 'hermes_task_invalid' USING ERRCODE='22023';END IF;
 END LOOP;
 IF (CASE WHEN p_binding->'expectedPolicyVersion'='0'::jsonb THEN 0 ELSE app_private.hermes_integer_v1(p_binding->'expectedPolicyVersion') END)<0
  THEN RAISE EXCEPTION 'hermes_task_invalid' USING ERRCODE='22023';END IF;
 c:=app_private.hermes_private_command_connection_v1(p_binding->>'tokenDigest');
 SELECT * INTO s FROM app_private.hermes_sessions WHERE id=c.credential_ref;
 IF c.user_id IS DISTINCT FROM auth.uid() OR s.provider_session_id::text IS DISTINCT FROM auth.jwt()->>'session_id'
  OR NOT app_private.hermes_session_gate_v1(s) THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501';END IF;
 member:=app_private.hermes_member_v1(c.user_id,c.organization_id);
 policy:=app_private.hermes_effective_org_policy_v1(c.organization_id,c.read_capabilities,c.action_capabilities,c.scope_ids);
 IF c.id::text IS DISTINCT FROM p_binding->>'connectionId' OR c.epoch::text IS DISTINCT FROM p_binding->>'expectedEpoch'
  OR s.revision::text IS DISTINCT FROM p_binding->>'expectedSessionRevision' OR policy.version::text IS DISTINCT FROM p_binding->>'expectedPolicyVersion'
  OR member->>'membershipId' IS DISTINCT FROM p_binding->>'expectedMembershipId' OR member->>'authorizationVersion' IS DISTINCT FROM p_binding->>'expectedAuthorizationVersion'
  THEN RAISE EXCEPTION 'hermes_task_context_changed' USING ERRCODE='PT409';END IF;
 context:=public.get_authorization_context_v1(c.organization_id);
 IF context->>'membershipId' IS DISTINCT FROM member->>'membershipId' OR context->>'authorizationVersion' IS DISTINCT FROM member->>'authorizationVersion'
  OR context->>'organizationId' IS DISTINCT FROM c.organization_id::text OR context->'isOffboarded' IS DISTINCT FROM 'false'::jsonb
  THEN RAISE EXCEPTION 'hermes_task_context_changed' USING ERRCODE='PT409';END IF;
 PERFORM 1 FROM app_private.hermes_capabilities WHERE capability='tasks.create' AND mode='action' AND enabled FOR SHARE;
 IF NOT FOUND OR NOT policy.enabled OR context#>'{permissions,tasks.create}' IS DISTINCT FROM 'true'::jsonb
  OR NOT('tasks.create'=ANY(c.action_capabilities)) OR NOT('tasks.create'=ANY(policy.action_capabilities))
  THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501';END IF;

 SELECT COALESCE(array_agg(b.id ORDER BY b.id),'{}'::uuid[]) INTO v_buildings FROM public.buildings b
 CROSS JOIN app_private.authorized_scope_v3('tasks.create',c.organization_id) scope
 CROSS JOIN LATERAL app_private.authorize_tenant_action_v3(auth.uid(),c.organization_id,'tasks.create',b.id,NULL) decision
 WHERE b.organization_id=c.organization_id AND b.deleted_at IS NULL
      AND b.id=ANY((SELECT app_private.hermes_web_building_ids_v1(c.organization_id))::uuid[]) AND COALESCE(decision.allowed,false)
  AND decision.authorization_version::text=member->>'authorizationVersion' AND (decision.nearest_deadline IS NULL OR decision.nearest_deadline>clock_timestamp())
  AND (COALESCE(scope.org_wide,false) OR b.id=ANY(COALESCE(scope.building_ids,'{}'::uuid[])))
  AND EXISTS(SELECT 1 FROM public.authorization_scopes overlay WHERE overlay.organization_id=c.organization_id
   AND overlay.id=ANY(c.scope_ids) AND overlay.id=ANY(policy.scope_ids) AND (overlay.scope_type='ORGANIZATION'
    OR overlay.scope_type='BUILDING' AND overlay.building_id=b.id
    OR overlay.scope_type='AREA' AND EXISTS(SELECT 1 FROM public.area_buildings ab JOIN public.areas a ON a.id=ab.area_id AND a.organization_id=ab.organization_id AND a.deleted_at IS NULL
      WHERE ab.organization_id=c.organization_id AND ab.area_id=overlay.area_id AND ab.building_id=b.id)));
 IF cardinality(v_buildings)>256 THEN RAISE EXCEPTION 'hermes_task_invalid' USING ERRCODE='22023';END IF;
 IF v_building IS NOT NULL AND NOT(v_building=ANY(v_buildings)) THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501';END IF;
 IF v_building IS NULL AND p_input->>'kind' IN ('jobTypes','assignees') AND cardinality(v_buildings)=0 THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501';END IF;
 PERFORM app_private.hermes_private_command_connection_v1(p_binding->>'tokenDigest');
 RETURN jsonb_build_object('organizationId',c.organization_id,'buildingIds',to_jsonb(v_buildings),'input',p_input);
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_expense_capabilities_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE member jsonb; context jsonb; policy app_private.hermes_org_policies; enabled boolean; allowed boolean; key text;
  buildings uuid[]; permissions jsonb:='{}';
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL OR p_organization_id IS NULL
    THEN RAISE EXCEPTION 'hermes_expense_denied' USING ERRCODE='42501'; END IF;

  member:=app_private.hermes_metadata_member_v1(auth.uid(),p_organization_id);
  IF app_private.is_actor_offboarded_v1() THEN RAISE EXCEPTION 'hermes_expense_denied' USING ERRCODE='42501'; END IF;
  context:=public.get_authorization_context_v1(p_organization_id);
  IF context->>'membershipId' IS DISTINCT FROM member->>'membershipId' OR context->>'authorizationVersion' IS DISTINCT FROM member->>'authorizationVersion'
    OR context->>'organizationId' IS DISTINCT FROM p_organization_id::text OR context->'isOffboarded' IS DISTINCT FROM 'false'::jsonb
    THEN RAISE EXCEPTION 'hermes_expense_context_changed' USING ERRCODE='PT409'; END IF;
  policy:=app_private.hermes_effective_org_policy_v1(p_organization_id,'{}'::text[],ARRAY['income_expenses.create','income_expenses.approve'],NULL);
  FOREACH key IN ARRAY ARRAY['income_expenses.create','income_expenses.approve'] LOOP
    enabled:=policy.enabled AND key=ANY(policy.action_capabilities) AND EXISTS(
      SELECT 1 FROM app_private.hermes_capabilities cap WHERE cap.capability=key AND cap.mode='action' AND cap.enabled);
    allowed:=COALESCE(enabled AND context->'permissions'->key='true'::jsonb,false);
    SELECT COALESCE(array_agg(b.id ORDER BY b.id),'{}'::uuid[]) INTO buildings FROM public.buildings b
      CROSS JOIN app_private.authorized_scope_v3(key,p_organization_id) scope
      WHERE allowed AND b.organization_id=p_organization_id AND b.deleted_at IS NULL
      AND b.id=ANY((SELECT app_private.hermes_web_building_ids_v1(p_organization_id))::uuid[])
        AND (COALESCE(scope.org_wide,false) OR b.id=ANY(COALESCE(scope.building_ids,'{}'::uuid[])));
    IF cardinality(buildings)>256 THEN RAISE EXCEPTION 'hermes_expense_invalid' USING ERRCODE='22023'; END IF;
    permissions:=permissions||jsonb_build_object(key,jsonb_build_object('allowed',allowed,'companyEnabled',COALESCE(enabled,false),'buildingIds',to_jsonb(buildings)));
  END LOOP;
  RETURN member||jsonb_build_object('organizationId',p_organization_id,'userId',auth.uid(),'policyVersion',policy.version,'permissions',permissions);
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_room_pass_capabilities_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE member jsonb; context jsonb; policy app_private.hermes_org_policies; enabled boolean; allowed boolean; buildings uuid[];
BEGIN
 IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;

 member:=app_private.hermes_metadata_member_v1(auth.uid(),p_organization_id); context:=public.get_authorization_context_v1(p_organization_id);
 IF context->>'membershipId' IS DISTINCT FROM member->>'membershipId' OR context->>'authorizationVersion' IS DISTINCT FROM member->>'authorizationVersion'
   OR context->>'organizationId' IS DISTINCT FROM p_organization_id::text OR context->'isOffboarded' IS DISTINCT FROM 'false'::jsonb
   THEN RAISE EXCEPTION 'hermes_action_context_changed' USING ERRCODE='PT409'; END IF;
 policy:=app_private.hermes_effective_org_policy_v1(p_organization_id,'{}'::text[],ARRAY['sale_phong.manage_pass_listings'],NULL);
 enabled:=policy.enabled AND 'sale_phong.manage_pass_listings'=ANY(policy.action_capabilities)
   AND EXISTS(SELECT 1 FROM app_private.hermes_capabilities cap WHERE cap.capability='sale_phong.manage_pass_listings' AND cap.mode='action' AND cap.enabled);
 allowed:=COALESCE(enabled AND context#>'{permissions,sale_phong.manage_pass_listings}'='true'::jsonb,false);
 SELECT COALESCE(array_agg(b.id ORDER BY b.id),'{}'::uuid[]) INTO buildings FROM public.buildings b
   CROSS JOIN app_private.authorized_scope_v3('sale_phong.manage_pass_listings',p_organization_id) scope
   WHERE allowed AND b.organization_id=p_organization_id AND b.deleted_at IS NULL
      AND b.id=ANY((SELECT app_private.hermes_web_building_ids_v1(p_organization_id))::uuid[]) AND (scope.org_wide OR b.id=ANY(scope.building_ids));
 IF cardinality(buildings)>256 THEN RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
 RETURN member||jsonb_build_object('organizationId',p_organization_id,'userId',auth.uid(),'policyVersion',policy.version,
   'allowed',allowed,'companyEnabled',COALESCE(enabled,false),'buildingIds',to_jsonb(buildings));
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_task_create_capabilities_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE member jsonb; context jsonb; policy app_private.hermes_org_policies; enabled boolean; allowed boolean; buildings uuid[];
BEGIN
 IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;

 member:=app_private.hermes_metadata_member_v1(auth.uid(),p_organization_id); context:=public.get_authorization_context_v1(p_organization_id);
 IF context->>'membershipId' IS DISTINCT FROM member->>'membershipId' OR context->>'authorizationVersion' IS DISTINCT FROM member->>'authorizationVersion'
   OR context->>'organizationId' IS DISTINCT FROM p_organization_id::text OR context->'isOffboarded' IS DISTINCT FROM 'false'::jsonb
   THEN RAISE EXCEPTION 'hermes_action_context_changed' USING ERRCODE='PT409'; END IF;
 policy:=app_private.hermes_effective_org_policy_v1(p_organization_id,'{}'::text[],ARRAY['tasks.create'],NULL);
 enabled:=policy.enabled AND 'tasks.create'=ANY(policy.action_capabilities)
   AND EXISTS(SELECT 1 FROM app_private.hermes_capabilities cap WHERE cap.capability='tasks.create' AND cap.mode='action' AND cap.enabled);
 allowed:=COALESCE(enabled AND context#>'{permissions,tasks.create}'='true'::jsonb,false);
 SELECT COALESCE(array_agg(b.id ORDER BY b.id),'{}'::uuid[]) INTO buildings FROM public.buildings b
   CROSS JOIN app_private.authorized_scope_v3('tasks.create',p_organization_id) scope
   WHERE allowed AND b.organization_id=p_organization_id AND b.deleted_at IS NULL
      AND b.id=ANY((SELECT app_private.hermes_web_building_ids_v1(p_organization_id))::uuid[]) AND (scope.org_wide OR b.id=ANY(scope.building_ids));
 IF cardinality(buildings)>256 THEN RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
 RETURN member||jsonb_build_object('organizationId',p_organization_id,'userId',auth.uid(),'policyVersion',policy.version,
   'allowed',allowed,'companyEnabled',COALESCE(enabled,false),'buildingIds',to_jsonb(buildings));
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_task_follow_capabilities_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE member jsonb; context jsonb; policy app_private.hermes_org_policies; result jsonb:='{}'; r record;
  v_enabled boolean; v_allowed boolean; v_buildings uuid[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL OR p_organization_id IS NULL
    THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501'; END IF;

  member:=app_private.hermes_metadata_member_v1(auth.uid(),p_organization_id);
  IF app_private.is_actor_offboarded_v1() THEN RAISE EXCEPTION 'hermes_task_denied' USING ERRCODE='42501'; END IF;
  context:=public.get_authorization_context_v1(p_organization_id);
  IF context->>'membershipId' IS DISTINCT FROM member->>'membershipId' OR context->>'authorizationVersion' IS DISTINCT FROM member->>'authorizationVersion'
    OR context->>'organizationId' IS DISTINCT FROM p_organization_id::text OR context->'isOffboarded' IS DISTINCT FROM 'false'::jsonb
    THEN RAISE EXCEPTION 'hermes_task_context_changed' USING ERRCODE='PT409'; END IF;
  policy:=app_private.hermes_effective_org_policy_v1(p_organization_id,ARRAY['assistant.memory.supervise'],ARRAY['tasks.edit','tasks.delete'],NULL);
  FOR r IN SELECT * FROM (VALUES ('tasks.edit','action','tasks.edit'),('tasks.delete','action','tasks.delete'),
      ('assistant.memory.supervise','read','users.view')) AS v(capability,mode,crm) LOOP
    v_enabled:=COALESCE(policy.enabled,false) AND EXISTS(SELECT 1 FROM app_private.hermes_capabilities h
        WHERE h.capability=r.capability AND h.mode=r.mode AND h.enabled)
      AND (CASE r.mode WHEN 'read' THEN r.capability=ANY(policy.read_capabilities) ELSE r.capability=ANY(policy.action_capabilities) END);
    v_allowed:=v_enabled AND COALESCE(context->'permissions'->r.crm='true'::jsonb,false);
    v_buildings:='{}';
    IF v_allowed AND r.mode='action' THEN
      SELECT COALESCE(array_agg(b.id ORDER BY b.id),'{}'::uuid[]) INTO v_buildings FROM public.buildings b
        CROSS JOIN app_private.authorized_scope_v3(r.crm,p_organization_id) scope
        WHERE b.organization_id=p_organization_id AND b.deleted_at IS NULL
      AND b.id=ANY((SELECT app_private.hermes_web_building_ids_v1(p_organization_id))::uuid[]) AND (COALESCE(scope.org_wide,false) OR b.id=ANY(COALESCE(scope.building_ids,'{}'::uuid[])));
      IF cardinality(v_buildings)>256 THEN RAISE EXCEPTION 'hermes_task_scope_too_large' USING ERRCODE='22023'; END IF;
      v_allowed:=cardinality(v_buildings)>0;
    END IF;
    result:=result||jsonb_build_object(r.capability,jsonb_build_object('allowed',v_allowed,'companyEnabled',v_enabled,'buildingIds',to_jsonb(v_buildings)));
  END LOOP;
  RETURN member||jsonb_build_object('organizationId',p_organization_id,'userId',auth.uid(),'policyVersion',policy.version,'permissions',result);
END $fn$;

DO $verify$
DECLARE target record; fn pg_proc;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('app_private.hermes_web_building_ids_v1(uuid)'))
     IS DISTINCT FROM 'b2d79a218e3f389295151ca9a10c6ce5'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('app_private.hermes_task_follow_grant_v1(app_private.hermes_task_follows)'))
     IS DISTINCT FROM '689441d09c72fda81b77b7528e6b50dc'
  THEN RAISE EXCEPTION 'Expected the reviewed web scope and task notification guards'; END IF;
  FOR target IN SELECT * FROM (VALUES
    ('public.hermes_scope_buildings_v1(text,uuid)','fe9ae34d4fa2cf1c5bc2d4793ce9bafb','df1d3767011fdd98a012a71b8c5671fb'),
    ('app_private.hermes_task_input_guard_v1(jsonb,jsonb)','b71ec696270eff44ac492ed2ae78b1a9','f608065f185d36c5c68b84a40fed2865'),
    ('public.hermes_expense_capabilities_v1(uuid)','bdcbd320c7a1eae9198e05961bddf07c','17ca5ad6200951a0ff2fec3b53e482f6'),
    ('public.hermes_room_pass_capabilities_v1(uuid)','4653cf6d18f8bdcdee758fbab7405769','e5ab478b028d36c26b500d35f88ccb28'),
    ('public.hermes_task_create_capabilities_v1(uuid)','678cfe54d65dd0dca0d7dd983f0a09b4','0dd66bf0a141d19a636e939222472a13'),
    ('public.hermes_task_follow_capabilities_v1(uuid)','d8f47da8bc58b0f4c60c5f6dc15e4b70','fcd00126d0b7f7ab90faf6885c220ab2')
  ) AS t(signature,previous_hash,next_hash) LOOP
    SELECT * INTO STRICT fn FROM pg_proc WHERE oid=to_regprocedure(target.signature);
    IF md5(fn.prosrc) NOT IN (target.next_hash)
       OR NOT fn.prosecdef OR fn.proowner <> 'postgres'::regrole
       OR fn.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, app_private']
       OR has_function_privilege('anon',fn.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected Hermes function %', target.signature; END IF;
  END LOOP;
END $verify$;
