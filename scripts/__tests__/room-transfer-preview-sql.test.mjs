import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { building, contract, id, installRoomTransferFixture, newRoom, org, otherBuilding } from '../lib/room-transfer-test-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const db = new PGlite();
const current = id(20);

// Giữ nguyên phần tính giá, làm tròn, kiểm tờ tháng và kiểm quyền xem.
// Phần tính cọc độc lập với các ca này.
beforeAll(async () => {
  await installRoomTransferFixture(db);
  await db.exec(`
    ALTER TABLE buildings ADD deleted_at timestamptz;
    ALTER TABLE contracts ADD start_billing_date date, ADD end_billing_date date;
    UPDATE contracts SET rent_price=2800000, commission_change_reason='Giá thuê thử nghiệm';
    INSERT INTO grants_by_building VALUES ('${building}','invoices.view');
    CREATE TABLE contract_extensions(id uuid DEFAULT gen_random_uuid(),organization_id uuid DEFAULT '${org}',
      contract_id uuid DEFAULT '${contract}',status text DEFAULT 'COMPLETED',old_rent_price numeric,new_rent_price numeric,
      rent_effective_month text,rent_effective_from date,created_at timestamptz DEFAULT now(),old_end_date date);
    CREATE TABLE app_private.room_transfer_rent_events(organization_id uuid DEFAULT '${org}',contract_id uuid DEFAULT '${contract}',
      move_date date,billing_month text,old_rent numeric,new_rent numeric,old_room_id uuid,new_room_id uuid,
      period_start date,period_end date,invoiced_id uuid,refund_reservation_id uuid,rent_override numeric,period_rent numeric,prior_refunds numeric);
    CREATE TABLE invoices(id uuid PRIMARY KEY,organization_id uuid DEFAULT '${org}',contract_id uuid DEFAULT '${contract}',
      building_id uuid DEFAULT '${building}',billing_month text,kind text DEFAULT 'MONTHLY',status text,deleted_at timestamptz,
      paid_amount numeric DEFAULT 0,adjustment_revision bigint,updated_at timestamptz,subtotal numeric,total_amount numeric,
      discount_amount numeric DEFAULT 0,previous_debt numeric DEFAULT 0,rent_support_plan_revision bigint,
      invoice_support_amount numeric,manual_discount_amount numeric,credit_discount_amount numeric);
    CREATE TABLE invoice_items(id uuid DEFAULT gen_random_uuid(),invoice_id uuid,type text DEFAULT 'RENT',
      accounting_class text DEFAULT 'REVENUE',amount numeric,unit_price numeric,from_date date,to_date date);
    CREATE TABLE customer_credit_applications(organization_id uuid DEFAULT '${org}',invoice_id uuid,amount numeric,reversed_at timestamptz);
    CREATE TABLE app_private.invoice_refund_reservations(id uuid,organization_id uuid,invoice_id uuid,amount numeric,reservation_state text);
    CREATE TABLE app_private.contract_rent_support_plans(organization_id uuid,contract_id uuid,state text);
    CREATE FUNCTION app_private.quote_room_transfer_deposit_v1(uuid,uuid,numeric) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
  `);
  for (const name of [
    'app_private.renewal_prior_rent_v1', 'app_private.room_transfer_first_month_v1', 'app_private.room_transfer_billing_period_v1',
    'app_private.room_transfer_rent_amount_v1', 'app_private.room_transfer_sibling_rent_v1', 'app_private.quote_room_transfer_rent_v1',
    'app_private.round_invoice_total_v1', 'app_private.room_transfer_invoice_balance_v1',
    'public.contract_rents_for_month_v1', 'public.preview_room_transfer_v1',
  ]) await db.exec(thanHamSong(name).sql);
}, 120000);
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));
afterAll(() => db.close());

async function preview(price = 5_600_000) {
  const { rows } = await db.query("SELECT public.preview_room_transfer_v1($1,$2,$3,'2026-02-15',$4) AS quote",
    [org, contract, newRoom, price]);
  return rows[0].quote;
}

async function invoice(key, month, amount, price = amount, status = 'APPROVED') {
  await db.query('INSERT INTO invoices(id,billing_month,status,subtotal,total_amount) VALUES($1,$2,$3,$4,$4)',
    [key, month, status, amount]);
  await db.query('INSERT INTO invoice_items(invoice_id,amount,unit_price) VALUES($1,$2,$3)', [key, amount, price]);
}

