// Giá, ngày, mã dưới đây đều là dữ liệu giả. Chạy các thân thật với khóa MD5 của migration.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const file = '20261226132616_gia_moi_tu_ky_gia_han.sql';
const migration = readFileSync('supabase/migrations/' + file, 'utf8');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [org,user,building,room,other,contract,bill] = [1,2,3,4,5,6,7].map(id);
const base = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth; CREATE SCHEMA app_private;
  SET check_function_bodies=off;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${user}'::uuid$$;
  CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['${org}'::uuid]$$;
  CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1='${building}'::uuid AND coalesce(current_setting('test.denied',true),'')<>'yes'$$;
  CREATE FUNCTION public.can_do_on_building(text,text,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT public.can_access_building($3)$$;
  CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean) LANGUAGE sql AS $$SELECT public.can_access_building($4)$$;
  CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN;END$$;
  CREATE FUNCTION app_private.assert_notice_before_paid_hold_v1(uuid,uuid,date) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN;END$$;
  CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql AS $$ SELECT '2027-02-05'::date $$;
  CREATE TABLE buildings(id uuid PRIMARY KEY,organization_id uuid,deleted_at timestamptz);
  CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,deleted_at timestamptz);
  CREATE TABLE contracts(id uuid PRIMARY KEY,organization_id uuid,room_id uuid,expected_move_out_date date,
    updated_at timestamptz,deleted_at timestamptz,end_date date,status text,start_date date DEFAULT '2026-01-01',
    start_billing_date date,end_billing_date date,rent_price numeric DEFAULT 4500000,total_deposit numeric,notes text,user_id uuid);
  CREATE TABLE contract_extensions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,contract_id uuid,
    created_at timestamptz DEFAULT now(),user_id uuid,extension_type text,extension_date date,old_end_date date,new_end_date date,
    extension_months int,new_rent_price numeric,rent_price_changed boolean,new_deposit numeric,deposit_changed boolean,notes text,status text);
  CREATE TABLE contract_notice_transition_events(organization_id uuid,contract_id uuid,building_id uuid,previous_room_id uuid,result_contract_id uuid,
    operation text,notice_choice text,previous_notice_date date,expected_updated_at timestamptz,reason text,actor_id uuid,request_id uuid PRIMARY KEY,intent_hash text);
  CREATE FUNCTION public.renew_contract(uuid,date,numeric,numeric,text) RETURNS uuid LANGUAGE sql AS $$SELECT public.renew_contract_impl($1,$2,$3,$4,$5)$$;
  CREATE TABLE invoices(id uuid PRIMARY KEY,organization_id uuid,contract_id uuid,kind text,billing_month text,status text,
    subtotal numeric,total_amount numeric,paid_amount numeric,adjustment_revision bigint,deleted_at timestamptz,updated_at timestamptz);
  CREATE TABLE invoice_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),invoice_id uuid,amount numeric,from_date date,to_date date,type text,accounting_class text);
  CREATE TABLE app_private.room_transfer_rent_events(organization_id uuid,contract_id uuid,period_start date,period_end date,billing_month text,
    move_date date,refund_reservation_id uuid,invoiced_id uuid,rent_override numeric,period_rent numeric,prior_refunds numeric,
    old_room_id uuid,new_room_id uuid,old_rent numeric,new_rent numeric,UNIQUE(organization_id,contract_id,move_date));
  CREATE TABLE app_private.invoice_refund_reservations(id uuid,organization_id uuid,invoice_id uuid,amount numeric,reservation_state text);
  CREATE TABLE app_private.commission_reason_contexts(context_id uuid);
  CREATE TABLE public.contract_transfers(contract_id uuid,transfer_type text,status text,move_in_date date,
    transfer_date date,old_room_id uuid,new_room_id uuid);
  CREATE FUNCTION app_private.room_transfer_billing_period_v1(uuid,uuid,text,date,date) RETURNS TABLE(period_start date,period_end date) LANGUAGE sql AS $$SELECT '2027-02-01'::date,'2027-02-28'::date$$;
  CREATE FUNCTION app_private.room_transfer_sibling_rent_v1(uuid,uuid,text,date,date) RETURNS numeric LANGUAGE sql AS $$SELECT 0::numeric$$;
  CREATE FUNCTION public.preview_room_transfer_v1(uuid,uuid,uuid,date,numeric,numeric) RETURNS jsonb LANGUAGE sql AS $$SELECT app_private.quote_room_transfer_rent_v1($1,$2,$4,$5)$$;
  CREATE FUNCTION app_private.begin_commission_reason_v1(uuid,uuid,uuid,text,text) RETURNS uuid LANGUAGE sql AS $$SELECT gen_random_uuid()$$;
  CREATE FUNCTION app_private.commission_reason_transfer_room_before_v1(uuid,uuid,numeric,date,text) RETURNS uuid LANGUAGE sql AS $$UPDATE public.contracts SET room_id=$2,rent_price=coalesce($3,rent_price) WHERE id=$1 RETURNING id$$;
  CREATE FUNCTION app_private.apply_room_transfer_deposit_v1(uuid,uuid,numeric) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
  CREATE FUNCTION app_private.settle_room_transfer_invoice_v1(jsonb,uuid,date) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END$$;
  CREATE TABLE contract_terminations(contract_id uuid,actual_move_out_date date,prorated_rent numeric,prorated_days int,
    outstanding_debt numeric DEFAULT 0,total_deposit numeric,prorated_services numeric DEFAULT 0);
  INSERT INTO buildings VALUES('${building}','${org}');
  INSERT INTO rooms VALUES('${room}','${org}','${building}'),('${other}','${org}','${building}');
  INSERT INTO contracts VALUES('${contract}','${org}','${room}',null,'2027-02-05T00:00:00Z',null,'2027-02-28','ACTIVE');
