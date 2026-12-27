CREATE TABLE public.organizations(id uuid,status text,is_demo boolean DEFAULT false);
CREATE TABLE public.organization_memberships(id uuid,organization_id uuid,user_id uuid,status text,
 member_type text DEFAULT 'STAFF',version int DEFAULT 1,valid_from timestamptz,valid_to timestamptz);
CREATE TABLE public.profiles(id uuid,full_name text,email text);
CREATE TABLE auth.users(id uuid,email text);
CREATE TABLE public.role_bindings(id uuid,membership_id uuid,role_id uuid,valid_to timestamptz);
CREATE TABLE public.organization_roles(id uuid,name text,is_system boolean);
CREATE TABLE public.role_binding_scopes(role_binding_id uuid,scope_id uuid);
CREATE TABLE public.member_permission_overrides(membership_id uuid,revoked_at timestamptz,effect text,expires_at timestamptz);
CREATE TABLE public.cashbook_possession_bindings(membership_id uuid,valid_from timestamptz,valid_to timestamptz);
CREATE FUNCTION app_private.scope_label_v1(uuid) RETURNS text LANGUAGE sql AS $$SELECT 'SECRET_LABEL'::text$$;
CREATE FUNCTION app_private.has_any_scope_v3(text) RETURNS boolean LANGUAGE sql AS $$SELECT NOT EXISTS(SELECT FROM public.deny WHERE k='native:'||$1)$$;
CREATE FUNCTION app_private.allowed_keys_for_membership_v3(uuid) RETURNS text[] LANGUAGE sql AS $$SELECT ARRAY['private']$$;
INSERT INTO organizations VALUES(sample_id(1),'ACTIVE'),(sample_id(3),'ACTIVE'),(sample_id(0),'ACTIVE');
INSERT INTO organization_memberships(id,organization_id,user_id,status) VALUES
 (sample_id(15),sample_id(1),sample_id(2),'ACTIVE'),(sample_id(16),sample_id(1),sample_id(7),'ACTIVE'),
 (sample_id(17),sample_id(3),sample_id(8),'ACTIVE'),(sample_id(18),sample_id(1),sample_id(9),'REVOKED'),
 (sample_id(19),sample_id(1),sample_id(10),'SUSPENDED'),(sample_id(20),sample_id(1),sample_id(11),'ACTIVE'),
 (sample_id(21),sample_id(1),sample_id(12),'ACTIVE'),(sample_id(22),sample_id(1),sample_id(13),'ACTIVE'),
 (sample_id(23),sample_id(1),sample_id(14),'ACTIVE'),(sample_id(24),sample_id(1),sample_id(25),'ACTIVE');
INSERT INTO profiles VALUES(sample_id(2),'Alpha Demo','alpha@example.invalid'),(sample_id(7),'Trần Văn Thử','secret@example.invalid'),
 (sample_id(8),'Outside Organization',NULL),(sample_id(9),'Revoked Member',NULL),(sample_id(10),'Suspended Member',NULL),
 (sample_id(11),'address@example.invalid',NULL),(sample_id(12),'Test 0900000000',NULL),
 (sample_id(13),'SECRET_ACCOUNT',NULL),(sample_id(14),NULL,'fallback@example.invalid'),(sample_id(25),'Expired Member',NULL);
UPDATE organization_memberships SET valid_to=now()-interval '1 day' WHERE id=sample_id(24);
INSERT INTO role_bindings VALUES(sample_id(61),sample_id(15),sample_id(62),NULL);
INSERT INTO organization_roles VALUES(sample_id(62),'SECRET_ROLE',false);
INSERT INTO role_binding_scopes VALUES(sample_id(61),sample_id(6));

CREATE TABLE public.public_room_share_tokens(token text PRIMARY KEY,organization_id uuid,owner_id uuid);
CREATE TABLE public.public_room_events(token text,organization_id uuid,owner_id uuid,session_id text,event_type text,
 building_id uuid,room_id uuid,duration_ms integer,metadata jsonb DEFAULT '{}',created_at timestamptz DEFAULT now());
INSERT INTO public_room_share_tokens VALUES('secret_a',sample_id(1),sample_id(7)),('secret_b',sample_id(1),sample_id(7)),
 ('secret_other',sample_id(3),sample_id(8));
INSERT INTO public_room_events(token,organization_id,owner_id,session_id,event_type,building_id)
 SELECT t.token,t.organization_id,t.owner_id,'shared_session',kind,sample_id(9)
 FROM (VALUES ('secret_a','room_open'),('secret_b','room_open'),('secret_a','favorite'),
 ('secret_b','impression'),('secret_b','deposit_dialog'),('secret_a','contact_click'),('secret_other','room_open')) AS e(token,kind)
 JOIN public_room_share_tokens t USING(token);
INSERT INTO public_room_events(token,organization_id,owner_id,session_id,event_type,created_at)
 VALUES('secret_a',sample_id(1),sample_id(7),'before_window','room_open',now()-interval '8 days');
UPDATE app_private.hermes_connections SET read_capabilities=read_capabilities||ARRAY['users.view','sale_phong.view_analytics'];
UPDATE app_private.hermes_org_policies SET read_capabilities=(SELECT read_capabilities FROM app_private.hermes_connections);
INSERT INTO app_private.hermes_capabilities VALUES('users.view','read',true),('sale_phong.view_analytics','read',true);
