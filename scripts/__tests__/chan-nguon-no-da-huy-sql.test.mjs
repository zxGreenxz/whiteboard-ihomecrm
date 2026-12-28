// PostgreSQL riêng, hai giao dịch thật, chỉ dùng hợp đồng và hoá đơn tự tạo.
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { installUpdateInvoice } from '../lib/room-transfer-invoice-writers.mjs';
import { installStatements } from '../lib/room-transfer-test-fixture.mjs';
import { CTE_STABLE_FN_LOCKS } from '../lib/stable-fn-locks-sql.mjs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_A, TOA, homNay, id, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

const file = readdirSync('supabase/migrations').find(f => f.endsWith('_chan_nguon_no_da_huy.sql'));
const migration = readFileSync('supabase/migrations/' + file, 'utf8');
const guard = 'app_private.assert_previous_debt_sources_v1';
const room = id(62);
const rent = 700_000;
let n;

beforeAll(async () => {
  n = await moNen({
    // Hàm có tiền dư kéo theo cả lõi và chữ ký create_invoice_v1 tạo bằng SQL động.
    goc: ['public.create_invoice_with_credit_v1', 'public.cancel_invoice_with_credit_v1',
      'app_private.can_edit_invoice_building_v1', 'app_private.meter_capture_assert_invoice_facts_v1'],
    trigger: ['generate_invoice_number_v2_trigger', 'meter_capture_invoice_items_consistent',
      'guard_transfer_electric_item', 'guard_invoice_debt', 'invoice_cancel_carried_debt_guard'],
  });
  const query = sql => n.pool.query(sql);
  await installStatements({ exec: query }, '20260930065906_invoice_rent_support_claims', [
    'CREATE TABLE IF NOT EXISTS app_private.rent_support_invoice_update_requests (',
  ]);
  await installUpdateInvoice({ exec: query, query });

  // Nạp thân trước bản vá rồi chạy nguyên tệp hai lượt. Giữ nguyên quyền gọi hàm nội bộ.
  await query(thanHamSong(guard, { truoc: file }).sql);
  await query(`REVOKE ALL ON FUNCTION ${guard}(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role`);
  const definition = () => n.mot(`SELECT proowner,proconfig,proacl,prosecdef,provolatile,md5(prosrc) body
    FROM pg_proc WHERE oid='${guard}'::regproc`);
  const before = await definition();
  const [patch] = mauVaCua(migration.replaceAll('\r', ''));
  expect(before).toMatchObject({ body: patch.md5Cu, provolatile: 'v' });
  for (let i = 0; i < 2; i++) {
    await query(migration);
    expect(await definition()).toEqual({ ...before, body: patch.md5Moi });
  }

  await query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,'invoices',split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,BUILDING}','{}'
        FROM unnest(ARRAY['invoices.create','invoices.edit','invoices.cancel','invoices.delete']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,key,'ALLOW' FROM unnest(ARRAY['${id(1001)}','${id(1021)}']::uuid[]) r,
        public.permission_definitions WHERE resource='invoices';
    INSERT INTO public.organization_invoice_settings(organization_id,auto_approve_invoice) VALUES('${CTY}',false);
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount)
      VALUES('${room}','${CTY}','${TOA}','Phòng thử',${rent},0);
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu'
        FROM unnest(ARRAY['invoice.create.v1','invoice.cancel.v1']) k;
  `);
}, 120_000);
afterAll(async () => { await n?.dong(); }, 60_000);

it('mọi hàm dẫn tới khoá nguồn nợ đều cho phép ghi', async () => {
  const { rows } = await n.pool.query(`${CTE_STABLE_FN_LOCKS}
    SELECT DISTINCT f.nm, f.vol FROM closure c JOIN fns f USING (oid)
    WHERE c.via='assert_previous_debt_sources_v1'`);
  expect(rows.map(row => row.nm)).toEqual(expect.arrayContaining(['create_invoice_v1', 'update_invoice_v1']));
  expect(rows.filter(row => row.vol !== 'v')).toEqual([]);
});

it('bản vá dừng nếu hàm đã bị đổi thân hoặc bị khai báo STABLE', async () => {
  const c = await n.pool.connect();
  try {
    const { sql, than } = thanHamSong(guard, { truoc: file });
    await c.query('BEGIN');
    await c.query(sql.replace(than, () => than + ' '));
    await expect(c.query(migration)).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('thân hàm đã đổi') });
    await c.query('ROLLBACK');
    await c.query('BEGIN');
    await c.query(`ALTER FUNCTION ${guard}(uuid,uuid,uuid,jsonb) STABLE`);
    await expect(c.query(migration)).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('VOLATILE') });
  } finally { await c.query('ROLLBACK'); c.release(); }
});

let index = 0;
async function fixture() {
  const contract = id(6000 + ++index), source = id(7000 + index);
  await n.pool.query(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price)
    VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8)`, [contract, CTY, CHU, room, 'debt' + index, homNay(-90), homNay(300), rent]);
  await n.pool.query(`INSERT INTO public.invoices(id,organization_id,user_id,contract_id,building_id,room_id,billing_month,
      issue_date,due_date,invoice_number,status,subtotal,total_amount,paid_amount,kind)
    VALUES($1,$2,$3,$4,$5,$6,'2026-11',$7,$7,$8,'APPROVED',$9,$9,0,'MONTHLY')`,
    [source, CTY, CHU, contract, TOA, room, homNay(-30), 'HD-X-' + index, rent]);
  await n.pool.query(`INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,amount,unit_price,
    quantity,coefficient,accounting_class) VALUES($1,$2,'RENT','Tiền phòng cũ',$3,$3,1,1,'REVENUE')`, [source, CTY, rent]);
  return { contract, source };
}

