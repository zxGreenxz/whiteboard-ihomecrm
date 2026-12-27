import { readFileSync } from 'node:fs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { base, bill, building, call, cash, contract, id, openMistake, org, other, owner, paid, room, user } from './mistaken-contract-fixture.mjs';

const read = file => readFileSync(file, 'utf8');
const patch = read('supabase/migrations/20261226144409_chan_khoi_phuc_hop_dong_huy_nham.sql');
const [step] = mauVaCua(patch.replaceAll('\r', ''));
const before = thanHamSong('public.cancel_mistaken_contract_v1', { truoc: '20261226144409' });
const legacy = read('supabase/migrations/20261201230528_chan_xoa_hop_dong_dang_hieu_luc_va_chung_tu.sql');
const schema = read('supabase/baseline/schema.sql');
const policies = ['contracts_update_rbac', 'contracts_select_rbac', 'contracts_insert_rbac', 'contracts_org_boundary']
  .map(name => {
    const start = schema.indexOf('CREATE POLICY ' + name + ' ON public.contracts ');
    if (start < 0) throw new Error('Thiếu policy ' + name);
    return schema.slice(start, schema.indexOf(';', start) + 1);
  }).join('\n');

// Dùng đúng WHEN của chiều xoá. Trigger rút gọn trong fixture cũ chặn cả chiều khôi phục tờ ACTIVE.
// Policy từ baseline. Quyền sửa, lập và phạm vi xem chỉ mô phỏng trên một toà bằng claim mẫu.
const setup = `
  ALTER TABLE contracts ADD contract_file_url text;
  ALTER TABLE invoices ADD created_by uuid;
  DROP TRIGGER soft_delete ON contracts;
  ${legacy.slice(legacy.indexOf('CREATE TRIGGER guard_contract_soft_delete'))}
  CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
  CREATE FUNCTION public.has_full_building_scope() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
  CREATE FUNCTION public.accessible_room_ids() RETURNS SETOF uuid LANGUAGE sql AS $$ SELECT '${room}'::uuid $$;
  CREATE FUNCTION app_private.buildings_for_v3(text) RETURNS uuid[] LANGUAGE sql AS $$
    SELECT CASE WHEN auth.uid()='${user}' AND $1 IN ('contracts.edit','contracts.create')
      THEN ARRAY['${building}'::uuid] ELSE '{}'::uuid[] END $$;
  GRANT USAGE ON SCHEMA app_private,auth TO authenticated;
  GRANT SELECT ON public.rooms TO authenticated;
  GRANT SELECT, INSERT, UPDATE ON public.contracts TO authenticated;
  ALTER TABLE public.contracts ENABLE ROW LEVEL SECURITY;
  ${policies}
`;
const actor = `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${user}'`;
const restore = `UPDATE public.contracts SET deleted_at=NULL WHERE id='${contract}'`;
const denied = { code: '55000', message: 'Hợp đồng đã huỷ vì lập nhầm, không khôi phục được. Hãy lập hợp đồng mới.' };
const create = (key, status) => `INSERT INTO public.contracts(id,organization_id,room_id,user_id,status)
  VALUES ('${key}','${org}','${room}','${user}','${status}')`;
let db, pool, row, close;

beforeAll(async () => {
  ({ db, pool, row, close } = await openMistake());
  await db.query(setup);
}, 90000);
beforeEach(async () => {
  // Hai phiên cần thấy cùng dữ liệu đã commit. Chỉ làm trống bảng giả trong cụm dùng một lần.
  await db.query(`TRUNCATE app_private.mistaken_contract_cancellations, app_private.canonical_write_operations,
    rooms, contracts, organization_memberships, invoices, invoice_items, accounts, income_expenses, income_expense_items,
    asset_handovers, invoice_payment_collections, invoice_payment_tenders, invoice_payment_allocations, events;
    ${base}`);
  await db.query('BEGIN');
});
afterEach(async () => { await db.query('ROLLBACK'); });
afterAll(async () => { await close?.(); });

