import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { pendingElectricLines } from '../../src/lib/roomTransferElectric.ts';
import { installInvoiceWriters } from '../lib/room-transfer-invoice-writers.mjs';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { id, org, actor, building, oldRoom, newRoom, contract, request, notice, snapshot, reason,
  electricReading, electricMigration, enableTransferElectric, installTransferElectric, installRoomTransferAuthorization, installRoomTransferFixture, installStatements, migration } from '../lib/room-transfer-test-fixture.mjs';

const db = new PGlite();
const day = '2026-02-15';
const invoice = id(11);
const rentItem = id(12);
const initialRent = 2_800_000;
const nextRent = 5_600_000;
const held = 800_000;
const required = 1_000_000;
const nextDeposit = 2_000_000;

// Install the real pricing, transfer, commission, receipt, refund, adjustment builder and deferred
// invoice trigger. The two invoice write RPCs below are narrow doubles for the separate billing
// system. They check the scope, persist its supplied line amounts, and expose which writer ran.
beforeAll(async () => {
  await installRoomTransferFixture(db);
  await db.exec(`
    ALTER TABLE contracts ADD COLUMN total_deposit numeric DEFAULT ${required}, ADD COLUMN deposit_paid numeric DEFAULT ${held},
      ADD COLUMN start_billing_date date, ADD COLUMN end_billing_date date,
      ADD COLUMN deposit_debt_mode text, ADD COLUMN deposit_debt_reason text;
    ALTER TABLE buildings ADD COLUMN deleted_at timestamptz;
    ALTER TABLE rooms ADD COLUMN deposit_amount numeric;
    ALTER TABLE contracts DISABLE TRIGGER z98_commission_basis;
    UPDATE contracts SET rent_price=${initialRent};
    ALTER TABLE contracts ENABLE TRIGGER z98_commission_basis;
    UPDATE rooms SET deposit_amount=${nextDeposit} WHERE id='${newRoom}';
    INSERT INTO grants_by_building VALUES ('${building}','invoices.edit'),('${building}','invoices.record_payment'),
      ('${building}','invoices.create'), ('${building}','invoices.view');
    CREATE TABLE app_private.invoice_loss_requests(organization_id uuid,invoice_id uuid,status text);
    CREATE TABLE invoices(id uuid PRIMARY KEY, organization_id uuid, contract_id uuid, building_id uuid, room_id uuid,
      billing_month text, invoice_number text, kind text DEFAULT 'MONTHLY', status text, subtotal numeric,
      total_amount numeric, paid_amount numeric DEFAULT 0, discount_amount numeric DEFAULT 0, previous_debt numeric DEFAULT 0,
      prepaid_amount numeric DEFAULT 0, previous_debt_sources jsonb DEFAULT '[]', discount_notes text, notes text,
      template_id uuid, electricity_prev_overridden boolean, issue_date date, due_date date, adjustment_revision bigint DEFAULT 0,
      adjustment_review_status text DEFAULT 'NONE', updated_at timestamptz DEFAULT now(), deleted_at timestamptz,
      rent_support_plan_revision bigint, manual_discount_amount numeric, credit_discount_amount numeric, invoice_support_amount numeric);
    CREATE TABLE invoice_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid, type text, accounting_class text,
      amount numeric, unit_price numeric, quantity numeric DEFAULT 1, coefficient numeric DEFAULT 1, sort_order int DEFAULT 0,
      description text, from_date date, to_date date, previous_reading numeric, current_reading numeric, service_id uuid);
    CREATE TABLE income_expenses(id uuid PRIMARY KEY, invoice_id uuid, type text, approval_status text, deleted_at timestamptz,
      payment_collection_id uuid, payment_id uuid, notes text, user_id uuid, name text, building_id uuid, voucher_date date,
      total_amount numeric, organization_id uuid, account_id uuid, system_source text, posting_mode text, posting_status text,
      review_state text, review_version int, approval_version int, posting_version int, maker_user_id uuid, maker_membership_id uuid,
      birth_operation_id uuid, birth_txid xid8, source_payload_hash text, counts_in_business_result boolean, kqkd_amount numeric,
      recognition_date date, recognition_source_mode text, business_result_accounting boolean);
    CREATE TABLE income_expense_items(income_expense_id uuid, amount numeric, quantity numeric, unit_price numeric, accounting_class text);
    CREATE TABLE payments(id uuid, reversed_at timestamptz);
    CREATE TABLE invoice_payment_collections(id uuid, status text);
    CREATE TABLE app_private.invoice_refund_reservations(id uuid PRIMARY KEY, organization_id uuid, invoice_id uuid,
      refund_voucher_id uuid REFERENCES income_expenses, amount numeric, refund_class text, reservation_state text, state_version int,
      idempotency_key text, source_payload_hash text, created_by_user_id uuid, created_at timestamptz, UNIQUE(organization_id,idempotency_key));
    CREATE TABLE app_private.income_expense_flow_ownership(income_expense_id uuid, organization_id uuid, flow_kind text,
      flow_version int, lifecycle_owner text, lifecycle_state text, writer_operation text, payload_hash_scheme text,
      payload_hash_value text, maker_user_id uuid, claimed_by_user_id uuid, correlation_id uuid);
    CREATE FUNCTION app_private.ie_compat_actor_v2(uuid) RETURNS TABLE(user_id uuid,membership_id uuid)
      LANGUAGE sql AS $$ SELECT auth.uid(),'${id(15)}'::uuid $$;
    CREATE TABLE invoice_writes(writer text, invoice_id uuid, total numeric);
    CREATE TABLE app_private.contract_rent_support_plans(organization_id uuid,contract_id uuid,state text);
    CREATE FUNCTION app_private.invoice_rent_support_quote_v1(uuid,uuid,text,text,jsonb,numeric,numeric,bigint)
    RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('invoice_support',inv.invoice_support_amount,'state',
        CASE WHEN inv.invoice_support_amount+$6+$7<=(SELECT coalesce(sum((it->>'amount')::numeric),0)
          FROM jsonb_array_elements($5) it WHERE it->>'accounting_class'='REVENUE') THEN 'READY' ELSE 'NEEDS_REVIEW' END)
      FROM public.invoices inv WHERE inv.organization_id=$1 AND inv.contract_id=$2 AND inv.billing_month=$3
    $$;
    CREATE FUNCTION fixture_write_items(writer text,bill uuid,items jsonb) RETURNS numeric LANGUAGE plpgsql AS $$
    DECLARE item jsonb; n numeric; subtotal_new numeric:=0;
    BEGIN
      PERFORM app_private.require_building_perm_v1((SELECT building_id FROM public.invoices WHERE id=bill),
        'sửa hóa đơn','invoices.edit');
      DELETE FROM public.invoice_items WHERE invoice_id=bill;
      FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
        n:=(item->>'unit_price')::numeric*(item->>'quantity')::numeric*(item->>'coefficient')::numeric;
        INSERT INTO public.invoice_items(id,invoice_id,type,accounting_class,amount,unit_price,quantity,coefficient,sort_order,
          description,from_date,to_date) VALUES(coalesce((item->>'id')::uuid,gen_random_uuid()),bill,item->>'type',
          item->>'accounting_class',n,(item->>'unit_price')::numeric,(item->>'quantity')::numeric,(item->>'coefficient')::numeric,
          (item->>'sort_order')::int,item->>'description',(item->>'from_date')::date,(item->>'to_date')::date);
        subtotal_new:=subtotal_new+n;
      END LOOP;
      UPDATE public.invoices SET subtotal=subtotal_new,total_amount=app_private.round_invoice_total_v1(subtotal_new-discount_amount+previous_debt),
        adjustment_revision=adjustment_revision+1 WHERE id=bill;
      INSERT INTO public.invoice_writes VALUES(writer,bill,subtotal_new);
      RETURN subtotal_new;
    END $$;
    CREATE FUNCTION public.update_invoice_v1(p_invoice_id uuid,p_contract_id uuid,p_building_id uuid,p_room_id uuid,p_billing_month text,
      p_issue_date date,p_due_date date,p_subtotal numeric,p_discount_amount numeric,p_total_amount numeric,p_previous_debt numeric,
      p_items jsonb,p_prepaid_amount numeric,p_discount_notes text,p_electricity_prev_overridden boolean,p_previous_debt_sources jsonb,
      p_template_id uuid,p_notes text,p_rent_support_context jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      IF (SELECT rent_support_plan_revision FROM public.invoices WHERE id=p_invoice_id) IS NOT NULL THEN
        PERFORM app_private.invoice_rent_support_context_v1(p_rent_support_context);
        IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE id=p_invoice_id
          AND rent_support_plan_revision=(p_rent_support_context->>'expected_plan_revision')::bigint
          AND manual_discount_amount=(p_rent_support_context->>'manual_discount_amount')::numeric) THEN
          RAISE EXCEPTION 'wrong support snapshot'; END IF;
      END IF;
      IF public.fixture_write_items('draft',p_invoice_id,p_items) IS DISTINCT FROM p_subtotal OR
        p_total_amount IS DISTINCT FROM app_private.round_invoice_total_v1(p_subtotal-p_discount_amount+p_previous_debt)
        THEN RAISE EXCEPTION 'draft header mismatch'; END IF;
    END $$;
    CREATE FUNCTION public.adjust_invoice_v2(bill uuid,items jsonb,discount numeric,discount_note text,note text,reason text,
      revision bigint,paid numeric,version timestamptz,key text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      IF NOT EXISTS(SELECT FROM public.invoices WHERE id=bill AND adjustment_revision=revision AND paid_amount=paid
        AND updated_at=version) THEN RAISE EXCEPTION 'invalid invoice snapshot'; END IF;
      PERFORM public.fixture_write_items('issued',bill,items);
    END $$;
  `);
  await installStatements(db,'20260930065906_invoice_rent_support_claims',[
    'CREATE OR REPLACE FUNCTION app_private.invoice_rent_support_context_v1(',
  ]);
  await installStatements(db,'20260731070000_current_date_to_org_today',[
    'CREATE OR REPLACE FUNCTION app_private.reserve_invoice_refund_obligation_v2(',
    'CREATE OR REPLACE FUNCTION public.generate_invoices_for_building(',
  ]);
  await installStatements(db,'20261021181209_invoice_cancel_refund_permission_guard_v1',[
    'CREATE OR REPLACE FUNCTION public.create_invoice_refund_obligation_v2(',
  ]);
  await installStatements(db,'20261023042242_invoice_adjustment_build_v1',[
    'CREATE OR REPLACE FUNCTION public.invoice_adjustment_build_v1(',
  ]);
  const baseline = readFileSync('supabase/baseline/schema.sql', 'utf8');
  await installRoomTransferAuthorization(db, baseline);
  const rounding = baseline.match(/^CREATE FUNCTION app_private\.round_invoice_total_v1\([\s\S]*?^\$\$;/m);
  expect(rounding, 'production invoice rounding').not.toBeNull();
  await db.exec(rounding[0]);
  for (const name of ['20261120093546_chuyen_phong_tien_coc','20261120093620_tien_thue_ky_chuyen_phong',
    '20261120093840_quyet_toan_khi_chuyen_phong','20261120094154_tien_phong_ky_chuyen_khi_lap_hoa_don',
    '20261120105505_xem_truoc_chuyen_phong_khoa_quyen']) {
    await db.exec(migration(name));
  }
  await installTransferElectric(db);
  await db.exec(thanHamSong('app_private.apply_contract_notice_transition_v1').sql);
  await db.exec(thanHamSong('app_private.transfer_room_finance_v1').sql);
}, 120000);

beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));
afterAll(() => db.close());

