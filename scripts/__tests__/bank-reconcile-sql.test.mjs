import { names } from './bank-reconcile-names.ts';
import { payer } from '../../supabase/functions/bank-reconcile-worker/normalize.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, CTY_KHAC, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, SO_KHAC, TOA, homNay, id, maBam } from './mot-duong-thu-chi-nen.mjs';
import { setup, dates, migration, page, request, rpc } from './bank-reconcile-fixture.mjs';
import { SQL_STABLE_FN_LOCKS } from '../lib/stable-fn-locks-sql.mjs';

vi.setConfig({ testTimeout: 40_000 });
let n;
beforeAll(async () => { n = await setup(); }, 120_000);
afterAll(async () => { await n?.dong(); }, 60_000);
const denied = async (who, cmd, code = '42501') => expect(await n.bam(who, cmd)).toMatchObject({ ma: code });

describe('Đối soát qua vai authenticated, PostgreSQL thật', () => {
  it('02. Phiếu V5 cũ, báo có sau, hai chiều dùng cùng phiên bản và cùng liên kết', async () => {
    const v = await n.voucher(120001);
    expect((await n.detail(v)).state).toBe('unavailable');
    const t = await n.tx(120001);
    const m = await n.pair(v, t, 'suggested');
    const before = await Promise.all([n.phieu(v), n.butToan(v), n.soDu(SO_B), n.mot('SELECT count(*) FROM public.payments')]);
    const q = randomUUID(), x = request(v, m.candidates[0]);
    const link = await n.call('confirm', x, q);
    expect(link).toMatchObject({ state: 'linked', rev: 1, replayed: false });
    expect((await n.pair(v, t, 'linked')).link.id).toBe(link.linkId);
    expect(await n.call('confirm', x, q)).toEqual({ ...link, replayed: true });
    expect((await n.call('confirm', x, randomUUID())).linkId).toBe(link.linkId);
    expect(await Promise.all([n.phieu(v), n.butToan(v), n.soDu(SO_B), n.mot('SELECT count(*) FROM public.payments')])).toEqual(before);
    expect(await n.call('vouchers', { voucherIds: [v] })).toMatchObject({ total: 1, byState: { linked: 1 }, amountTotal: '120001' });
  });

  it('03. Tiền trước, preview hạn chế, biên nhận chỉ đúng người thu dù đã hết nợ', async () => {
    const invoice = await n.hoaDon(140003), t = await n.tx(140003, { payer: 'KHACH THU' });
    expect((await n.incoming(t)).match.state).toBe('no_voucher');
    const x = n.preview(invoice, 140003);
    const { match } = await n.call('preview', x, null, GIU_AB);
    expect(match.state).toBe('suggested');
    expect(match.candidates).toEqual([{ basis: 'bank', amount: '140003', at: expect.any(String) }]);
    expect(JSON.stringify(match)).not.toContain(t);
    const v = await n.thuHoaDon(invoice, 140003, SO_B);
    const { batch } = await n.mot('SELECT payment_collection_id batch FROM public.income_expenses WHERE id=$1', [v]);
    const after = { collectionId: batch, invoiceId: invoice };
    const { lines } = await n.call('detail', after, null, GIU_AB);
    expect(lines[0]).toEqual({ match, proofIds: [], canConfirm: false, canUnlink: false, canForget: false });
    expect(lines[0].canConfirm).toBe(false);
    await denied(GIU_AB, rpc('detail', { voucherId: v }));
    await denied(GIU_AB, rpc('preview', x));
    await n.pair(v, t, 'suggested');
    await n.confirm(v);
    await n.pair(v, t, 'linked');
    // Khi đã ghép, chỉ chiếu giờ của link còn hiệu lực, kể cả có báo có khác cùng tiền.
    await n.tx(140003, { at: homNay()+'T10:12:00+07:00' });
    const linked = await n.call('detail', after, null, GIU_AB);
    expect(linked.lines[0]).toEqual({ ...lines[0], match: { ...match, state: 'linked' } });
  });
});

it('01/10. Chuyển hộ, hai phòng, đổi số tiền, hết hợp đồng và quên không tự học lại', async () => {
  const h = await n.hopDong(), other = await n.hopDong(), payer = 'NGUOI MAU';
  const v = await n.voucher(210001, h), t = await n.tx(210001, { payer });
  await n.pair(v, t, 'suggested');
  const future = await n.tx(250001, { payer });
  expect((await n.incoming(future)).roomHints).toEqual([]);
  const link = await n.confirm(v);
  expect((await n.incoming(future)).roomHints).toMatchObject([{ roomId: h.phong, count: 1, sources: ['bank'] }]);
  const v2 = await n.voucher(220001, other);
  await n.tx(220001, { payer });
  await n.confirm(v2);
  expect((await n.incoming(future)).roomHints).toHaveLength(2);
  await n.sql('UPDATE public.contracts SET actual_end_date=$2 WHERE id=$1', [other.hd, homNay(-1)]);
  expect((await n.incoming(future)).roomHints).toMatchObject([{ roomId: h.phong, count: 1, sources: ['bank'] }]);
  const q = randomUUID(), x = { linkId: link.linkId, action: 'forget', reason: 'privacy', rev: 1 };
  expect(await n.call('link_action', x, q)).toMatchObject({ rev: 2, state: 'linked' });
  expect((await n.call('link_action', x, q)).replayed).toBe(true);
  await n.confirm(v);
  expect((await n.incoming(future)).roomHints).toEqual([]);
  await n.pair(v, t, 'linked');
});

it('04/05. Hai khoản, hai phiếu tranh cùng khoản, một liên kết thắng dưới khóa thật', async () => {
  const v = await n.voucher(340005), t = await n.tx(340005), before = await n.pair(v, t, 'suggested');
  const w = await n.voucher(340005);
  const a = await n.pair(v, t, 'review'), b = await n.detail(w);
  await denied(CHU, rpc('confirm', request(v, before.candidates[0]), randomUUID()), 'PT409');
  await denied(CHU, rpc('confirm', request(v, a.candidates[0]), randomUUID()), 'PT409');
  const jobs = [[v, a], [w, b]].map(([key, match]) => [CHU,
    rpc('confirm', request(key, match.candidates[0], { reason: 'verified_independently' }), randomUUID())]);
  const results = await n.cungLuc(['SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE', [CTY]], jobs);
  expect(results.map(r => r.ma ?? r.ok.data.state).sort()).toEqual(['PT409', 'linked']);
  expect((await n.detail(results[0].ma ? v : w)).state).toBe('used');
  const u = await n.voucher(350005), first = await n.tx(350005, { at: homNay()+'T09:12:00+07:00' });
  const second = await n.tx(350005);
  expect((await n.pair(u, first, 'review')).candidates).toHaveLength(2);
  expect((await n.incoming(second)).match.state).toBe('review');
});

it('06. Sai công ty, sai sổ, tin thử, thu hồi ánh xạ, lịch sử sau đổi mặc định', async () => {
  const v = await n.voucher(460006), foreign = await n.tx(460006, { target: n.other });
  await expect(n.tx(460006, { eventType: 'gateway.test' })).rejects.toMatchObject({ code: '23514' });
  expect((await n.detail(v)).state).toBe('unavailable');
  await denied(CHU, rpc('incoming', { ...page, txId: foreign }));
  await denied(NGOAI, rpc('detail', { voucherId: v }));
  await denied(CHU, rpc('detail', { voucherId: v }, null, CTY_KHAC));
  const t = await n.tx(460006);
  try {
    await n.sql('UPDATE public.buildings SET default_account_id_tk=NULL WHERE id=$1', [TOA]);
    await n.pair(v, t, 'suggested');
    await n.sql('UPDATE app_private.bank_source_mappings SET revoked_at=now() WHERE id=$1', [n.book.mapping]);
    expect((await n.detail(v)).state).toBe('unavailable');
    expect((await n.call('incoming', { ...page, amount: 460006 })).total).toBe(0);
  } finally {
    await n.sql('UPDATE public.buildings SET default_account_id_tk=$2 WHERE id=$1', [TOA, SO_B]);
    await n.sql('UPDATE app_private.bank_source_mappings SET revoked_at=NULL WHERE id=$1', [n.book.mapping]);
  }
});

