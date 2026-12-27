CREATE SCHEMA app_private;
CREATE SCHEMA auth;
CREATE ROLE anon;
CREATE ROLE hermes_store_executor;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE deny(k text);
CREATE FUNCTION public.sample_id(int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-4000-8000-'||lpad($1::text,12,'0'))::uuid $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT public.sample_id(2)$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT 'authenticated'::text$$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('session_id',public.sample_id(5))$$;
CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY[public.sample_id(1)]$$;
CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT FROM public.deny WHERE k='super')$$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT FROM public.deny WHERE k='admin')$$;
CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY[public.sample_id(7)]$$;
CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY[public.sample_id(1)]$$;
CREATE FUNCTION public.can_access_org_entity(text,text) RETURNS boolean LANGUAGE sql AS $$SELECT NOT EXISTS(SELECT FROM public.deny WHERE k='rls')$$;
CREATE FUNCTION app_private.is_actor_offboarded_v1() RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT FROM public.deny WHERE k='offboarded')$$;
CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT NOT EXISTS(SELECT FROM public.deny WHERE k='inactive')$$;
CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean,building_ids uuid[]) LANGUAGE sql AS $$
  SELECT NOT EXISTS(SELECT FROM public.deny WHERE k='limited:'||$1),ARRAY[public.sample_id(9)]$$;
CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean) LANGUAGE sql AS $$
  SELECT NOT EXISTS(SELECT FROM public.deny WHERE k=$3)$$;
CREATE TABLE public.document_templates(id uuid,organization_id uuid,user_id uuid,code text,name text,type text,is_default boolean DEFAULT false,
  updated_at timestamptz DEFAULT now(),created_at timestamptz DEFAULT now(),deleted_at timestamptz,content text DEFAULT 'NEVER_EXPOSE');
CREATE TABLE public.settings(id uuid DEFAULT gen_random_uuid(),organization_id uuid,user_id uuid,key text,value jsonb,updated_at timestamptz DEFAULT now(),UNIQUE(user_id,key));
CREATE TABLE public.buildings(id uuid,organization_id uuid,user_id uuid,deleted_at timestamptz,contract_template_id uuid,invoice_template_id uuid);
CREATE TABLE public.rooms(lease_template_id uuid,invoice_template_id uuid);
CREATE TABLE public.contracts(contract_template_id uuid,invoice_template_id uuid);
CREATE TABLE public.invoices(template_id uuid);
CREATE TABLE public.hotlines(id uuid,name text,phone_number text,is_active boolean,user_id uuid,organization_id uuid,created_at timestamptz DEFAULT now());
CREATE TABLE public.public_room_settings(owner_id uuid PRIMARY KEY,organization_id uuid,soon_days integer,show_rented boolean,hotline_id uuid,sale_policy text,updated_at timestamptz DEFAULT now());
INSERT INTO public.buildings VALUES(public.sample_id(9),public.sample_id(1),public.sample_id(7));
INSERT INTO public.document_templates VALUES(public.sample_id(10),public.sample_id(1),public.sample_id(7),'T1','Alpha','lease_contract',false),
  (public.sample_id(11),public.sample_id(1),public.sample_id(7),'T2','Default','receipt',true),
  (public.sample_id(12),public.sample_id(3),public.sample_id(7),'T3','Foreign','other',false),
  (public.sample_id(13),public.sample_id(1),public.sample_id(7),'T4','Private','signature',false);