const state = () => row(`SELECT to_jsonb(c) AS original, (SELECT to_jsonb(r) FROM rooms r) AS room,
  (SELECT to_jsonb(i) FROM invoices i) AS bill, (SELECT to_jsonb(v) FROM income_expenses v) AS voucher,
  (SELECT to_jsonb(a) FROM accounts a) AS book, (SELECT status FROM invoice_payment_collections) AS receipt,
  (SELECT count(*)::int FROM app_private.mistaken_contract_cancellations) AS logs,
  (SELECT count(*)::int FROM app_private.mistaken_contract_gate) AS gates FROM contracts c WHERE id='${contract}'`);

async function cancel() {
  await db.query(paid);
  await db.query(actor);
  const { result } = await row(call());
  expect(result.cancelled).toBe(true);
  await db.query('RESET ROLE');
  const after = await state();
  expect(after).toMatchObject({ original: { status: 'ACTIVE', deleted_at: expect.any(String), deposit_paid: 0 },
    room: { status: 'AVAILABLE' }, bill: { status: 'CANCELLED', paid_amount: 0 }, voucher: { approval_status: 'CANCELLED' },
    book: { balance: 0 }, receipt: 'REVERSED', logs: 1, gates: 0 });
  return after;
}

it.each([
  ['người sửa tại toà', restore, false],
  ['quản trị', restore, true],
  ['lệnh đổi cả số và trạng thái', `UPDATE public.contracts SET deleted_at=NULL,contract_number='HD2',status='EXPIRED' WHERE id='${contract}'`, false],
  ['lệnh đổi cả mã định danh', `UPDATE public.contracts SET deleted_at=NULL,id='${id(85)}' WHERE id='${contract}'`, false],
  ['INSERT ON CONFLICT', create(contract, 'ACTIVE') + ' ON CONFLICT (id) DO UPDATE SET deleted_at=EXCLUDED.deleted_at', false],
])('Chặn khôi phục với %s, không đổi phòng, cọc, hoá đơn hoặc sổ', async (_, statement, admin) => {
  const before = await cancel();
  await db.query('SAVEPOINT attempt; ' + actor);
  if (admin) await db.query(`SET LOCAL request.jwt.claim.sub='${other}'; SET LOCAL test.super_admin='yes'`);
  expect(await row(`SELECT row_security_active('contracts') AS rls, public.is_super_admin() AS admin,
    has_table_privilege('app_private.mistaken_contract_cancellations','SELECT') AS log`))
    .toEqual({ rls: true, admin, log: false });
  await expect(db.query(statement)).rejects.toMatchObject(denied);
  await db.query('ROLLBACK TO attempt');
  expect(await state()).toEqual(before);
});

it('Ký lại cùng phòng vẫn báo đúng lỗi cho tờ cũ trước khi xét trùng phòng', async () => {
  await cancel();
  await db.query(actor);
  await db.query(create(id(87), 'ACTIVE'));
  await db.query('SAVEPOINT attempt');
  await expect(db.query(restore)).rejects.toMatchObject(denied);
  await db.query('ROLLBACK TO attempt');
  expect((await db.query('SELECT id FROM contracts WHERE deleted_at IS NULL')).rows).toEqual([{ id: id(87) }]);
});

it('Đợi phiên huỷ rồi chặn khôi phục bằng vết vừa commit', async () => {
  const peer = await pool.connect();
  try {
    const before = await cancel();
    await peer.query(`BEGIN; SET LOCAL statement_timeout='5s'; ${actor}`);
    // Phiên kia phải thấy hợp đồng cũ để loại trừ việc đang đợi khoá bảng khi gieo dữ liệu.
    const seen = await peer.query('SELECT id FROM contracts WHERE deleted_at IS NULL');
    expect(seen.rows).toEqual([{ id: contract }]);
    const result = peer.query(restore).catch(error => error);
    await expect.poll(async () => {
      const { blocked } = await row(`SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AND EXISTS (
        SELECT FROM pg_locks WHERE pid=$1 AND locktype='transactionid' AND NOT granted) AS blocked`, [peer.processID]);
      return blocked;
    }, { timeout: 3000, interval: 20 }).toBe(true);
    await db.query('COMMIT');
    expect(await result).toMatchObject(denied);
    expect(await state()).toEqual(before);
  } finally {
    await db.query('ROLLBACK');
    await peer.query('ROLLBACK');
    peer.release();
  }
});

