import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { thanHamSong } from '../../scripts/lib/than-ham-song.mjs';
import { invoiceSetup, uid, BUILDING, ROOM, ORG, USER, M1, M5 } from './invoice-write-fixture.mjs';

const files = readdirSync('supabase/migrations').filter(name => name.endsWith('_meter_reading_effective_order_v1.sql'));
assert.equal(files.length, 1);
const patch = readFileSync(`supabase/migrations/${files[0]}`, 'utf8').replaceAll('\r', '');
const before = name => thanHamSong(`public.${name}`, { truoc: files[0] }).sql;

// invoiceSetup có sẵn trigger, CHECK, kế hoạch và hàm ghi thật. Bổ sung 4 định nghĩa cũ
// từ migration để kiểm cả thứ tự lẫn chốt md5. Các quyền/tiện ích riêng Copilot là giả lập.
const originalView = readFileSync('supabase/migrations/20250130000002_meter_reading_views.sql', 'utf8')
  .match(/CREATE OR REPLACE VIEW meters_with_latest_reading AS[\s\S]*?;/)[0];
const support = `
  ALTER TABLE public.meters ADD COLUMN installation_date date, ADD COLUMN location_note text,
    ADD COLUMN manufacturer text, ADD COLUMN model text, ADD COLUMN serial_number text,
    ADD COLUMN notes text, ADD COLUMN updated_at timestamptz;
  ALTER TABLE public.services ADD COLUMN name text;
  ${originalView}
  ALTER VIEW public.meters_with_latest_reading SET (security_invoker=true);
  GRANT SELECT ON public.meters_with_latest_reading TO authenticated;
  ALTER TABLE public.meter_readings ALTER COLUMN created_at SET DEFAULT '2027-02-14 12:00+07'::timestamptz;
  CREATE DOMAIN public.meter_type AS text;
  CREATE FUNCTION public.can_access_org_entity(text,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
  CREATE TABLE app_private.copilot_write_confirmations(id uuid DEFAULT gen_random_uuid(), nonce_digest bytea,
    user_id uuid, organization_id uuid, tool text, payload_hash bytea, permission_key text, expires_at timestamptz, consumed_at timestamptz);
  CREATE TABLE public.ai_write_audit(id uuid DEFAULT gen_random_uuid(),user_id uuid,tool text,idempotency_key text,
    entity_table text,entity_id uuid,payload jsonb,organization_id uuid);
  CREATE FUNCTION app_private.copilot_action_gate_v1(text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
  CREATE FUNCTION app_private.copilot_payload_hash_v1(jsonb) RETURNS bytea LANGUAGE sql AS $$ SELECT convert_to($1::text,'UTF8') $$;
  CREATE FUNCTION extensions.gen_random_bytes(int) RETURNS bytea LANGUAGE sql AS $$ SELECT decode(repeat('01',$1),'hex') $$;
  CREATE FUNCTION extensions.digest(bytea,text) RETURNS bytea LANGUAGE sql AS $$ SELECT sha256($1) $$;
  CREATE TABLE public.fixture_meter_events(event jsonb);
  CREATE FUNCTION app_private.copilot_ledger_append_v1(jsonb) RETURNS uuid LANGUAGE sql AS $$
    INSERT INTO public.fixture_meter_events VALUES ($1) RETURNING gen_random_uuid() $$;
  CREATE FUNCTION public.create_meter_reading_v1(uuid,date,numeric,text,text) RETURNS public.meter_readings LANGUAGE sql AS $$
    INSERT INTO public.meter_readings(user_id,organization_id,meter_id,reading_date,current_reading,status)
    VALUES(auth.uid(),'${ORG}',$1,$2,$3,'APPROVED') RETURNING * $$;
  ${before('get_meters_without_readings')}
  ${before('meters_list_v1')}
  ${before('copilot_preview_meter_reading_v1')}
  ${before('copilot_execute_meter_reading_v1')}
  GRANT EXECUTE ON FUNCTION public.meters_list_v1(uuid,uuid[],text,uuid),
    public.get_meters_without_readings(uuid,uuid,uuid,text,text),public.copilot_preview_meter_reading_v1(uuid,jsonb),
    public.copilot_execute_meter_reading_v1(text,jsonb) TO authenticated;`;