const items = amount => JSON.stringify([{ type: 'RENT', description: 'Tiền phòng thử', amount, unit_price: amount,
  quantity: 1, coefficient: 1, accounting_class: 'REVENUE' }]);
const sources = source => source ? [{ type: 'invoice', id: source, amount: rent }] : [];
const create = ({ contract, source }) => [`SELECT public.create_invoice_v1(
  $1,$2,$3,'2026-12',$4,$4,'MONTHLY',$5,0,$6,$7,$8::jsonb,$9,p_previous_debt_sources=>$10::jsonb) r`,
  [contract, TOA, room, homNay(), rent, source ? 2 * rent : rent, source ? rent : 0, items(rent), maBam(), JSON.stringify(sources(source))]];

const update = ({ contract, source }, invoice) => [`SELECT to_jsonb(public.update_invoice_v1(
  $1,$2,$3,$4,'2026-12',$5,$5,$6,0,$7,$8,$9::jsonb,p_previous_debt_sources=>$10::jsonb)) r`,
  [invoice, contract, TOA, room, homNay(), rent + 1000, 2 * rent + 1000, rent, items(rent + 1000), JSON.stringify(sources(source))]];
const invoices = async contract => (await n.pool.query(`SELECT status, previous_debt::int debt,
  previous_debt_sources sources, total_amount::int total FROM public.invoices WHERE contract_id=$1 ORDER BY billing_month`,
  [contract])).rows;
const original = { status: 'APPROVED', debt: 0, sources: [], total: rent };
const cancelled = {
  code: 'PT409', hint: 'job_rule:invoice_debt_source_cancelled',
  message: 'Hoá đơn tháng 2026-11 đã huỷ. Tải lại trang rồi lập lại hoá đơn.',
};

// Đo cả qua hai RPC của web và qua lệnh chỉ đổi status. Ở lệnh thứ hai, khoá
// hợp đồng và FOR UPDATE bên trong RPC huỷ không che được lỗi dùng FOR KEY SHARE.
const cancelRpc = source => ['SELECT public.cancel_invoice_with_credit_v1($1,$2) r', [source, maBam()]];
const cancelStatus = source => ["UPDATE public.invoices SET status='CANCELLED' WHERE id=$1", [source]];
const paths = [['RPC', cancelRpc], ['UPDATE status', cancelStatus]];

async function login(client, user) {
  await client.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, role: 'authenticated' })]);
  await client.query('SET LOCAL ROLE authenticated');
}
async function twoTransactions(cancel, run) {
  const a = await n.pool.connect(), b = await n.pool.connect();
  try {
    await a.query('BEGIN');
    await login(a, CHU);
    await b.query('BEGIN');
    if (cancel === cancelRpc) await login(b, GIU_A);
    await run(a, b);
  } finally {
    await Promise.all([a.query('ROLLBACK'), b.query('ROLLBACK')]);
    a.release();
    b.release();
  }
}