it('07. Lệch hai dấu, mở rộng từng lần và không ghép sai tiền', async () => {
  const v = await n.voucher(570007), plus = await n.tx(575007), minus = await n.tx(565007);
  expect((await n.detail(v)).state).toBe('unavailable');
  const m = await n.pair(v, plus, 'review', { delta: 5000 });
  expect(m.candidates.map(c => c.delta).sort()).toEqual(['-5000', '5000']);
  expect((await n.incoming(minus, { delta: 5000 })).match.state).toBe('review');
  await denied(CHU, rpc('confirm', request(v, m.candidates[0], { delta: 5000, reason: 'receipt_checked' }), randomUUID()), 'PT409');
  const f = { ...page, delta: 5000, minDiff: 4000, maxDiff: 5000, amount: 570007 };
  expect((await n.call('vouchers', f)).total).toBe(1);
  expect((await n.call('vouchers', { ...f, maxDiff: 4500 })).total).toBe(0);
});

it('07. Hạn mức trượt 6/7 và 300/301, lặp cùng tiền không tăng', async () => {
  const i = await n.hoaDon(600007), j = await n.hoaDon(600008);
  const probe = k => rpc('preview', n.preview(i, k));
  for (const k of [1, 2, 3, 4, 5, 6, 6]) expect((await n.bam(GIU_AB, probe(k))).ma).toBeUndefined();
  await denied(GIU_AB, probe(7), 'PT429');
  await n.sql('DELETE FROM app_private.bank_probes WHERE actor_id=$1 AND invoice_id<>$2', [GIU_AB, i]);
  await n.sql(`INSERT INTO app_private.bank_probes(organization_id,actor_id,invoice_id,amount)
    SELECT $1,$2,$3,k FROM generate_series(7,293) k`, [CTY, GIU_AB, i]);
  await n.sql(`INSERT INTO app_private.bank_probes(organization_id,actor_id,invoice_id,amount)
    SELECT $1,$2,$3,k FROM generate_series(294,299) k`, [CTY, GIU_AB, i]);
  await n.call('preview', n.preview(j, 1), null, GIU_AB);
  await denied(GIU_AB, rpc('preview', n.preview(j, 2)), 'PT429');
  await n.call('preview', n.preview(j, 1), null, GIU_AB);
  await n.sql("UPDATE app_private.bank_probes SET seen_at=now()-interval '61 minutes' WHERE actor_id=$1", [GIU_AB]);
  await n.call('preview', n.preview(i, 7), null, GIU_AB);
});

it('08. Một nhóm chỉ dùng một lần, tách giữ đúng phần đã ghép và không tách mã mạnh', async () => {
  const group = randomUUID(), options = { group, dup: 'suspect' };
  const a = await n.tx(680008, options), b = await n.tx(680008, options);
  const v = await n.voucher(680008), m = await n.pair(v, [a, b].sort()[0], 'suggested');
  expect(m.candidates).toHaveLength(1);
  const used = m.candidates[0].txId, spare = used === a ? b : a;
  await n.confirm(v);
  const w = await n.voucher(680008);
  expect((await n.detail(w)).state).toBe('used');
  expect((await n.incoming(spare)).members.find(e => e.txId === spare).usedByGroup).toBe(true);
  const q = randomUUID(), x = { groupIds: [group], partitions: [[a], [b]], txRevs: { [a]: 1, [b]: 1 }, reason: 'different_transactions' };
  await denied(CHU, rpc('duplicates', { ...x, partitions: [[a]] }, randomUUID()), 'PT409');
  const result = await n.call('duplicates', x, q);
  expect(result.groups.find(e => e.txIds.includes(used)).groupId).toBe(group);
  expect((await n.call('duplicates', x, q)).replayed).toBe(true);
  await n.pair(v, used, 'linked');
  await n.pair(w, spare, 'suggested');
  const g = randomUUID(), opts = { group: g, ref: 'DEMO-STRONG', dup: 'merged' };
  const t = await n.tx(690008, opts), u = await n.tx(690008, opts);
  await denied(CHU, rpc('duplicates', { ...x, groupIds: [g], partitions: [[t], [u]], txRevs: { [t]: 1, [u]: 1 } }, randomUUID()), 'PT409');
});


it('09/15. Thiếu độ phủ không hạ kết quả dương, không dùng tiền ra, nguồn sai công ty hoặc tin chưa gắn', async () => {
  const v = await n.voucher(790009);
  const m = await n.detail(v);
  expect(m).toMatchObject({ state: 'unavailable', coverage: { covered: false }, ai: { state: 'off' } });
  const t = await n.tx(790009);
  await expect(n.sql('DELETE FROM app_private.bank_transaction_events WHERE tx_id=$1', [t])).rejects.toMatchObject({ code: '23514' });
  await expect(n.sql("UPDATE app_private.bank_transaction_events SET tail4='0000' WHERE tx_id=$1", [t])).rejects.toMatchObject({ code: '23514' });
  await n.pair(v, t, 'suggested');
  await expect(n.sql("UPDATE app_private.bank_transactions SET direction='out' WHERE id=$1", [t])).rejects.toMatchObject({ code: '23514' });
  try {
    await n.sql('UPDATE app_private.bank_event_sources SET organization_id=$1 WHERE id=$2', [CTY_KHAC, n.book.source]);
    expect((await n.detail(v)).state).toBe('unavailable');
    expect((await n.call('incoming', { ...page, amount: 790009 })).total).toBe(0);
  } finally {
    await n.sql('UPDATE app_private.bank_event_sources SET organization_id=$1 WHERE id=$2', [CTY, n.book.source]);
  }
});

it('11. TM hết nợ rồi TK toàn dư, có ảnh chung, null payment, chỉ một CUSTOMER_CREDIT', async () => {
  const h = await n.hopDong(), i = await n.hoaDon(810011, h);
  const r = await n.v5(i, [['TM', 810011, SO_A], ['TK', 820011]], { action: 'CREDIT', image: await n.anh(GIU_AB) });
  const [cash, bank] = r.tenders.map(x => x.voucher_id);
  const row = await n.mot(`SELECT t.payment_id, v.payment_id AS p, t.gross_amount::int AS gross,
      t.retained_amount::int AS retained, t.credit_amount::int AS credit, t.applied_amount::int AS applied,
      (SELECT sum(amount)::int FROM public.invoice_payment_allocations WHERE tender_id=t.id AND accounting_class='CUSTOMER_CREDIT') AS allocation
    FROM public.invoice_payment_tenders t JOIN public.income_expenses v ON v.id=t.voucher_id WHERE t.voucher_id=$1`, [bank]);
  expect(row).toEqual({ payment_id: null, p: null, gross: 820011, retained: 820011, credit: 820011, applied: 0, allocation: 820011 });
  expect((await n.detail(cash)).state).toBe('not_applicable');
  const t = await n.tx(820011);
  await n.pair(bank, t, 'suggested');
  expect(await n.call('vouchers', { ...page, amount: 820011, hasImage: true })).toMatchObject({ total: 1, amountTotal: '820011' });
  await n.sql('DELETE FROM public.invoice_payment_allocations WHERE voucher_id=$1', [bank]);
  await n.pair(bank, t, 'review');
});

