// Đột biến đúng một điều kiện trong định nghĩa đang chạy. Mỗi cặp dùng cùng dữ liệu,
// cùng truy vấn và cùng claim. ROLLBACK cả DDL, kiểm lại định nghĩa sau từng ca.
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { CHU, CTY, CTY_KHAC, GIU_A, GIU_AB, SO_A, SO_B, homNay } from './mot-duong-thu-chi-nen.mjs';
import { page, request, rpc, setup } from './bank-reconcile-fixture.mjs';

let n, t, v, w, payment;
beforeAll(async () => {
  n = await setup();
  v = await n.voucher(123501);
  w = await n.voucher(123502);
  t = await n.tx(123501);
  ({ payment } = await n.mot('SELECT payment_id payment FROM public.income_expenses WHERE id=$1', [v]));
  await n.pair(v, t, 'suggested');
}, 120_000);
afterAll(async () => { await n?.dong(); }, 60_000);

async function mutation({ fn, from, to, prepare, who = CHU, command, read, good, bad }) {
  const client = await n.pool.connect();
  const query = (s, p) => client.query(s, p);
  const definition = async () => (await query(`SELECT pg_get_functiondef(oid) src FROM pg_proc
    WHERE pronamespace='app_private'::regnamespace AND proname=$1`, ['bank_rec_'+fn+'_v1'])).rows[0].src;
  const original = await definition();
  const probe = async () => {
    await query('SAVEPOINT probe');
    try {
      await query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: who, role: 'authenticated' })]);
      if (command) await query('SET LOCAL ROLE authenticated');
      return read((await query(...(command ?? ['SELECT 1']))).rows[0]);
    } catch (e) {
      if (e.code === '42501') return e.code;
      throw e;
    } finally { await query('ROLLBACK TO probe'); }
  };
  try {
    await query('BEGIN');
    expect(original.split(from)).toHaveLength(2);
    if (prepare) await prepare(query);
    expect(await probe()).toEqual(good);
    await query(original.replace(from, () => to));
    expect(await probe()).toEqual(bad);
  } finally {
    await query('ROLLBACK');
    try { expect(await definition()).toBe(original); } finally { client.release(); }
  }
}
const state = row => row.r.data.lines[0].match.state;
const detail = () => rpc('detail', { voucherId: v });

it('O: bỏ đối chiếu công ty nguồn sẽ lọt khoản khác công ty', async () => {
  await mutation({ fn: 'tx', from: 'AND (s.organization_id IS NULL OR s.organization_id=o)', to: '',
    prepare: q => q('UPDATE app_private.bank_event_sources SET organization_id=$1 WHERE id=$2', [CTY_KHAC, n.book.source]),
    command: detail(), read: state, good: 'unavailable', bad: 'suggested' });
});

it('Sổ: bỏ t.book=r.book tạo tranh chấp với khoản của sổ khác trong cùng trang', async () => {
  const other = await n.receive(SO_A);
  await n.tx(123501, { target: other });
  const i = await n.hoaDon(223501);
  await n.v5(i, [['TT', 223501, SO_A]]);
  await mutation({ fn: 'match', from: 't.book=r.book AND ', to: '',
    command: rpc('vouchers', { from: homNay(), to: homNay() }),
    read: row => row.r.data.rows.find(x => x.voucherId === v).state, good: 'suggested', bad: 'review' });
});

it('Cách thu: payment khác tender không được ghép', async () => {
  await mutation({ fn: 'receipts', from: 'p.payment_method=t.payment_method AND ', to: '',
    prepare: async q => {
      await q('SET LOCAL session_replication_role=replica');
      await q("UPDATE public.payments SET payment_method='TT' WHERE id=$1", [payment]);
      await q('SET LOCAL session_replication_role=origin');
    }, command: detail(), read: state, good: 'review', bad: 'suggested' });
});

