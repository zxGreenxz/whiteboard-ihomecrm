-- Only resolve static return types and unrelated RPCs at migration time.
CREATE TABLE public.zalo_message_templates(id uuid, organization_id uuid, title text, is_active boolean, zns_template_id text, variables jsonb);
CREATE TABLE public.auto_debt_config(organization_id uuid,building_id uuid,is_enabled boolean,id uuid,user_id uuid,created_at timestamptz,matching_rules jsonb,bank_account text);
CREATE FUNCTION public.get_dashboard_summary(uuid) RETURNS jsonb LANGUAGE plpgsql AS $bad$
BEGIN RAISE EXCEPTION 'dashboard RPC called for unrelated lookup or write'; END; $bad$;
CREATE FUNCTION public.get_invoice_rounding_report_v1(text,uuid,uuid,integer,integer) RETURNS jsonb LANGUAGE plpgsql AS $bad$
BEGIN RAISE EXCEPTION 'rounding RPC called for unrelated lookup or write'; END; $bad$;