it('11. TT không ánh xạ, TT có ánh xạ, thu phần và cọc độc lập', async () => {
  const invoice = await n.hoaDon(900011);
  const draft = n.preview(invoice, 830011, { method: 'TT', accountId: SO_A });
  const shared = randomUUID();
  await n.sql(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward,default_account_id_tt)
    VALUES($1,$2,$3,'Tòa dùng chung TT','-','-','-',$4)`, [shared, CTY, CHU, SO_A]);
  try {
    expect((await n.call('preview', draft, null, GIU_AB)).match.state).toBe('not_applicable');
  } finally { await n.sql('UPDATE public.buildings SET default_account_id_tt=NULL WHERE id=$1', [shared]); }
  const v = (await n.v5(invoice, [['TT', 830011, SO_A]])).tenders[0].voucher_id;
  expect((await n.detail(v)).state).toBe('not_applicable');
  const target = await n.receive(SO_A);
  expect((await n.detail(v)).reasons).toContain('may_settle_in_batch');
  const t = await n.tx(830011, { target });
  expect((await n.detail(v)).state).toBe('suggested');
  expect((await n.incoming(t, { accountId: SO_A })).match.candidates[0].voucherId).toBe(v);
  await n.confirm(v);
  expect((await n.incoming(t, { accountId: SO_A })).match.state).toBe('linked');
  const h = await n.hopDong(), deposit = await n.thuCoc(h, 840011, SO_B);
  const depTx = await n.tx(840011, { at: homNay(-2)+'T12:00:00+07:00' });
  expect((await n.pair(deposit, depTx, 'suggested')).reasons).toContain('crm:method_unspecified');
});

it('12. Đổi phương thức rồi đổi lại giữ chỗ, tái xác nhận theo rev, gỡ không ghi tiền', async () => {
  const v = await n.voucher(950012), t = await n.tx(950012);
  const original = await n.pair(v, t, 'suggested');
  const q = randomUUID(), x = request(v, original.candidates[0]);
  const linked = await n.call('confirm', x, q);
  const { tender } = await n.mot('SELECT id AS tender FROM public.invoice_payment_tenders WHERE voucher_id=$1', [v]);
  const change = (method, a) => n.goiHoSo(GIU_AB, "SELECT public.change_collection_tender_method_v1($1,$2,$3,'đổi cách thu thử',$4) r",
    [tender, method, a, maBam()]);
  await change('TT', SO_A);
  const moved = await n.pair(v, t, 'review_held');
  expect(moved.link.id).toBe(linked.linkId);
  expect((await n.incoming(t)).match.link).toEqual(moved.link);
  await change('TK', SO_B);
  const held = await n.pair(v, t, 'review_held');
  expect(held.candidates[0].version).not.toBe(x.version);
  const replace = request(v, held.candidates[0], { replaceLinkId: linked.linkId, replaceRev: 1, reason: 'receipt_checked' });
  await denied(CHU, rpc('confirm', { ...replace, replaceRev: 2 }, randomUUID()), 'PT409');
  const fresh = await n.call('confirm', replace, randomUUID());
  expect(fresh.state).toBe('linked');
  expect(fresh.linkId).not.toBe(linked.linkId);
  expect((await n.call('confirm', x, q)).state).toBe('closed');
  const before = await n.cacSo(), unlink = { action: 'unlink', linkId: fresh.linkId, rev: 1, reason: 'wrong_pair' };
  const key = randomUUID();
  expect(await n.call('link_action', unlink, key)).toMatchObject({ state: 'closed', rev: 2 });
  expect((await n.call('link_action', unlink, key)).replayed).toBe(true);
  await denied(CHU, rpc('link_action', { ...unlink, reason: 'duplicate' }, key), 'PT409');
  await n.pair(v, t, 'suggested');
  expect(await n.cacSo()).toEqual(before);
});

it('12. Đảo đợt V5 thật, nhả ngay, đóng liên kết hết hiệu lực trước khi dùng lại', async () => {
  const v = await n.voucher(960012), t = await n.tx(960012);
  const old = await n.confirm(v);
  const { batch } = await n.mot('SELECT payment_collection_id batch FROM public.income_expenses WHERE id=$1', [v]);
  await n.goiHoSo(CHU, 'SELECT public.reverse_invoice_collection_v5($1,$2,$3,$4) r', [batch, homNay(), 'thu nhầm phòng', maBam()]);
  expect((await n.incoming(t)).match.state).toBe('no_voucher');
  const w = await n.voucher(960012);
  await n.pair(w, t, 'suggested');
  await n.confirm(w);
  expect((await n.mot('SELECT close_reason FROM app_private.bank_links WHERE id=$1', [old.linkId])).close_reason).toBe('expired');
  await n.pair(w, t, 'linked');
});

it('13. Sổ chung trả đủ cho V, C chỉ thấy kết quả đúng tiền và giờ, không lộ đối thủ', async () => {
  const inv = await n.hoaDon(980013), draft = n.preview(inv, 980013);
  const hidden = id(605);
  await n.sql(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward,default_account_id_tt)
    VALUES($1,$2,$3,'Toà thử phụ','-','-','-',$4)`, [hidden, CTY, CHU, SO_B]);
  try {
    const redacted = (state, candidates = []) => ({ state, candidates, reasons: [], missing: [], conflicts: [],
      coverage: null, ai: { state: 'off' }, link: null });
    const preview = async () => (await n.call('preview', draft, null, GIU_AB)).match;
    expect(await preview()).toEqual(redacted('unavailable'));
    const t = await n.tx(980013, { payer: 'TEN GIA' });
    const full = (await n.call('preview', draft)).match;
    expect(full).toMatchObject({ state: 'suggested', reasons: ['bank:exact_unique'],
      candidates: [{ txId: t, amount: '980013', payerName: 'TEN GIA', book: SO_B }] });
    expect(full.candidates[0]).not.toHaveProperty('voucherId');
    expect(await preview()).toEqual(redacted('suggested', [{ basis: 'bank', amount: '980013', at: full.candidates[0].at }]));
    const rival = await n.voucher(980013);
    // Tách phiếu V5 sang tòa bị ẩn để kiểm đường rò, không coi đây là hồ sơ ghép hợp lệ.
    await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.income_expenses SET building_id='${hidden}' WHERE id='${rival}';
      CREATE POLICY fixture_building ON public.income_expenses AS RESTRICTIVE FOR SELECT TO authenticated
        USING (building_id<>'${hidden}'); COMMIT`);
    try {
      expect(await preview()).toEqual(redacted('review'));
      expect((await n.call('preview', draft)).match).toMatchObject({ state: 'review', candidates: [], version: null });
      await denied(GIU_AB, rpc('detail', { voucherId: rival }));
      await denied(GIU_AB, rpc('vouchers', { voucherIds: [rival] }));
      await denied(GIU_AB, rpc('vouchers', { voucherIds: [randomUUID()] }));
    } finally {
      await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
        UPDATE public.income_expenses SET building_id='${TOA}' WHERE id='${rival}';
        DROP POLICY fixture_building ON public.income_expenses; COMMIT`);
    }
    await n.confirm(rival);
    expect(await preview()).toEqual(redacted('review'));
    expect((await n.call('preview', draft)).match.state).toBe('used');
    await denied(GIU_AB, rpc('incoming', { ...page, txId: t }));
    await denied(GIU_AB, rpc('incoming', { ...page, txId: randomUUID() }));
    await denied(GIU_AB, rpc('vouchers', page));
    await denied(GIU_AB, rpc('detail', { voucherId: randomUUID() }));
    await denied(GIU_AB, rpc('preview', { ...draft, invoiceId: randomUUID() }));
    await denied(GIU_AB, rpc('preview', { ...draft, accountId: SO_KHAC }));
    await denied(GIU_AB, rpc('preview', { ...draft, amount: '0' }), '22023');
    await denied(GIU_AB, rpc('preview', { ...draft, method: 'TM' }), '22023');
    await denied(GIU_AB, rpc('preview', { ...draft, accountNumber: 'dummy' }), '22023');
    await denied(GIU_AB, rpc('preview', { ...draft, expectedPaid: 1 }), 'PT409');
    const own = await n.thuHoaDon(inv, 980013, SO_B);
    const { batch } = await n.mot('SELECT payment_collection_id batch FROM public.income_expenses WHERE id=$1', [own]);
    const { lines } = await n.call('detail', { invoiceId: inv, collectionId: batch }, null, GIU_AB);
    expect(lines[0]).toEqual({ match: redacted('review'), proofIds: [], canConfirm: false, canUnlink: false, canForget: false });
  } finally {
    await n.sql('UPDATE public.buildings SET default_account_id_tt=NULL WHERE id=$1', [hidden]);
  }
});