it('Đảo: bỏ reversed_at của payment làm sống lại cạnh đã đảo', async () => {
  await mutation({ fn: 'receipts', from: 'p.reversed_at IS NULL AND ', to: '',
    prepare: async q => {
      await q('SET LOCAL session_replication_role=replica');
      await q('UPDATE public.payments SET reversed_at=now() WHERE id=$1', [payment]);
      await q('SET LOCAL session_replication_role=origin');
    }, command: rpc('incoming', { ...page, txId: t }), read: row => row.r.data.rows[0].match.state,
    good: 'no_voucher', bad: 'suggested' });
});

it('Quyền sổ: cấp V nhưng không giữ hoặc biết sổ', async () => {
  await n.grant(GIU_A, 'bank_reconcile.view');
  await mutation({ fn: 'access', from: 'app_private.ie_has_cashbook_possession_v1(o,a,m.id)', to: 'true',
    // Cho đọc riêng dòng sổ này ở cả hai nhánh để RLS không che lỗi bỏ kiểm quyền giữ sổ.
    // Quyền đọc mặc định vẫn được thử riêng ở bank-reconcile-sql. ROLLBACK xóa policy.
    prepare: q => q(`CREATE POLICY test_read_book ON public.accounts FOR SELECT TO authenticated
      USING (id='${SO_B}' AND auth.uid()='${GIU_A}')`),
    who: GIU_A, command: detail(), read: state, good: '42501', bad: 'suggested' });
});

it('Quyền phiếu: RLS ẩn phiếu, bỏ lọc sẽ lộ ứng viên ở chiều tiền vào', async () => {
  await mutation({ fn: 'match', from: 's.allowed AND r.id IN (SELECT id FROM visible)', to: 's.allowed',
    prepare: q => q(`CREATE POLICY test_hide ON public.income_expenses AS RESTRICTIVE FOR SELECT TO authenticated USING (id<>'${v}')`),
    command: rpc('incoming', { ...page, txId: t }), read: row => row.r.data.rows[0].match.candidates.map(e => e.voucherId),
    good: [], bad: [v] });
});

it('DENY: bỏ kiểm can_v3 cho phép người đã bị từ chối xem chi tiết', async () => {
  await n.grant(GIU_AB, 'bank_reconcile.view', 'DENY');
  await mutation({ fn: 'can', from: 'app_private.can_v3(k,b,a) AND ', to: '',
    who: GIU_AB, command: detail(), read: state, good: '42501', bad: 'suggested' });
});

it('Bậc ngược: bỏ điều kiện trên nhóm sẽ gợi ý cùng một khoản hai lần', async () => {
  const x = await n.voucher(323508);
  await n.voucher(323508);
  await n.tx(323508);
  await mutation({ fn: 'match', from: ' AND e.gd=1', to: '', command: rpc('detail', { voucherId: x }),
    read: state, good: 'review', bad: 'suggested' });
});

it('Unique nhóm: hai tx và hai phiếu khác nhau, cùng nhóm chỉ mở được một link', async () => {
  const group = randomUUID(), x = await n.tx(423508, { group }), y = await n.tx(423508, { group });
  const u = await n.voucher(423508);
  await n.confirm(u);
  const spare = (await n.detail(u)).link.txId === x ? y : x;
  const client = await n.pool.connect();
  const insert = () => client.query(`INSERT INTO app_private.bank_links(organization_id,tx_id,group_id,voucher_id,
    account_id,snapshot,confirmed_by,request_id,input_hash)
    SELECT organization_id,$1,group_id,$2,account_id,
      jsonb_set(jsonb_set(snapshot,'{tx,id}',to_jsonb($1::uuid)),'{voucher,id}',to_jsonb($2::uuid)),confirmed_by,gen_random_uuid(),input_hash
    FROM app_private.bank_links WHERE voucher_id=$3`, [spare, w, u]);
  try {
    await client.query('BEGIN; SAVEPOINT base');
    await expect(insert()).rejects.toMatchObject({ code: '23505', constraint: 'bank_open_group' });
    await client.query('ROLLBACK TO base; DROP INDEX app_private.bank_open_group');
    expect((await insert()).rowCount).toBe(1);
  } finally { await client.query('ROLLBACK'); client.release(); }
  expect((await n.mot("SELECT to_regclass('app_private.bank_open_group') IS NOT NULL AS ok")).ok).toBe(true);
});


