CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE hermes_store_executor;
CREATE SCHEMA auth;
CREATE SCHEMA app_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '@2'::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT 'authenticated'::text$$;
CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['@1']::uuid[]$$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['@9']::uuid[]$$;
CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['@8']::uuid[]$$;
CREATE FUNCTION public.demo_building_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['@6']::uuid[]$$;
CREATE TABLE public.blocked(k text);
CREATE TABLE public.limited(k text);
CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean,building_ids uuid[],cashbook_ids uuid[])
LANGUAGE sql AS $$SELECT NOT EXISTS (SELECT FROM public.limited WHERE k=$1),ARRAY['@4'::uuid],array[]::uuid[]
 WHERE $2='@1' AND NOT EXISTS (SELECT FROM public.blocked WHERE k=$1)$$;
CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1<>'@5'::uuid$$;
CREATE TABLE public.organization_memberships(organization_id uuid,user_id uuid,status text,valid_from timestamptz default now(),valid_to timestamptz,revoked_at timestamptz);
INSERT INTO public.organization_memberships VALUES('@1','@2','ACTIVE');
CREATE TABLE public.buildings(id uuid,organization_id uuid,name text,code text,user_id uuid default '@2',deleted_at timestamptz,is_virtual boolean default false);
INSERT INTO public.buildings VALUES('@3','@1','Tòa Bắc','T01'),('@4','@1','Tòa Nam','T02'),('@5','@1','Cấm','T03'),('@6','@1','Demo','T04'),('@7','@9','Khác','T05');
CREATE TABLE public.rooms(id uuid,organization_id uuid,building_id uuid,name text,deleted_at timestamptz);
INSERT INTO public.rooms VALUES('@10','@1','@3','101',null),('@11','@1','@4','101',null),('@12','@1','@3','102',now()),('@13','@9','@3','101',null);
CREATE TABLE public.room_reservations(id uuid,organization_id uuid,building_id uuid,room_id uuid,status text,notes text);
INSERT INTO public.room_reservations VALUES('@20','@1','@3','@10','HOLD','secret'),('@21','@1','@4','@11','HOLD',null),
 ('@22','@1','@3','@12','HOLD',null),('@23','@1','@3','@13','HOLD',null),('@24','@1','@3','@10','CANCELLED',null),('@25','@1','@3','@10','HOLD',null);
CREATE TABLE public.room_next_claims(reservation_id uuid,organization_id uuid,room_id uuid,status text);
INSERT INTO public.room_next_claims SELECT id,organization_id,room_id,CASE WHEN id='@25' THEN 'CANCELLED' ELSE 'LIVE' END FROM public.room_reservations;
CREATE TABLE public.area_buildings(organization_id uuid,building_id uuid,area_id uuid);
INSERT INTO public.area_buildings VALUES('@1','@3','@50'),('@1','@3','@51'),('@1','@4','@51'),('@9','@7','@52'),('@1','@5','@53');
INSERT INTO public.areas(id,organization_id,user_id,name) VALUES('@50','@1','@2','Khu A'),('@51','@1','@2','Khu B'),('@52','@1','@2','Khu C'),
 ('@53','@1','@2','Khu D'),('@54','@1','@8','Khu E'),('@55','@9','@2','Khu F');
INSERT INTO public.floors(id,organization_id,user_id,building_id,floor_number,name) VALUES
 ('@60','@1','@2','@3',2,'Hai'),('@61','@1','@2','@4',2,'Hai'),('@62','@1','@2','@5',2,'Hai'),('@63','@1','@2','@6',2,'Hai'),('@64','@1','@2','@7',2,'Hai');
INSERT INTO public.material_categories(id,user_id,organization_id,name) VALUES('@70','@2','@1','Ống'),('@71','@2','@9','Ống');
INSERT INTO public.asset_categories(id,user_id,organization_id,name) VALUES('@72','@2','@1','Đèn'),('@73','@2','@9','Đèn');
INSERT INTO public.job_groups(id,user_id,organization_id,name) VALUES('@74','@2','@1','Kỹ thuật'),('@75','@2','@9','Kỹ thuật');
INSERT INTO public.departments(id,user_id,organization_id,name,code,is_active) VALUES('@76','@2','@1','Kinh doanh','KD',true),
 ('@77','@2','@9','Kinh doanh','KD',true),('@78','@2','@1','Kinh doanh','KD',false),('@79','@4','@1','Kinh doanh','KD',true);

INSERT INTO public.suppliers(id,user_id,organization_id,name) VALUES('@80','@2','@1','Bảo trì');
INSERT INTO public.service_quotas(id,user_id,organization_id,name) VALUES('@81','@2','@1','Định mức');

-- Real action guard and activated action catalog, synthetic identity and organization.
CREATE TABLE app_private.hermes_capabilities(capability text PRIMARY KEY,mode text,enabled boolean);
CREATE TABLE app_private.hermes_connections(id uuid,organization_id uuid,user_id uuid,read_capabilities text[],action_capabilities text[],scope_ids uuid[]);
CREATE TABLE app_private.hermes_org_policies(organization_id uuid,read_capabilities text[],action_capabilities text[],scope_ids uuid[],enabled boolean,version int);
CREATE TABLE public.authorization_scopes(id uuid,organization_id uuid,scope_type text,building_id uuid,area_id uuid,cashbook_id uuid);
INSERT INTO public.authorization_scopes VALUES ('@90','@1','ORGANIZATION',NULL,NULL,NULL),('@91','@1','BUILDING','@4',NULL,NULL);
INSERT INTO app_private.hermes_capabilities
  SELECT k,'read',true FROM unnest(ARRAY['materials.view','assets.view','tasks.view','task_types.view',
    'buildings.view','rooms.view','deposits.view','categories.view','suppliers.view','services.view','service_quotas.view']) k;
CREATE FUNCTION app_private.hermes_web_building_ids_v1(uuid) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@3','@4']::uuid[] $$;
CREATE FUNCTION app_private.hermes_action_binding_v1(jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('organizationId',c.organization_id,'userId',c.user_id,'connectionId',c.id,'membershipId','@89',
    'connectionActions',c.action_capabilities,'connectionScopes',c.scope_ids,
    'policyActions',p.action_capabilities,'policyScopes',p.scope_ids,'policyEnabled',p.enabled,
    'permissions',(SELECT jsonb_object_agg(CASE WHEN k='deposits.reschedule' THEN 'deposits.edit' ELSE k END,true) FROM unnest(c.action_capabilities) k))
  FROM app_private.hermes_connections c JOIN app_private.hermes_org_policies p USING (organization_id)
    WHERE c.user_id=auth.uid() AND $1->>'connectionId'=c.id::text
$$;

INSERT INTO app_private.hermes_capabilities VALUES ('chat_zalo.view','read',true);
CREATE FUNCTION public.current_visible_owner_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['@2','@5']::uuid[]$$;
CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1='@1' AND $2='@2'$$;
CREATE FUNCTION public.zalo_can(text,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $2='@1'::uuid $$;
CREATE FUNCTION public.get_my_permissions() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"chat_zalo":{"view":true,"manage_templates":true}}'::jsonb $$;
CREATE FUNCTION public.can_access_org_entity(text,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='auto_debt' $$;
CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
LANGUAGE sql AS $$ SELECT $1='@2' AND $2='@1' AND NOT EXISTS (SELECT FROM public.blocked WHERE k=$3) $$;