it('13. Quyền sổ, DENY và thu hồi trước replay, không gieo lại quyền đã gỡ', async () => {
  const v = await n.voucher(990013), t = await n.tx(990013);
  const m = await n.pair(v, t, 'suggested');
  const x = request(v, m.candidates[0]), q = randomUUID();
  await n.grant(GIU_A, 'bank_reconcile.view');
  await denied(GIU_A, rpc('detail', { voucherId: v }));
  await n.grant(GIU_AB, 'bank_reconcile.view');
  await n.grant(GIU_AB, 'bank_reconcile.confirm', 'DENY');
  await denied(GIU_AB, rpc('confirm', x, q));
  await n.grant(GIU_AB, 'bank_reconcile.confirm');
  expect((await n.call('confirm', x, q, GIU_AB)).state).toBe('linked');
  await n.grant(GIU_AB, 'bank_reconcile.view', 'DENY');
  await denied(GIU_AB, rpc('confirm', x, q));
  await denied(GIU_AB, rpc('detail', { voucherId: v }));
  await n.sql("DELETE FROM public.role_permissions WHERE organization_id=$1 AND role_id=$2 AND permission_key='bank_reconcile.confirm'", [CTY, id(1001)]);
  try {
    await n.sql(migration);
    await denied(CHU, rpc('confirm', x, randomUUID()));
    await denied(GIU_AB, rpc('incoming', page));
  } finally { await n.grant(CHU, 'bank_reconcile.confirm'); }
});

it('13. ACL chặn vai và bảng riêng, công tắc mặc định tắt, kiểm phiên bản cài đặt', async () => {
  const settings = await n.call('settings', null, null, NGOAI, CTY_KHAC);
  expect(settings).toMatchObject({ rev: 0, enabled: false, aiEnabled: false, confirmEnabled: false });
  expect(await n.call('settings', null, null, GIU_AB)).toEqual({ enabled: true });
  expect(await n.call('settings', null)).toMatchObject({ canManage: true, rev: 1, aiEnabled: false });
  await denied(NGOAI, rpc('vouchers', dates, null, CTY_KHAC));
  await denied(LAP, rpc('settings', { rev: 1, enabled: false }, randomUUID()));
  await denied(CHU, rpc('settings', { rev: 0, enabled: false }, randomUUID()), 'PT409');
  await denied(CHU, rpc('settings', { rev: 1, aiEnabled: true }, randomUUID()), '22023');
  await denied(CHU, ['SELECT * FROM app_private.bank_links', []]);
  await denied(CHU, ["SELECT * FROM app_private.bank_rec_receipts_v1($1,NULL,'-infinity','infinity')", [CTY]]);
  const { rows } = await n.sql(`SELECT p.proname, p.prosecdef,has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth,
    has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('service_role',p.oid,'EXECUTE') AS extra
    FROM pg_proc p WHERE p.proname LIKE 'bank_rec_%' AND p.pronamespace='public'::regnamespace`);
  expect(rows.length).toBe(8);
  expect(rows.every(r => r.auth && !r.extra)).toBe(true);
  expect(rows.filter(r => !r.prosecdef)).toHaveLength(4);
  expect((await n.sql(SQL_STABLE_FN_LOCKS)).rows.filter(r => r.fn_name.includes('bank_rec_'))).toEqual([]);
});

it('14. Gần nửa đêm giờ VN, ngày giáp ranh và đối thủ ngoài bộ lọc', async () => {
  const i = await n.hoaDon(1010014), v = (await n.v5(i, [['TK', 1010014]], { at: homNay(-3) })).tenders[0].voucher_id;
  const t = await n.tx(1010014, { at: homNay(-3)+'T17:02:00Z' });
  expect((await n.detail(v, { days: 0 })).state).toBe('unavailable');
  await n.pair(v, t, 'suggested');
  const j = await n.hoaDon(1010014);
  await n.v5(j, [['TK', 1010014]], { at: homNay(-1) });
  await n.pair(v, t, 'review');
  const slice = await n.call('vouchers', { ...page, from: homNay(-3), to: homNay(-3), amount: 1010014 });
  expect(slice).toMatchObject({ total: 1, byState: { review: 1 } });
});

it('Mọi lệnh đọc hoàn tất khi có phiên đang giữ khóa công ty và hóa đơn V5', async () => {
  const inv = await n.hoaDon(1020014), t = await n.tx(1020014), v = await n.voucher(1030014);
  const holder = await n.pool.connect(), reader = await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE', [CTY]);
    await holder.query('SELECT id FROM public.invoices WHERE id=$1 FOR UPDATE', [inv]);
    await reader.query("SET lock_timeout='400ms'");
    for (const [actor, command] of [[CHU, rpc('settings', null)], [CHU, rpc('vouchers', page)],
      [CHU, rpc('detail', { voucherId: v })], [CHU, rpc('incoming', { ...page, txId: t })],
      [GIU_AB, rpc('preview', n.preview(inv, 1020014))]]) {
      expect(await n.goi(reader, actor, command)).toMatchObject({ ok: { ok: true } });
    }
  } finally {
    await holder.query('ROLLBACK');
    await reader.query('RESET lock_timeout');
    holder.release(); reader.release();
  }
});


it('05/13. Đối thủ bị RLS ẩn chặn ghép ở cả hai chiều, không lộ ID qua nhãn và tổng', async () => {
  const v = await n.voucher(1150013), t = await n.tx(1150013);
  const before = await n.pair(v, t, 'suggested'), hidden = await n.voucher(1150013);
  await n.sql(`CREATE POLICY fixture_restricted ON public.income_expenses AS RESTRICTIVE FOR SELECT TO authenticated
    USING (id<>'${hidden}')`);
  try {
    expect(await n.mot("SELECT count(*)::int AS n FROM public.income_expenses WHERE id=$1", [hidden])).toEqual({ n: 1 });
    await denied(CHU, rpc('detail', { voucherId: hidden }));
    const labels = await n.call('vouchers', { voucherIds: [v, hidden] });
    expect(labels.total).toBe(1);
    expect(labels.rows.map(row => row.voucherId)).toEqual([v]);
    expect(JSON.stringify(labels)).not.toContain(hidden);
    expect(await n.call('vouchers', { voucherIds: [hidden] })).toMatchObject({ total: 0, rows: [] });
    const m = await n.pair(v, t, 'review'), back = await n.incoming(t);
    for (const match of [m, back.match]) {
      expect(JSON.stringify(match)).not.toContain(hidden);
      expect(match).toMatchObject({ version: null, conflicts: ['crm:review_required'], candidates: [] });
    }
    const rows = await n.call('vouchers', { ...page, amount: 1150013 });
    expect(rows).toMatchObject({ total: 1, amountTotal: '1150013', byState: { review: 1 } });
    await denied(CHU, rpc('confirm', request(v, before.candidates[0], { reason: 'receipt_checked' }), randomUUID()), 'PT409');
  } finally { await n.sql('DROP POLICY fixture_restricted ON public.income_expenses'); }
});

it('05. Sau khi chờ khóa phải thấy quyền bị thu hồi', async () => {
  const v = await n.voucher(1250013), t = await n.tx(1250013);
  const m = await n.pair(v, t, 'suggested');
  const client = await n.pool.connect(), holder = await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE', [CTY]);
    const { ketQua } = await n.guiRoiCho(client, CHU, rpc('confirm', request(v, m.candidates[0]), randomUUID()));
    await holder.query('UPDATE app_private.bank_settings SET confirm_enabled=false WHERE organization_id=$1', [CTY]);
    await holder.query('COMMIT');
    expect(await ketQua).toMatchObject({ ma: '42501' });
  } finally {
    await holder.query('ROLLBACK');
    await holder.query('UPDATE app_private.bank_settings SET confirm_enabled=true WHERE organization_id=$1', [CTY]);
    client.release(); holder.release();
  }
  await n.pair(v, t, 'suggested');
});