it('Cờ xác nhận: chặn cả người có G khi tính năng ghi đã tắt', async () => {
  const voucher = await n.voucher(523509), tx = await n.tx(523509);
  const m = await n.pair(voucher, tx, 'suggested');
  await mutation({ fn: 'decide', from: 'IF NOT s.confirm_enabled THEN RAISE insufficient_privilege; END IF;', to: '',
    prepare: q => q('UPDATE app_private.bank_settings SET confirm_enabled=false WHERE organization_id=$1', [CTY]),
    command: rpc('confirm', request(voucher, m.candidates[0]), randomUUID()),
    read: row => row.r.data.state, good: '42501', bad: 'linked' });
});

it('Hết hiệu lực: bỏ deleted_at làm nhóm tiền bị giữ sau khi xóa phiếu', async () => {
  const voucher = await n.voucher(623510), tx = await n.tx(623510);
  await n.confirm(voucher);
  await mutation({ fn: 'link_state', from: ' OR v.deleted_at IS NOT NULL', to: '',
    prepare: async q => {
      await q('SET LOCAL session_replication_role=replica');
      await q('UPDATE public.income_expenses SET deleted_at=now() WHERE id=$1', [voucher]);
      await q('SET LOCAL session_replication_role=origin');
    }, command: rpc('incoming', { ...page, txId: tx }), read: row => row.r.data.rows[0].match.state,
    good: 'no_voucher', bad: 'review_held' });
});


it('S1. Chỉ dò tên đại diện sẽ bỏ sót người cùng hợp đồng', async () => {
  const h = await n.hopDong({ roommate: 'Mẫu Như Ý' });
  await n.hoaDon(713501, h);
  const tx = await n.tx(713501, { payer: 'MAU NHU Y' });
  await mutation({ fn: 'hints', from: 'cc.id=ANY(parties)', to: 'cc.id=ANY(parties) AND cc.is_representative',
    command: rpc('incoming', { ...page, txId: tx }), read: row => row.r.data.rows[0].roomHints[0].reason,
    good: 'crm:name_and_due', bad: 'crm:due_only' });
});

it('S1. Đòi có đại diện mới học sẽ mất lịch sử chuyển hộ', async () => {
  const h = await n.hopDong({ representative: false }), v = await n.voucher(713502, h);
  const payer = 'NGUOI CHUYEN HO';
  await n.tx(713502, { payer });
  await n.confirm(v);
  const tx = await n.tx(713503, { payer });
  await mutation({ fn: 'hints', from: 'l.forgotten_at IS NULL', to: 'l.forgotten_at IS NULL AND l.customer_id IS NOT NULL',
    command: rpc('incoming', { ...page, txId: tx }), read: row => row.r.data.rows[0].roomHints.length,
    good: 1, bad: 0 });
});

it('S2. Bỏ che dữ liệu khi chỉ có C làm lộ ID trên sổ chung', async () => {
  const invoice = await n.hoaDon(723501), tx = await n.tx(723501, { payer: 'NGUOI MAU' });
  await mutation({ fn: 'preview_core', from: 'CASE WHEN full_view THEN r.match', to: 'CASE WHEN true THEN r.match',
    command: rpc('preview', n.preview(invoice, 723501)), who: GIU_AB,
    read: row => row.r.data.match.candidates[0].txId, good: undefined, bad: tx });
});

it('S3. Cấm chữ đơn làm mất tên Như Ý', async () => {
  const tx = await n.tx(733501, { payer: 'NHU Y' });
  await mutation({ fn: 'name', from: '( [A-Z]+){1,6}', to: '( [A-Z]{2,}){1,6}',
    command: rpc('incoming', { ...page, txId: tx }), read: row => row.r.data.rows[0].payerName,
    good: 'NHU Y', bad: null });
});