async function row(sql, params = []) {
  return (await db.query(sql, params)).rows[0];
}
async function preview({ price=nextRent, deposit=null } = {}) {
  return (await row('SELECT public.preview_room_transfer_v1($1,$2,$3,$4,$5,$6) AS quote', [org,contract,newRoom,day,price,deposit])).quote;
}

it('previews as authenticated with the transaction mode PostgREST selects for this POST RPC', async () => {
  const { provolatile } = await row(`SELECT provolatile FROM pg_proc
    WHERE oid='public.preview_room_transfer_v1(uuid,uuid,uuid,date,numeric,numeric)'::regprocedure`);
  // PostgreSQL must refuse the authority's row lock in the mode used for a STABLE RPC.
  await db.exec('ROLLBACK; BEGIN READ ONLY; SET LOCAL ROLE authenticated');
  await rejects(preview,'25006');
  const mode = provolatile === 'v' ? 'READ WRITE' : 'READ ONLY';
  await db.exec(`ROLLBACK; BEGIN ${mode}; SET LOCAL ROLE authenticated`);
  await expect(preview()).resolves.toMatchObject({period_rent:4_200_000,deposit_shortfall:1_200_000});
  expect(provolatile).toBe('v');
  await db.exec('RESET ROLE');
  expect(await state()).toMatchObject({room_id:oldRoom,transfers:0,receipts:0,rents:0});
});
async function move(quote, { price=nextRent, deposit=null } = {}) {
  return (await row('SELECT public.transfer_room_with_notice_v2($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10) AS id',
    [org,contract,snapshot,newRoom,day,request,price,reason,deposit,quote.quote_key])).id;
}
async function rejects(run, code) {
  await db.exec('SAVEPOINT attempt');
  await expect(run()).rejects.toMatchObject({ code });
  await db.exec('ROLLBACK TO SAVEPOINT attempt; RELEASE SAVEPOINT attempt');
}
async function seedInvoice({ status='APPROVED', paid=0, rent=initialRent, service=0 } = {}) {
  await db.query(`INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,billing_month,status,subtotal,total_amount,paid_amount)
    VALUES ($1,$2,$3,$4,(SELECT room_id FROM contracts WHERE id=$3),'2026-02',$5,$6,$6,$7)`,
    [invoice,org,contract,building,status,rent+service,paid]);
  await db.query(`INSERT INTO invoice_items(id,invoice_id,type,accounting_class,amount,unit_price,description)
    VALUES ($1,$2,'RENT','REVENUE',$3,$3,'Tiền thuê')`,[rentItem,invoice,rent]);
  if (service) await db.query(`INSERT INTO invoice_items(invoice_id,type,accounting_class,amount,unit_price,description,sort_order)
    VALUES ($1,'SERVICE','REVENUE',$2,$2,'Dịch vụ',1)`,[invoice,service]);
  await db.exec('SET CONSTRAINTS room_transfer_check_new_invoice IMMEDIATE; SET CONSTRAINTS room_transfer_check_new_invoice DEFERRED');
}
async function state() {
  return row(`SELECT room_id, rent_price::int, total_deposit::int, deposit_paid::int, expected_move_out_date::text,
    (SELECT count(*) FROM contract_notice_transition_events) AS receipts,
    (SELECT count(*) FROM app_private.room_transfer_rent_events) AS rents,
    (SELECT count(*) FROM contract_transfers) AS transfers,
    (SELECT count(*) FROM app_private.commission_intervention_events) AS commissions,
    (SELECT count(*) FROM income_expenses) AS vouchers,
    (SELECT count(*) FROM invoice_writes) AS writes,
    (SELECT count(*) FROM app_private.invoice_refund_reservations) AS refunds,
    (SELECT array_agg(status ORDER BY id) FROM rooms WHERE id IN ($2,$3)) AS rooms
    FROM contracts WHERE id=$1`,[contract,oldRoom,newRoom]);
}
async function bill() {
  return row(`SELECT i.subtotal::int, i.total_amount::int, i.paid_amount::int, i.adjustment_revision::int,
    (SELECT sum(amount)::int FROM invoice_items WHERE invoice_id=i.id AND type='RENT') AS rent,
    (SELECT sum(amount)::int FROM invoice_items WHERE invoice_id=i.id AND type='SERVICE') AS service FROM invoices i WHERE id=$1`,[invoice]);
}

