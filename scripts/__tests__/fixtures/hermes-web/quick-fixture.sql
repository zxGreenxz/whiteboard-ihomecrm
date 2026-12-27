CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE hermes_store_executor;
CREATE SCHEMA auth;
CREATE SCHEMA app_private;
CREATE TABLE organization_memberships(organization_id uuid,user_id uuid,status text,valid_from timestamptz DEFAULT now(),valid_to timestamptz,revoked_at timestamptz);
INSERT INTO organization_memberships VALUES('@1','@2','ACTIVE'),('@9','@2','ACTIVE'),('@1','@3','ACTIVE');
CREATE TABLE denied(k text);
CREATE FUNCTION public.allowed(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT NOT EXISTS(SELECT FROM public.denied b WHERE b.k=$1) $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '@2'::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT CASE WHEN public.allowed('role') THEN 'authenticated' ELSE 'anon' END $$;
CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@1','@9']::uuid[] $$;
CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT NOT public.allowed('admin') $$;
CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@9']::uuid[] $$;
CREATE FUNCTION public.get_my_permissions() RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('chat_zalo',jsonb_build_object('view',public.allowed('ui.view'),'manage_templates',public.allowed('ui.manage_templates')))
$$;
CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean,building_ids uuid[]) LANGUAGE sql AS $$
 SELECT public.allowed('scope.'||$1),ARRAY['@5']::uuid[] WHERE $2 IN ('@1','@9') AND $1 IN ('chat_zalo.view','chat_zalo.manage_templates')
$$;
CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean) LANGUAGE sql AS $$
 SELECT $1=auth.uid() AND $2 IN ('@1','@9') AND $3 IN ('chat_zalo.view','chat_zalo.manage_templates')
   AND $4 IS NULL AND $5 IS NULL AND public.allowed($3)
$$;
