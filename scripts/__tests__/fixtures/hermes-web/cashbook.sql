-- Only the company, user, policies and supporting tables are synthetic.
-- accounts, visibility, both writers and the Hermes guards come from SQL sources.
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated' $$;
ALTER TABLE public.organization_memberships ADD id uuid DEFAULT '@8', ADD revoked_at timestamptz,
  ADD valid_from timestamptz DEFAULT now(), ADD valid_to timestamptz;
CREATE FUNCTION public.staff_can(text,text,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION app_private.my_possessed_cashbook_ids_v1() RETURNS SETOF uuid LANGUAGE sql AS $$ SELECT '@75'::uuid $$;
CREATE FUNCTION app_private.my_company_owner_org_ids_v1() RETURNS SETOF uuid LANGUAGE sql AS $$ SELECT NULL::uuid WHERE false $$;
CREATE OR REPLACE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid)
RETURNS TABLE(allowed boolean) LANGUAGE sql AS $$
  SELECT $1=auth.uid() AND $2='@1' AND $4 IS NULL AND $5 IS NOT NULL
    AND $3 IN ('cashbooks.view','cashbooks.edit','cashbooks.delete')
    AND NOT EXISTS(SELECT FROM public.blocked WHERE k=$3||':'||$5::text)
$$;
CREATE FUNCTION app_private.evaluate_feature_route(text,uuid) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN $1='cashbook.archive.v1' AND $2='@1' AND NOT EXISTS(SELECT FROM public.blocked WHERE k='frozen')
    THEN 'CANONICAL' ELSE 'FROZEN' END
$$;
CREATE FUNCTION app_private.finance_v2_route_pure_v1(text,uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'CANONICAL'::text $$;
CREATE FUNCTION app_private.finance_v2_can_read_posting_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION app_private.append_authz_audit_v1(uuid,text,text,uuid,jsonb,jsonb,text) RETURNS void
LANGUAGE sql AS $$ INSERT INTO public.web_audit SELECT jsonb_build_array($1,$2,$3,$4,$5,$6,$7)::text $$;
INSERT INTO app_private.hermes_capabilities VALUES ('cashbooks.view','read',true);
UPDATE app_private.hermes_connections SET read_capabilities=ARRAY['cashbooks.view'],action_capabilities=ARRAY['cashbooks.edit','cashbooks.delete'];
UPDATE app_private.hermes_org_policies SET read_capabilities=ARRAY['cashbooks.view'],action_capabilities=ARRAY['cashbooks.edit','cashbooks.delete'];

ALTER TABLE public.buildings ADD default_account_id_tk uuid, ADD default_account_id_tt uuid;
CREATE TABLE app_private.cashbook_closure_requests(cashbook_id uuid,status text);
CREATE TABLE public.income_expenses(account_id uuid,change_account_id uuid,rounding_account_id uuid,deleted_at timestamptz);
CREATE TABLE public.income_expense_postings(account_id uuid);
CREATE TABLE public.income_expense_posting_lines(account_id uuid);
CREATE TABLE public.invoice_payment_tenders(account_id uuid,change_account_id uuid,rounding_account_id uuid);
CREATE TABLE public.cash_handovers(from_account_id uuid,to_account_id uuid);
CREATE TABLE public.cashbook_reconciliations(account_id uuid);
CREATE TABLE app_private.cashbook_closures(cashbook_id uuid);
CREATE TABLE app_private.termination_forfeit_authorizations(account_id uuid);
CREATE TABLE app_private.finance_execution_scopes(assigned_cashbook_id uuid);
CREATE TABLE app_private.personal_cash_books(account_id uuid);
CREATE TABLE app_private.building_receiving_cashbooks(account_id uuid);
CREATE TABLE public.building_fee_accounts(default_account_id uuid);
CREATE TABLE public.company_wallets(account_id uuid);
CREATE TABLE app_private.house_pool_returns(account_id uuid);
INSERT INTO public.accounts(id,organization_id,user_id,code,name,initial_amount,quick_default_building_id,
    description,account_number,bank_name,bank_account_holder,is_default,lock_date)
VALUES('@7','@1','@2','TK123456','NEVER_EXPOSE',550,'@3','NEVER_EXPOSE','0000999988887777','NEVER_EXPOSE','NEVER_EXPOSE',true,'2026-01-01');
INSERT INTO public.accounts(id,organization_id,user_id,code,name) VALUES
  ('@8','@1','@2','TK111111','Trống'),('@9','@1','@2','DEMO123456','Demo'),('@11','@1','@2','TK111112','Ảo'),
  ('@12','@20','@2','TK111113','Khác'),('@13','@1','@5','TK111114','Ẩn'),('@75','@1','@99','TK111115','Chỉ xem');
UPDATE public.accounts SET is_virtual=true WHERE id='@11';