it('Không cản ẩn và mở lại hợp đồng cũ không có vết, vẫn chặn xoá ACTIVE', async () => {
  await db.query(actor);
  await db.query(create(id(87), 'TERMINATED'));
  for (const value of ['now()', 'NULL']) {
    expect(await row(`UPDATE contracts SET deleted_at=${value} WHERE id='${id(87)}' RETURNING deleted_at IS NULL AS visible`))
      .toEqual({ visible: value === 'NULL' });
  }
  await expect(db.query(`UPDATE contracts SET deleted_at=now() WHERE id='${contract}'`))
    .rejects.toMatchObject({ code: '55000', message: 'Hợp đồng đang hiệu lực. Hãy xử lý qua luồng trả phòng hoặc thanh lý.' });
});

it('Tờ ACTIVE ẩn không có vết vẫn mở lại được dù tờ khác cùng phòng đã huỷ nhầm', async () => {
  await cancel();
  await db.query(`INSERT INTO contracts(id,organization_id,room_id,user_id,status,deleted_at)
    VALUES ('${id(88)}','${org}','${room}','${user}','ACTIVE',now())`);
  await db.query(actor);
  expect((await db.query(`UPDATE contracts SET deleted_at=NULL WHERE id='${id(88)}'`)).rowCount).toBe(1);
  expect((await db.query('SELECT id FROM contracts WHERE deleted_at IS NULL')).rows).toEqual([{ id: id(88) }]);
});

it('Cho sửa cột khác đúng quyền, ngoài phạm vi sửa không thấy dòng để khôi phục', async () => {
  await cancel();
  await db.query(actor);
  expect(await row(`UPDATE contracts SET contract_number='HD2' WHERE id='${contract}'
    RETURNING contract_number, deleted_at IS NOT NULL AS hidden`)).toEqual({ contract_number: 'HD2', hidden: true });
  await db.query(`SET LOCAL request.jwt.claim.sub='${other}'`);
  expect((await db.query(restore)).rowCount).toBe(0);
});

it('Áp hai lần giữ nguyên định nghĩa, quyền và hai chiều trigger', async () => {
  const metadata = () => row(`SELECT pg_get_functiondef(p.oid) AS body, p.proacl::text AS acl, p.provolatile AS vol,
    p.prosecdef AS definer, p.proconfig AS config, p.proowner AS owner,
    (SELECT bool_or(has_function_privilege(r,p.oid,'EXECUTE')) FROM unnest(ARRAY['anon','authenticated','service_role']) r) AS exposed,
    (SELECT array_agg(pg_get_triggerdef(t.oid) ORDER BY tgname) FROM pg_trigger t WHERE t.tgrelid='contracts'::regclass
      AND t.tgname IN ('guard_contract_soft_delete','guard_mistaken_contract_restore') AND t.tgenabled='O') AS triggers
    FROM pg_proc p WHERE oid='app_private.guard_mistaken_contract_restore_v1()'::regprocedure`);
  const first = await metadata();
  expect(first).toMatchObject({ vol: 'v', definer: true, config: ['search_path=""'], exposed: false });
  expect(first.triggers).toHaveLength(2);
  await db.query(patch);
  expect(await metadata()).toEqual(first);
});

const as = person => db.query(`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${person}'`);
const run = async (preview = false) => (await row(call(preview))).result;

// Gieo từng loại dấu lập ngay trong cụm giả, không tắt chốt bất biến của sổ.
async function creationMark(payload) {
  await db.query('TRUNCATE app_private.canonical_write_operations');
  if (payload) await db.query(`INSERT INTO app_private.canonical_write_operations
    (organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,subject_id,response_payload,completed_at)
    VALUES ($1,'contract.create.v2',$2,$3,'create-key-01',md5('mock'),$4,$5,now())`, [org, room, user, contract, payload]);
}

