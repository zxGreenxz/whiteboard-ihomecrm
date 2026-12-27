CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated' $$;
ALTER TABLE public.organization_memberships ADD COLUMN revoked_at timestamptz, ADD COLUMN valid_from timestamptz DEFAULT now(), ADD COLUMN valid_to timestamptz;
ALTER TABLE public.auto_debt_config ADD PRIMARY KEY(id);
INSERT INTO public.auto_debt_config (id,user_id,organization_id,building_id,is_enabled,bank_account,created_at,matching_rules) VALUES
  ('@20','@2','@1',NULL,true,'0000999988887777','2026-09-01 18:00:00Z','{}'),
  ('@21','@2','@1',NULL,false,'0000999988887777','2026-09-01 12:00:00Z',NULL),
  ('@22','@2','@1','@3',false,'0000999988887777',now(),'{}'),
  ('@23','@2','@1',NULL,false,'0000999988887777',now(),'{"secret":"NEVER_EXPOSE"}'),
  ('@24','@2','@4',NULL,false,'0000999988887777',now(),'{}'),
  ('@25','@7','@1',NULL,false,'0000999988887777',now(),'{}'),
  ('@26','@2','@1',NULL,NULL,'0000999988887777',now(),'{}');
CREATE OR REPLACE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
LANGUAGE sql AS $$ SELECT $1=auth.uid() AND $2='@1' AND $3 IN ('auto_debt.view','auto_debt.edit','auto_debt.delete')
  AND $4 IS NULL AND $5 IS NULL AND NOT EXISTS(SELECT FROM public.blocked WHERE k='v3.'||$3) $$;
CREATE FUNCTION app_private.has_any_scope_v3(text) RETURNS boolean LANGUAGE sql AS $$
 SELECT NOT EXISTS (SELECT FROM public.blocked WHERE k='rls.'||$1)
$$;
CREATE OR REPLACE FUNCTION app_private.append_authz_audit_v1(uuid,text,text,uuid,jsonb,jsonb,text) RETURNS void
LANGUAGE sql AS $$ INSERT INTO public.web_audit SELECT jsonb_build_array($1,$2,$3,$4,$5,$6,$7)::text $$;
UPDATE app_private.hermes_connections SET read_capabilities=ARRAY['auto_debt.view'],action_capabilities=ARRAY['auto_debt.edit','auto_debt.delete'];
UPDATE app_private.hermes_org_policies SET read_capabilities=ARRAY['auto_debt.view'],action_capabilities=ARRAY['auto_debt.edit','auto_debt.delete'];
