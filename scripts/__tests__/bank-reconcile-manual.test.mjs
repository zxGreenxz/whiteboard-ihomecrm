import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { admin, receiveSetup } from './bank-reconcile-receive-fixture.mjs';
import { CHU, CTY, CTY_KHAC, homNay, SO_A, SO_B, SO_KHAC } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 45000 });
let n;
beforeAll(async () => {
  n = await receiveSetup();
}, 120000);
afterAll(async () => { await n?.dong(); }, 60000);

const manual = sourceId => ({
  action: 'manual', orgId: CTY, sourceId, accountId: SO_B, rev: 0,
  reason: 'verified', singleAccount: true, from: homNay(),
});
const command = (x, q = randomUUID()) => ['SELECT public.bank_rec_map_v1($1,$2) r', [q, x]];
const pending = { accountId: SO_B, observationId: null, senderRule: '@manual', singleAccount: true };
const ledger = () => n.mot(`SELECT (SELECT count(*) FROM public.income_expenses) AS vouchers,
  (SELECT count(*) FROM public.income_expense_posting_lines) AS lines,
  (SELECT count(*) FROM app_private.bank_links) AS links`);

// Lượt đầu nhận diện tài khoản. Lượt sau xử lý tin bằng ánh xạ vừa xác minh.
async function processInbox() {
  await n.drain();
  await n.drain();
  expect(await n.drain()).toBe(0);
}

it('Có thể chọn sổ khi chưa có tin, gửi lại cùng mã không tạo liên kết thứ hai', async () => {
  const { sourceId } = await n.source();
  const data = await n.sources({ sourceId });
  expect(data.rows).toEqual([]);
  expect(data.books).toContainEqual({ accountId: SO_B, label: 'Sổ B', k: 0 });
  expect(data.books.map(b => b.accountId)).not.toContain(SO_KHAC);
  const x = manual(sourceId), q = randomUUID();
  const saved = await n.map(x, q);
  expect(saved).toMatchObject({ replayed: false, mappingId: expect.any(String), receiverId: expect.any(String) });
  expect(await n.map(x, q)).toEqual({ ...saved, replayed: true });
  expect(await n.bam(admin, command({ ...x, accountId: SO_A }, q))).toMatchObject({ ma: 'PT409' });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([{ ...pending, sourceId, mappingId: saved.mappingId }]);
  expect((await n.sources({ sourceId, catalogOrgId: CTY_KHAC })).mappings).toEqual([]);
});

it('Hai yêu cầu ghép một nguồn cùng lúc chỉ giữ được một lựa chọn', async () => {
  const { sourceId } = await n.source();
  const results = await n.cungLuc(
    ["SELECT pg_advisory_xact_lock(hashtextextended('bank_rec_map_v1',0))"],
    [SO_A, SO_B].map(accountId => [admin, command({ ...manual(sourceId), accountId })]),
  );
  expect(results.filter(r => r.ok?.ok)).toHaveLength(1);
  expect(results.filter(r => r.ma === 'PT409')).toHaveLength(1);
  expect((await n.sources({ sourceId })).mappings).toHaveLength(1);
});

it('Chặn sai quyền, khác công ty, nguồn tắt và thiếu xác nhận một tài khoản', async () => {
  const { sourceId } = await n.source();
  const other = await n.source('gmail', CTY_KHAC);
  const x = manual(sourceId);
  expect(await n.bam(CHU, command(x))).toMatchObject({ ma: '42501' });
  expect(await n.bam(admin, command({ ...x, accountId: SO_KHAC }))).toMatchObject({ ma: '42501' });
  expect(await n.bam(admin, command(manual(other.sourceId)))).toMatchObject({ ma: '42501' });
  for (const singleAccount of [false, undefined]) {
    expect(await n.bam(admin, command({ ...x, singleAccount }))).toMatchObject({ ma: '22023' });
  }
  await n.sql('UPDATE app_private.bank_event_sources SET enabled=false WHERE id=$1', [sourceId]);
  expect(await n.bam(admin, command(x))).toMatchObject({ ma: '42501' });
  expect((await n.sources({ sourceId })).mappings).toEqual([]);
});

it.each([
  ['android', 'sms', 'vcb', '6101', 761101],
  ['gmail', 'email', 'vcb.com.vn', '6102', 761102],
])('%s nhận tin đầu, khóa đúng tài khoản và gợi ý hai chiều mà không ghi thu', async (kind, channel, senderRule, tail, amount) => {
  const { sourceId, send } = await n.source(kind);
  const voucher = await n.voucher(amount);
  const before = await ledger();
  await n.map(manual(sourceId));
  const notice = await send('TK 000000' + tail + ' +' + amount + ' VND', channel);
  await processInbox();
  const tx = await n.lookup(notice);
  expect(tx).toMatchObject({ state: 'done', account_id: SO_B, tx_id: expect.any(String) });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([{
    observationId: notice, accountId: SO_B, bankCode: 'Vietcombank', tail4: tail,
    channel, senderRule, mappingId: tx.mapping_id,
  }]);
  await n.pair(voucher, tx.tx_id, 'suggested');
  const sameTail = await send('TK 000100' + tail + ' +125700 VND', channel);
  await processInbox();
  expect(await n.lookup(sameTail)).toMatchObject({ state: 'unmapped', tx_id: null });
  expect((await n.lookup(notice)).tx_id).toBe(tx.tx_id);
  expect(await ledger()).toEqual(before);
});