it('previews the unbilled period and room deposit, moves once, and rejects modified deposit on replay', async () => {
  const quote=await preview();
  expect(quote).toMatchObject({ period_start:'2026-02-01',period_end:'2026-02-28',old_days:14,new_days:14,
    period_rent:4_200_000,billed_rent:0,rent_delta:4_200_000,invoice_id:null,required_deposit:nextDeposit,
    held_deposit:held,deposit_shortfall:1_200_000,deposit_surplus:0 });
  expect(await move(quote)).toBe(contract);
  expect(await move(quote)).toBe(contract);
  await rejects(() => move(quote,{deposit:nextDeposit+1}), '23505');
  expect(await state()).toMatchObject({room_id:newRoom,rent_price:nextRent,total_deposit:nextDeposit,deposit_paid:held,
    expected_move_out_date:null,transfers:1,commissions:1,receipts:1,rents:1,vouchers:0,refunds:0,writes:0,
    rooms:['AVAILABLE','OCCUPIED']});
  expect(await bill()).toBeUndefined();
  const prices=await row('SELECT public.room_transfer_invoice_rents_v1($1,$2) AS prices',[building,'2026-02']);
  expect(prices.prices).toEqual({[contract]:4_200_000});
  await rejects(() => seedInvoice({rent:nextRent}), 'PT409');
  await seedInvoice({rent:4_200_000});
  expect(await bill()).toMatchObject({rent:4_200_000,paid_amount:0});
});

it('accepts an explicit zero deposit and preserves the full cash surplus',async () => {
  const choice={deposit:0};
  const quote=await preview(choice);
  expect(quote).toMatchObject({required_deposit:0,deposit_surplus:held,deposit_shortfall:0});
  await move(quote,choice);
  expect(await state()).toMatchObject({total_deposit:0,deposit_paid:held,vouchers:0,refunds:0});
});

it.each(['contracts.edit','contracts.transfer'])('enforces %s on preview and submit before returning any result',async permission => {
  const quote=await preview();
  const before=await state();
  await db.query('DELETE FROM grants_by_building WHERE building_id=$1 AND permission=$2',[building,permission]);
  await rejects(() => preview(),'42501');
  await rejects(() => move(quote),'42501');
  expect(await state()).toEqual(before);
});

it('requires invoice view before showing or applying an existing bill',async () => {
  await seedInvoice({status:'PAID',paid:initialRent});
  const quote=await preview();
  await db.query("DELETE FROM grants_by_building WHERE building_id=$1 AND permission='invoices.view'",[building]);
  await rejects(() => preview(),'42501');
  await rejects(() => move(quote),'42501');
  expect(await state()).toMatchObject({receipts:0,rents:0,refunds:0,writes:0});
});

it('keeps the revised invoice above the amount already paid when the receipt is between thousands',async () => {
  await seedInvoice({status:'PARTIAL_PAID',paid:1_500_500});
  const choice={price:0};
  const quote=await preview(choice);
  expect(quote).toMatchObject({period_rent:1_400_000,invoice_total_after:1_501_000,remaining_after:500,refund_pending:101_000});
  await move(quote,choice);
  expect(await bill()).toMatchObject({total_amount:1_501_000,paid_amount:1_500_500});
  expect(await row('SELECT amount::int FROM app_private.invoice_refund_reservations')).toEqual({amount:101_000});
});

it('preserves all three existing draft discounts and validates the explicit support context',async () => {
  await seedInvoice({status:'DRAFT'});
  await db.query(`UPDATE invoices SET rent_support_plan_revision=2,invoice_support_amount=300000,
    manual_discount_amount=20000,credit_discount_amount=50000,discount_amount=370000,total_amount=subtotal-370000 WHERE id=$1`,[invoice]);
  const quote=await preview();
  expect(quote.invoice_total_after).toBe(3_830_000);
  await move(quote);
  await move(quote);
  expect(await bill()).toMatchObject({rent:4_200_000,total_amount:3_830_000});
  expect(await state()).toMatchObject({receipts:1,writes:1});
});

it('requires reconciliation if the new draft cannot cover the agreed support',async () => {
  await seedInvoice({status:'DRAFT',service:1_000_000});
  await db.query("UPDATE invoice_items SET accounting_class='NON_PNL' WHERE invoice_id=$1 AND type='SERVICE'",[invoice]);
  await db.query(`UPDATE invoices SET rent_support_plan_revision=2,invoice_support_amount=2000000,manual_discount_amount=0,
    credit_discount_amount=0,discount_amount=2000000,total_amount=subtotal-2000000 WHERE id=$1`,[invoice]);
  await rejects(() => preview({price:0}),'55000');
  expect(await state()).toMatchObject({receipts:0,writes:0});
});

it('requires reconciliation before adopting a later support plan on a legacy draft',async () => {
  await seedInvoice({status:'DRAFT'});
  await db.query("INSERT INTO app_private.contract_rent_support_plans VALUES($1,$2,'ACTIVE')",[org,contract]);
  await rejects(() => preview(),'55000');
  expect(await state()).toMatchObject({receipts:0,writes:0});
});

it.each(['payment','deposit'])('requires a fresh quote after another %s was recorded', async change => {
  await seedInvoice();
  const quote=await preview();
  if (change==='payment') await db.query('UPDATE invoices SET paid_amount=100000 WHERE id=$1',[invoice]);
  else await db.query('UPDATE contracts SET deposit_paid=900000 WHERE id=$1',[contract]);
  const before=await state();
  await rejects(() => move(quote),'PT409');
  expect(await state()).toEqual(before);
  const refreshed=await preview();
  expect(refreshed.quote_key).not.toBe(quote.quote_key);
  await move(refreshed);
  expect(await state()).toMatchObject({transfers:1,receipts:1});
});

it.each([['APPROVED','issued'],['DRAFT','draft']])('increases only the rent on a %s invoice',async (status,writer) => {
  await seedInvoice({status,service:100_000});
  const quote=await preview();
  expect(quote).toMatchObject({invoice_id:invoice,invoice_status:status,period_rent:4_200_000,billed_rent:initialRent,rent_delta:1_400_000});
  await move(quote);
  expect(await bill()).toMatchObject({rent:4_200_000,service:100_000,total_amount:4_300_000,paid_amount:0});
  expect(await row('SELECT writer FROM invoice_writes')).toEqual({writer});
  expect(await state()).toMatchObject({writes:1,refunds:0,vouchers:0,deposit_paid:held});
});

it.each([
  ['APPROVED',0,1_400_000,0],['PARTIAL_PAID',2_500_000,2_500_000,1_100_000],['PAID',2_800_000,2_800_000,1_400_000],
])('reduces outstanding rent and reserves only cash paid in excess for %s',async (status,paid,rentAfter,refund) => {
  await seedInvoice({status,paid});
  const choice={price:0};
  const quote=await preview(choice);
  expect(quote).toMatchObject({billed_rent:initialRent,rent_delta:-1_400_000,period_rent:1_400_000});
  await move(quote,choice);
  await move(quote,choice);
  expect(await bill()).toMatchObject({rent:rentAfter,total_amount:rentAfter,paid_amount:paid});
  expect(await state()).toMatchObject({refunds:refund?1:0,vouchers:refund?1:0,deposit_paid:held,rents:1});
  if (refund) {
    expect(await row(`SELECT r.amount::int,r.refund_class,r.reservation_state,v.type,v.approval_status,v.posting_status
      FROM app_private.room_transfer_rent_events e JOIN app_private.invoice_refund_reservations r ON r.id=e.refund_reservation_id
      JOIN income_expenses v ON v.id=r.refund_voucher_id`)).toEqual({amount:refund,refund_class:'REFUND_CONTRA_REVENUE',
      reservation_state:'HELD',type:'EXPENSE',approval_status:'UNAPPROVED',posting_status:'UNPOSTED'});
  }
});