// Chỉ cho phiên đi trước chốt khi chính nó đang giữ phiên kia. Nếu lệnh thứ hai
// chạy xong trước mốc này, kể cả lỗi PT409, phép thử chưa chứng minh được khoá.
async function afterBlock(holder, waiter, command) {
  let finished = false;
  const pending = waiter.query(...command).then(result => ({ result }), error => ({ error }))
    .finally(() => { finished = true; });
  for (let i = 0; i < 500 && !finished; i++) {
    const { rows: [row] } = await holder.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) blocked', [waiter.processID]);
    if (row.blocked) {
      await holder.query('COMMIT');
      const { result, error } = await pending;
      if (error) throw error;
      return result;
    }
    await delay(5);
  }
  throw new Error('Không chờ khoá hoá đơn nguồn X');
}

it.each(paths)('%s huỷ X trước, lập Y chờ X rồi từ chối ghi nợ đã huỷ', async (_, cancel) => {
  const pair = await fixture();
  await twoTransactions(cancel, async (a, b) => {
    expect((await b.query(...cancel(pair.source))).rowCount).toBe(1);
    await expect(afterBlock(b, a, create(pair))).rejects.toMatchObject(cancelled);
  });
  expect(await invoices(pair.contract)).toEqual([{ ...original, status: 'CANCELLED' }]);
});

it.each(paths)('lưu Y trước, %s huỷ X chờ Y rồi bị chặn khi chốt vì Y nháp đã mang nợ', async (_, cancel) => {
  const pair = await fixture();
  await twoTransactions(cancel, async (a, b) => {
    const { rows: [{ r }] } = await a.query(...create(pair));
    expect(r.status).toBe('DRAFT');
    expect((await afterBlock(a, b, cancel(pair.source))).rowCount).toBe(1);
    await expect(b.query('COMMIT')).rejects.toMatchObject({
      code: 'PT409', hint: 'job_rule:invoice_debt_carried',
      message: `Nợ của hoá đơn này đã chuyển sang hoá đơn ${r.invoice_number} tháng 2026-12. Huỷ hoá đơn đó trước.`,
    });
  });
  expect(await invoices(pair.contract)).toEqual([original, {
    status: 'DRAFT', debt: rent, sources: sources(pair.source), total: 2 * rent,
  }]);
});

it('sửa tiền phòng trên nháp Y giữ nguyên nợ và nguồn X hợp lệ', async () => {
  const pair = await fixture();
  const { ok } = await n.bam(CHU, create(pair));
  const result = await n.bam(CHU, update(pair, ok.invoice_id));
  expect(result).toMatchObject({ ok: { id: ok.invoice_id, status: 'DRAFT' } });
  expect(await invoices(pair.contract)).toEqual([original, {
    status: 'DRAFT', debt: rent, sources: sources(pair.source), total: 2 * rent + 1000,
  }]);
});

it('lập Y không có nợ, huỷ X qua RPC, sửa Y bằng dữ liệu cũ không thêm lại được nợ X', async () => {
  const pair = await fixture();
  const { ok } = await n.bam(CHU, create({ contract: pair.contract }));
  expect(ok.status).toBe('DRAFT');
  const result = await n.bam(GIU_A, cancelRpc(pair.source));
  expect(result).toMatchObject({ ok: { invoice: { status: 'CANCELLED' } } });
  const stale = await n.bam(CHU, update(pair, ok.invoice_id));
  expect(stale).toEqual({ ma: cancelled.code, loi: cancelled.message });
  expect(await invoices(pair.contract)).toEqual([
    { ...original, status: 'CANCELLED' }, { ...original, status: 'DRAFT' },
  ]);
});

it('không tiết lộ tháng đã huỷ của nguồn khác hợp đồng', async () => {
  const { source } = await fixture();
  const { contract } = await fixture();
  await n.pool.query(...cancelStatus(source));
  expect(await n.bam(CHU, create({ contract, source }))).toEqual({
    ma: '42501', loi: 'Nguồn nợ cũ không thuộc hợp đồng của hoá đơn này',
  });
  expect(await invoices(contract)).toEqual([original]);
});