INSERT INTO public.settings(organization_id,user_id,key,value) VALUES(public.sample_id(1),public.sample_id(7),'contract_show_expiring_status','false');
INSERT INTO public.hotlines VALUES(public.sample_id(8),'Hidden','NEVER_EXPOSE',true,public.sample_id(7),public.sample_id(1));
INSERT INTO public.public_room_settings VALUES(public.sample_id(7),public.sample_id(1),30,false,public.sample_id(8),'NEVER_EXPOSE');
CREATE TABLE app_private.hermes_connections(id uuid,organization_id uuid,user_id uuid,epoch int,read_capabilities text[],action_capabilities text[],scope_ids uuid[],credential_ref uuid);
CREATE TABLE app_private.hermes_sessions(id uuid,provider_session_id uuid,revision int);
CREATE TABLE app_private.hermes_org_policies(enabled boolean,version int,read_capabilities text[],scope_ids uuid[],action_capabilities text[] DEFAULT '{}');
CREATE TABLE app_private.hermes_capabilities(capability text, mode text,enabled boolean);
CREATE TABLE public.authorization_scopes(id uuid,organization_id uuid,scope_type text,building_id uuid,area_id uuid,cashbook_id uuid);
INSERT INTO app_private.hermes_connections VALUES(public.sample_id(4),public.sample_id(1),public.sample_id(2),2,ARRAY['templates.view','sale_phong.view','settings.view'],'{}',ARRAY[public.sample_id(6)],public.sample_id(5));
INSERT INTO app_private.hermes_sessions VALUES(public.sample_id(5),public.sample_id(5),3);
INSERT INTO app_private.hermes_org_policies SELECT true,4,read_capabilities,scope_ids FROM app_private.hermes_connections;
INSERT INTO app_private.hermes_capabilities SELECT unnest(read_capabilities),'read',true FROM app_private.hermes_connections;
INSERT INTO public.authorization_scopes VALUES(public.sample_id(6),public.sample_id(1),'ORGANIZATION');
CREATE FUNCTION app_private.hermes_request_v1(jsonb,text[]) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION app_private.hermes_uuid_v1(jsonb) RETURNS uuid LANGUAGE sql AS $$SELECT ($1#>>'{}')::uuid$$;
CREATE FUNCTION app_private.hermes_integer_v1(jsonb) RETURNS int LANGUAGE sql AS $$SELECT ($1#>>'{}')::int$$;
CREATE FUNCTION app_private.hermes_private_command_connection_v1(text) RETURNS app_private.hermes_connections LANGUAGE sql AS $$SELECT * FROM app_private.hermes_connections WHERE $1='test_only'$$;
CREATE FUNCTION app_private.hermes_session_gate_v1(app_private.hermes_sessions) RETURNS boolean LANGUAGE sql AS $$SELECT NOT EXISTS(SELECT FROM public.deny WHERE k='session')$$;
CREATE FUNCTION app_private.hermes_effective_org_policy_v1(uuid,text[],text[],uuid[]) RETURNS app_private.hermes_org_policies LANGUAGE sql AS $$SELECT * FROM app_private.hermes_org_policies$$;
CREATE FUNCTION app_private.hermes_member_v1(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('membershipId',public.sample_id(15),'authorizationVersion',7)$$;
CREATE FUNCTION public.get_authorization_context_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('membershipId',public.sample_id(15),'authorizationVersion',7,'organizationId',$1,'isOffboarded',false)$$;
CREATE FUNCTION public.hermes_connection_context_v11(uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id',$1,'state','active','userId',public.sample_id(2),'organizationId',public.sample_id(1),'epoch',2,'policyVersion',4,
   'authorizationVersion',7,'membershipId',public.sample_id(15),'effective',jsonb_build_object('read',read_capabilities))
   FROM app_private.hermes_connections WHERE id=$1$$;

-- For the existing forms-only SQL fixture when testing the extended invoker.
CREATE TABLE public.auto_debt_config(id uuid,organization_id uuid,building_id uuid,is_enabled boolean,bank_account text);
CREATE TABLE public.areas(id uuid,organization_id uuid,name text,status text,created_at timestamptz DEFAULT now(),deleted_at timestamptz);
GRANT SELECT ON public.areas,public.auto_debt_config,public.buildings TO authenticated;
CREATE FUNCTION public.get_dashboard_summary(uuid) RETURNS jsonb LANGUAGE plpgsql AS $bad$
BEGIN RAISE EXCEPTION 'dashboard RPC called for original forms test'; END; $bad$;
CREATE FUNCTION public.get_invoice_rounding_report_v1(text,uuid,uuid,integer,integer) RETURNS jsonb LANGUAGE plpgsql AS $bad$
BEGIN RAISE EXCEPTION 'rounding RPC called for original forms test'; END; $bad$;
CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.demo_building_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT '{}'::uuid[] $$;