it.each(['invoices.edit','invoices.record_payment'])('rolls back all transfer and invoice effects without %s',async permission => {
  await seedInvoice({status:'PARTIAL_PAID',paid:2_500_000});
  await db.query('DELETE FROM grants_by_building WHERE building_id=$1 AND permission=$2',[building,permission]);
  const choice={price:0};
  const quote=await preview(choice);
  const before=await state();
  const originalBill=await bill();
  await rejects(() => move(quote,choice),'42501');
  expect(await state()).toEqual(before);
  expect(await bill()).toEqual(originalBill);
});

it('undoes invoice, pending refund, deposits, transfer and commission if the last receipt insert fails',async () => {
  await seedInvoice({status:'PARTIAL_PAID',paid:2_500_000});
  await db.exec("ALTER TABLE contract_notice_transition_events ADD CHECK (operation<>'TRANSFER_ROOM')");
  const choice={price:0,deposit:0};
  const quote=await preview(choice);
  const originalBill=await bill();
  const before=await state();
  expect(before).toMatchObject({room_id:oldRoom,expected_move_out_date:notice});
  await rejects(() => move(quote,choice),'23514');
  expect(await bill()).toEqual(originalBill);
  expect(await state()).toEqual(before);
});

async function moveWithMeters(quote, readings) {
  return (await row('SELECT public.transfer_room_with_notice_v3($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11) AS id',
    [org,contract,snapshot,newRoom,day,request,JSON.stringify(readings),nextRent,reason,null,quote.quote_key])).id;
}

it('bật chốt điện sau khi lên web và giữ nguyên cả hai cờ khi áp lại', async () => {
  const flags = () => row('SELECT required,require_charges FROM app_private.room_transfer_electric_enforcement WHERE singleton');
  expect(await flags()).toEqual({ required: false, require_charges: false });
  const sql = electricMigration('bat_chot_dien_chuyen_phong');
  await db.exec(sql);
  const enabled = await flags();
  expect(enabled).toEqual({ required: true, require_charges: true });
  await db.exec(sql);
  expect(await flags()).toEqual(enabled);
});

it('chốt số ngày chuyển, khóa theo yêu cầu và sửa khi chưa lập hoá đơn', async () => {
  const q=await preview();
  expect((await row('SELECT public.room_transfer_meters_v1($1) AS v',[contract])).v[0]).toMatchObject({previous_reading:1263,reading_id:id(43)});
  await enableTransferElectric(db);
  await rejects(() => move(q),'22023');
  await rejects(() => db.query('SELECT public.transfer_room($1,$2,$3,$4,$5)',[contract,newRoom,nextRent,day,reason]),'22023');
  await rejects(() => moveWithMeters(q,[]),'22023');
  await rejects(() => moveWithMeters(q,[electricReading(1200)]),'22023');
  await rejects(() => moveWithMeters(q,[{...electricReading(),unit_price:-1}]),'22023');
  await rejects(() => moveWithMeters(q,[{...electricReading(),unit_price:null}]),'22023');
  await rejects(() => moveWithMeters(q,[{...electricReading(),previous_reading:1222}]),'PT409');
  for(let i=0;i<2;i++) expect(await moveWithMeters(q,[electricReading()])).toBe(contract);
  await rejects(() => moveWithMeters(q,[electricReading(1389)]),'23505');
  const pending=async ()=>(await row('SELECT public.room_transfer_electric_charges_v1($1) AS v',[building])).v;
  const list=await pending();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({room_name:'P1',amount:476000,unit_price:3500,current_reading:1399});
  const start=async ()=>(await row('SELECT previous_reading::int n FROM app_private.room_transfer_meters_v1($1,$2)',[org,oldRoom])).n;
  expect(await start()).toBe(1399);
  const correct=(why)=>db.query('SELECT public.correct_room_transfer_electric_v1($1,1399,1389,$2)',[list[0].id,why]);
  await rejects(()=>correct('  '),'22023');
  await correct('Đọc nhầm hàng chục');
  expect(await start()).toBe(1389);
  expect((await pending())[0].amount).toBe(441000);
  expect((await row('SELECT previous_value::int n FROM app_private.room_transfer_electric_corrections')).n).toBe(1399);
  await rejects(()=>db.exec("DELETE FROM meter_readings WHERE reading_code LIKE 'CPH%'"),'PT409');
  expect(await state()).toMatchObject({room_id:newRoom,transfers:1,rents:1});
});

it('chặn đồng hồ QR và không sinh tiền khi hai số bằng nhau',async()=>{
  const q=await preview();
  await db.exec(`INSERT INTO app_private.meter_capture_profiles VALUES('${id(41)}','${org}',null)`);
  await rejects(()=>moveWithMeters(q,[electricReading()]),'PT409');
  await db.exec('DELETE FROM app_private.meter_capture_profiles');
  expect(await moveWithMeters(q,[electricReading(1263)])).toBe(contract);
  expect((await row('SELECT public.room_transfer_electric_charges_v1($1) AS v',[building])).v).toEqual([]);
  expect((await row("SELECT count(*)::int n FROM meter_readings WHERE reading_code LIKE 'CPH%'")).n).toBe(1);
});

it('phòng không đồng hồ vẫn chuyển được cả khi đã bật chặn đường cũ',async()=>{
  await enableTransferElectric(db);
  await db.exec("UPDATE public.meters SET status='INACTIVE'");
  expect(await move(await preview())).toBe(contract);
});

it('lùi máy chủ mở lại đường cũ',async()=>{
  await enableTransferElectric(db);
  await db.exec(readFileSync('scripts/tests/noi-chot-dien-chuyen-phong.sql','utf8'));
  expect(await move(await preview())).toBe(contract);
});

it('dùng giá hợp đồng đầy đủ thay giá toà, từ chối đơn giá web cũ hoặc đã đổi', async () => {
  await db.query("INSERT INTO services(id,name,fee_type,unit_price) VALUES($1,'Điện','TIEN_DIEN',3200)", [id(46)]);
  await db.query('INSERT INTO building_services(building_id,service_id,unit_price_override) VALUES($1,$2,3400)', [building,id(46)]);
  const rate = async () => (await row('SELECT public.room_transfer_meters_v1($1) AS v',[contract])).v[0].unit_price;
  expect(await rate()).toBe(3400);
  await db.query('INSERT INTO contract_services(contract_id,service_id,unit_price) VALUES($1,$2,3900)', [contract,id(46)]);
  expect(await rate()).toBe(3900);
  const q = await preview();
  await rejects(() => moveWithMeters(q,[electricReading()]),'PT409');
  await moveWithMeters(q,[{...electricReading(), unit_price:3900}]);
  expect((await row('SELECT amount::int FROM app_private.room_transfer_electric_charges')).amount).toBe(530400);
});

it('chặn ngày chuyển trước lần ghi mới nhất, nêu rõ số và ngày có thể chọn', async () => {
  const q = await preview();
  await db.query("UPDATE meter_readings SET reading_date='2026-02-18',created_at='2026-02-18 09:00+07' WHERE id=$1",[id(43)]);
  await expect(moveWithMeters(q,[electricReading()])).rejects.toMatchObject({
    code:'PT409', hint:'job_rule:transfer_later_reading', message:'Đồng hồ đã ghi số 1.263 ngày 18/02. Chọn ngày chuyển từ 18/02.',
  });
});

it('không có quyền xem ở toà thì không đọc được khoản', async () => {
  await moveWithMeters(await preview(),[electricReading()]);
  await db.query('DELETE FROM grants_by_building WHERE building_id=$1',[building]);
  await rejects(() => db.query('SELECT public.room_transfer_electric_charges_v1($1,$2)',[building,contract]),'42501');
});