it('Không để nguồn thứ hai tự nhận lại cùng tài khoản ngân hàng', async () => {
  const phone = await n.source(), gmail = await n.source('gmail');
  await n.map(manual(phone.sourceId));
  await n.map({ ...manual(gmail.sourceId), accountId: SO_A });
  const body = 'TK 0000006103 +761103 VND';
  const first = await phone.send(body);
  await processInbox();
  expect(await n.lookup(first)).toMatchObject({ state: 'done', account_id: SO_B });
  const duplicate = await gmail.send(body, 'email');
  await processInbox();
  expect(await n.lookup(duplicate)).toMatchObject({ state: 'unmapped', tx_id: null });
  expect((await n.sources({ sourceId: phone.sourceId })).mappings).toMatchObject([{ observationId: first }]);
  expect((await n.sources({ sourceId: gmail.sourceId })).mappings.some(m => m.observationId === duplicate)).toBe(false);
});

it('Đã có tin nhận diện thì phải chọn tài khoản cụ thể', async () => {
  const { sourceId, send } = await n.source();
  const id = await send('TK 0000006104 +761104 VND');
  await n.inspect(sourceId);
  expect((await n.sources({ sourceId })).rows).toMatchObject([{ observationId: id }]);
  expect(await n.bam(admin, command(manual(sourceId)))).toMatchObject({ ma: 'PT409' });
});

it('Hai tài khoản trong cùng lô không được chọn theo thứ tự xử lý, gỡ chờ xong mới gắn riêng', async () => {
  const { sourceId, send } = await n.source();
  const first = await send('TK 0000006111 +761111 VND');
  const second = await send('TK 0000006112 +761112 VND');
  const { mappingId, rev } = await n.map(manual(sourceId));
  await processInbox();
  for (const event of [first, second]) {
    expect(await n.lookup(event)).toMatchObject({ state: 'unmapped', tx_id: null });
  }
  const data = await n.sources({ sourceId });
  expect(data.mappings).toMatchObject([pending]);
  const row = data.rows.find(r => r.tail4 === '6111');
  const x = { action: 'bind', orgId: CTY, accountId: SO_B, sourceId, rev: 0, reason: 'verified',
    singleAccount: false, from: homNay(), ...row.channels[0] };
  expect(await n.bam(admin, command(x))).toMatchObject({ ma: 'PT409' });
  await n.map({ action: 'revoke', reason: 'wrong_source', orgId: CTY, accountId: SO_B, sourceId, mappingId, rev });
  await n.map(x);
  await processInbox();
  expect(await n.lookup(first)).toMatchObject({ state: 'done', account_id: SO_B });
  expect(await n.lookup(second)).toMatchObject({ state: 'unmapped', tx_id: null });
});

it('Một tin chưa đọc được trong cùng lô cũng chặn tự chốt tài khoản', async () => {
  const { sourceId, send } = await n.source();
  const valid = await send('TK 0000006123 +761123 VND');
  const unclear = await send('TK 0000006202 12,345 VND');
  await n.map(manual(sourceId));
  await processInbox();
  expect(await n.lookup(unclear)).toMatchObject({ state: 'unknown', reason: 'unparsed' });
  expect(await n.lookup(valid)).toMatchObject({ state: 'unmapped', tx_id: null });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([pending]);
});

it('Không dùng tin thiếu số tài khoản đầy đủ để chốt nguồn', async () => {
  const { sourceId, send } = await n.source();
  await n.map(manual(sourceId));
  const notice = await send('TK ****6133 +761133 VND');
  await processInbox();
  expect(await n.lookup(notice)).toMatchObject({ state: 'unmapped', tx_id: null });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([pending]);
});

it('Tin đến trễ từ trước ngày hiệu lực không quyết định tài khoản nhận', async () => {
  const { sourceId, send } = await n.source();
  await n.map(manual(sourceId));
  const earlier = await send('TK 0000006106 +761106 VND', 'sms', homNay(-1) + 'T09:00:00+07:00');
  await n.inspect(sourceId);
  await processInbox();
  expect(await n.lookup(earlier)).toMatchObject({ state: 'unmapped', tx_id: null });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([pending]);
  const current = await send('TK 0000006107 +761107 VND');
  await processInbox();
  expect(await n.lookup(current)).toMatchObject({ state: 'done', account_id: SO_B });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([{ observationId: current, tail4: '6107' }]);
});

it('Tin ra không kích hoạt ghép, ngừng gắn khi đang chờ thì tin sau không về sổ cũ', async () => {
  const { sourceId, send } = await n.source();
  const { mappingId, rev } = await n.map(manual(sourceId));
  const debit = await send('TK 0000006105 -761105 VND');
  await processInbox();
  expect(await n.lookup(debit)).toMatchObject({ state: 'ignored', reason: 'out', tx_id: null });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([pending]);
  const to = new Date().toISOString();
  await n.map({ action: 'close', orgId: CTY, sourceId, accountId: SO_B, mappingId, rev, to, reason: 'ended' });
  const notice = await send('TK 0000006105 +761105 VND');
  await n.inspect(sourceId);
  await processInbox();
  expect(await n.lookup(notice)).toMatchObject({ state: 'unmapped', tx_id: null });
  expect((await n.sources({ sourceId })).mappings).toMatchObject([{ mappingId, observationId: null, to: expect.any(String) }]);
});