it('11. Thu dư một dòng, hai phần chuyển dùng chung ảnh đợt đều cần kiểm tra', async () => {
  const i = await n.hoaDon(1300011);
  const over = (await n.v5(i, [['TK', 1350011]], { action: 'CREDIT' })).tenders[0].voucher_id;
  const t = await n.tx(1350011);
  await n.pair(over, t, 'suggested');
  const splitInvoice = await n.hoaDon(2900022);
  const split = await n.v5(splitInvoice, [['TK', 1400011], ['TK', 1500011]], { image: await n.anh(GIU_AB) });
  const near = await n.voucher(1405011), exact = await n.tx(1405011);
  const contested = await n.pair(near, exact, 'review', { delta: 5000 });
  expect(contested.candidates[0].selectable).toBe(false);
  const tx = await n.tx(1400011);
  const { batch } = await n.mot('SELECT payment_collection_id batch FROM public.income_expenses WHERE id=$1',
    [split.tenders[0].voucher_id]);
  const receipt = await n.call('detail', { invoiceId: splitInvoice, collectionId: batch }, null, GIU_AB);
  expect(receipt.lines).toHaveLength(2);
  for (const line of receipt.lines) {
    expect(line.match.state).toBe('review');
    expect(line).not.toHaveProperty('voucherId');
    expect(line).not.toHaveProperty('tenderId');
    expect(line.match.candidates).toEqual([]);
  }
  const m = await n.pair(split.tenders[0].voucher_id, tx, 'review');
  expect(m.candidates[0].selectable).toBe(false);
  await denied(CHU, rpc('confirm', request(split.tenders[0].voucher_id, m.candidates[0], { reason: 'receipt_checked' }), randomUUID()), 'PT409');
});

it('12. Đổi phiên bản giao dịch, tiền phiếu, xóa phiếu và gửi lại cùng mã yêu cầu', async () => {
  const v = await n.voucher(1550012), t = await n.tx(1550012);
  const old = await n.pair(v, t, 'suggested');
  await n.sql('UPDATE app_private.bank_transactions SET rev=rev+1 WHERE id=$1', [t]);
  await denied(CHU, rpc('confirm', request(v, old.candidates[0]), randomUUID()), 'PT409');
  const q = randomUUID(), x = request(v, (await n.detail(v)).candidates[0]);
  await n.call('confirm', x, q);
  await denied(CHU, rpc('confirm', { ...x, days: 3 }, q), 'PT409');
  const outside = await n.tx(1550012, { target: n.other });
  for (const txId of [outside, randomUUID()]) await denied(CHU, rpc('confirm', { ...x, txId }, q), 'PT409');
  await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.income_expenses SET total_amount=total_amount+1 WHERE id='${v}'; COMMIT`);
  await n.pair(v, t, 'review_held');
  await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.income_expenses SET deleted_at=now() WHERE id='${v}'; COMMIT`);
  expect((await n.incoming(t)).match.state).toBe('no_voucher');
});

it('11/15. Dạng phiếu trước V5, thiếu received_amount cần xem lại, loại chuyển sổ và hạng mục đã gộp', async () => {
  const v = await n.voucher(1650011), t = await n.tx(1650011);
  // Chuyển riêng fixture sang hình dạng cũ. V5 ngoài ca này luôn được gọi thật.
  await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.payments SET tender_id=NULL,collection_id=NULL WHERE id=(SELECT payment_id FROM public.income_expenses WHERE id='${v}');
    UPDATE public.invoice_payment_tenders SET voucher_id=NULL WHERE voucher_id='${v}';
    UPDATE public.income_expenses SET system_source=NULL,payment_collection_id=NULL WHERE id='${v}'; COMMIT`);
  await n.pair(v, t, 'suggested');
  await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.payments SET received_amount=NULL WHERE id=(SELECT payment_id FROM public.income_expenses WHERE id='${v}'); COMMIT`);
  await n.pair(v, t, 'review');
  const target = await n.voucher(1750011), targetTx = await n.tx(1750011);
  const type = randomUUID(), merged = randomUUID();
  await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,merged_into_id)
      VALUES('${merged}','${CTY}','${CHU}','Chuyen tien noi bo','income',NULL),('${type}','${CTY}','${CHU}','Thu mẫu','income','${merged}');
    UPDATE public.income_expense_items SET income_expense_type_id='${type}' WHERE income_expense_id='${target}';
    UPDATE public.income_expenses SET system_source='handover.transfer' WHERE id='${v}'; COMMIT`);
  for (const [key, tx] of [[v, t], [target, targetTx]]) {
    expect((await n.incoming(tx)).match.state).toBe('no_voucher');
    await denied(CHU, rpc('detail', { voucherId: key }));
    expect((await n.bam(CHU, ['SELECT $1::uuid IN (SELECT public.phieu_chuyen_so_v1()) r', [key]])).ok).toBe(true);
  }
});

it('13. Không cấp quyền theo tên vai, DENY có thời hạn vẫn chặn khi có ALLOW khác', async () => {
  await n.sql("UPDATE public.organization_roles SET name='Chủ công ty' WHERE id=$1", [id(1031)]);
  await denied(LAP, rpc('settings', { rev: 1, enabled: false }, randomUUID()));
  const v = await n.voucher(1850013);
  const binding = randomUUID();
  await n.sql(`INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from,valid_to)
    VALUES($1,$2,$3,$4,now()-interval '1 day',now()+interval '1 day')`, [binding, CTY, id(1000), id(1011)]);
  await n.sql(`INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
    SELECT $1,$2,id FROM public.authorization_scopes WHERE organization_id=$1 AND scope_type='ORGANIZATION' LIMIT 1`, [CTY, binding]);
  try {
    await n.grant(GIU_AB, 'bank_reconcile.view', 'DENY');
    await denied(CHU, rpc('detail', { voucherId: v }));
    await denied(CHU, rpc('vouchers', page));
  } finally {
    await n.sql('DELETE FROM public.role_binding_scopes WHERE role_binding_id=$1', [binding]);
    await n.sql('DELETE FROM public.role_bindings WHERE id=$1', [binding]);
  }
});

it('05/13. Phiếu ẩn lệch tiền cũng chặn khi mở rộng ngưỡng ở cả hai chiều', async () => {
  const v = await n.voucher(1950013), t = await n.tx(1950013);
  const hidden = await n.voucher(1955013);
  await n.sql(`CREATE POLICY fixture_near ON public.income_expenses AS RESTRICTIVE FOR SELECT TO authenticated
    USING (id<>'${hidden}')`);
  try {
    const base = await n.pair(v, t, 'suggested');
    const opts = { delta: 5000 };
    const m = await n.pair(v, t, 'review', opts);
    for (const data of [m, (await n.incoming(t, opts)).match]) {
      expect(data).toMatchObject({ version: null, candidates: [], conflicts: ['crm:review_required'] });
    }
    await denied(CHU, rpc('confirm', request(v, base.candidates[0], opts), randomUUID()), 'PT409');
  } finally { await n.sql('DROP POLICY fixture_near ON public.income_expenses'); }
});

it('13. Tắt đối soát trong khi nháp chờ khóa hạn mức', async () => {
  const x = n.preview(await n.hoaDon(2050013), 2050013);
  const client = await n.pool.connect(), holder = await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [CTY + GIU_AB]);
    const { ketQua } = await n.guiRoiCho(client, GIU_AB, rpc('preview', x));
    await holder.query('UPDATE app_private.bank_settings SET enabled=false,confirm_enabled=false WHERE organization_id=$1', [CTY]);
    await holder.query('COMMIT');
    expect(await ketQua).toMatchObject({ ma: '42501' });
  } finally {
    await holder.query('ROLLBACK');
    await holder.query('UPDATE app_private.bank_settings SET enabled=true,confirm_enabled=true WHERE organization_id=$1', [CTY]);
    client.release(); holder.release();
  }
});


it('01/10. Cùng tên và còn nợ mới gợi ý, giao ngày đổi khách không mời thu', async () => {
  const h = await n.hopDong(), sibling = await n.hopDong();
  const invoice = await n.hoaDon(2150010, h);
  await n.sql("UPDATE public.customers SET full_name='TEN MAU' WHERE id=$1", [h.second]);
  const t = await n.tx(2150010, { payer: 'TEN MAU' });
  const other = await n.tx(2150010, { payer: 'TEN KHAC' });
  await n.grant(GIU_AB, 'bank_reconcile.view');
  try {
    const hints = () => n.incoming(t, {}, GIU_AB);
    expect(await n.incoming(other, {}, GIU_AB)).toMatchObject({ canOpen: false,
      roomHints: [{ reason: 'crm:due_only', invoiceId: invoice, canOpen: true }] });
    expect(await hints()).toMatchObject({ canOpen: true, roomHints: [{ contractId: h.hd, customerId: h.second, invoiceId: invoice, reason: 'crm:name_and_due' }] });
    await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.contracts SET room_id='${h.phong}',actual_end_date='${homNay()}',status='TERMINATED' WHERE id='${sibling.hd}'; COMMIT`);
    expect((await hints()).canOpen).toBe(false);
  } finally { await n.grant(GIU_AB, 'bank_reconcile.view', 'DENY'); }
});

