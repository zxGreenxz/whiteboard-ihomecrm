create schema auth;
create role anon;
create role authenticated;
create role service_role;
create role hermes_store_executor;
create function auth.uid() returns uuid language sql as $$select '@1'::uuid$$;
create function auth.role() returns text language sql as $$select coalesce(nullif(current_setting('fixture.role',true),''),'authenticated')$$;
create table public.buildings(id uuid, organization_id uuid, deleted_at timestamptz,name text);
create table public.areas(id uuid, organization_id uuid, deleted_at timestamptz,name text);
create table public.area_buildings(organization_id uuid, area_id uuid,building_id uuid);
create table public.authorization_scopes(id uuid, organization_id uuid,scope_type text,building_id uuid,area_id uuid,cashbook_id uuid);
insert into buildings values('@3','@2',null,'A'),('@4','@2',null,'B'),('@5','@6',null,'X'),('@7','@2',now(),'Old');
insert into areas values('@8','@2',null,'West'),('@9','@2',now(),'Old');
insert into area_buildings values('@2','@8','@3'),('@2','@9','@3');
insert into authorization_scopes values
 ('@11','@2','ORGANIZATION',null,null,null),('@12','@2','BUILDING','@3',null,null),
 ('@13','@2','BUILDING','@4',null,null),('@14','@2','AREA',null,'@8',null),
 ('@15','@2','ORGANIZATION','@3',null,null),('@16','@2','ORGANIZATION',null,null,'@8'),
 ('@17','@2','ORGANIZATION',null,'@8',null),('@18','@6','ORGANIZATION',null,null,null),
 ('@19','@2','AREA',null,'@9',null),('@20','@2','BUILDING','@7',null,null),
 ('@21','@2','BUILDING','@5',null,null),('@22','@2','AREA','@3','@8',null);
create table app_private.hermes_capabilities(capability text primary key, mode text, enabled boolean default true);
create table app_private.hermes_org_policies(organization_id uuid,read_capabilities text[],action_capabilities text[],scope_ids uuid[],enabled boolean,version int);
create table app_private.hermes_action_policies(action text,capability text,crm_permission text,action_class text,confirm text,private_only boolean);
-- Keep the generic registry separate from Sale. rooms.edit only exists in v10.
insert into app_private.hermes_action_policies
 select key,value->>'key',value->>'id','reversible','always',true
 from jsonb_each(app_private.hermes_web_catalog_v1())
 where value->>'id' in ('warehouses.create','areas.delete','deposits.edit','deposits.delete','vehicles.delete','notifications.edit','areas.edit','vehicles.edit','rooms.delete',
   'buildings.edit','categories.edit','task_types.create','templates.edit','templates.delete','settings.create','settings.edit',
   'sale_phong.manage_settings','assets.create','contracts.handover','tasks.approve');
insert into app_private.hermes_action_policies values('task.update','tasks.edit','tasks.edit','reversible','never',true);
insert into app_private.hermes_capabilities(capability,mode)
 select capability,'action' from app_private.hermes_action_policies union all
 select 'rooms.edit','action' union all
 select k,'read' from unnest(array['areas.view','buildings.view','deposits.view','notifications.view','rooms.view','vehicles.view','warehouses.view',
   'task_types.view','tasks.view','categories.view','assets.view','contracts.view','templates.view','settings.view','sale_phong.view','dashboard.view','dashboard.view_finance','thu_tien.report','auto_debt.view','users.view','sale_phong.view_analytics']) k;
create table mock_rights(k text primary key,org_wide boolean,building_ids uuid[]);
insert into mock_rights select k,true,'{}'::uuid[] from (
 select crm_permission k from app_private.hermes_action_policies union select capability from app_private.hermes_capabilities where mode='read'
 union select 'rooms.edit' union select 'users.edit') p;
update mock_rights set org_wide=false,building_ids=array['@3']::uuid[] where k in ('vehicles.view','vehicles.delete','deposits.edit','deposits.delete','rooms.delete','buildings.edit','tasks.approve','assets.create','contracts.handover');

create function app_private.authorized_scope_v3(text,uuid) returns table(org_wide boolean,building_ids uuid[],cashbook_ids uuid[])
 language sql as $$ select org_wide,building_ids,'{}'::uuid[] from public.mock_rights where k=$1 and $2='@2'::uuid$$;
create function app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) returns table(allowed boolean)
 language sql as $$ select exists(select from public.mock_rights where k=$3) and $1=auth.uid() and $2='@2'::uuid $$;
create function app_private.require_perm_v1(uuid,text,text) returns void language plpgsql as $$
 begin if not exists(select from public.mock_rights where k=$2) then raise insufficient_privilege; end if; end $$;
create function app_private.ie_actor_is_company_owner_v1(uuid,uuid) returns boolean language sql as $$
 select $1='@2' and $2='@1' and coalesce(current_setting('fixture.owner',true),'') <> 'off' $$;
create function app_private.org_work_flag_v1(uuid,text) returns boolean language sql as $$
 select $1='@2' and $2='postpone' and coalesce(current_setting('fixture.postpone',true),'') <> 'off' $$;
create function app_private.lock_org_for_decision_v1(uuid) returns void language sql as $$ select $$;
create function app_private.hermes_member_v1(uuid,uuid) returns jsonb language sql as $$ select '{"membershipId":"@30","authorizationVersion":2}'::jsonb $$;
create function app_private.is_actor_offboarded_v1() returns boolean language sql as $$ select false $$;
create function app_private.hermes_web_building_ids_v1(uuid) returns uuid[] language sql as $$ select array['@3','@4']::uuid[] $$;
create function public.get_authorization_context_v1(uuid) returns jsonb language sql as $$
 select app_private.hermes_member_v1(auth.uid(),$1)||jsonb_build_object('organizationId',$1,'isOffboarded',false,
   'permissions',(select jsonb_object_agg(k,true) from public.mock_rights)) $$;
create table mock_base(kind text primary key,doc jsonb);
insert into mock_base
 select kind,app_private.hermes_member_v1(auth.uid(),'@2')||jsonb_build_object('userId',auth.uid(),'organizationId','@2','policyVersion',0,
   'legacyField','preserved')||case kind
   when 'org' then jsonb_build_object('policy',choices,'choices',choices)
   when 'connection' then choices||'{"enabled":true,"scopes":[{"scopeId":"@12","label":"original"}]}'::jsonb
   else jsonb_build_object('effective',choices,'companyCeilings',limits,'restrictions',limits,'scopeIds',array(select id from authorization_scopes)) end
 from unnest(array['org','connection','context']) kind,
 (select '{"action":["deposits.edit","rooms.edit"],"read":["rooms.view","buildings.view","notifications.view","vehicles.view","deposits.view","warehouses.view","task_types.view","tasks.view","categories.view","assets.view","contracts.view"]}'::jsonb choices,
   jsonb_build_object('read',array(select capability from app_private.hermes_capabilities where mode='read'),
     'action',array(select capability from app_private.hermes_capabilities where mode='action')) limits) params;
create function public.hermes_org_policy_options_v10(uuid) returns jsonb language sql as $$select doc from public.mock_base where kind='org' and $1='@2'$$;
create function public.hermes_connection_options_v10(uuid) returns jsonb language sql as $$select doc from public.mock_base where kind='connection' and $1='@2'$$;
create function public.hermes_connection_context_v10(uuid) returns jsonb language sql as $$select doc from public.mock_base where kind='context' and $1='@31'$$;
