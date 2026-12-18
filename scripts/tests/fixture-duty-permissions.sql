-- PGlite. Cấp buildings.view qua vai trên toàn công ty. Cho phép thu quyền từng toà.
create function public.demo_user_ids() returns uuid[] language sql as $$ select '{}'::uuid[] $$;
create table public.permission_definitions(key text,permission_domain text,is_active bool,required_dimensions text[],
    requires_cashbook_possession bool,accepted_possession_kinds text[],scope_kinds text[]);
insert into public.permission_definitions values ('buildings.view','TENANT',true,'{BUILDING}',false,'{}','{ORG,BUILDING}');
create table public.accounts(id uuid,organization_id uuid,deleted_at timestamptz);
create table app_private.tenant_emergency_denies(organization_id uuid,permission_key text,active_from timestamptz,expires_at timestamptz);
create table public.cashbook_possession_bindings(membership_id uuid,cashbook_id uuid,possession_kind text,valid_from timestamptz,valid_to timestamptz);
create function app_private.scope_covers_v3(text,uuid,uuid,uuid,uuid,uuid,uuid) returns bool language sql as $$
  select $1='ORG' or ($1='BUILDING' and $2=$6)
$$;
create table app_private.denied(user_id uuid,building_id uuid default gen_random_uuid());
create view public.authorization_scopes as
  select m.id,'ORG'::text scope_type,null::uuid building_id,null::uuid cashbook_id,null::uuid area_id from public.organization_memberships m
  union all select d.building_id,'BUILDING',d.building_id,null,null from app_private.denied d;
create view public.member_permission_overrides as select d.building_id id,m.id membership_id,'buildings.view'::text permission_key,
  'DENY'::text effect,null::timestamptz revoked_at,null::timestamptz expires_at
  from app_private.denied d join public.organization_memberships m using(user_id);
create view public.member_override_scopes as select building_id override_id,building_id scope_id from app_private.denied;
create view public.role_bindings as select id,id role_id,organization_id,id membership_id,valid_from,valid_to from public.organization_memberships;
create view public.role_permissions as select id role_id,organization_id,'buildings.view'::text permission_key,'ALLOW'::text effect from public.organization_memberships;
create view public.role_binding_scopes as select id role_binding_id,id scope_id from public.organization_memberships;
create view public.organization_roles as select id,status from public.organization_memberships;