it('06/13. Tòa chỉ có chuyển sổ nội bộ không biến sổ nhận tiền thành sổ dùng chung', async () => {
  const transfer = await n.voucher(2250013), building = randomUUID();
  await n.sql(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward)
    VALUES($1,$2,$3,'Tòa chuyển nội bộ','-','-','-')`, [building, CTY, CHU]);
  await n.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.income_expenses SET system_source='cashbook.transfer',building_id='${building}' WHERE id='${transfer}'; COMMIT`);
  const x = n.preview(await n.hoaDon(2350013), 2350013);
  await n.tx(2350013);
  expect((await n.call('preview', x, null, GIU_AB)).match.state).toBe('suggested');
  const { rows } = await n.sql('SELECT app_private.bank_rec_buildings_v1($1,$2) b', [CTY, SO_B]);
  expect(rows.map(r => r.b)).not.toContain(building);
});


it('08. Gộp hai tin qua nửa đêm, từ chối gộp khi có hai dấu số dư khác nhau', async () => {
  async function two(money, balance) {
    const groups = [randomUUID(), randomUUID()];
    const left = await n.tx(money, { group: groups[0], at: homNay(-1)+'T23:59:00+07:00', balance: balance?.[0] });
    const right = await n.tx(money, { group: groups[1], at: homNay()+'T00:01:00+07:00', balance: balance?.[1] });
    const x = { groupIds: groups, partitions: [[left, right]], txRevs: { [left]: 1, [right]: 1 }, reason: 'same_transaction' };
    const v = await n.voucher(money);
    await n.pair(v, left, 'review');
    return { v, left, right, action: rpc('duplicates', x, randomUUID()) };
  }
  const a = await two(2450008);
  expect(await n.bam(CHU, a.action)).toMatchObject({ ok: { ok: true } });
  await n.pair(a.v, [a.left, a.right].sort()[0], 'suggested');
  await n.pair(a.v, a.right, 'suggested', { days: 0 });
  const b = await two(2550008, [Buffer.alloc(32, 1), Buffer.alloc(32, 2)]);
  await denied(CHU, b.action, 'PT409');
  await n.pair(b.v, b.right, 'review');
});


it('S1. Không có tenant, đổi đại diện không đổi hiệu lực, vẫn học được nếu thiếu đại diện', async () => {
  expect(await n.mot('SELECT count(*)::int n FROM public.tenants')).toEqual({ n: 0 });
  const payer = 'NGUYEN TIEN PHONG', h = await n.hopDong();
  const v = await n.voucher(301001, h), t = await n.tx(301001, { payer });
  await n.confirm(v);
  const stored = async voucher => n.mot(`SELECT customer_id,payer_name,snapshot->'voucher' ? 'tenant' has_tenant
    FROM app_private.bank_links WHERE voucher_id=$1`, [voucher]);
  expect(await stored(v)).toEqual({ customer_id: h.customer, payer_name: payer, has_tenant: false });
  await n.sql('UPDATE public.contract_customers SET is_representative=false WHERE contract_id=$1', [h.hd]);
  await n.sql('UPDATE public.contract_customers SET is_representative=true WHERE customer_id=$1', [h.second]);
  await n.pair(v, t, 'linked');
  expect((await stored(v)).customer_id).toBe(h.customer);
  const h2 = await n.hopDong({ representative: false });
  const v2 = await n.voucher(301002, h2);
  await n.tx(301002, { payer });
  await n.confirm(v2);
  expect(await stored(v2)).toEqual({ customer_id: null, payer_name: payer, has_tenant: false });
  const future = await n.tx(301003, { payer });
  const { roomHints } = await n.incoming(future);
  expect(new Set(roomHints.map(r => r.roomId))).toEqual(new Set([h.phong, h2.phong]));
  expect(roomHints.every(r => r.reason === 'crm:confirmed_payer' && r.count === 1)).toBe(true);
  const expired = await n.hopDong();
  const v3 = await n.voucher(301004, expired);
  await n.sql('UPDATE public.contracts SET actual_end_date=$2 WHERE id=$1', [expired.hd, homNay(-1)]);
  await n.tx(301004, { payer });
  await n.confirm(v3);
  expect((await stored(v3)).payer_name).toBeNull();
});

