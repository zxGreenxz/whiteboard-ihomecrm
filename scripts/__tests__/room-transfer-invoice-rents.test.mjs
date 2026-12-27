import { thanHamSong } from '../lib/than-ham-song.mjs';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { enableTransferElectric, installTransferElectric, electricReading, id, actor, request, installRoomTransferFixture, installStatements, migration, org, owner, building, contract, oldRoom, newRoom } from '../lib/room-transfer-test-fixture.mjs';

const db = new PGlite();
const bulk = "SELECT public.generate_invoices_for_building($1,$2,$3,$4)";
const queryPrices = (month='2026-02') => db.query('SELECT public.room_transfer_invoice_rents_v1($1,$2) AS prices',[building,month]);
beforeAll(async () => {
  await installRoomTransferFixture(db);
  await db.exec(`
    ALTER TABLE public.buildings ADD deleted_at timestamptz;
    ALTER TABLE public.contracts ADD start_billing_date date, ADD end_billing_date date;
    CREATE TABLE public.invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,contract_id uuid,
      organization_id uuid DEFAULT '${org}',building_id uuid,room_id uuid,billing_month text,issue_date date,due_date date,
      status text DEFAULT 'DRAFT',approved_at timestamptz,approved_by uuid,subtotal numeric,total_amount numeric,
      kind text DEFAULT 'MONTHLY', deleted_at timestamptz, paid_amount numeric DEFAULT 0,
      previous_debt_sources jsonb DEFAULT '[]');
    CREATE TABLE app_private.invoice_loss_requests(organization_id uuid,invoice_id uuid,status text);
    CREATE TABLE public.invoice_items(invoice_id uuid,type text,description text,unit_price numeric,quantity numeric,
      coefficient numeric,amount numeric,sort_order int,from_date date,to_date date,accounting_class text DEFAULT 'REVENUE');
    CREATE TABLE public.services(id uuid, name text, type text);
    CREATE TABLE public.contract_services(contract_id uuid, service_id uuid,unit_price numeric);
    CREATE TABLE app_private.invoice_refund_reservations(id uuid PRIMARY KEY);
    INSERT INTO public.grants_by_building VALUES ('${building}','invoices.create');
  `);
  await installStatements(db,'20260731070000_current_date_to_org_today',['CREATE OR REPLACE FUNCTION public.generate_invoices_for_building(']);
  await db.exec(migration('20261120093620_tien_thue_ky_chuyen_phong'));
  const billing = migration('20261120094154_tien_phong_ky_chuyen_khi_lap_hoa_don');
  await db.exec(billing);
  await db.exec(billing);
  await db.exec('ALTER TABLE invoice_items ADD service_id uuid, ADD previous_reading numeric, ADD current_reading numeric; ALTER TABLE invoices ADD updated_at timestamptz, ADD notes text; CREATE DOMAIN invoice_item_type AS text;');
  await installTransferElectric(db);
  await db.exec(thanHamSong('public._termination_apply_extra_charges').sql);
},120000);
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));
afterAll(() => db.close());

async function move(day='2026-02-15') {
  await db.query('SELECT app_private.record_room_transfer_rent_v1($1,$2,$3,$4,$5,2800000,5600000)',
    [org,contract,day,oldRoom,newRoom]);
  await db.query("UPDATE public.contracts SET room_id=$1,rent_price=5600000,commission_change_reason='Khách đổi phòng' WHERE id=$2",[newRoom,contract]);
}

it('uses the same prorated price in the UI quote and the existing bulk writer',async () => {
  await move();
  expect((await queryPrices()).rows[0].prices).toEqual({[contract]:4200000});
  await db.query(bulk,[owner,building,'2026-02','rent_only']);
  await db.exec('SET CONSTRAINTS ALL IMMEDIATE');
  expect((await db.query('SELECT amount::int,unit_price::int FROM invoice_items')).rows).toEqual([{amount:4200000,unit_price:4200000}]);
  expect((await db.query('SELECT total_amount::int FROM invoices')).rows).toEqual([{total_amount:4200000}]);
  expect((await queryPrices('2026-03')).rows[0].prices).toEqual({});
});

