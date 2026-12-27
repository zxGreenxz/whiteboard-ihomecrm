-- Loaded after scripts/__tests__/fixtures/hermes-web-forms/schema.sql, only for the read tests.
CREATE OR REPLACE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1=public.sample_id(9) $$;
CREATE OR REPLACE FUNCTION public.demo_building_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY[public.sample_id(42)] $$;


ALTER TABLE buildings ADD COLUMN name text DEFAULT 'NEVER_EXPOSE';
ALTER TABLE rooms ADD COLUMN id uuid, ADD COLUMN building_id uuid, ADD COLUMN status text,
 ADD COLUMN name text DEFAULT 'NEVER_EXPOSE', ADD COLUMN deleted_at timestamptz;
ALTER TABLE contracts ADD COLUMN status text, ADD COLUMN room_id uuid, ADD COLUMN created_at timestamptz DEFAULT now(),
 ADD COLUMN start_date date, ADD COLUMN end_date date, ADD COLUMN deleted_at timestamptz;
ALTER TABLE invoices ADD COLUMN id uuid, ADD COLUMN building_id uuid, ADD COLUMN organization_id uuid,
 ADD COLUMN invoice_number text DEFAULT 'NEVER_EXPOSE', ADD COLUMN billing_month text, ADD COLUMN room_id uuid,
 ADD COLUMN status text, ADD COLUMN remaining_amount numeric, ADD COLUMN deleted_at timestamptz;
CREATE TABLE public.invoice_pnl_cash_entries(building_id uuid,revenue_date date,pnl_amount numeric);
CREATE FUNCTION public.invoice_effective_outstanding_v1(uuid[]) RETURNS TABLE(effective_outstanding numeric)
 LANGUAGE sql AS $$ SELECT remaining_amount FROM public.invoices WHERE id=ANY($1) $$;
CREATE TABLE public.issues(status text);
CREATE TABLE public.leads(status text,created_at timestamptz);
CREATE TABLE public.deposits(status text,created_at timestamptz);
CREATE TABLE public.invoice_payment_collections(id uuid,invoice_id uuid,organization_id uuid,collection_date date,actor_id uuid,
 gross_amount numeric,change_amount numeric,applied_amount numeric,rounding_amount numeric,status text,reversed_at timestamptz);
CREATE TABLE public.invoice_payment_tenders(collection_id uuid,organization_id uuid,payment_id uuid,rounding_amount numeric,line_index int);
CREATE TABLE public.legacy_payment_receipt_semantics(id uuid,invoice_id uuid,organization_id uuid,payment_date date,unresolved_change_expense_count integer,
 gross_amount numeric,change_amount numeric,applied_amount numeric,rounding_amount numeric,voucher_id uuid,reversed_at timestamptz);
CREATE TABLE public.income_expenses(id uuid,organization_id uuid,invoice_id uuid,voucher_date date,maker_user_id uuid,approval_status text,
 deleted_at timestamptz,reversal_of_income_expense_id uuid,payment_collection_id uuid,payment_id uuid,type text,total_amount numeric,rounding_amount numeric);
CREATE TABLE public.profiles(id uuid,full_name text);
INSERT INTO buildings VALUES(sample_id(42),sample_id(3),sample_id(7));
INSERT INTO rooms(id,building_id,status) VALUES(sample_id(20),sample_id(9),'OCCUPIED'),(sample_id(21),sample_id(9),'RESERVED'),
 (sample_id(22),sample_id(42),'RESERVED'),(sample_id(23),sample_id(9),'RESERVED');
INSERT INTO contracts(status,room_id,start_date,end_date) VALUES('ACTIVE',sample_id(20),current_date-5,current_date+10);
INSERT INTO invoices(id,building_id,organization_id,billing_month,room_id,status,remaining_amount)
 SELECT sample_id(i),sample_id(b),sample_id(org),to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM'),sample_id(20),'APPROVED',amt
 FROM (VALUES(25,9,1,12),(26,42,3,9999)) AS r(i,b,org,amt);
INSERT INTO invoice_pnl_cash_entries SELECT sample_id(b),(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,amt
 FROM (VALUES(9,20000),(42,99999)) AS r(b,amt);
INSERT INTO profiles VALUES(sample_id(2),'NEVER_EXPOSE');
INSERT INTO invoice_payment_collections VALUES(sample_id(31),sample_id(25),sample_id(1),current_date,sample_id(2),3000,0,3000,50,'ACTIVE',NULL);
INSERT INTO auto_debt_config VALUES(sample_id(32),sample_id(1),sample_id(9),true,'NEVER_EXPOSE'),
 (sample_id(33),sample_id(1),NULL,false,'NEVER_EXPOSE'),(sample_id(34),sample_id(3),sample_id(42),true,'NEVER_EXPOSE'),
 (sample_id(35),sample_id(1),NULL,true,'NEVER_EXPOSE');
INSERT INTO areas(id,organization_id,name,status) VALUES(sample_id(36),sample_id(1),'Alpha','ACTIVE'),
 (sample_id(37),sample_id(3),'NEVER_EXPOSE','ACTIVE'),(sample_id(38),sample_id(1),'NEVER_EXPOSE','INACTIVE');
ALTER TABLE public.areas ENABLE ROW LEVEL SECURITY;
CREATE POLICY areas_demo ON public.areas FOR SELECT TO authenticated USING(id<>sample_id(38));
ALTER TABLE public.auto_debt_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY debt_demo ON public.auto_debt_config FOR SELECT TO authenticated USING(id<>sample_id(35));
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
CREATE POLICY rooms_demo ON public.rooms FOR SELECT TO authenticated USING(id<>sample_id(23));
GRANT SELECT ON public.areas,public.auto_debt_config,public.rooms,public.buildings,public.contracts,public.invoices,public.invoice_pnl_cash_entries,
 public.issues,public.leads,public.deposits TO authenticated;
UPDATE app_private.hermes_connections SET read_capabilities=read_capabilities||ARRAY['areas.view','auto_debt.view','buildings.view','rooms.view',
 'contracts.view','invoices.view','thu_tien.view','dashboard.view','dashboard.view_finance','thu_tien.report'];
UPDATE app_private.hermes_org_policies SET read_capabilities=(SELECT read_capabilities FROM app_private.hermes_connections);
INSERT INTO app_private.hermes_capabilities SELECT k,'read',true FROM app_private.hermes_connections,unnest(read_capabilities) k
 WHERE NOT EXISTS(SELECT FROM app_private.hermes_capabilities WHERE capability=k);