it('thiếu quyền sửa tại toà thì không thể sửa số dù đã biết mã khoản', async () => {
  await moveWithMeters(await preview(),[electricReading()]);
  const {id:charge}=await row('SELECT id FROM app_private.room_transfer_electric_charges');
  await db.query("DELETE FROM grants_by_building WHERE building_id=$1 AND permission='contracts.edit'",[building]);
  await rejects(() => db.query("SELECT public.correct_room_transfer_electric_v1($1,1399,1389,'Sửa chỉ số')",[charge]),'42501');
  expect((await row('SELECT current_reading::int FROM app_private.room_transfer_electric_charges')).current_reading).toBe(1399);
});

async function adjust(statement, discount=0) {
  return db.query(`SELECT public.adjust_invoice_v2(i.id,(
    SELECT jsonb_agg(${statement} ORDER BY x.sort_order,x.id) FROM invoice_items x WHERE x.invoice_id=i.id
  ),$2,null,null,'Điều chỉnh thử',i.adjustment_revision,i.paid_amount,i.updated_at,gen_random_uuid()::text)
  FROM invoices i WHERE i.id=$1`, [invoice,discount]);
}

async function seedWithElectric(status='APPROVED', amounts={}) {
  await installInvoiceWriters(db);
  await seedElectricInvoice(status,amounts);
}

async function seedElectricInvoice(status,amounts) {
  await seedInvoice({status,service:100000,...amounts});
  await db.query('INSERT INTO app_private.room_transfer_electric_context VALUES(txid_current(),$1,$2,$3,$4)',
    [actor,contract,request,JSON.stringify([electricReading()])]);
  await db.query("SELECT app_private.capture_room_transfer_electric_v1($1,$2,$3,'2026-02-14')",[org,contract,oldRoom]);
  await db.query(`INSERT INTO invoice_items(invoice_id,type,accounting_class,description,unit_price,amount,sort_order,room_transfer_electric_charge_id)
    SELECT $1,'OTHER','REVENUE','Điện phòng trước',amount,amount,2,id FROM app_private.room_transfer_electric_charges`,[invoice]);
  await db.query('UPDATE invoices SET subtotal=subtotal+476000,total_amount=total_amount+476000 WHERE id=$1',[invoice]);
  await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,invoice]);
}

it('điều chỉnh hoá đơn thường bằng RPC thật ngay sau A khi web cũ chưa gửi mã', async () => {
  await installInvoiceWriters(db);
  await seedInvoice({rent:3000000,service:100000});
  await adjust(`(to_jsonb(x)-'room_transfer_electric_charge_id')||CASE WHEN x.type='SERVICE' THEN '{"unit_price":150000}'::jsonb ELSE '{}'::jsonb END`);
  expect(await bill()).toMatchObject({total_amount:3150000,service:150000,adjustment_revision:1});
});

it.each(['DRAFT','APPROVED'])('quyết toán chuyển phòng đổi giá giữ dòng điện cũ, RPC thật %s', async status => {
  await seedWithElectric(status);
  await db.exec('SET CONSTRAINTS ALL IMMEDIATE');
  await db.query("SELECT app_private.settle_room_transfer_invoice_v1($1,$2,'2026-02-15')",[
    JSON.stringify({invoice_id:invoice,rent_item_id:rentItem,rent_delta:271000,refund_pending:0}),contract,
  ]);
  expect(await bill()).toMatchObject({rent:3071000,total_amount:3647000});
  const saved = await row(`SELECT x.amount::int,x.type FROM public.invoice_items x JOIN app_private.room_transfer_electric_charges c
    ON x.room_transfer_electric_charge_id=c.id AND x.invoice_id=c.invoice_id`);
  expect(saved).toEqual({amount:476000,type:'OTHER'});
});

it('giảm giá và sửa điện mới được phép, không được xoá hay sửa dòng điện cũ', async () => {
  await seedWithElectric();
  await adjust("to_jsonb(x)-'room_transfer_electric_charge_id'",50000);
  await adjust(`to_jsonb(x)||CASE WHEN x.type='SERVICE' THEN '{"unit_price":150000}'::jsonb ELSE '{}'::jsonb END`,50000);
  expect(await bill()).toMatchObject({total_amount:3376000,adjustment_revision:2});
  await rejects(()=>adjust(`to_jsonb(x)||CASE WHEN x.type='OTHER' THEN '{"unit_price":1}'::jsonb ELSE '{}'::jsonb END`),'PT409');
  await rejects(()=>db.exec("DELETE FROM invoice_items WHERE type='OTHER'"),'PT409');
  await rejects(()=>db.exec("UPDATE invoice_items SET type='SERVICE' WHERE type='OTHER'"),'PT409');
  expect((await row("SELECT amount::int FROM invoice_items WHERE type='OTHER'")).amount).toBe(476000);
});

it('có quyền sửa mà thiếu quyền chuyển thì không xem đồng hồ hoặc sửa chỉ số', async () => {
  const drop = () => db.query("DELETE FROM grants_by_building WHERE building_id=$1 AND permission='contracts.transfer'",[building]);
  await drop();
  await rejects(() => db.query('SELECT public.room_transfer_meters_v1($1)',[contract]),'42501');
  await db.query("INSERT INTO grants_by_building VALUES ($1,'contracts.transfer')",[building]);
  await moveWithMeters(await preview(),[electricReading()]);
  const {id:charge}=await row('SELECT id FROM app_private.room_transfer_electric_charges');
  await drop();
  await rejects(() => db.query("SELECT public.correct_room_transfer_electric_v1($1,1399,1389,'Sửa chỉ số')",[charge]),'42501');
});

// Đúng trường useUpdateInvoice gửi từ buildInvoiceItems. Mở nháp từ danh sách
// không có id của dòng hay room_transfer_electric_charge_id.
async function saveDraft({reading=510,discount=0,price=476000}={}) {
  const items = [
    {type:'RENT',description:'Tiền thuê',unit_price:2800000,quantity:1},
    {type:'SERVICE',description:`Tiền điện (500 → ${reading})`,unit_price:3500,quantity:reading-500,
      previous_reading:500,current_reading:reading,from_date:'2026-02-01',to_date:'2026-02-28'},
    ...(price ? [{type:'OTHER',description:'Điện phòng trước',unit_price:price,quantity:1}] : []),
  ].map((line,sort_order)=>({
    service_id:null,accounting_class:'REVENUE',coefficient:1,amount:line.unit_price*line.quantity,
    previous_reading:null,current_reading:null,from_date:null,to_date:null,...line,sort_order,
  }));
  const subtotal = items.reduce((sum,x)=>sum+x.amount,0);
  await db.query(`SELECT public.update_invoice_v1($1,$2,$3,$4,'2026-02','2026-02-01','2026-02-05',
    $5,$6,$7,0,$8,0,null,false,'[]',null,'Đã kiểm tra',null)`,
    [invoice,contract,building,oldRoom,subtotal,discount,subtotal-discount,JSON.stringify(items)]);
}

it('nháp lưu ghi chú, giảm giá và sửa số mới khi web không gửi mã dòng cũ', async () => {
  await seedWithElectric('DRAFT',{service:35000});
  await db.exec("UPDATE invoice_items SET description='Tiền điện (500 → 510)',unit_price=3500,quantity=10,previous_reading=500,current_reading=510,from_date='2026-02-01',to_date='2026-02-28' WHERE type='SERVICE'");
  await saveDraft();
  expect((await row('SELECT notes FROM invoices WHERE id=$1',[invoice])).notes).toBe('Đã kiểm tra');
  await saveDraft({discount:50000});
  expect(await bill()).toMatchObject({total_amount:3261000});
  await saveDraft({reading:512,discount:50000});
  expect(await bill()).toMatchObject({total_amount:3268000,service:42000});
  await rejects(()=>saveDraft({price:475000}),'PT409');
  await rejects(()=>saveDraft({price:0}),'PT409');
  expect(await row(`SELECT x.amount::int FROM invoice_items x JOIN app_private.room_transfer_electric_charges c
    ON c.id=x.room_transfer_electric_charge_id AND c.invoice_id=x.invoice_id`)).toEqual({amount:476000});
});