it('cho chuyển với tờ nháp đã trừ tiền dư, nhưng chặn cùng tờ đã phát hành kể cả khi tổng làm tròn không đổi', async () => {
  await invoice(current, '2026-02', 2_800_000, 2_800_000, 'DRAFT');
  await db.query('INSERT INTO customer_credit_applications(invoice_id,amount) VALUES($1,180000)', [current]);
  await db.query('UPDATE invoices SET discount_amount=180000, credit_discount_amount=180000, total_amount=2620000 WHERE id=$1', [current]);
  await expect(preview()).resolves.toMatchObject({ invoice_status: 'DRAFT', rent_delta: 1_400_000 });
  await db.query("UPDATE invoices SET status='APPROVED' WHERE id=$1", [current]);
  await expect(preview(2_800_000)).resolves.toMatchObject({ rent_delta: 0, invoice_total_after: 2_620_000 });
  await expect(preview(2_800_032)).rejects.toMatchObject({
    code: '55000', hint: 'job_rule:transfer_applied_credit', message: expect.stringContaining('02/2026 đã trừ 180.000đ'),
  });
});

it('nhắc đúng tiền phòng theo ngày và giá gia hạn, bỏ qua tờ đã theo giá mới, tờ huỷ và dòng dịch vụ', async () => {
  const { quote_key } = await preview();
  await invoice(id(22), '2026-04', 3_200_000);
  await invoice(id(21), '2026-03', 1_500_000, 100_000);
  await db.query("UPDATE invoice_items SET from_date='2026-03-01', to_date='2026-03-15' WHERE invoice_id=$1", [id(21)]);
  await invoice(id(23), '2026-05', 5_600_000);
  await invoice(id(24), '2026-06', 2_800_000, 5_600_000);
  await invoice(id(25), '2026-07', 3_200_000, 3_200_000, 'CANCELLED');
  await db.query("INSERT INTO invoice_items(invoice_id,type,amount) VALUES($1,'SERVICE',110000)", [id(22)]);
  await expect(preview()).resolves.toMatchObject({ quote_key, future_invoices: [
    { billing_month: '2026-03', rent_amount: 1_500_000 },
    { billing_month: '2026-04', rent_amount: 3_200_000 },
  ] });
  expect((await preview(2_800_000)).future_invoices).toEqual([]);
});

it('quyền xem hoá đơn ở toà khác không cho đọc lời nhắc hay xem tờ của kỳ chuyển', async () => {
  await invoice(id(21), '2026-03', 3_200_000);
  expect((await preview()).future_invoices).toEqual([{ billing_month: '2026-03', rent_amount: 3_200_000 }]);
  await db.query("UPDATE grants_by_building SET building_id=$1 WHERE permission='invoices.view'", [otherBuilding]);
  expect((await preview()).future_invoices).toEqual([]);
  await invoice(current, '2026-02', 2_800_000);
  await expect(preview()).rejects.toMatchObject({ code: '42501' });
});

it.each([
  ['chuyển rồi gia hạn cùng ngày', '2026-12-15', 3_000_000, 2_500_000, 2_500_000, 3_500_000],
  ['chuyển rồi gia hạn tính từ đầu tháng', '2026-12-01', 3_000_000, 2_500_000, 2_500_000, 3_500_000],
  ['gia hạn rồi chuyển, ngày hiệu lực gia hạn nằm sau ngày chuyển', '2026-12-20', 2_500_000, 3_500_000, 3_000_000, 2_500_000],
])('trả giá trước lần đổi đầu tiên khi %s', async (_, effective, moveOld, moveNew, renewOld, renewNew) => {
  await db.query(`INSERT INTO app_private.room_transfer_rent_events(move_date,billing_month,old_rent,new_rent)
    VALUES ('2026-12-15','2026-12',$1,$2)`, [moveOld, moveNew]);
  await db.query(`INSERT INTO contract_extensions(rent_effective_from,rent_effective_month,old_rent_price,new_rent_price)
    VALUES ($1,'2026-12',$2,$3)`, [effective, renewOld, renewNew]);
  const { rows } = await db.query(`SELECT public.contract_rents_for_month_v1($1,month) AS prices
    FROM unnest(ARRAY['2026-10','2026-11','2026-12','2027-01']) AS month ORDER BY month`, [building]);
  expect(rows.map(r => r.prices)).toEqual([{ [contract]: 3_000_000 }, { [contract]: 3_000_000 }, {}, {}]);
});
