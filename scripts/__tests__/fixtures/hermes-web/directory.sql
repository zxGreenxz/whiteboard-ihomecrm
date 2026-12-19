CREATE SCHEMA app_private; CREATE SCHEMA auth;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '@2'::uuid$$;
CREATE TABLE public.organization_memberships(organization_id uuid,user_id uuid,status text);
INSERT INTO public.organization_memberships VALUES ('@1','@2','ACTIVE');
CREATE TABLE public.buildings(id uuid, organization_id uuid,deleted_at timestamptz);
INSERT INTO public.buildings VALUES('@3','@1',null);
CREATE TABLE public.rooms(id uuid, organization_id uuid,building_id uuid,deleted_at timestamptz);
INSERT INTO public.rooms VALUES('@4','@1','@3',null);
CREATE TABLE public.jobs(job_type_id uuid); CREATE TABLE public.issues(job_type_id uuid); CREATE TABLE public.task_flows(job_type_id uuid);
CREATE TABLE public.blocked(k text);
CREATE FUNCTION app_private.authorized_scope_v3(k1 text,o uuid) RETURNS TABLE(org_wide boolean,building_ids uuid[],cashbook_ids uuid[])
LANGUAGE sql AS $$SELECT true,ARRAY['@3'::uuid],array[]::uuid[] WHERE o='@1' AND NOT EXISTS (SELECT FROM blocked WHERE k=k1)$$;
CREATE FUNCTION public.can_access_building(b uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT b='@3' $$;

-- Additional CRM dependencies used by the four meter and asset actions.
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('fixture.access',true)='admin' $$;
CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('fixture.access',true)='superadmin' $$;
CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@99'::uuid] $$;
CREATE ROLE hermes_store_executor;
CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@1']::uuid[] $$;
CREATE FUNCTION public.can_access_org_entity(text,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='assets' AND $2='create' $$;
CREATE FUNCTION app_private.buildings_for_v3(text) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['@3']::uuid[] $$;
CREATE TABLE app_private.meter_captures(reading_id uuid);
CREATE TABLE app_private.meter_capture_evidence_links(start_reading_id uuid,end_reading_id uuid);
ALTER TABLE rooms ADD COLUMN name text;
UPDATE rooms SET name='101';
INSERT INTO rooms VALUES('@15','@1','@3',null,'102'),('@16','@1','@17',null,'201'),('@18','@19','@3',null,'202');
INSERT INTO meter_readings(id,organization_id,user_id,building_id,reading_code,meter_type,reading_date,previous_reading,current_reading,status,meter_image_url)
 VALUES('@20','@1','@2','@3','CS','WATER','2026-12-01',10,11,'APPROVED','original');
INSERT INTO assets(id,organization_id,user_id,building_id,room_id,name,quantity) VALUES('@21','@1','@2','@3','@4','Quạt',2);
ALTER TABLE public.job_types ADD COLUMN system_key text;
INSERT INTO public.departments(id,user_id,organization_id,name,code) VALUES('@6','@2','@1','demo','demo');
INSERT INTO public.job_groups(id,user_id,organization_id,name) VALUES('@7','@2','@1','demo');
INSERT INTO public.asset_categories(id,user_id,organization_id,name) VALUES('@8','@2','@1','demo');
INSERT INTO public.suppliers(id,user_id,organization_id,name) VALUES('@9','@2','@1','demo');
INSERT INTO public.material_categories(id,user_id,organization_id,name) VALUES('@10','@2','@1','demo');
CREATE FUNCTION public.fill_org() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
  IF NEW.organization_id IS NULL THEN NEW.organization_id:=(SELECT organization_id FROM public.service_quotas WHERE id=NEW.quota_id); END IF;
  RETURN NEW;
END$$;
CREATE TRIGGER fill_tiers BEFORE INSERT ON public.service_quota_tiers FOR EACH ROW EXECUTE FUNCTION public.fill_org();