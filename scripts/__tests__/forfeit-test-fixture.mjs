import { readFileSync } from 'node:fs';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

export const file='20261226133610_chup_truoc_khi_bo_coc.sql';
const migration=readFileSync('supabase/migrations/'+file,'utf8');
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const [org,user,building,room,contract,bill,listing,rev,offset,pt,settlement]=[1,2,3,4,5,6,7,8,9,10,11].map(id);

// Chạy thân thật của hai cửa ngoài và cửa tiêu tiền dư. Mô phỏng những gì lõi bên dưới thay đổi.
export async function openForfeit({extra=false,withMeter=false}={}) {
  const cluster=await localCluster({diagnostic(){}},{initdbArgs:['--no-sync','--set=fsync=off']});
  const db=await cluster.pool.connect();
  const close=async()=>{db.release();await cluster.pool.end();cluster.cleanup();};
  const row=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
  try{
    await db.query(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA app_private; SET check_function_bodies=off;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${user}'::uuid$$;
      CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['${org}'::uuid]$$;
      CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql AS $$ SELECT '2027-02-05'::date $$;
      CREATE TABLE contracts(id uuid PRIMARY KEY,organization_id uuid,room_id uuid,user_id uuid,
        status text,actual_end_date date,notes text,updated_at timestamptz DEFAULT '2027-02-01T00:00:00Z',deleted_at timestamptz,
        contract_number text,tenant_id uuid,parent_contract_id uuid,start_date date DEFAULT '2026-01-01',
        created_at timestamptz DEFAULT '2026-01-01',total_deposit numeric DEFAULT 4500000,deposit_paid numeric DEFAULT 4500000);
      CREATE TABLE buildings(id uuid PRIMARY KEY,organization_id uuid,name text);
      CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,name text,status text,updated_at timestamptz,
        sale_status_note text,sale_status_note_key text);
      CREATE TABLE contract_customers(customer_id uuid,contract_id uuid,is_representative boolean);
      CREATE TABLE customers(id uuid,organization_id uuid,full_name text);
      CREATE TABLE contract_tenants(contract_id uuid,tenant_id uuid);
      CREATE TABLE contract_exit_cases(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,building_id uuid,contract_id uuid UNIQUE,
        room_at_handover_id uuid,actual_move_out_on date,initial_kind text,current_kind text,settlement_mode text,party_snapshot jsonb,
        physical_actor uuid,physical_idempotency_key text,physical_payload_hash text,contract_number text,building_name text,room_name text,
        customer_name text,return_note text,version bigint DEFAULT 1,state text DEFAULT 'PENDING',updated_at timestamptz,finalized_at timestamptz,
        settlement_actor uuid,settlement_idempotency_key text,settlement_payload_hash text,settlement_result jsonb,legacy_termination_id uuid,
        created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE app_private.contract_exit_kind_history(case_id uuid,before_kind text,after_kind text,reason text,version bigint,actor_id uuid,idempotency_key text,payload_hash text);
      CREATE TABLE room_pass_listings(id uuid PRIMARY KEY,organization_id uuid,room_id uuid,user_id uuid,active boolean,updated_at timestamptz);
      CREATE TABLE contract_terminations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),contract_id uuid,actual_move_out_date date,termination_type text,status text,updated_at timestamptz);
      CREATE TABLE invoices(id uuid PRIMARY KEY,organization_id uuid,contract_id uuid,status text,total_amount numeric,paid_amount numeric,notes text,invoice_number text,
        updated_at timestamptz DEFAULT clock_timestamp(),deleted_at timestamptz,billing_month text DEFAULT '2027-02',kind text DEFAULT 'MONTHLY',created_at timestamptz DEFAULT '2027-01-01');
      CREATE TABLE income_expenses(id uuid PRIMARY KEY,organization_id uuid,contract_id uuid,system_source text,approval_status text DEFAULT 'APPROVED',
        updated_at timestamptz DEFAULT clock_timestamp(),deleted_at timestamptz,type text,code text,voucher_date date DEFAULT '2027-02-05',
        account_id uuid,total_amount numeric DEFAULT 4500000,room_id uuid,created_at timestamptz DEFAULT '2027-01-01');
      CREATE TABLE income_expense_items(income_expense_id uuid,accounting_class text);
      CREATE TABLE contract_deposit_links(contract_id uuid,income_expense_id uuid);
      CREATE TABLE app_private.termination_forfeit_authorizations(organization_id uuid,contract_id uuid,revenue_voucher_id uuid,offset_voucher_id uuid,invoice_id uuid,amount numeric);
      CREATE TABLE customer_credit_lots(id uuid,organization_id uuid,contract_id uuid,remaining_amount numeric);
      CREATE TABLE meter_readings(id uuid DEFAULT gen_random_uuid(),contract_id uuid,reading_code text,boundary_id uuid,updated_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE contract_meter_boundary_sets(id uuid DEFAULT gen_random_uuid(),organization_id uuid,contract_id uuid,kind text,state text,revision int,
        room_id uuid,effective_on date,updated_at timestamptz DEFAULT clock_timestamp(),reason text,affected_invoice_ids uuid[]);
      CREATE TABLE contract_meter_boundaries(id uuid,set_id uuid,meter_id uuid,contract_id uuid,kind text,state text,revision int,reading numeric);
      CREATE TABLE app_private.contract_meter_boundary_history(set_id uuid,revision int,idempotency_key text);
      CREATE TABLE app_private.canonical_write_operations(organization_id uuid,operation text,subject_scope text,actor_id uuid,idempotency_key text,
        payload_hash text,subject_id uuid,completed_at timestamptz,response_payload jsonb,UNIQUE(organization_id,operation,subject_scope,actor_id,idempotency_key));
      CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.assert_contract_exit_writer_v1(uuid,uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.require_building_perm_v1(uuid,text,text) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.assert_exit_transfer_fees_v1(uuid,text,jsonb) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.evaluate_feature_route(text,uuid) RETURNS text LANGUAGE sql AS $$SELECT 'CANONICAL'::text$$;
      CREATE FUNCTION app_private.contract_customer_credit_balance_v1(uuid,uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
      CREATE FUNCTION app_private.begin_accounting_chain_write_v1() RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.end_accounting_chain_write_v1() RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
      CREATE FUNCTION app_private.contract_exit_case_response_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT to_jsonb(e) FROM public.contract_exit_cases e WHERE id=$1$$;
      CREATE FUNCTION app_private.record_contract_meter_boundary_set_v1(uuid,uuid,uuid,text,date,jsonb) RETURNS void LANGUAGE sql AS $$
        WITH created AS (
          INSERT INTO public.contract_meter_boundary_sets(organization_id,contract_id,kind,state,revision,room_id,effective_on)
            VALUES($1,$2,$4,CASE WHEN ${withMeter} THEN 'VERIFIED' ELSE 'MISSING' END,1,$3,$5) RETURNING *
        )
        INSERT INTO public.contract_meter_boundaries(id,set_id,meter_id,contract_id,kind,state,revision,reading)
          SELECT gen_random_uuid(),id,gen_random_uuid(),contract_id,kind,state,revision,1234 FROM created WHERE ${withMeter}$$;
      CREATE FUNCTION app_private.run_contract_exit_settlement_v1(uuid,text,jsonb,text,boolean) RETURNS jsonb LANGUAGE sql AS $$
        SELECT public.terminate_contract_forfeit_with_credit_v1(e.contract_id,e.actual_move_out_on,'[]','exit-settle:'||e.id::text||':'||md5($4)) FROM public.contract_exit_cases e WHERE e.id=$1$$;
      CREATE FUNCTION public.terminate_contract_forfeit(uuid,date,jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE rv uuid:=gen_random_uuid(); off_id uuid:=gen_random_uuid(); si uuid:=gen_random_uuid(); amount_paid numeric; extra_id uuid;
      BEGIN
        IF EXISTS(SELECT 1 FROM public.contract_terminations WHERE contract_id=$1) THEN
          RAISE EXCEPTION 'Hợp đồng đã thanh lý.' USING ERRCODE='PT409',HINT='job_rule:contract_terminated';
        END IF;
        SELECT deposit_paid INTO amount_paid FROM public.contracts WHERE id=$1;
        UPDATE public.invoices SET status='CANCELLED',total_amount=paid_amount,notes='Đã huỷ',updated_at=clock_timestamp()
          WHERE contract_id=$1 AND status IN ('APPROVED','OVERDUE','PARTIAL_PAID');
        INSERT INTO public.invoices(id,organization_id,contract_id,status,total_amount,paid_amount,kind,invoice_number)
          VALUES(si,'${org}',$1,'PAID',amount_paid,amount_paid,'SETTLEMENT','QT');
        IF ${extra} THEN
          extra_id:=gen_random_uuid();
          INSERT INTO public.invoices(id,organization_id,contract_id,status,total_amount,paid_amount,kind,invoice_number)
            VALUES(extra_id,'${org}',$1,'APPROVED',300000,0,'SETTLEMENT','EXTRA');
        END IF;
        INSERT INTO public.contract_terminations(contract_id,actual_move_out_date,termination_type,status,updated_at) VALUES ($1,$2,'FORFEIT','COMPLETED',clock_timestamp());
        UPDATE public.contracts SET status='TERMINATED',notes='Bỏ cọc',actual_end_date=$2,updated_at=clock_timestamp() WHERE id=$1 AND status='ACTIVE';
        INSERT INTO public.income_expenses(id,organization_id,contract_id,system_source,type,total_amount) VALUES
          (rv,'${org}',$1,'termination.forfeit_revenue','INCOME',amount_paid),(off_id,'${org}',$1,'termination.forfeit_offset','EXPENSE',amount_paid);
        INSERT INTO app_private.termination_forfeit_authorizations VALUES('${org}',$1,rv,off_id,si,amount_paid);
        INSERT INTO public.meter_readings(contract_id,reading_code) VALUES($1,'TLY-MAU');
        RETURN jsonb_build_object('forfeit_amount',amount_paid,'pending_income_voucher_id',rv,'pending_expense_voucher_id',off_id,'settlement_invoice_id',si,'extra_invoice_id',extra_id);
      END$$;
      INSERT INTO public.buildings VALUES('${building}','${org}','Tòa thử');
      INSERT INTO public.rooms VALUES('${room}','${org}','${building}','P101','OCCUPIED');
      INSERT INTO public.contracts(id,organization_id,room_id,user_id,status,notes,contract_number) VALUES('${contract}','${org}','${room}','${user}','ACTIVE','Ghi chú gốc','DEMO');
      INSERT INTO public.room_pass_listings VALUES('${listing}','${org}','${room}','${user}',true,clock_timestamp());
      INSERT INTO public.invoices(id,organization_id,contract_id,status,total_amount,paid_amount,notes,invoice_number)
        VALUES('${bill}','${org}','${contract}','PARTIAL_PAID',3000000,1000000,'Ghi chú tờ gốc','HD-A');
      INSERT INTO public.income_expenses(id,organization_id,contract_id,type) VALUES ('${pt}','${org}','${contract}','INCOME');
      INSERT INTO public.income_expense_items VALUES ('${pt}','DEPOSIT');
    `);
    for(const name of ['public.terminate_contract_forfeit_with_credit_v1','public.confirm_contract_return_v1','public.finalize_contract_exit_case_v1']) {
      await db.query(thanHamSong(name,{truoc:file}).sql);
    }
    await db.query(`SET check_function_bodies=on;
      GRANT EXECUTE ON FUNCTION public.terminate_contract_forfeit(uuid,date,jsonb) TO authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA app_private GRANT SELECT ON TABLES TO anon,authenticated,service_role;`);
    await db.query(migration);
    await db.query(migration);
    const confirm=async(mode='IMMEDIATE',key='confirm-001') => (await row(`SELECT public.confirm_contract_return_v1(
      $1,$2,(SELECT updated_at FROM contracts WHERE id=$2),$3,'2027-02-05',$4,$5,$6,NULL,'Kiểm tra') r`,
      [org,contract,key,mode==='IMMEDIATE'?'FORFEIT':'NATURAL_EXPIRY',mode,mode==='IMMEDIATE'?{}:null])).r;
    const settle=async(caseId,key='settle-001') => (await row(`SELECT public.finalize_contract_exit_case_v1($1,$2,1,$3,'FORFEIT','Đổi sang bỏ cọc','{}') r`,[org,caseId,key])).r;
    return {db,pool:cluster.pool,row,close,confirm,settle};
  } catch (error) { await close();throw error; }
}