it('rejects a stale whole-month rent submitted by a legacy/manual invoice writer',async () => {
  await move();
  const { id }=(await db.query("INSERT INTO invoices(contract_id,billing_month) VALUES($1,'2026-02') RETURNING id",[contract])).rows[0];
  await db.query("INSERT INTO invoice_items(invoice_id,type,amount) VALUES($1,'RENT',5600000)",[id]);
  await expect(db.exec('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toMatchObject({code:'PT409'});
});

it('preserves a service-only invoice',async () => {
  await move();
  const { id }=(await db.query("INSERT INTO invoices(contract_id,billing_month) VALUES($1,'2026-02') RETURNING id",[contract])).rows[0];
  await db.query("INSERT INTO invoice_items(invoice_id,type,amount) VALUES($1,'SERVICE',120000)",[id]);
  await db.exec('SET CONSTRAINTS ALL IMMEDIATE');
  expect((await db.query('SELECT amount::int FROM invoice_items')).rows).toEqual([{amount:120000}]);
});

it('includes the agreed rent from the first billable day after a free initial period', async () => {
  await db.query("UPDATE contracts SET start_billing_date='2026-03-01',end_billing_date='2026-03-31' WHERE id=$1",[contract]);
  await move();
  expect((await queryPrices('2026-03')).rows[0].prices).toEqual({[contract]:5600000});
});

it('rejects invalid billing months',async () => {
  await expect(queryPrices('2026-13')).rejects.toMatchObject({code:'22023'});
});

it('bills a first period spanning two months only in its accounting month',async () => {
  await db.query("UPDATE contracts SET start_billing_date='2026-01-16',end_billing_date='2026-02-28' WHERE id=$1",[contract]);
  await move('2026-01-20');
  const first=(await queryPrices('2026-01')).rows[0].prices[contract];
  const second=(await queryPrices('2026-02')).rows[0].prices[contract];
  expect(first).toBe(0);
  expect(second).toBe(Math.round((4*2800000+12*5600000)/31+5600000));
  await db.query(bulk,[owner,building,'2026-01','rent_only']);
  await db.query(bulk,[owner,building,'2026-02','rent_only']);
  await db.exec('SET CONSTRAINTS ALL IMMEDIATE');
  expect((await db.query('SELECT sum(total_amount)::int AS total FROM invoices')).rows[0].total).toBe(second);
});

it('requires invoice access even if the user can edit contracts',async () => {
  await db.query("DELETE FROM grants_by_building WHERE permission='invoices.create'");
  await expect(queryPrices()).rejects.toMatchObject({code:'42501'});
});

it('ghi theo mã, tính một lần, xuất hiện lại sau hủy hoặc xoá và không khôi phục tờ cũ sau khi lập lại',async()=>{
  await db.query('INSERT INTO app_private.room_transfer_electric_context VALUES(txid_current(),$1,$2,$3,$4)',
    [actor,contract,request,JSON.stringify([electricReading()])]);
  await db.query("SELECT app_private.capture_room_transfer_electric_v1($1,$2,$3,'2026-02-15')",[org,contract,oldRoom]);
  const pending=async ()=>(await db.query('SELECT public.room_transfer_electric_charges_v1($1) v',[building])).rows[0].v;
  const [{id:charge}]=await pending();
  const check=async (run,code)=>{
    await db.exec('SAVEPOINT attempt');
    await expect(run()).rejects.toMatchObject({code});
    await db.exec('ROLLBACK TO SAVEPOINT attempt; RELEASE SAVEPOINT attempt');
  };
  const claim=invoice=>db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,invoice]);
  const extra=(invoice,amount=476000)=>db.query("SELECT public._termination_apply_extra_charges($1,$2,'2026-02-15',$3,$4)",
    [invoice,JSON.stringify([{kind:'CUSTOM',description:'Tên do người dùng chọn',amount,room_transfer_electric_charge_id:charge}]),actor,contract]);
  const [a,b]=[id(81),id(82)];
  await db.query("INSERT INTO invoices(id,contract_id,billing_month) VALUES ($1,$3,'2026-03'),($2,$3,'2026-04')",[a,b,contract]);
  await claim(null); // Chỉ áp A, web cũ vẫn lập được hoá đơn.
  await enableTransferElectric(db);
  await check(()=>claim(null),'PT409');
  await check(()=>claim(a),'PT409');
  await check(async()=>{await extra(a,1);await claim(a);},'PT409');
  await extra(a);
  await claim(a);
  expect(await pending()).toEqual([]);
  expect((await db.query('SELECT type,previous_reading,current_reading FROM invoice_items WHERE invoice_id=$1',[a])).rows)
    .toEqual([{type:'OTHER',previous_reading:null,current_reading:null}]);
  await check(()=>db.query("SELECT public.correct_room_transfer_electric_v1($1,1399,1389,'Ghi nhầm')",[charge]),'PT409');
  await check(async()=>{await extra(b);await claim(b);},'PT409');
  await claim(b);
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[a]);
  expect(await pending()).toHaveLength(1);
  await extra(b);
  await claim(b);
  expect(await pending()).toEqual([]);
  await check(()=>db.query("UPDATE invoices SET status='APPROVED' WHERE id=$1",[a]),'PT409');
  await db.query('UPDATE invoices SET deleted_at=now() WHERE id=$1',[b]);
  expect(await pending()).toHaveLength(1);
});