const electricForContract = async () => (await row('SELECT public.room_transfer_electric_charges_v1($1,$2) AS v',[building,contract])).v[0];
async function verifyNoExtra() {
  const charge = await electricForContract();
  expect(charge).toMatchObject({amount:476000,invoiced:true,cancelled_on_forfeit:false});
  expect((await row('SELECT public.room_transfer_electric_charges_v1($1) AS v',[building])).v).toEqual([]);
  await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,null)',[contract]);
  await rejects(()=>db.query("SELECT public.correct_room_transfer_electric_v1($1,1399,1389,'Sửa chỉ số')",[charge.id]),'PT409');
}


async function expectPendingElectric() {
  expect(await electricForContract()).toMatchObject({amount:476000,invoiced:false,cancelled_on_forfeit:false});
  expect((await row('SELECT public.room_transfer_electric_charges_v1($1) AS v',[building])).v)
    .toMatchObject([{amount:476000,invoiced:false}]);
  await rejects(()=>db.query('SELECT app_private.claim_room_transfer_electric_v1($1,null)',[contract]),'PT409');
}

it('đã trừ tiền dư không đòi điện lần hai, huỷ tay và hoàn lại tiền dư thì khoản về chờ', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await db.query('INSERT INTO customer_credit_applications VALUES ($1,$2,3476000,NULL)',[org,invoice]);
  await verifyNoExtra();
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await verifyNoExtra();
  await db.exec('UPDATE customer_credit_applications SET reversed_at=now()');
  await expectPendingElectric();
});

async function carryDebt(status, paid=0) {
  await db.query(`INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,billing_month,status,subtotal,
      total_amount,previous_debt,paid_amount,previous_debt_sources)
    VALUES ($1,$2,$3,$4,$5,'2026-03',$6,3000000,6476000,3476000,$7,$8)`,
    [id(77),org,contract,building,oldRoom,status,paid,JSON.stringify([{type:'invoice',id:invoice,amount:3476000}])]);
}

it('tờ sau đã thu một phần nợ của tờ gốc, bỏ cọc không cộng lại điện dù huỷ cả hai tờ', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt('PARTIAL_PAID',6300000);
  await verifyNoExtra();
  await db.exec("UPDATE invoices SET status='CANCELLED'");
  await verifyNoExtra();
});

it.each(['APPROVED','OVERDUE','PARTIAL_PAID','PAID'])('tờ %s còn gánh nợ giữ điện khi huỷ tay, không chặn thu thêm nếu cả hai chưa thu và cùng huỷ', async status => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt(status);
  expect(await electricForContract()).toMatchObject({invoiced:true,cancelled_on_forfeit:true});
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  expect(await electricForContract()).toMatchObject({invoiced:true,cancelled_on_forfeit:true});
  expect((await row('SELECT public.room_transfer_electric_charges_v1($1) AS v',[building])).v).toEqual([]);
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[id(77)]);
  await expectPendingElectric();
});

// Không có cọc đã thu hay hồ sơ trả phòng. Dùng đúng hai hàm ghi tờ thu thêm và nhận khoản điện.
async function installForfeitWriter() {
  await db.exec(`
    UPDATE contracts SET deposit_paid=0;
    ALTER TABLE invoices ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN organization_id SET DEFAULT '${org}',
      ADD user_id uuid, ADD remaining_amount numeric GENERATED ALWAYS AS (total_amount-paid_amount) STORED;
    ALTER TABLE invoice_items ALTER COLUMN accounting_class SET DEFAULT 'REVENUE';
    CREATE FUNCTION public._internal_settlement_account(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT '${id(80)}'::uuid $$;
    CREATE FUNCTION app_private.is_contract_exit_settlement_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE TABLE contract_terminations(user_id uuid,contract_id uuid,termination_date date,actual_move_out_date date,
      termination_type text,outstanding_debt numeric,early_termination_fee numeric,prorated_rent numeric,prorated_days int,
      prorated_services numeric,total_deposit numeric,status text,approved_by uuid,approved_at timestamptz,notes text);
  `);
  // Lệnh DO tháng 9 vá cả hai lõi thanh lý. Dựng cả hai để không phải sửa nội dung lệnh.
  await installStatements(db,'20260731070000_current_date_to_org_today',[
    'CREATE OR REPLACE FUNCTION public.terminate_contract_forfeit_impl(',
  ]);
  await installStatements(db,'20260915074638_coc_thanh_ly_va_cap_hoan_coc',[
    'CREATE OR REPLACE FUNCTION public.terminate_contract_move_out_impl(',
  ]);
  await installStatements(db,'20260928015559_contract_exit_case_workflow',['DO $patch$']);
  const patch = mauVaCua(electricMigration('dien_chuyen_phong').replaceAll('\r',''))
    .find(v => v.ten === 'public.terminate_contract_forfeit_impl');
  const readWriter = () => row(`SELECT pg_get_functiondef(oid) AS sql, md5(prosrc) AS digest
    FROM pg_proc WHERE oid='public.terminate_contract_forfeit_impl(uuid,date,jsonb)'::regprocedure`);
  const writer = await readWriter();
  expect(writer.digest).toBe(patch.md5Cu);
  await db.exec(patch.cap.reduce((sql,[old,next]) => sql.replace(old,()=>next),writer.sql));
  expect((await readWriter()).digest).toBe(patch.md5Moi);
}

async function addElectricToCarrier() {
  const {reading_id} = await row('SELECT reading_id FROM app_private.room_transfer_electric_charges');
  const reading = {...electricReading(1409),reading_id,previous_reading:1399};
  await db.query('INSERT INTO app_private.room_transfer_electric_context VALUES(txid_current(),$1,$2,$3,$4)',
    [actor,contract,id(81),JSON.stringify([reading])]);
  await db.query("SELECT app_private.capture_room_transfer_electric_v1($1,$2,$3,'2026-03-14')",[org,contract,oldRoom]);
  await db.query(`INSERT INTO invoice_items(invoice_id,type,accounting_class,description,unit_price,amount,room_transfer_electric_charge_id)
    SELECT $1,'OTHER','REVENUE','Điện phòng trước',amount,amount,id FROM app_private.room_transfer_electric_charges
      WHERE invoice_id IS NULL`,[id(77)]);
  await db.query('UPDATE invoices SET subtotal=subtotal+35000,total_amount=total_amount+35000 WHERE id=$1',[id(77)]);
  await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,id(77)]);
}