`;

it('dùng giá cũ đúng kỳ khi gia hạn, thanh lý và chuyển phòng', async () => {
  const cluster = await localCluster({ diagnostic() {} }, { initdbArgs: ['--no-sync', '--set=fsync=off'] });
  const db = await cluster.pool.connect();
  const row = async (sql, args=[]) => (await db.query(sql, args)).rows[0];
  const rent = async month => Number((await row(`SELECT coalesce((public.contract_rents_for_month_v1($1,$2)->>id::text)::numeric,rent_price) v FROM contracts`, [building,month])).v);
  const renew = (day='2027-03-01', month='2027-03', price=4700000) => row(`SELECT public.renew_contract_with_notice_v2($1,$2,'2027-02-05T00:00:00Z','2028-02-28','KEEP',$3,$4,NULL,'Thoả thuận gia hạn',NULL,$5,$6)`, [org,contract,id(12),price,day,month]);
  const oldClient = price => row(`SELECT public.renew_contract_with_notice_v1($1,$2,'2027-02-05T00:00:00Z','2028-02-28','KEEP',$3,$4)`, [org,contract,id(13),price]);
  try {
    await db.query(base);
    for (const name of ['public.renew_contract_impl', 'app_private.apply_contract_notice_transition_v1', 'public.renew_contract_with_notice_v1',
      'app_private.record_room_transfer_rent_v1','app_private.room_transfer_rent_amount_v1',
      'public.auto_calculate_termination_financials','app_private.quote_room_transfer_rent_v1','app_private.transfer_room_finance_v1']) {
      await db.query(thanHamSong(name, {truoc: file}).sql);
    }
    await db.query('SET check_function_bodies=on');
    await db.query(migration);
    await db.query(migration);
    await db.query('CREATE TRIGGER estimate BEFORE INSERT ON contract_terminations FOR EACH ROW EXECUTE FUNCTION public.auto_calculate_termination_financials()');
    await expect(renew('2027-03-15','2027-13')).rejects.toMatchObject({code:'22023'});
    await expect(renew('2027-03-15',null)).rejects.toMatchObject({code:'22023'});
    await db.query("SET test.denied='yes'");
    await expect(renew()).rejects.toMatchObject({code:'42501'});
    await expect(rent('2027-02')).rejects.toMatchObject({code:'42501'});
    await db.query("SET test.denied='no'");
    await db.query('BEGIN');
    await oldClient(4700000);
    expect(await row('SELECT rent_effective_from::text,rent_effective_month FROM contract_extensions')).toEqual({rent_effective_from:'2027-03-01',rent_effective_month:'2027-03'});
    expect(await rent('2027-02')).toBe(4500000);
    expect(await rent('2027-03')).toBe(4700000);
    await db.query('ROLLBACK');
    await db.query("BEGIN; UPDATE contracts SET end_date='2026-10-31'");
    await oldClient(4300000);
    expect(await row('SELECT rent_effective_from::text,rent_effective_month FROM contract_extensions')).toEqual({rent_effective_from:'2027-02-05',rent_effective_month:'2027-02'});
    expect(await rent('2027-01')).toBe(4500000);
    expect(await rent('2027-02')).toBe(4300000);
    await db.query('ROLLBACK');
    await db.query('BEGIN');
    await oldClient(4500000);
    expect(await row('SELECT old_rent_price,rent_effective_month FROM contract_extensions')).toEqual({old_rent_price:null,rent_effective_month:null});
    await db.query('ROLLBACK');
    await db.query('BEGIN');
    await renew('2027-03-15','2027-04',4300000);
    expect(await rent('2027-03')).toBe(4500000);
    expect(await rent('2027-04')).toBe(4300000);
    await db.query('ROLLBACK');
    // Giá bỏ trống không được thay giá tháng 2, kể cả sau lần chuyển thứ hai.
    for (const nextPrice of [4700000,4300000]) for (const paid of [false,true]) {
      await db.query('BEGIN');
      if (paid) {
        await db.query(`INSERT INTO invoices VALUES('${bill}','${org}','${contract}','MONTHLY','2027-02','PAID',4500000,4500000,4500000,0);
          INSERT INTO invoice_items(invoice_id,amount,type) VALUES ('${bill}',4500000,'RENT')`);
      }
      await renew('2027-03-01','2027-03',nextPrice);
      for (const [day,target] of [['2027-02-10',other],['2027-02-20',room]]) {
        const {quote}=await row('SELECT app_private.quote_room_transfer_rent_v1($1,$2,$3,NULL) quote',[org,contract,day]);
        expect(quote).toMatchObject({old_rent:4500000,new_rent:4500000,rent_override:0,period_rent:4500000,
          billed_rent:paid?4500000:0,rent_delta:paid?0:4500000});
        await row("SELECT app_private.transfer_room_finance_v1($1,$2,NULL,$3,'Chuyển phòng',NULL,NULL)",[contract,target,day]);
        expect(await row('SELECT old_rent::int,new_rent::int,period_rent::int FROM app_private.room_transfer_rent_events WHERE move_date=$1',[day]))
          .toEqual({old_rent:4500000,new_rent:4500000,period_rent:4500000});
        expect(await row('SELECT rent_effective_from::text,rent_effective_month FROM contract_extensions'))
          .toEqual({rent_effective_from:'2027-03-01',rent_effective_month:'2027-03'});
        expect(await rent('2027-02')).toBe(4500000);
        expect(await rent('2027-03')).toBe(nextPrice);
      }
      await db.query('ROLLBACK');
    }
    // A. Sửa hợp đồng rồi gia hạn lại cùng hạn: lịch tháng 4 không được lấn tháng 3.
    await db.query('BEGIN');
    await renew('2027-04-01','2027-04');
    await db.query("UPDATE contracts SET end_date='2027-02-28',rent_price=4500000,updated_at='2027-02-05T00:00:00Z'");
    await row(`SELECT public.renew_contract_with_notice_v2(organization_id,id,updated_at,'2028-02-28','KEEP',$1,4700000,NULL,'Sửa kỳ',NULL,'2027-03-01','2027-03') FROM contracts`, [id(14)]);
    expect(await rent('2027-02')).toBe(4500000);
    expect(await rent('2027-03')).toBe(4700000);
    expect(await row("SELECT count(*)::int n FROM contract_extensions WHERE rent_effective_from='2027-03-01' AND rent_effective_month='2027-03'")).toEqual({n:2});
    await db.query('ROLLBACK');
    // B. Lần sau áp sớm hơn. Ngày 01/07 và tháng 7 thay cả hai mốc tháng 11.
    await db.query('BEGIN');
    await renew('2027-11-01','2027-11');
    await row(`SELECT public.renew_contract_with_notice_v2(organization_id,id,updated_at,'2029-02-28','KEEP',$1,4600000,NULL,'Giảm giá',NULL,'2027-07-01','2027-07') FROM contracts`, [id(15)]);
    expect(await rent('2027-06')).toBe(4500000);
    for (const month of ['2027-07','2027-10','2027-11']) expect(await rent(month)).toBe(4600000);
    expect(await row("SELECT count(*)::int n FROM contract_extensions WHERE rent_effective_from='2027-07-01' AND rent_effective_month='2027-07'")).toEqual({n:2});
    await db.query('ROLLBACK');
    // v1 cũng chốt lại lịch cũ, theo tháng/ngày mặc định do máy chủ tính.
    await db.query('BEGIN');
    await renew('2028-11-01','2028-11');
    await row(`SELECT public.renew_contract_with_notice_v1(organization_id,id,updated_at,'2029-02-28','KEEP',$1,4600000) FROM contracts`, [id(16)]);
    expect(await rent('2028-02')).toBe(4500000);
    expect(await rent('2028-03')).toBe(4600000);
    expect(await row("SELECT count(*)::int n FROM contract_extensions WHERE rent_effective_from='2028-02-29' AND rent_effective_month='2028-03'")).toEqual({n:2});
    await db.query('ROLLBACK');
    // Không cắt lịch tháng 5 theo tháng 3 mặc định nếu trên v2 người dùng chọn tháng 7.
    await db.query('BEGIN');
    await renew('2027-05-01','2027-05');
    await db.query("UPDATE contracts SET end_date='2027-02-28'");
    await row(`SELECT public.renew_contract_with_notice_v2(organization_id,id,updated_at,'2029-02-28','KEEP',$1,4600000,NULL,'Giảm giá',NULL,'2027-07-01','2027-07') FROM contracts`, [id(17)]);
    expect(await rent('2027-04')).toBe(4500000);
    expect(await rent('2027-05')).toBe(4700000);
    expect(await rent('2027-07')).toBe(4600000);
    await db.query('ROLLBACK');
    await renew();
    await renew();
    expect(await row('SELECT count(*)::int n FROM contract_extensions')).toEqual({n:1});
    await expect(renew('2027-03-06')).rejects.toMatchObject({code:'23505'});
    await db.query('BEGIN');
    await row(`SELECT renew_contract_impl(id,'2029-02-28',5200000) FROM contracts`);
    expect(await rent('2027-02')).toBe(4500000);
    expect(await rent('2027-03')).toBe(4700000);
    expect(await rent('2028-03')).toBe(5200000);
    await db.query('ROLLBACK');
    // Cấp quyền bảng để kiểm chính trigger, không thể xanh nhờ thiếu GRANT.
    await db.query('BEGIN');
    await db.query('GRANT SELECT,INSERT,UPDATE,DELETE ON contract_extensions TO authenticated; SET LOCAL ROLE authenticated');
    for (const sql of [
      "INSERT INTO contract_extensions(old_rent_price,rent_effective_from,rent_effective_month) VALUES(4500000,'2027-03-01','2027-03')",
      "UPDATE contract_extensions SET old_rent_price=NULL,rent_effective_from=NULL,rent_effective_month=NULL",
      "DELETE FROM contract_extensions",
    ]) {
      await db.query('SAVEPOINT guard');
      await expect(db.query(sql)).rejects.toMatchObject({code:'42501', message:'Cần dùng chức năng Gia hạn để thay đổi lịch áp giá.'});
      await db.query('ROLLBACK TO SAVEPOINT guard');
    }
    await db.query("INSERT INTO contract_extensions(notes) VALUES('Cũ')");
    expect(await row("UPDATE contract_extensions SET notes='Đã sửa' WHERE notes='Cũ' RETURNING notes")).toEqual({notes:'Đã sửa'});
    await db.query('ROLLBACK');
    const prorate = await row(`INSERT INTO contract_terminations(contract_id,actual_move_out_date) VALUES ($1,'2027-02-20') RETURNING prorated_rent`, [contract]);
    expect(Number(prorate.prorated_rent)).toBeCloseTo(160714.29*20);
    await db.query(`INSERT INTO invoices VALUES('${bill}','${org}','${contract}','MONTHLY','2027-02','UNPAID',4500000,4500000,0,0);
      INSERT INTO invoice_items(invoice_id,amount,type) VALUES ('${bill}',4500000,'RENT')`);
    const {quote} = await row(`SELECT app_private.quote_room_transfer_rent_v1($1,$2,'2027-02-10',5000000) quote`, [org,contract]);
    expect(quote).toMatchObject({old_rent:4500000,new_rent:5000000,rent_override:0,old_days:9,new_days:19,period_rent:4839286});
    await row(`SELECT app_private.transfer_room_finance_v1($1,$2,5000000,'2027-02-10','Chuyển phòng',null,null)`, [contract,other]);
    expect(await row('SELECT old_rent::int,new_rent::int FROM app_private.room_transfer_rent_events')).toEqual({old_rent:4500000,new_rent:5000000});
    expect(await rent('2027-01')).toBe(4500000);
    expect(await rent('2027-03')).toBe(5000000);
    expect(await row('SELECT rent_effective_from::text,rent_effective_month FROM contract_extensions')).toEqual({rent_effective_from:'2027-02-10',rent_effective_month:'2027-02'});
  } finally {
    db.release();
    await cluster.pool.end();
    cluster.cleanup();
  }
}, 60000);
