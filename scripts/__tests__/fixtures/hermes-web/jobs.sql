CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE hermes_store_executor;
INSERT INTO organizations VALUES('@1'),('@10');
CREATE TABLE buildings(id uuid PRIMARY KEY,organization_id uuid,user_id uuid,deleted_at timestamptz,is_virtual boolean DEFAULT false);
CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,name text,deleted_at timestamptz);
INSERT INTO buildings VALUES('@3','@1','@8',NULL,false);
INSERT INTO rooms VALUES('@4','@1','@3','201');
CREATE TABLE blocked(k text);
CREATE FUNCTION public.ok(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT NOT EXISTS(SELECT FROM public.blocked b WHERE b.k=$1) $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated' $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '@2'::uuid $$;
CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@1']::uuid[] $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT NOT public.ok('super') $$;
CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@9']::uuid[] $$;
CREATE FUNCTION public.demo_building_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@10']::uuid[] $$;
CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@1']::uuid[] $$;
CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='@3' AND public.ok('access') $$;
CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='@1' AND $2='@2' AND public.ok('member') $$;
CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='@1' AND $2='@2' AND public.ok('owner') $$;
CREATE FUNCTION app_private.org_work_flag_v1(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='@1' AND $2='postpone' AND public.ok('flag') $$;
CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean,building_ids uuid[]) LANGUAGE sql AS $$
  SELECT false,ARRAY['@3']::uuid[] WHERE $2='@1' AND public.ok('scope.'||$1) $$;
CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean) LANGUAGE sql AS $$
  SELECT $1='@2' AND $2='@1' AND $4='@3' AND public.ok($3) $$;
CREATE FUNCTION app_private.buildings_for_v3(text) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT ARRAY['@3']::uuid[] WHERE $1='assets.create' AND public.ok('asset-policy') $$;
INSERT INTO contracts(id,user_id,organization_id,room_id,status,signed_date,start_date,end_date,rent_price,public_code,contract_number)
  VALUES('@5','@8','@1','@4','ACTIVE','2026-01-01','2026-01-01','2027-01-01',2000000,'SAFE','HD-1');
INSERT INTO jobs(id,user_id,organization_id,building_id,room_id,code,title,assignee_id,deadline,completion_attachments)
  VALUES('@6','@2','@1','@3','@4','CV-1','Sửa máy lạnh','@8','2026-12-25 01:00Z','["proof"]');