test('số đầu theo ngày ghi thật của đồng hồ', { timeout: 120000 }, async t => {
  const { db, call, rollbackCase } = await invoiceSetup(t, { l8: true });
  await db.exec(support);
  const plan = (meter = M1, value = 1600, replace = false) => call(
    "SELECT public.meter_readings_plan_v1($1,'2027-02-14',$2::jsonb,$3)#>'{rows,0}' result",
    [BUILDING, JSON.stringify([{ meterId: meter, value }]), replace]);
  const write = () => call("SELECT public.record_meter_readings_v2($1,'2027-02-14',$2::jsonb,false,'order-001') result",
    [BUILDING, JSON.stringify([{ meterId: M1, value: 1600 }])]);
  const seed = (date, time, value, { meter = M1, n = value, code = null, status = 'APPROVED', deleted = false } = {}) =>
    db.query(`INSERT INTO public.meter_readings(id,meter_id,organization_id,reading_code,reading_date,created_at,current_reading,status,deleted_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $9 THEN now() END)`, [uid(n), meter, ORG, code, date, time, value, status, deleted]);
  const web = () => db.query(`SELECT jsonb_build_array(latest_reading,latest_reading_date) result
    FROM public.meters_with_latest_reading WHERE id=$1`, [M1]).then(q => q.rows[0].result);
  const early = () => seed('2027-01-31','2026-12-30 09:00+07',1330);
  const checkout = () => seed('2027-01-17','2027-01-17 16:00+07',1470,{ code: 'TLY_A' });

  await early();
  await checkout();
  assert.equal((await plan()).previous, 1330, 'tái hiện lỗi cũ');
  assert.deepEqual(await web(), [1330,'2027-01-31']);
  await db.exec(patch);
  await db.exec(patch);

  await t.test('đổi khách: kế hoạch, danh sách, mẫu ghi, trigger và lần ghi lặp lại', () => rollbackCase(async () => {
    const row = await plan();
    assert.deepEqual([row.previous, row.approvedStart, row.consumption], [1470,1470,130], 'số chốt trả phòng');
    assert.equal((await plan(M1, 1469)).status, 'lower_than_previous');
    assert.equal((await plan(M1, 1470)).status, 'ok');
    const list = await call(`SELECT jsonb_build_array(latest_reading,latest_reading_date) result
      FROM public.meters_list_v1($1,ARRAY[$2::uuid],NULL,$3)`, [ORG, BUILDING, ROOM]);
    const form = await call(`SELECT jsonb_build_array(last_reading,last_reading_date) result
      FROM public.get_meters_without_readings($1,$2,$3,NULL,'2027-02')`, [USER, BUILDING, ROOM]);
    assert.deepEqual(list, [1470,'2027-01-17']);
    assert.deepEqual(form, list);
    assert.deepEqual(await web(), list, 'trang Công tơ cùng mốc với bot và mẫu Ghi chỉ số');
    await db.exec('SAVEPOINT low_reading');
    await assert.rejects(seed('2027-02-14','2027-02-14 08:00+07',1469), e => e.code === '23514');
    await db.exec('ROLLBACK TO low_reading');
    const saved = await write();
    assert.deepEqual([saved.created[0].previous, saved.created[0].consumption], [1470,130]);
    assert.deepEqual(await write(), saved);
    const replacement = await plan(M1, 1610, true);
    assert.deepEqual([replacement.status, replacement.previous, replacement.approvedStart], ['replace',1470,1470]);
  }));

  await t.test('không đổi khách: giữ mốc tháng mới nhất, kể cả khi hoá đơn đã huỷ', () => rollbackCase(async () => {
    await seed('2027-01-31','2026-12-30 07:30+07',2300,{ meter: M5 });
    await seed('2027-02-28','2027-01-31 07:30+07',2390,{ meter: M5 });
    const invoice = await db.query(`UPDATE public.invoices SET status='CANCELLED',billing_month='2027-02'
      WHERE room_id=(SELECT room_id FROM public.meters WHERE id=$1) RETURNING id`, [M5]);
    assert.equal(invoice.rows.length, 1);
    await db.query(`INSERT INTO public.invoice_items(invoice_id,type,current_reading,previous_reading)
      VALUES($1,'SERVICE',2390,2300)`, [invoice.rows[0].id]);
    const row = await plan(M5, 2390);
    assert.deepEqual([row.previous, row.approvedStart, row.consumption], [2390,2390,0]);
  }));

  await t.test('trợ lý xem trước, ghi và lưu đúng mốc trước khi ghi', () => rollbackCase(async () => {
    const preview = await call('SELECT public.copilot_preview_meter_reading_v1($1,$2::jsonb) result',
      [ORG, JSON.stringify({ meter_id: M1, reading_date: '2027-02-14', current_reading: 1600 })]);
    assert.deepEqual([preview.preview.chi_so_truoc, preview.preview.tieu_thu], [1470,130]);
    const saved = await call('SELECT public.copilot_execute_meter_reading_v1($1,$2::jsonb) result',
      [preview.confirmation_nonce, JSON.stringify(preview.canonical)]);
    const audit = await db.query(`SELECT mr.previous_reading::int AS previous,
      event->>'before_digest' = encode(extensions.digest(convert_to(to_jsonb(start_row)::text,'UTF8'),'sha256'),'hex') AS matched
      FROM public.fixture_meter_events CROSS JOIN public.meter_readings start_row CROSS JOIN public.meter_readings mr
      WHERE start_row.reading_code='TLY_A' AND mr.id=$1`, [saved.entity_id]);
    assert.deepEqual(audit.rows, [{ previous: 1470, matched: true }]);
  }));

  await t.test('số ghi muộn hơn cùng ngày thắng ngày cuối kỳ, cùng thời điểm thì xét id', () => rollbackCase(async () => {
    await seed('2027-01-31','2027-01-20 09:00+07',1500);
    await seed('2027-01-20','2027-01-20 17:00+07',1505,{ code: 'TLY_B' });
    assert.equal((await plan()).previous, 1505);
    await seed('2027-01-21','2027-01-21 09:00+07',1510,{ n: 2001 });
    await seed('2027-01-31','2027-01-21 09:00+07',1515,{ n: 2002 });
    assert.equal((await plan()).previous, 1515, 'chọn id lớn hơn khi trùng thời gian');
    assert.deepEqual(await web(), [1515,'2027-01-31']);
  }));

  await t.test('00:30 giờ Việt Nam và dòng ghi bù ngày cũ', () => rollbackCase(async () => {
    await seed('2027-01-31','2027-01-19 17:30+00',1510);
    await seed('2027-01-19','2027-01-21 08:00+07',1520);
    assert.equal((await plan()).previous, 1510);
  }));

  await t.test('không đổi bộ lọc duyệt, bỏ qua dòng đã xoá, giữ số đầu khi chưa ghi', () => rollbackCase(async () => {
    const first = await plan(M5, 2300);
    assert.deepEqual([first.previous, first.approvedStart], [2210, undefined]);
    await seed('2027-01-21','2027-01-21 12:00+07',1530,{ status: 'UNAPPROVED' });
    await seed('2027-01-22','2027-01-22 12:00+07',1540,{ deleted: true });
    const row = await plan();
    assert.deepEqual([row.previous, row.approvedStart], [1530,1470]);
    assert.equal((await write()).created[0].previous, 1530);
  }));

  await t.test('trang Công tơ vẫn đọc theo quyền người xem', async () => {
    const { rows } = await db.query(`SELECT reloptions, has_table_privilege('authenticated',oid,'SELECT') allowed
      FROM pg_class WHERE oid='public.meters_with_latest_reading'::regclass`);
    assert.deepEqual(rows, [{ reloptions: ['security_invoker=true'], allowed: true }]);
  });

  await t.test('dừng khi định nghĩa view thay đổi', () => rollbackCase(async () => {
    await db.exec(originalView.replace('COUNT(*)', 'COUNT(id)'));
    await assert.rejects(db.exec(patch), e => e.code === '55000' && e.message.includes('meters_with_latest_reading'));
  }));

  await t.test('thân hàm ngoài hai bản đã so phải dừng', () => rollbackCase(async () => {
    await db.exec('CREATE OR REPLACE FUNCTION public.auto_populate_previous_reading() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$');
    await assert.rejects(db.exec(patch), e => e.code === '55000' && e.message.includes('auto_populate_previous_reading'));
  }));
});