it.each([
  ['người lập', user, { invoice: null }],
  ['chủ công ty', owner, { invoice: null }],
  ['thiếu khoá invoice', user, {}],
  ['khác tờ đầu', user, { invoice: { id: id(89) } }],
])('Không cho huỷ tờ phát sinh của người khác khi %s', async (_, who, payload) => {
  await creationMark(payload);
  await db.query('UPDATE invoices SET created_by=$1', [other]);
  const initial = await state();
  expect(initial.bill).toMatchObject({ created_by: other, kind: 'MONTHLY', status: 'APPROVED', paid_amount: 0 });
  await db.query('SAVEPOINT preview');
  await as(who);
  const message = 'Kiểm tra hoá đơn phát sinh HD-1 trước.';
  expect((await run(true)).issues).toEqual([message]);
  await expect(run()).rejects.toMatchObject({ code: '55000', message });
  await db.query('ROLLBACK TO preview');
  expect(await state()).toEqual(initial);

  await as(owner);
  const { receipt } = await row(`SELECT public.cancel_invoice_with_credit_v1('${bill}','direct-cancel-01') AS receipt`);
  expect(receipt.invoice.status).toBe('CANCELLED');
  await as(who);
  expect(await run(true)).toMatchObject({ issues: [], invoices: [] });
  expect((await run()).cancelled).toBe(true);
  await db.query('RESET ROLE');
  expect(await state()).toMatchObject({ bill: { status: 'CANCELLED' }, logs: 1, gates: 0 });
});

it('Có dấu lập không kèm tờ đầu và không có hoá đơn vẫn huỷ được', async () => {
  await creationMark({ invoice: null });
  await db.query('DELETE FROM invoice_items; DELETE FROM invoices');
  await as(user);
  expect(await run(true)).toMatchObject({ issues: [], invoices: [] });
  expect((await run()).cancelled).toBe(true);
  await db.query('RESET ROLE');
  expect(await state()).toMatchObject({ original: { deleted_at: expect.any(String) }, bill: null, logs: 1 });
});

it('Thiếu dấu lập, chỉ chủ được huỷ theo một tờ tháng chưa thu', async () => {
  await creationMark(null);
  await as(user);
  await db.query('SAVEPOINT denied');
  await expect(run()).rejects.toMatchObject({ code: '42501' });
  await db.query('ROLLBACK TO denied');
  await as(owner);
  expect(await run(true)).toMatchObject({ issues: [], invoices: ['HD-1'] });
  expect((await run()).cancelled).toBe(true);
  await db.query('RESET ROLE');
  expect(await state()).toMatchObject({ bill: { status: 'CANCELLED' }, logs: 1, gates: 0 });
});

const fingerprint = () => row(`SELECT md5(replace(prosrc,chr(13),'')) AS hash, proacl::text AS acl, oid,
  proconfig AS config, proowner AS owner, proisstrict AS strict, prosecdef AS definer, provolatile AS vol
  FROM pg_proc WHERE oid='public.cancel_mistaken_contract_v1(uuid,timestamptz,text,text,boolean)'::regprocedure`);

it('Đúng thân hàm sau khoá phòng, vá hai lượt không đổi quyền hay cấu hình', async () => {
  await db.query(before.sql);
  const initial = await fingerprint();
  expect(initial.hash).toBe('48c007d2fa4f3cc53b7aa6330122fa5f');
  expect(step.md5Cu).toBe(initial.hash);
  for (let n = 0; n < 2; n++) {
    await db.query(patch);
    expect(await fingerprint()).toEqual({ ...initial, hash: step.md5Moi });
  }
});

it('Dừng nếu thân hàm huỷ đã đổi', async () => {
  await db.query(before.sql.replace(before.than, () => before.than + '\n'));
  await expect(db.query(patch)).rejects.toMatchObject({ code: '55000' });
});

const hidden = id(92);
const addExpense = async () => {
  await db.query(`INSERT INTO accounts(id,organization_id,name,balance) VALUES ('${id(91)}','${org}','Sổ chi thử',100);
    INSERT INTO public.income_expenses(id,organization_id,contract_id,room_id,building_id,user_id,account_id,total_amount,
      code,type,posting_status)
    VALUES ('${hidden}','${org}','${contract}','${room}','${building}','${other}','${id(91)}',123456,'PC-MAU','EXPENSE','POSTED');
    INSERT INTO income_expense_items VALUES ('${hidden}','PNL');`);
};
const expenseState = () => row(`SELECT to_jsonb(v) AS expense, to_jsonb(a) AS account
  FROM income_expenses v JOIN accounts a ON a.id=v.account_id WHERE v.id='${hidden}'`);