async function reverseForfeitWithCarrier(count,softDeleteRoot) {
  await installInvoiceWriters(db);
  await installForfeitWriter();
  await seedElectricInvoice('APPROVED',{rent:3000000,service:0});
  await db.exec(thanHamSong('public._termination_apply_extra_charges').sql);
  await enableTransferElectric(db);
  await carryDebt('APPROVED');
  if (count===2) await addElectricToCarrier();
  if (softDeleteRoot) await db.query("UPDATE invoices SET deleted_at=now() WHERE id=$1",[invoice]);
  else await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  const previous = await row('SELECT status,total_amount::int FROM invoices WHERE id=$1',[id(77)]);
  const charges = (await row('SELECT public.room_transfer_electric_charges_v1($1,$2) AS v',[building,contract])).v;
  const extras = pendingElectricLines(charges,contract,true).map(line => ({
    kind:'CUSTOM', description:line.description, amount:line.unit_price,
    room_transfer_electric_charge_id:line.room_transfer_electric_charge_id,
  }));
  const amounts = count===2 ? [476000,35000] : [476000];
  const total = amounts.reduce((sum,n)=>sum+n,0);
  expect(extras).toMatchObject(amounts.map((amount,i)=>({amount,room_transfer_electric_charge_id:charges[i].id})));
  const result = (await row("SELECT public.terminate_contract_forfeit_impl($1,'2026-04-01',$2) AS v",
    [contract,JSON.stringify(extras)])).v;
  expect(result).toMatchObject({cancelled_invoices:1,extra_charges_total:total,kept_paid_amount:0});
  expect(await row('SELECT status,total_amount::int FROM invoices WHERE id=$1',[id(77)]))
    .toEqual({status:'CANCELLED',total_amount:0});
  expect((await db.query(`SELECT i.id,i.total_amount::int,c.id AS charge FROM invoices i
    LEFT JOIN app_private.room_transfer_electric_charges c ON c.invoice_id=i.id WHERE i.status<>'CANCELLED' AND i.deleted_at IS NULL
    ORDER BY c.transfer_date`)).rows)
    .toEqual(charges.map(c=>({id:result.extra_invoice_id,total_amount:total,charge:c.id})));

  // Phần ghi hoá đơn khi lùi bỏ cọc: cùng giao dịch, huỷ tờ thu thêm trước rồi khôi phục Y.
  await db.exec(`
    CREATE TABLE app_private.forfeit_reversal_gate(txid bigint,actor uuid,contract_id uuid,snapshot_id uuid);
    CREATE TABLE app_private.contract_forfeit_snapshots(id uuid,contract_id uuid,organization_id uuid,writer_result jsonb,before_state jsonb);
    INSERT INTO app_private.forfeit_reversal_gate VALUES(txid_current(),'${actor}','${contract}','${id(80)}');
    INSERT INTO app_private.contract_forfeit_snapshots VALUES ('${id(80)}','${contract}','${org}',
      '{"termination":{"extra_invoice_id":"${result.extra_invoice_id}"}}','{"invoices":{"${id(77)}":{}}}');
  `);
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[result.extra_invoice_id]);
  await db.query('UPDATE invoices SET status=$2,total_amount=$3 WHERE id=$1',[id(77),previous.status,previous.total_amount]);
  await db.exec('DELETE FROM app_private.forfeit_reversal_gate');
  expect((await db.query('SELECT id,invoice_id FROM app_private.room_transfer_electric_charges ORDER BY transfer_date')).rows)
    .toEqual(charges.map((c,i)=>({id:c.id,invoice_id:i===0 ? invoice : id(77)})));
  expect((await row('SELECT public.room_transfer_electric_charges_v1($1) AS v',[building])).v).toEqual([]);
  return total;
}

it.each([1,2])('huỷ tay X rồi bỏ cọc huỷ Y chưa thu, lùi trả đúng %i khoản điện về tờ gốc', async count => {
  const total = await reverseForfeitWithCarrier(count,false);
  await db.query(`INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,billing_month,status,subtotal,
      total_amount,previous_debt,previous_debt_sources)
    SELECT $1,organization_id,contract_id,building_id,room_id,'2026-04','APPROVED',3000000,3000000+total_amount,
      total_amount,jsonb_build_array(jsonb_build_object('type','invoice','id',id,'amount',total_amount))
    FROM invoices WHERE id=$2`,[id(78),id(77)]);
  await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,id(78)]);
  expect(await row('SELECT total_amount::int FROM invoices WHERE id=$1',[id(78)])).toEqual({total_amount:9000000+total});
});

it('xoá mềm X khi Y gánh nợ, bỏ cọc rồi lùi trả 476.000 điện về X và danh sách chờ rỗng', async () => {
  await reverseForfeitWithCarrier(1,true);
});

it('khôi phục Y gánh nợ X được khi khoản còn ở X, bị chặn khi W đã nhận khoản', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt('APPROVED');
  await db.exec("UPDATE invoices SET status='CANCELLED'");
  await db.query("UPDATE invoices SET status='APPROVED' WHERE id=$1",[id(77)]);
  expect(await electricForContract()).toMatchObject({invoiced:true});
  await expectCarrierBlockedAfterReissue();
});

it('xoá mềm X rồi lùi bỏ cọc, huỷ Y và lập W nhận điện thì khôi phục Y bị PT409', async () => {
  await reverseForfeitWithCarrier(1,true);
  await expectCarrierBlockedAfterReissue();
});

async function expectCarrierBlockedAfterReissue() {
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[id(77)]);
  await expectPendingElectric();
  await db.query(`INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,billing_month,status,subtotal,total_amount)
    VALUES ($1,$2,$3,$4,$5,'2026-04','APPROVED',3476000,3476000)`,[id(78),org,contract,building,oldRoom]);
  await db.query(`INSERT INTO invoice_items(invoice_id,type,accounting_class,unit_price,amount,room_transfer_electric_charge_id)
    SELECT $1,'OTHER','REVENUE',amount,amount,id FROM app_private.room_transfer_electric_charges`,[id(78)]);
  await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,id(78)]);
  await rejects(()=>db.query("UPDATE invoices SET status='APPROVED' WHERE id=$1",[id(77)]),'PT409');
  expect(await row('SELECT status FROM invoices WHERE id=$1',[id(77)])).toEqual({status:'CANCELLED'});
  expect(await row('SELECT invoice_id FROM app_private.room_transfer_electric_charges')).toEqual({invoice_id:id(78)});
}

it('X và Y gánh nợ lẫn nhau, truy vấn dừng và chỉ trả Y một lần', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await carryDebt('APPROVED');
  await db.query('UPDATE invoices SET previous_debt_sources=$2 WHERE id=$1',
    [invoice,JSON.stringify([{type:'invoice',id:id(77),amount:6476000}])]);
  // Giới hạn cả tệp tạm vì PGlite có thể không phát tín hiệu hết giờ như PostgreSQL.
  await db.exec("SET LOCAL statement_timeout='3s'; SET LOCAL work_mem='64kB'; SET LOCAL temp_file_limit='1MB'");
  expect((await db.query(`SELECT y.id FROM invoices x CROSS JOIN LATERAL
    app_private.room_transfer_electric_carriers_v1(x) y WHERE x.id=$1`,[invoice])).rows).toEqual([{id:id(77)}]);
});

async function carryThroughTwoMonths() {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt('APPROVED');
  await db.query(`INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,billing_month,status,subtotal,
      total_amount,previous_debt,previous_debt_sources)
    VALUES ($1,$2,$3,$4,$5,'2026-04','APPROVED',3000000,9476000,6476000,$6)`,
    [id(78),org,contract,building,oldRoom,JSON.stringify([{type:'invoice',id:id(77),amount:6476000}])]);
}

it('Z còn gánh nợ qua Y đã huỷ, chỉ trả điện X về chờ khi Z cũng huỷ', async () => {
  await carryThroughTwoMonths();
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id<>$1",[id(78)]);
  expect(await electricForContract()).toMatchObject({invoiced:true,cancelled_on_forfeit:true});
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[id(78)]);
  await expectPendingElectric();
});

it('xoá mềm Y ở giữa vẫn thấy Z gánh nợ X đã huỷ, chỉ trả điện khi Z cũng huỷ', async () => {
  await carryThroughTwoMonths();
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await db.query('UPDATE invoices SET deleted_at=now() WHERE id=$1',[id(77)]);
  expect((await db.query(`SELECT y.id FROM invoices x CROSS JOIN LATERAL
    app_private.room_transfer_electric_carriers_v1(x) y WHERE x.id=$1`,[invoice])).rows).toEqual([{id:id(78)}]);
  expect(await electricForContract()).toMatchObject({invoiced:true});
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[id(78)]);
  await expectPendingElectric();
});

it('xoá mềm X không trả điện về chờ khi Y vẫn gánh nợ', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt('APPROVED');
  await db.query('UPDATE invoices SET deleted_at=now() WHERE id=$1',[invoice]);
  expect(await electricForContract()).toMatchObject({invoiced:true});
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[id(77)]);
  await expectPendingElectric();
});

it('Z đã thu 9.300.000 trên nợ X qua Y, bỏ cọc không đòi lại điện của X', async () => {
  await carryThroughTwoMonths();
  await db.query("UPDATE invoices SET status='PARTIAL_PAID',paid_amount=9300000 WHERE id=$1",[id(78)]);
  await verifyNoExtra();
  await db.exec("UPDATE invoices SET status='CANCELLED'");
  await verifyNoExtra();
});