it('lùi trước khi hạ web, vẫn tạo được hoá đơn nhập tay và mã sai vẫn bị chặn', async () => {
  await enableTransferElectric(db);
  await db.query('INSERT INTO app_private.room_transfer_electric_context VALUES(txid_current(),$1,$2,$3,$4)',
    [actor, contract, request, JSON.stringify([electricReading()])]);
  await db.query("SELECT app_private.capture_room_transfer_electric_v1($1,$2,$3,'2026-02-15')",[org,contract,oldRoom]);
  const invoice=id(85);
  await db.query("INSERT INTO invoices(id,contract_id,billing_month) VALUES($1,$2,'2026-03')",[invoice,contract]);
  await db.query("INSERT INTO invoice_items(invoice_id,type,description,amount) VALUES($1,'OTHER','Thu thêm',476000)",[invoice]);
  const claim=()=>db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,invoice]);
  await db.exec('SAVEPOINT a');
  await expect(claim()).rejects.toMatchObject({ code:'PT409' });
  await db.exec('ROLLBACK TO SAVEPOINT a');
  await db.exec(readFileSync('scripts/tests/noi-chot-dien-chuyen-phong.sql','utf8'));
  await claim();
  expect((await db.query('SELECT invoice_id FROM app_private.room_transfer_electric_charges')).rows).toEqual([{ invoice_id:null }]);
  await db.query("INSERT INTO invoice_items(invoice_id,type,amount,room_transfer_electric_charge_id) SELECT $1,'OTHER',1,id FROM app_private.room_transfer_electric_charges",[invoice]);
  await expect(claim()).rejects.toMatchObject({ code:'PT409' });
});