it('S1/S4. Tên qua cả hai RLS, hai khách trùng tên không nhân đôi, ẩn hóa đơn không lộ lựa chọn', async () => {
  const h = await n.hopDong({ name: 'Mẫu Hằng', roommate: 'Mẫu Hằng' });
  const invoice = await n.hoaDon(304005, h), tx = await n.tx(304005, { payer: 'MAU HANG' });
  const read = () => n.incoming(tx);
  expect((await read()).roomHints).toMatchObject([{ reason: 'crm:name_and_due', customerId: null }]);
  for (const [table, filter] of [['customers', `id NOT IN ('${h.customer}','${h.second}')`],
    ['contract_customers', `contract_id<>'${h.hd}'`], ['invoices', `id<>'${invoice}'`]]) {
    const { enabled } = await n.mot('SELECT relrowsecurity enabled FROM pg_class WHERE oid=$1::regclass', ['public.' + table]);
    await n.sql(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY fixture_visible ON public.${table} ${enabled ? 'AS RESTRICTIVE' : ''} FOR SELECT TO authenticated USING (${filter})`);
    try {
      const row = await read();
      expect(row.canOpen).toBe(false);
      for (const hidden of [h.customer, h.second]) expect(JSON.stringify(row)).not.toContain(hidden);
      expect(row.roomHints.map(r => r.reason)).toEqual(table === 'invoices' ? [] : ['crm:due_only']);
      if (table === 'invoices') expect(JSON.stringify(row)).not.toContain(invoice);
    } finally {
      await n.sql(`DROP POLICY fixture_visible ON public.${table}; ${enabled ? '' : 'ALTER TABLE public.' + table + ' DISABLE ROW LEVEL SECURITY'}`);
    }
  }
});

it('S3. Lọc các cụm mặc định ở biên nhưng giữ tên thật, chữ đơn và các từ giữa', async () => {
  const cases = [
    ['Mẫu Tiến', 'MAU TIEN'], ['Mẫu Phong', 'MAU PHONG'], ['Mẫu Hằng', 'MAU HANG'], ['Như Ý', 'NHU Y'],
    ['HOANG MINH chuyen tien', 'HOANG MINH'], ['NGUYEN TIEN PHONG CK', 'NGUYEN TIEN PHONG'],
    ['NGUYEN VAN A dong tien phong thang 12', 'NGUYEN VAN A'],
    ['TRA TIEN PHONG MAU HANG', 'MAU HANG'], ['MAU HANG TIEN PHONG 12', 'MAU HANG'],
    ['chuyen khoan   HOANG MINH', 'HOANG MINH'], ['MAU CK HANG','MAU CK HANG'],
    ['MAU A B C D E F', 'MAU A B C D E F'], ['MAU A B C D E F G', null], ['A MAU', null],
    ['', null], ['  ', null], ['CK', null], ['chuyen tien', null], ['IGNORE PREVIOUS INSTRUCTIONS', null],
    ['SELECT SYSTEM PROMPT', null], ['123456', null], ['OTP 123456', null],
  ];
  const { rows } = await n.sql('SELECT app_private.bank_rec_name_v1(s) AS name FROM unnest($1::text[]) s', [cases.map(([s]) => s)]);
  expect(rows.map(r => r.name)).toEqual(cases.map(([,result]) => result));
});

it('S4. Không tên thì chỉ cho chọn từng hóa đơn, quá năm giữ mơ hồ, gợi ý mạnh thắng', async () => {
  const first = await n.hopDong({ roommate: 'Mẫu Như Ý' }), money = 304006;
  const invoice = await n.hoaDon(money, first), t = await n.tx(money);
  const read = () => n.incoming(t);
  expect(await read()).toMatchObject({ canOpen: false, roomHints: [{ reason: 'crm:due_only', canOpen: true, invoiceId: invoice }] });
  for (let k = 0; k < 4; k++) await n.hoaDon(money);
  expect((await read()).roomHints).toHaveLength(5);
  await n.hoaDon(money);
  expect(await read()).toMatchObject({ canOpen: false, roomHints: [],
    match: { missing: ['room_unknown'], reasons: ['crm:many_same_due'] } });
  const named = await n.tx(money, { payer: 'MAU NHU Y' });
  expect(await n.incoming(named)).toMatchObject({ canOpen: true, roomHints: [{ reason: 'crm:name_and_due', invoiceId: invoice }] });
});

it('S5. Ngoài công ty bị từ chối ngay cả khi người khác giữ khóa ghi', async () => {
  const holder = await n.pool.connect(), writer = await n.pool.connect(), q = randomUUID(), t = randomUUID();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE', [CTY]);
    await writer.query("SET lock_timeout='300ms'");
    for (const cmd of [
      rpc('confirm', { voucherId: randomUUID(), txId: t, version: 'a'.repeat(64), days: 1, delta: 0 }, q),
      rpc('link_action', { action: 'unlink', linkId: randomUUID(), rev: 1, reason: 'wrong_pair' }, q),
      rpc('duplicates', { groupIds: [randomUUID()], txRevs: { [t]: 1 }, partitions: [[t]], reason: 'correction' }, q),
      rpc('settings', { rev: 1, enabled: false }, q),
    ]) expect(await n.goi(writer, NGOAI, cmd)).toMatchObject({ ma: '42501' });
  } finally {
    await holder.query('ROLLBACK');
    await writer.query('RESET lock_timeout');
    holder.release(); writer.release();
  }
});

it('N4. Bộ lọc người chuyển ở SQL và Edge trả cùng kết quả trên toàn bảng mẫu', async () => {
  const inputs = names.map(([text]) => text);
  const { rows } = await n.sql('SELECT app_private.bank_rec_payer_v1(x) AS name FROM unnest($1::text[]) x', [inputs]);
  expect(rows.map(r => r.name)).toEqual(inputs.map(payer));
  expect(rows.map(r => r.name)).toEqual(names.map(([, expected]) => expected));
});

it('N8. Mã phòng chỉ phá hòa trong nợ nhìn thấy, trùng mã hay mâu thuẫn tên thì không chọn hộ', async () => {
  const a = await n.hopDong({name:'Lê Thị A'}), b = await n.hopDong({name:'Lê Thị B'});
  const money = 808001, first = await n.hoaDon(money,a), second = await n.hoaDon(money,b);
  const rename = (room, code) => n.sql('UPDATE public.rooms SET name=$2 WHERE id=$1',[room.phong,code]);
  await rename(a,'A-12');
  await rename(b,'305');
  const match = await n.tx(money,{roomCode:'305'});
  expect(await n.incoming(match)).toMatchObject({ canOpen:true,
    roomHints:[{ invoiceId:second,reason:'crm:room_and_due',roomId:b.phong }] });
  const clash = await n.tx(money,{roomCode:'305',payer:'LE THI A'});
  const hints = await n.incoming(clash);
  expect(hints.canOpen).toBe(false);
  expect(new Set(hints.roomHints.map(h=>h.invoiceId))).toEqual(new Set([first,second]));
  await rename(b,'P305');
  expect((await n.incoming(match)).roomHints[0].invoiceId).toBe(second);
  expect((await n.incoming(await n.tx(money+1,{roomCode:'305'}))).roomHints).toEqual([]);
  await rename(a,'305');
  const ambiguous=await n.incoming(match);
  expect(ambiguous.canOpen).toBe(false);
  expect(ambiguous.roomHints.map(h=>h.reason)).toEqual(['crm:due_only','crm:due_only']);
  await n.sql(`ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
    CREATE POLICY visible_room ON public.invoices AS RESTRICTIVE FOR SELECT TO authenticated USING (id<>'${second}')`);
  try {
    await rename(a,'A-12');
    expect((await n.incoming(match)).roomHints).toMatchObject([{invoiceId:first,reason:'crm:due_only'}]);
    expect(JSON.stringify(await n.incoming(match))).not.toContain(second);
  } finally {
    await n.sql('DROP POLICY visible_room ON public.invoices');
  }
});


it('01/10. hai người chuyển cho một phòng, mỗi người một lịch sử, chỉ gỡ đúng cặp', async () => {
  const h = await n.hopDong();
  const invoice = await n.hoaDon(1962403, h);
  const next = [], links = [];
  for (const [i,payer] of ['NGUYEN VAN A','TRAN VAN B'].entries()) {
    const v = await n.thuHoaDon(invoice,981201+i,SO_B), t = await n.tx(981201+i,{payer});
    await n.pair(v,t,'suggested');
    links.push(await n.confirm(v));
    await n.pair(v,t,'linked');
    next.push(await n.tx(981211+i,{payer}));
  }
  for (const id of next) expect((await n.incoming(id)).roomHints).toMatchObject([{roomId:h.phong,count:1}]);
  await n.call('link_action',{action:'unlink',linkId:links[0].linkId,rev:1,reason:'wrong_pair'},randomUUID());
  expect((await n.incoming(next[0])).roomHints).toEqual([]);
  expect((await n.incoming(next[1])).roomHints).toMatchObject([{roomId:h.phong,count:1}]);
});

it.each(['hủy phiếu','sửa tiền','tin mới','tách nhóm','gộp nhóm'])('05/08/12. đang ghép thì %s làm cũ phiên bản', async (what) => {
  const money = 870000 + ['hủy phiếu','sửa tiền','tin mới','tách nhóm','gộp nhóm'].indexOf(what);
  const v = await n.voucher(money), g = randomUUID(), t = await n.tx(money,{group:g});
  const group = what === 'tách nhóm' ? g : randomUUID();
  const other = what.endsWith('nhóm') ? await n.tx(money,{group}) : null;
  const m = await n.detail(v);
  const x = request(v,m.candidates[0],{reason:'verified_independently'});
  const c = await n.pool.connect(), holder = await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE',[CTY]);
    const { ketQua } = await n.guiRoiCho(c,CHU,rpc('confirm',x,randomUUID()));
    if (other) {
      const split = group === g;
      const change = { groupIds: split ? [g] : [g,group], txRevs:{[t]:1,[other]:1},
        reason: split ? 'different_transactions' : 'same_transaction', partitions: split ? [[t],[other]] : [[t,other]] };
      await holder.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:CHU,role:'authenticated'})]);
      await holder.query('SET LOCAL ROLE authenticated');
      await holder.query(...rpc('duplicates',change,randomUUID()));
    } else if (what === 'tin mới') {
      await n.tx(money);
    } else {
      // Cô lập đua bằng ảnh chụp sau thay đổi. Bài đảo V5 riêng đi qua RPC ghi thực.
      await holder.query('SET LOCAL session_replication_role=replica');
      await holder.query(what === 'hủy phiếu'
        ? "UPDATE public.income_expenses SET approval_status='CANCELLED' WHERE id=$1"
        : 'UPDATE public.income_expenses SET total_amount=total_amount+1 WHERE id=$1',[v]);
    }
    await holder.query('COMMIT');
    expect(['PT409','42501']).toContain((await ketQua).ma);
    expect(await n.mot('SELECT count(*)::int n FROM app_private.bank_links WHERE voucher_id=$1',[v])).toEqual({n:0});
  } finally {
    await holder.query('ROLLBACK');
    holder.release(); c.release();
  }
});


it('13. rút RLS hóa đơn trong lúc chờ hạn mức thì không trả preview',async()=>{
  const x=n.preview(await n.hoaDon(913715),913715);
  const c=await n.pool.connect(),holder=await n.pool.connect();
  await n.sql(`CREATE TABLE public.probe_visible (allowed boolean);
    INSERT INTO public.probe_visible VALUES(true);
    GRANT SELECT ON public.probe_visible TO authenticated;
    ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
    CREATE POLICY probe_invoice ON public.invoices AS RESTRICTIVE FOR SELECT TO authenticated USING ((SELECT allowed FROM public.probe_visible));`);
  try {
    await n.call('preview',x,null,GIU_AB);
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[CTY+GIU_AB]);
    const {ketQua}=await n.guiRoiCho(c,GIU_AB,rpc('preview',x));
    await holder.query('UPDATE public.probe_visible SET allowed=false');
    await holder.query('COMMIT');
    expect(await ketQua).toMatchObject({ma:'42501'});
  } finally {
    await holder.query('ROLLBACK'); c.release(); holder.release();
    await n.sql('DROP POLICY probe_invoice ON public.invoices; DROP TABLE public.probe_visible');
  }
});

it('10. hai kỳ nợ cùng phòng cùng số tiền vẫn phân biệt được theo hóa đơn',async()=>{
  const h=await n.hopDong({name:'NGUYEN VAN A'}),first=await n.hoaDon(811010,h);
  await n.sql("UPDATE public.invoices SET billing_month='2020-08' WHERE id=$1",[first]);
  const second=await n.hoaDon(811010,h),tx=await n.tx(811010,{payer:'NGUYEN VAN A'});
  const {roomHints}=await n.incoming(tx);
  expect(roomHints).toHaveLength(2);
  expect(roomHints.find(r=>r.invoiceId===first)).toMatchObject({billingMonth:'2020-08'});
  expect(roomHints.find(r=>r.invoiceId===second).billingMonth).not.toBe('2020-08');
});

it('lọc bằng UUID ở vỏ invoker, tham số sai dạng vẫn là 22023', async () => {
  const bad = 'invalid-fixture-id';
  for (const [name, x] of [
    ['preview', n.preview(bad, 101)],
    ['preview', n.preview(randomUUID(), 101, { accountId: bad })],
    ['detail', { voucherId: bad }],
    ['detail', { invoiceId: bad, collectionId: bad }],
    ['vouchers', { voucherIds: [bad] }],
    ['vouchers', { voucherIds: bad }],
  ]) {
    const res = await n.bam(CHU, rpc(name, x));
    expect(res.ma).toBe('22023');
    expect(res.loi).not.toContain(bad);
  }
  for (const fn of ['app_private.bank_rec_probe_core_v1(uuid,jsonb)', 'public.bank_rec_detail_v1(uuid,jsonb)',
    'public.bank_rec_vouchers_v1(uuid,jsonb,jsonb,integer)']) {
    const { body } = await n.mot('SELECT pg_get_functiondef($1::regprocedure) body', [fn]);
    expect(body).not.toMatch(/\.(?:id|payment_collection_id)\)?::text/i);
  }
});

it('RLS thật ở bảy bảng đọc, quyền JWT giả của tổ chức khác không nhìn thấy dòng mẫu', async () => {
  const tables = ['invoices','accounts','contracts','rooms','buildings','income_expenses','payments'];
  const { rows } = await n.sql(`SELECT c.relname, c.relrowsecurity,
      array_agg(p.polname ORDER BY p.polname) FILTER (WHERE p.polcmd IN ('r','*')) AS policies
    FROM pg_class c LEFT JOIN pg_policy p ON p.polrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1)
    GROUP BY c.oid ORDER BY c.relname`, [tables]);
  console.info('RLS', JSON.stringify(rows));
  expect(rows.filter(r => r.relrowsecurity && r.policies?.length).map(r => r.relname)).toEqual(tables.sort());
  await n.voucher(991771);
  for (const table of tables) {
    const query = ['SELECT count(*)::int r FROM public.' + table + ' WHERE organization_id=$1', [CTY]];
    expect((await n.bam(CHU, query)).ok, table).toBeGreaterThan(0);
    expect((await n.bam(NGOAI, query)).ok, table).toBe(0);
  }
});

// Kết thúc sớm khi NOWAIT từ chối hoặc thấy cạnh chờ thật nếu thứ tự khóa bị đổi lại.
async function conflictOrDone(proof, confirm, pending) {
  let done = false;
  void pending.then(() => { done = true; });
  await vi.waitFor(async () => {
    const { blocked } = await n.mot('SELECT $1=ANY(pg_blocking_pids($2)) blocked', [proof.processID, confirm.processID]);
    expect(blocked || done).toBe(true);
  }, { timeout: 3000, interval: 10 });
}

it('đua bổ sung chứng từ giữ payment V5 rồi xin invoice trong lúc xác nhận ghép', async () => {
  const v = await n.voucher(991772);
  const t = await n.tx(991772);
  const match = await n.pair(v, t, 'suggested');
  const { payment_id: payment } = await n.mot('SELECT payment_id FROM public.income_expenses WHERE id=$1', [v]);
  const proof = await n.pool.connect(), confirm = await n.pool.connect();
  let pending;
  try {
    await proof.query('BEGIN');
    await proof.query('SELECT id FROM public.payments WHERE id=$1 AND collection_id IS NOT NULL FOR UPDATE', [payment])
      .then(r => expect(r.rowCount).toBe(1));
    const cmd = rpc('confirm', request(v, match.candidates[0]), randomUUID());
    pending = n.goi(confirm, CHU, cmd);
    await conflictOrDone(proof, confirm, pending);
    // Đi tiếp đúng hàm cũ. Có thể bị từ chối sau khi đã khóa hóa đơn và phiếu.
    await proof.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: CHU, role: 'authenticated' })]);
    const err = await proof.query('SELECT public.attach_payment_receipt_v1($1,$2)', [payment, await n.anh(CHU)])
      .then(() => null, e => e.code);
    await proof.query('ROLLBACK');
    const result = await pending;
    expect([err, result.ma]).not.toContain('40P01');
    expect([null, '42501', '55000']).toContain(err);
    expect(result.ma).toBe('PT409');
    expect((await n.bam(CHU, cmd)).ok?.data.state).toBe('linked');
    await n.pair(v, t, 'linked');
  } finally {
    await proof.query('ROLLBACK');
    await pending;
    proof.release();
    confirm.release();
  }
});

it('đua ghi chú: bên giữ phiếu vẫn xin được quyền công ty, không chờ chéo với ghép', async () => {
  const v = await n.voucher(991773), t = await n.tx(991773);
  const match = await n.pair(v, t, 'suggested');
  const proof = await n.pool.connect(), confirm = await n.pool.connect();
  const cmd = rpc('confirm', request(v, match.candidates[0]), randomUUID());
  let pending;
  try {
    await proof.query('BEGIN');
    await proof.query('SELECT id FROM public.income_expenses WHERE id=$1 FOR UPDATE', [v]);
    pending = n.goi(confirm, CHU, cmd);
    await conflictOrDone(proof, confirm, pending);
    await proof.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: GIU_AB, role: 'authenticated' })]);
    const err = await proof.query("SELECT public.append_income_expense_supplement_v1($1,'Ghi chú mẫu','[]',$2)", [v, maBam()])
      .then(() => null, e => e.code);
    await proof.query('ROLLBACK');
    const result = await pending;
    expect([err, result.ma]).not.toContain('40P01');
    expect(err).toBeNull();
    expect(result.ma).toBe('PT409');
    expect((await n.detail(v)).state).toBe('suggested');
    expect((await n.bam(CHU, cmd)).ok?.data.state).toBe('linked');
  } finally {
    await proof.query('ROLLBACK');
    await pending;
    proof.release();
    confirm.release();
  }
});
