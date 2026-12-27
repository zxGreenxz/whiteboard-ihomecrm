-- Dependencies of the live action guard. Replace the CRM session, scope and audit
-- boundary with a single synthetic actor. The actual guards and receipt functions
-- are loaded from their reviewed migration by the test.
CREATE ROLE hermes_store_executor;
CREATE TABLE public.organizations(id uuid,authorization_version bigint);
INSERT INTO public.organizations VALUES('@1',7);
CREATE TABLE app_private.hermes_capabilities(capability text PRIMARY KEY,mode text,enabled boolean);
CREATE TABLE app_private.hermes_connections(id uuid,organization_id uuid,user_id uuid,read_capabilities text[],action_capabilities text[],scope_ids uuid[]);
CREATE TABLE app_private.hermes_org_policies(organization_id uuid,read_capabilities text[],action_capabilities text[],scope_ids uuid[], enabled boolean, version int);
CREATE TABLE public.authorization_scopes(id uuid,organization_id uuid,scope_type text,building_id uuid,area_id uuid,cashbook_id uuid);
CREATE TABLE public.area_buildings(organization_id uuid,area_id uuid,building_id uuid);
CREATE TABLE public.areas(id uuid,organization_id uuid,deleted_at timestamptz,name text,status text,created_at timestamptz);
CREATE TABLE public.asset_warehouses(id uuid DEFAULT gen_random_uuid(),user_id uuid,organization_id uuid,building_id uuid,name text,location text);
CREATE TABLE public.web_audit(event text);
INSERT INTO app_private.hermes_connections VALUES ('@6','@1','@2',ARRAY['warehouses.view'],ARRAY['warehouses.create','warehouses.edit'],ARRAY['@5'::uuid]);
INSERT INTO app_private.hermes_org_policies SELECT organization_id,read_capabilities,action_capabilities,scope_ids,true,1 FROM app_private.hermes_connections;
INSERT INTO public.authorization_scopes VALUES ('@5','@1','ORGANIZATION',NULL,NULL,NULL);
INSERT INTO app_private.hermes_capabilities VALUES ('warehouses.view','read',true);

CREATE FUNCTION app_private.append_authz_audit_v1(uuid,text,text,uuid,jsonb,jsonb,text) RETURNS void
LANGUAGE sql AS $$ INSERT INTO public.web_audit VALUES ($2) $$;
CREATE FUNCTION app_private.hermes_web_building_ids_v1(uuid) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@3'::uuid] $$;
CREATE FUNCTION app_private.hermes_effective_org_policy_v1(uuid,text[],text[],uuid[]) RETURNS app_private.hermes_org_policies
LANGUAGE sql AS $$ SELECT * FROM app_private.hermes_org_policies WHERE organization_id=$1 $$;
CREATE FUNCTION app_private.hermes_action_binding_v1(jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('organizationId',c.organization_id,'userId',c.user_id,'connectionId',c.id,'membershipId','@8',
    'connectionActions',c.action_capabilities,'connectionScopes',c.scope_ids,
    'policyActions',p.action_capabilities,'policyScopes',p.scope_ids,'policyEnabled',p.enabled,
    'permissions',jsonb_build_object('warehouses.create',true,'warehouses.edit',true,'buildings.create',true))
  FROM app_private.hermes_connections c JOIN app_private.hermes_org_policies p USING (organization_id)
    WHERE (NOT ($1 ? 'expectedAuthorizationVersion') OR ($1->>'expectedAuthorizationVersion')::bigint=(SELECT authorization_version FROM organizations WHERE id=c.organization_id)) AND c.user_id=auth.uid() AND $1->>'connectionId'=c.id::text
$$;

CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT '{}'::uuid[]$$;
CREATE FUNCTION public.demo_building_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT '{}'::uuid[]$$;
CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT '{}'::uuid[]$$;

ALTER TABLE public.buildings ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE public.buildings ADD user_id uuid, ADD name text, ADD code text, ADD status text, ADD province text, ADD district text,
  ADD ward text, ADD street_address text, ADD is_virtual boolean DEFAULT false, ADD updated_at timestamptz DEFAULT now();
CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1='@1' AND $2='@2'$$;
CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['@1'::uuid]$$;
CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE$$;
CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
LANGUAGE sql AS $$ SELECT $1='@2' AND $2='@1' AND $3 IN ('buildings.create','buildings.view') $$;
INSERT INTO app_private.hermes_capabilities VALUES ('buildings.view','read',true);
UPDATE app_private.hermes_connections SET action_capabilities=array_append(action_capabilities,'buildings.create'),
  read_capabilities=array_append(read_capabilities,'buildings.view');
UPDATE app_private.hermes_org_policies SET action_capabilities=array_append(action_capabilities,'buildings.create'),
  read_capabilities=array_append(read_capabilities,'buildings.view');