it('bỏ cọc mang điện từ tờ tháng sang thu thêm, lùi bỏ cọc trả lại đúng tờ tháng', async () => {
  await enableTransferElectric(db);
  await db.query('INSERT INTO app_private.room_transfer_electric_context VALUES(txid_current(),$1,$2,$3,$4)',
    [actor,contract,request,JSON.stringify([electricReading()])]);
  await db.query("SELECT app_private.capture_room_transfer_electric_v1($1,$2,$3,'2026-02-15')",[org,contract,oldRoom]);
  const [bill,extra,snap]=[id(86),id(87),id(88)];
  const charges=async ()=>(await db.query('SELECT public.room_transfer_electric_charges_v1($1,$2) v',[building,contract])).rows[0].v;
  const [{id:charge}]=await charges();
  const attach=async invoice=>{
    await db.query("SELECT public._termination_apply_extra_charges($1,$2,'2026-02-15',$3,$4)",
      [invoice, JSON.stringify([{kind:'CUSTOM',description:'Điện phòng cũ',amount:476000,room_transfer_electric_charge_id:charge}]),actor,contract]);
    await db.query('SELECT app_private.claim_room_transfer_electric_v1($1,$2)',[contract,invoice]);
  };
  await db.query("INSERT INTO invoices(id,contract_id,billing_month,status) VALUES ($1,$3,'2026-03','APPROVED'),($2,$3,'2026-04','DRAFT')",[bill,extra,contract]);
  await attach(bill);
  expect(await charges()).toMatchObject([{id:charge,amount:476000,invoiced:true,cancelled_on_forfeit:true}]);
  // Bản chụp và đoạn lùi hoá đơn của reverse_contract_forfeit_v1. Các bảng tiền mặt không thuộc phép thử.
  const undo=migration('20261226134430_lui_lai_bo_coc');
  await db.exec(undo.match(/CREATE TABLE IF NOT EXISTS app_private\.forfeit_reversal_gate [^;]+;/)[0]);
  await db.exec(`CREATE TABLE app_private.contract_forfeit_snapshots(id uuid,contract_id uuid,organization_id uuid,before_state jsonb,writer_result jsonb);
    CREATE OR REPLACE FUNCTION public.recompute_invoice_for_id(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    INSERT INTO app_private.contract_forfeit_snapshots SELECT '${snap}',contract_id,organization_id,
      jsonb_build_object('invoices',jsonb_build_object(id::text,to_jsonb(i))),
      jsonb_build_object('termination',jsonb_build_object('extra_invoice_id','${extra}')) FROM invoices i WHERE id='${bill}';`);
  await db.query("UPDATE invoices SET status='CANCELLED' WHERE id=$1",[bill]);
  await attach(extra);
  const current=async ()=>(await db.query('SELECT invoice_id FROM app_private.room_transfer_electric_charges')).rows;
  expect(await current()).toEqual([{invoice_id:extra}]);
  await db.exec('SAVEPOINT blocked');
  await expect(db.query("UPDATE invoices SET status='APPROVED' WHERE id=$1",[bill])).rejects.toMatchObject({ code:'PT409' });
  await db.exec('ROLLBACK TO SAVEPOINT blocked');
  await db.exec(`
    INSERT INTO app_private.forfeit_reversal_gate VALUES(txid_current(),'${actor}','${snap}','${contract}',NULL,'${id(89)}',NULL,NULL,NULL);
    DO $$ DECLARE org uuid:='${org}'; c public.contracts%ROWTYPE; old_inv public.invoices%ROWTYPE; before_row jsonb;
      extra uuid:='${extra}'; settlement uuid; invoice_ids uuid[]:=ARRAY['${bill}'::uuid];
    BEGIN
      c.id:='${contract}';
      SELECT before_state INTO before_row FROM app_private.contract_forfeit_snapshots;
      ${undo.split('PERFORM app_private.begin_accounting_chain_write_v1();')[1].split('PERFORM app_private.end_accounting_chain_write_v1();')[0]}
    END $$;`);
  expect(await current()).toEqual([{invoice_id:bill}]);
  expect(await charges()).toMatchObject([{id:charge,amount:476000,invoiced:true,cancelled_on_forfeit:true}]);
  expect((await db.query("SELECT status FROM invoices WHERE id=$1",[extra])).rows).toEqual([{status:'CANCELLED'}]);
});