it('trừ đủ tiền dư ở Y giữ điện của X sau khi huỷ, đảo tiền dư mới trả khoản về chờ', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt('PAID');
  await db.query('INSERT INTO customer_credit_applications VALUES ($1,$2,6476000,NULL)',[org,id(77)]);
  await verifyNoExtra();
  await db.exec("UPDATE invoices SET status='CANCELLED'");
  await verifyNoExtra();
  await db.exec('UPDATE customer_credit_applications SET reversed_at=now()');
  await expectPendingElectric();
});

it('tờ gánh nợ còn nháp, bị xoá hoặc khác hợp đồng không giữ điện của tờ huỷ', async () => {
  await seedWithElectric('APPROVED',{rent:3000000,service:0});
  await enableTransferElectric(db);
  await carryDebt('DRAFT');
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await expectPendingElectric();
  await db.query("UPDATE invoices SET status='APPROVED',deleted_at=now(),paid_amount=1 WHERE id=$1",[id(77)]);
  await expectPendingElectric();
  await db.query("UPDATE invoices SET contract_id=$2,deleted_at=NULL WHERE id=$1",[id(77),id(78)]);
  await expectPendingElectric();
});

it.each(['REJECTED','STALE'])('đề nghị ghi mất nợ %s không giữ điện của tờ huỷ chưa thu', async status => {
  await seedWithElectric();
  await enableTransferElectric(db);
  await db.query('INSERT INTO app_private.invoice_loss_requests VALUES ($1,$2,$3)',[org,invoice,status]);
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await expectPendingElectric();
});

it('vai web không gọi được hàm đọc tiền và điện nội bộ',async()=>{
  for (const role of ['anon','authenticated','service_role']) {
    expect(await row(`SELECT
      has_function_privilege($1::name,'app_private.room_transfer_electric_paid_v1(public.invoices)','EXECUTE') AS paid,
      has_function_privilege($1::name,'app_private.room_transfer_electric_carriers_v1(public.invoices)','EXECUTE') AS carriers`,
      [role])).toEqual({paid:false,carriers:false});
  }
});

it.each([3300000,1000000])('bỏ cọc đã thu %i không cộng thêm điện, lùi vẫn điều chỉnh được tờ cũ', async paid => {
  await seedWithElectric('PARTIAL_PAID',{rent:3000000,service:0,paid});
  await enableTransferElectric(db);
  expect(await bill()).toMatchObject({total_amount:3476000});
  // Giữ đầy đủ phiếu, sự kiện và phân bổ mà adjust_invoice_v2 đối chiếu sau khi lùi.
  await db.exec(`
    INSERT INTO invoice_payment_collections (id,status,invoice_id,rounding_amount) VALUES ('${id(81)}','ACTIVE','${invoice}',0);
    INSERT INTO payments(id,invoice_id,collection_id,amount,rounding_amount)
      VALUES ('${id(82)}','${invoice}','${id(81)}',${paid},0);
    INSERT INTO income_expenses(id,invoice_id,type,approval_status,payment_collection_id,payment_id,total_amount)
      VALUES ('${id(83)}','${invoice}','INCOME','APPROVED','${id(81)}','${id(82)}',${paid});
    INSERT INTO income_expense_items(income_expense_id,amount,accounting_class) VALUES ('${id(83)}',${paid},'PNL');
    INSERT INTO finance_invoice_components VALUES ('${id(84)}','${invoice}','CURRENT_CHARGE',3476000);
    INSERT INTO finance_invoice_component_allocations VALUES ('${invoice}','${id(81)}','${id(84)}',${paid});
  `);
  expect(await electricForContract()).toMatchObject({invoiced:true,cancelled_on_forfeit:false});
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await verifyNoExtra();
  await db.query("UPDATE invoices SET status='PARTIAL_PAID' WHERE id=$1",[invoice]);
  await adjust("to_jsonb(x)-'room_transfer_electric_charge_id'",50000);
  expect(await bill()).toMatchObject({total_amount:3426000,adjustment_revision:1});
  expect(await row('SELECT invoice_id,amount::int FROM app_private.room_transfer_electric_charges')).toEqual({invoice_id:invoice,amount:476000});
});

it.each([3300000,0])('đã duyệt ghi mất nợ sau thu %i, kỳ sau không đòi lại điện', async paid => {
  await seedWithElectric(paid?'PARTIAL_PAID':'APPROVED',{rent:3000000,service:0,paid});
  await enableTransferElectric(db);
  await db.query("INSERT INTO app_private.invoice_loss_requests VALUES ($1,$2,'APPROVED')",[org,invoice]);
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await verifyNoExtra();
  await db.query(`INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,billing_month,status,subtotal,total_amount)
    VALUES ($1,$2,$3,$4,$5,'2026-03','APPROVED',3000000,3000000)`,[id(77),org,contract,building,oldRoom]);
  await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,id(77)]);
  expect((await row('SELECT invoice_id FROM app_private.room_transfer_electric_charges')).invoice_id).toBe(invoice);
});

it('bỏ cọc chưa thu vẫn phải cộng điện, khi lùi chỉ trả khoản cùng người bấm và đúng số tiền', async () => {
  await seedWithElectric();
  await enableTransferElectric(db);
  expect(await electricForContract()).toMatchObject({invoiced:true,cancelled_on_forfeit:true});
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[invoice]);
  await rejects(()=>db.query('SELECT app_private.claim_room_transfer_electric_v1($1,null)',[contract]),'PT409');
  const extra=id(78);
  await db.exec(`
    CREATE TABLE app_private.forfeit_reversal_gate(txid bigint,actor uuid,contract_id uuid,snapshot_id uuid);
    CREATE TABLE app_private.contract_forfeit_snapshots(id uuid,contract_id uuid,organization_id uuid,writer_result jsonb,before_state jsonb);
    INSERT INTO app_private.forfeit_reversal_gate VALUES(txid_current(),'${id(79)}','${contract}','${id(80)}');
    INSERT INTO app_private.contract_forfeit_snapshots VALUES ('${id(80)}','${contract}','${org}',
      '{"termination":{"extra_invoice_id":"${extra}"}}','{"invoices":{"${invoice}":{}}}');
    INSERT INTO invoices(id,organization_id,contract_id,building_id,room_id,kind,status,subtotal,total_amount)
      VALUES ('${extra}','${org}','${contract}','${building}','${oldRoom}','EXTRA','CANCELLED',476000,476000);
    UPDATE app_private.room_transfer_electric_charges SET invoice_id='${extra}';
    -- Phát hiện cả lệnh trả sai bị bước kiểm cuối huỷ trong cùng giao dịch.
    CREATE FUNCTION pg_temp.forbid_move() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      RAISE EXCEPTION 'Đã chuyển khoản không đúng điều kiện' USING ERRCODE='P0001'; END $$;
    CREATE TRIGGER forbid_move BEFORE UPDATE OF invoice_id ON app_private.room_transfer_electric_charges
      FOR EACH ROW EXECUTE FUNCTION pg_temp.forbid_move();
  `);
  const restore=()=>db.query("UPDATE invoices SET status='APPROVED' WHERE id=$1",[invoice]);
  await rejects(restore,'PT409');
  await db.query('UPDATE app_private.forfeit_reversal_gate SET actor=$1',[actor]);
  await db.exec('UPDATE app_private.room_transfer_electric_charges SET unit_price=3501');
  await rejects(restore,'PT409');
  await db.exec('UPDATE app_private.room_transfer_electric_charges SET unit_price=3500');
  await db.query('UPDATE invoices SET paid_amount=1 WHERE id=$1',[extra]);
  await rejects(restore,'PT409');
  await db.query('UPDATE invoices SET paid_amount=0 WHERE id=$1',[extra]);
  await db.exec('DROP TRIGGER forbid_move ON app_private.room_transfer_electric_charges');
  await restore();
  expect((await row('SELECT invoice_id FROM app_private.room_transfer_electric_charges')).invoice_id).toBe(invoice);
});
