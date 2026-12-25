// Dùng RPC PostgreSQL thật trên cụm dùng một lần. Chỉ thay đường truyền PostgREST.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { receiveSetup } from './bank-reconcile-receive-fixture.mjs';
import { CTY, GIU_AB, SO_A, SO_B, homNay } from './mot-duong-thu-chi-nen.mjs';
import { ledger } from '../../src/lib/bank-reconcile/ledger.ts';
import { bank } from '../../src/lib/bank-reconcile/service.ts';
import { bindAccount, catalog, changeBook, inspect, missingChannels } from '../../src/lib/bank-reconcile/sources.ts';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: (name, args) => ({ abortSignal: () => send(name, args) }),
} }));
let n;
beforeAll(async () => {
  n = await receiveSetup();
  send.mockImplementation(async (name, { o, q, x, f, c, n: size }) => {
    const data = name === 'bank_rec_map_v1' ? await n.map(x, q)
      : name === 'bank_rec_sources_v1' ? await n.sources(f, c, size)
      : await n.call(name.slice(9, -3), f ?? x, q, GIU_AB, o, c, size);
    return { data: { ok: true, data }, error: null };
  });
}, 120000);
afterAll(async () => { await n?.dong(); }, 60000);

it('từ tin hai kênh đến đọc đợt vừa thu và xác nhận bằng đúng hợp đồng web', async () => {
  const signal = new AbortController().signal;
  const source = await n.source();
  const body = 'TK 0000001101 +123409 VND. SD sau GD: 789000 VND. ND: NGUYEN THI TRA MY chuyen tien';
  await source.send(body);
  await source.send(body, 'app');
  await inspect([source.sourceId], homNay())(signal);
  await n.drain();
  const data = await catalog(CTY, homNay(), signal);
  expect(data.rows).toHaveLength(1);
  expect(data.rows[0].channels).toHaveLength(2);
  // Mất phiên sau kênh đầu, mở lại khi worker chưa chạy.
  const [row] = data.rows;
  await bindAccount(CTY, { ...row, channels: row.channels.slice(0, 1) }, SO_A, false)(signal);
  const partial = await catalog(CTY, homNay(), signal);
  const missing = missingChannels(partial.rows[0], partial.mappings);
  expect(missing).toHaveLength(1);
  expect(partial.rows[0].receiverId).toEqual(partial.mappings[0].receiverId);
  await bindAccount(CTY, { ...partial.rows[0], channels: missing }, SO_A, false, partial.rows[0].receiverId)(signal);
  const mappings = (await catalog(CTY, homNay(), signal)).mappings;
  expect(mappings).toHaveLength(2);
  expect(mappings[0].receiverId).toBe(mappings[1].receiverId);
  await changeBook(CTY, mappings, SO_B)(signal);
  await n.drain();
  expect(await bank.enabled(CTY)).toBe(true);
  const invoiceId = await n.hoaDon(123409);
  const input = n.preview(invoiceId, 123409);
  const preview = () => bank.preview(CTY, input, signal);
  expect((await preview()).match.candidates[0]).not.toHaveProperty('payerName');
  await n.grant(GIU_AB, 'bank_reconcile.view');
  await n.grant(GIU_AB, 'bank_reconcile.confirm');
  expect((await preview()).match.candidates[0].payerName).toBe('NGUYEN THI TRA MY');
  const period = { from: homNay(), to: homNay(), accountId: SO_B };
  const before = await ledger.incoming(CTY, period, null, signal);
  expect(before.rows).toHaveLength(1);
  const v = await n.thuHoaDon(invoiceId, 123409, SO_B);
  const { batch } = await n.mot('SELECT payment_collection_id batch FROM public.income_expenses WHERE id=$1', [v]);
  const detail = () => bank.detail(CTY, { invoiceId, collectionId: batch });
  const { lines } = await detail();
  expect(lines[0]).toMatchObject({ voucherId: v, canConfirm: true });
  const shown = await bank.detail(CTY, { voucherId: v });
  expect(shown.lines[0].defaults).toEqual({ days: 1, delta: 0 });
  expect(shown.lines[0].match.candidates[0]).toMatchObject({ reports: 2, members: [expect.anything(), expect.anything()] });
  const labels = await ledger.vouchers(CTY, { voucherIds: [v] }, null, signal);
  expect(labels.rows[0]).toMatchObject({ voucherId: v, mapped: true, method: 'TK', state: 'suggested' });
  expect(await ledger.vouchers(CTY, { ...period, states: ['review', 'linked'] }, null, signal))
    .toMatchObject({ total: 0, byState: { suggested: 1 } });
  const { txId, version } = lines[0].match.candidates[0];
  const args = [CTY, crypto.randomUUID(), { voucherId: v, txId, version, ...shown.lines[0].defaults }];
  expect((await bank.confirm(...args)).state).toBe('linked');
  expect((await bank.confirm(...args)).replayed).toBe(true);
  expect((await detail()).lines[0].match.state).toBe('linked');
  const link = (await bank.detail(CTY, { voucherId: v })).lines[0].match.link;
  expect((await ledger.link(CTY, crypto.randomUUID(), {
    action: 'unlink', linkId: link.id, rev: link.rev, reason: 'wrong_pair',
  })).replayed).toBe(false);
  await changeBook(CTY, (await catalog(CTY, homNay(), signal)).mappings)(signal);
  expect((await catalog(CTY, homNay(), signal)).mappings).toHaveLength(0);
}, 60000);
