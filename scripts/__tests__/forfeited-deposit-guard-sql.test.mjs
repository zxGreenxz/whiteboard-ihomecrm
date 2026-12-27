import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { openForfeit, contract as raceContract, pt as raceVoucher } from './forfeit-test-fixture.mjs';

const file='20261226134134_chan_huy_rieng_phieu_thu_da_bo_coc.sql';
const migration=readFileSync('supabase/migrations/'+file,'utf8');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [org,user,ct,pt,linked,rev,offset,nonDeposit,collection,bank]=[1,2,3,4,5,6,7,8,9,10].map(id);
const [rent,deposit]=[12,13].map(id);
const message='Hợp đồng này đã bỏ cọc, không huỷ riêng phiếu cọc được. Báo chủ.';

it('chặn đủ hai đường hoàn tác thu tiền, huỷ trực tiếp và xoá mềm, giữ đường gỡ cặp bỏ cọc', async () => {
  const cluster=await localCluster({diagnostic(){}},{initdbArgs:['--no-sync','--set=fsync=off']});
  const db=await cluster.pool.connect();
  const first=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
  const blocked=async(sql,args=[])=>expect(first(sql,args)).rejects.toMatchObject({code:'55000',message});
  try {
    await db.query(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA app_private; SET check_function_bodies=off;
      CREATE TABLE contracts(id uuid PRIMARY KEY,organization_id uuid);
      CREATE TABLE income_expenses(id uuid PRIMARY KEY,organization_id uuid,contract_id uuid,type text,
        approval_status text DEFAULT 'APPROVED',deleted_at timestamptz,reversal_of_income_expense_id uuid,
        payment_collection_id uuid,user_id uuid,system_source text,code text,invoice_id uuid,payment_id uuid,
        posting_status text DEFAULT 'POSTED');
      CREATE TABLE income_expense_items(income_expense_id uuid,accounting_class text,income_expense_type_id uuid);
      CREATE TABLE income_expense_types(id uuid PRIMARY KEY,is_deposit boolean);
      CREATE TABLE contract_deposit_links(contract_id uuid,income_expense_id uuid);
      CREATE TABLE app_private.termination_forfeit_authorizations(organization_id uuid,contract_id uuid,revenue_voucher_id uuid,offset_voucher_id uuid);
      CREATE TABLE organization_memberships(user_id uuid,organization_id uuid,status text);
      CREATE TABLE invoice_payment_collections(id uuid,organization_id uuid,status text,invoice_id uuid);
      CREATE TABLE invoice_payment_tenders(collection_id uuid,voucher_id uuid);
      CREATE TABLE invoices(id uuid); CREATE TABLE customer_credit_lots(id uuid);
      CREATE TABLE income_expense_postings(id uuid); CREATE TABLE cash_handovers(id uuid);
      CREATE TABLE app_private.income_expense_flow_ownership(income_expense_id uuid,flow_kind text);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${user}'::uuid$$;
      CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
      CREATE FUNCTION app_private.is_org_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
      CREATE FUNCTION app_private.thu_chi_la_nguoi_thu_v1(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
      CREATE FUNCTION app_private.thu_chi_trang_thai_v1(public.income_expenses) RETURNS text LANGUAGE sql AS $$SELECT 'DA_DUYET'::text$$;
      CREATE FUNCTION app_private.period_block_code_v1(uuid) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$;
      CREATE FUNCTION app_private.invoice_refund_conflict_v1(uuid[]) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$;
      INSERT INTO organization_memberships VALUES ('${user}','${org}','ACTIVE');
      INSERT INTO contracts VALUES ('${ct}','${org}');
      INSERT INTO income_expenses(id,organization_id,contract_id,type) VALUES
        ('${pt}','${org}','${ct}','INCOME'),('${linked}','${org}',NULL,'INCOME'),
        ('${rev}','${org}','${ct}','INCOME'),('${offset}','${org}','${ct}','EXPENSE'),
        ('${nonDeposit}','${org}','${ct}','INCOME'),('${bank}','${org}','${ct}','INCOME');
      UPDATE income_expenses SET system_source='bank.test' WHERE id='${bank}';
      INSERT INTO income_expense_types VALUES ('${id(11)}',true);
      INSERT INTO income_expense_items VALUES ('${pt}','DEPOSIT',NULL),('${linked}','DEPOSIT',NULL),
        ('${offset}','DEPOSIT','${id(11)}'),('${rev}','DEPOSIT',NULL),('${nonDeposit}','REVENUE',NULL),('${bank}',NULL,'${id(11)}');
      INSERT INTO contract_deposit_links VALUES ('${ct}','${linked}');
      INSERT INTO invoice_payment_collections VALUES('${collection}','${org}','ACTIVE',NULL);
      INSERT INTO income_expenses(id,organization_id,contract_id,type,payment_collection_id)
        VALUES ('${rent}','${org}','${ct}','INCOME','${collection}'),('${deposit}','${org}','${ct}','INCOME','${collection}');
      INSERT INTO income_expense_items VALUES ('${rent}','REVENUE',NULL),('${deposit}','DEPOSIT',NULL);
      INSERT INTO invoice_payment_tenders VALUES('${collection}','${rent}'),('${collection}','${deposit}');
      INSERT INTO app_private.termination_forfeit_authorizations VALUES ('${org}','${ct}','${rev}','${offset}');
    `);
    for (const name of ['public.can_cancel_income_voucher_v1','public.can_reverse_collection_v1','app_private.thu_chi_xet_huy_v1']) {
      await db.query(thanHamSong(name,{truoc:file}).sql);
    }
    await db.query('SET check_function_bodies=on');
    await db.query(migration);
    await db.query(migration);
    expect((await first(`SELECT indexdef FROM pg_indexes WHERE schemaname='public'
      AND indexname='income_expenses_payment_collection_forfeit_idx'`)).indexdef)
      .toContain('(payment_collection_id) WHERE (payment_collection_id IS NOT NULL)');
    expect(await first('SELECT eligible,reason_code FROM public.can_cancel_income_voucher_v1(ARRAY[$1::uuid])',[pt])).toEqual({eligible:false,reason_code:message});
    expect(await first('SELECT mode,reason_code FROM public.can_reverse_collection_v1(ARRAY[$1::uuid])',[collection])).toEqual({mode:'BLOCKED',reason_code:message});
    expect((await first("SELECT app_private.thu_chi_xet_huy_v1(v,'{}') decision FROM income_expenses v WHERE id=$1",[pt])).decision).toMatchObject({allowed:false,reason:message});
    expect(await first('SELECT eligible,reason_code FROM public.can_cancel_income_voucher_v1(ARRAY[$1::uuid])',[rent])).toEqual({eligible:false,reason_code:message});
    expect((await first("SELECT app_private.thu_chi_xet_huy_v1(v,'{}') decision FROM income_expenses v WHERE id=$1",[rent])).decision).toMatchObject({allowed:false,reason:message});
    await blocked("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[rent]);
    await blocked("UPDATE income_expenses SET posting_status='REVERSED' WHERE id=$1",[pt]);
    await blocked("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[pt]);
    await blocked("UPDATE income_expenses SET approval_status='UNAPPROVED' WHERE id=$1",[bank]);
    await blocked('UPDATE income_expenses SET deleted_at=now() WHERE id=$1',[linked]);
    await blocked('DELETE FROM income_expenses WHERE id=$1',[pt]);
    await blocked("INSERT INTO income_expenses(id,organization_id,type,reversal_of_income_expense_id) VALUES(gen_random_uuid(),$1,'EXPENSE',$2)",[org,pt]);
    await db.query("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[nonDeposit]);
    await db.query("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[rev]);
    await blocked("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[pt]);
    await db.query("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[offset]);
    expect(await first('SELECT eligible FROM public.can_cancel_income_voucher_v1(ARRAY[$1::uuid])',[pt])).toEqual({eligible:true});
    await db.query("UPDATE income_expenses SET approval_status='CANCELLED' WHERE id=$1",[pt]);
  } finally {
    db.release();
    await cluster.pool.end();
    cluster.cleanup();
  }
},60000);

it('hai kết nối chặn bỏ cọc cùng lúc huỷ phiếu, vẫn tương thích với khoá ngoại', async () => {
  const {db,pool,confirm,close}=await openForfeit();
  const other=await pool.connect();
  const cancel=()=>other.query("UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1",[raceVoucher]);
  try {
    // Nạp chính trigger của A vào nền có hai cửa bỏ cọc của B.
    await db.query(`ALTER TABLE public.income_expenses ADD COLUMN payment_collection_id uuid,
      ADD COLUMN posting_status text DEFAULT 'POSTED', ADD COLUMN reversal_of_income_expense_id uuid;
      ALTER TABLE public.income_expense_items ADD COLUMN income_expense_type_id uuid;
      CREATE TABLE public.income_expense_types(id uuid PRIMARY KEY,is_deposit boolean);`);
    await db.query(migration.slice(0,migration.indexOf('DO $va_than_ham$')));

    await db.query('BEGIN');
    await db.query('SELECT id FROM public.contracts WHERE id=$1 FOR KEY SHARE',[raceContract]);
    await other.query('BEGIN');
    expect((await cancel()).rowCount).toBe(1);
    await other.query('ROLLBACK');
    await db.query('ROLLBACK');

    await db.query('BEGIN');
    await db.query('SELECT id FROM public.contracts WHERE id=$1 FOR NO KEY UPDATE',[raceContract]);
    await expect(cancel()).rejects.toMatchObject({code:'55P03'});
    await db.query('ROLLBACK');

    await db.query('BEGIN');
    await confirm();
    await expect(cancel()).rejects.toMatchObject({code:'55P03'});
    await db.query('ROLLBACK');

    await other.query('BEGIN');
    expect((await cancel()).rowCount).toBe(1);
    await db.query("BEGIN; SET LOCAL lock_timeout='350ms'");
    await expect(confirm()).rejects.toMatchObject({code:'55P03'});
    await db.query('ROLLBACK');
    expect((await other.query("SELECT id FROM public.income_expenses WHERE system_source='termination.forfeit_revenue'")).rowCount).toBe(0);
  } finally {
    await db.query('ROLLBACK');
    await other.query('ROLLBACK');
    other.release();
    await close();
  }
},90000);