const hide = voucher => db.query(`SET LOCAL test.hidden='${voucher}'`);
const visibleFee = { code: 'PC-MAU', amount: 123456, book: 'Sổ chi thử', kind: 'KEEP_EXPENSE' };
const plain = { code: 'PT-KY', amount: 2800000, book: 'Sổ cọc', kind: 'CANCEL' };
const secret = /PC-MAU|123456|Sổ chi thử/;
const expectSafe = response => {
  expect(JSON.stringify(response)).not.toMatch(secret);
  expect(response).toMatchObject({ contract_id: contract, signed_draft: false, invoices: ['HD-1'] });
  expect(Array.isArray(response.actions)).toBe(true);
  expect(Array.isArray(response.issues)).toBe(true);
};
const receiptShape = { contract_id: contract, cancelled: true, reserved: false, signed_draft: false, issues: [], invoices: ['HD-1'] };


it('Phiếu chi ngoài quyền không lộ lúc xem, ghi và đọc lại, phiếu và sổ giữ nguyên', async () => {
  await addExpense();
  const saved = await expenseState();
  await as(user);
  expect((await run(true)).actions).toEqual([plain, visibleFee]);
  await hide(hidden);
  const sample = await run(true);
  expectSafe(sample);
  expect(sample).toMatchObject({ cancelled: false, issues: [], actions: [plain] });
  const result = await run();
  expect(result).toMatchObject({ ...receiptShape, actions: [plain] });
  expectSafe(result);
  expect(await run()).toEqual(result);
  await hide('');
  expect(await run()).toEqual(result);
  await db.query('RESET ROLE');
  expect(await expenseState()).toEqual(saved);
  expect(await row('SELECT count(*)::int AS n FROM app_private.mistaken_contract_cancellations')).toEqual({ n: 1 });
});

it('Vẫn báo giữ phiếu chi người khác lập khi người huỷ được phép xem', async () => {
  await addExpense();
  const saved = await expenseState();
  await as(user);
  expect((await run(true)).actions).toEqual([plain, visibleFee]);
  const result = await run();
  expect(result).toMatchObject({ ...receiptShape, actions: [plain, visibleFee] });
  expect(await run()).toEqual(result);
  await db.query('RESET ROLE');
  expect(await expenseState()).toEqual(saved);
});

it.each([
  ['hoàn cọc', "UPDATE income_expense_items SET accounting_class='DEPOSIT' WHERE income_expense_id=$1"],
  ['hệ thống', "UPDATE income_expenses SET system_source='rent.support' WHERE id=$1"],
  ['hoa hồng', "UPDATE income_expenses SET commission_kind='sale' WHERE id=$1"],
])('Phiếu %s ngoài quyền vẫn chặn, chỉ nêu một lý do đã che', async (_, sql) => {
  await addExpense();
  await db.query(sql, [hidden]);
  const saved = await expenseState();
  await as(user);
  const visible = await run(true);
  expect(visible.issues).toHaveLength(1);
  expect(visible.issues[0]).toContain(visibleFee.code);
  await hide(hidden);
  const sample = await run(true);
  expectSafe(sample);
  expect(sample.issues).toEqual([visible.issues[0].replace(visibleFee.code, '(ngoài quyền xem)')]);
  await db.query('SAVEPOINT rejected');
  await expect(run()).rejects.toMatchObject({ code: '55000', message: sample.issues[0] });
  await db.query('ROLLBACK TO rejected; RESET ROLE');
  expect(await expenseState()).toEqual(saved);
  expect(await row('SELECT count(*)::int AS n FROM app_private.mistaken_contract_cancellations')).toEqual({ n: 0 });
});

it('Cọc của hợp đồng ngoài quyền xem vẫn báo số và sổ sẽ trừ, chỉ che mã', async () => {
  await as(user);
  await hide(cash);
  const expected = [{ ...plain, code: '(ngoài quyền xem)' }];
  expect((await run(true)).actions).toEqual(expected);
  expect(await run()).toMatchObject({ ...receiptShape, actions: expected });
});
