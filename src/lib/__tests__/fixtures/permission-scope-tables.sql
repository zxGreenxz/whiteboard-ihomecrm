CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE ROLE ie_canonical_writer; CREATE ROLE openclaw_function_owner;
CREATE SCHEMA auth; CREATE SCHEMA app_private;
GRANT USAGE ON SCHEMA auth, app_private TO authenticated;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
-- Đúng định nghĩa auth.uid() của Supabase: đọc sub từ claim JWT của request.
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
CREATE TABLE public.super_admins(user_id uuid PRIMARY KEY);
CREATE TABLE public.organizations(id uuid PRIMARY KEY, status text NOT NULL);
CREATE TABLE public.organization_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, user_id uuid NOT NULL,
  status text NOT NULL, valid_from timestamptz NOT NULL DEFAULT now(), valid_to timestamptz, revoked_at timestamptz);
CREATE TABLE public.permission_definitions(key text PRIMARY KEY, permission_domain text NOT NULL DEFAULT 'TENANT', is_active boolean NOT NULL,
  scope_kinds text[] NOT NULL, required_dimensions text[] NOT NULL, requires_cashbook_possession boolean NOT NULL, accepted_possession_kinds text[] NOT NULL);
CREATE TABLE app_private.tenant_emergency_denies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, permission_key text,
  active_from timestamptz NOT NULL, expires_at timestamptz);
CREATE TABLE public.organization_roles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, name text NOT NULL, status text);
CREATE TABLE public.role_permissions(organization_id uuid, role_id uuid, permission_key text, effect text NOT NULL, PRIMARY KEY (organization_id, role_id, permission_key));
CREATE TABLE public.role_bindings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, membership_id uuid NOT NULL, role_id uuid NOT NULL,
  valid_from timestamptz, valid_to timestamptz);
CREATE TABLE public.authorization_scopes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, scope_type text NOT NULL,
  area_id uuid, building_id uuid, cashbook_id uuid);
CREATE TABLE public.role_binding_scopes(organization_id uuid NOT NULL, role_binding_id uuid NOT NULL, scope_id uuid NOT NULL);
CREATE TABLE public.member_permission_overrides(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, membership_id uuid NOT NULL,
  permission_key text NOT NULL, effect text NOT NULL, expires_at timestamptz, revoked_at timestamptz);
CREATE TABLE public.member_override_scopes(organization_id uuid NOT NULL, override_id uuid NOT NULL, scope_id uuid NOT NULL);
CREATE TABLE public.area_buildings(organization_id uuid, area_id uuid, building_id uuid);
CREATE TABLE public.cashbook_possession_bindings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, membership_id uuid NOT NULL,
  cashbook_id uuid NOT NULL, possession_kind text NOT NULL, valid_from timestamptz NOT NULL, valid_to timestamptz);
CREATE TABLE public.accounts(id uuid PRIMARY KEY, organization_id uuid, user_id uuid, deleted_at timestamptz);
CREATE TABLE public.profit_managers(id uuid PRIMARY KEY, auth_user_id uuid, deleted_at timestamptz);
CREATE TABLE public.shareholders(id uuid PRIMARY KEY, auth_user_id uuid, deleted_at timestamptz);
CREATE TABLE public.buildings(id uuid PRIMARY KEY, organization_id uuid, user_id uuid, deleted_at timestamptz);
CREATE TABLE public.rooms(id uuid PRIMARY KEY, building_id uuid, organization_id uuid);
CREATE TABLE public.contracts(id uuid PRIMARY KEY, room_id uuid, organization_id uuid, user_id uuid);
CREATE TABLE public.customers(id uuid PRIMARY KEY, organization_id uuid, user_id uuid);
CREATE TABLE public.contract_customers(id uuid PRIMARY KEY, contract_id uuid, customer_id uuid, organization_id uuid);
CREATE TABLE public.invoices(id uuid PRIMARY KEY, building_id uuid, organization_id uuid, user_id uuid);
CREATE TABLE public.invoice_items(id uuid PRIMARY KEY, invoice_id uuid, organization_id uuid);
CREATE TABLE public.income_expenses(id uuid PRIMARY KEY, organization_id uuid, building_id uuid, user_id uuid, has_restricted_item boolean NOT NULL DEFAULT false,
  deleted_at timestamptz, account_id uuid, change_account_id uuid, rounding_account_id uuid, profit_manager_id uuid, salary_staff_id uuid, shareholder_id uuid);
