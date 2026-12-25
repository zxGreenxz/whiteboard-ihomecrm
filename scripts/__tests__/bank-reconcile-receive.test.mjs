import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CHU, CTY, CTY_KHAC, homNay, maBam, NGOAI, SO_A, SO_B, SO_KHAC } from './mot-duong-thu-chi-nen.mjs';
import { dates } from './bank-reconcile-fixture.mjs';
import { admin, bind, ready, receiveSetup, workerRequest } from './bank-reconcile-receive-fixture.mjs';
import { createHandler } from '../../supabase/functions/bank-reconcile-worker/index.ts';

vi.setConfig({ testTimeout: 45000 });
let n;
beforeAll(async () => {
  n = await receiveSetup();
}, 120000);
afterAll(async () => {
  await n?.dong();
}, 60000);

it('Tin mã hóa, khảo sát khi tắt, xếp sổ N/K, bật sau khi gắn, phiếu V5 cũ được gợi ý hai chiều', async () => {
  const v = await n.voucher(123409);
  await n.call('settings', { enabled: false, rev: 1 }, randomUUID());
  const s = await n.source(), sourceId = s.sourceId;
  const e = await s.send('TK 0000001101 +123409 VND. SD sau GD: 789000 VND. ND: KHACH MAU chuyen tien');
  await s.send('TK 0000001101 +123409 VND. SD sau GD: 789000 VND', 'app');
  await s.send('TK 0000001102 +97333 VND');
  await s.send('Báo có +234567 VND');
  await s.send('TK 0000001101 +123409 VND', 'test');
  expect(await n.wake(e, sourceId)).toEqual({ queued: false });
  expect(await n.dispatch()).toEqual([]);
  expect((await n.inspect(sourceId)).queued).toBe(4);
  const data = await n.sources({ sourceId });
  if (process.env.SHOW_BANK_FIXTURE === '1') console.info(JSON.stringify({ ok: true, data }));
  expect(data).toMatchObject({ remaining: 0, inspecting: 0, errors: 0, next: null });
  expect(new Set(data.rows.map(r => r.accountKey)).size).toBe(3);
  expect(data.rows).toHaveLength(3);
  const account = data.rows.find((r) => r.tail4 === '1101');
  expect(account.channels.map((c) => c.channel)).toEqual(['app', 'sms']);
  const row = { ...account, ...account.channels[1] };
  expect(row).toMatchObject({ bankCode: 'Vietcombank', n: 2, status: 'unmapped' });
  expect(row.books[0]).toMatchObject({ accountId: SO_B, k: 2 });
  expect(data.rows.some((r) => r.status === 'no_tail')).toBe(true);
  const first = await n.sources({ sourceId }, null, 2);
  const second = await n.sources({ sourceId }, first.next, 2);
  expect([...first.rows, ...second.rows]).toEqual(data.rows);
  expect(second.next).toBeNull();
  expect(await n.bam(CHU, ['SELECT public.bank_rec_sources_v1($1,NULL,5) r', [dates]])).toMatchObject({
    ma: '42501',
  });
  expect(await n.bam(CHU, ['SELECT public.bank_rec_map_v1($1,$2) r', [randomUUID(), bind(row)]])).toMatchObject({
    ma: '42501',
  });
  expect(
    await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [
      randomUUID(),
      bind(row, { accountId: SO_KHAC }),
    ]]),
  ).toMatchObject({ ma: '42501' });
  expect(
    await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [
      randomUUID(),
      bind(data.rows.find((r) => r.status === 'no_tail'), { singleAccount: true }),
    ]]),
  ).toMatchObject({ ma: 'PT409' });
  const q = randomUUID(), action = bind(row);
  const mapping = await n.map(action, q);
  expect(await n.map(action, q)).toEqual({ ...mapping, replayed: true });
  expect((await n.sources({ sourceId })).mappings[0]).toMatchObject({
    mappingId: mapping.mappingId,
    observationId: row.observationId,
    label: expect.any(String),
    accountId: SO_B,
  });
  await n.map(bind({ ...account, ...account.channels[0] }, { receiverId: mapping.receiverId }));
  expect(await n.dispatch()).toEqual([]);
  await n.call('settings', { enabled: true, confirmEnabled: true, rev: 2 }, randomUUID());
  expect(await n.drain()).toBe(4);
  const tx = await n.lookup(e);
  expect(tx.state).toBe('done');
  expect(tx.dup_state).toBe('merged');
  const rep = await n.incoming(tx.tx_id);
  expect(rep.members).toHaveLength(2);
  expect(rep.match.state).toBe('suggested');
  expect(rep.match.candidates[0].voucherId).toBe(v);
  const detail = await n.detail(v);
  expect(detail.state).toBe('suggested');
  expect(rep.members.map((m) => m.txId)).toContain(detail.candidates[0].txId);
  expect(detail.candidates[0].version).toBe(rep.match.candidates[0].version);
  const before = await n.lookup(e);
  await n.map({ sourceId, ...dates, action: 'requeue' });
  await n.drain();
  expect(await n.lookup(e)).toMatchObject({ tx_id: before.tx_id, rev: before.rev, group_id: before.group_id });
});

it('Hai kết nối giữ giao dịch finish đồng thời, đợi khóa thật, không nhân nhóm', async () => {
  const s = await ready(n, '2202');
  const events = await Promise.all([
    s.send(171717, 'SD sau GD: 999911 VND'),
    s.send(171717, 'SD sau GD: 999911 VND'),
  ]);
  const tickets = await Promise.all(events.map(async (e) => (await n.wake(e, s.sourceId)).ticket));
  const clients = await Promise.all([n.pool.connect(), n.pool.connect()]);
  let enter, release;
  const entered = new Promise((r) => {
      enter = r;
    }),
    go = new Promise((r) => {
      release = r;
    });
  const work = clients.map(async (c, i) => {
    const rpc = async (name, args) => {
      if (name !== 'bank_rec_finish_v1') return n.rpc(name, args);
      if (i === 1) await entered;
      await c.query('BEGIN');
      try {
        const result = await n.rpc(name, args, c);
        if (i === 0) {
          enter();
          await go;
        }
        await c.query('COMMIT');
        return result;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    };
    return createHandler({ env: n.env, rpc })(workerRequest([tickets[i]]));
  });
  try {
    await entered;
    await vi.waitFor(async () => {
      const r = await n.mot('SELECT $1=ANY(pg_blocking_pids($2)) blocked', [
        clients[0].processID,
        clients[1].processID,
      ]);
      expect(r.blocked).toBe(true);
    }, { timeout: 3000 });
  } finally {
    release();
    const results = await Promise.all(work);
    clients.forEach((c) => c.release());
    expect(results.map((r) => r.status)).toEqual([200, 200]);
  }
  const [left, right] = await Promise.all(events.map(n.lookup));
  expect(left.tx_id).not.toBe(right.tx_id);
  expect(left.group_id).toBe(right.group_id);
  expect(left.dup_state).toBe('merged');
  const other = await s.send(171717, 'SD sau GD: 999912 VND');
  await n.drain();
  expect((await n.lookup(other)).group_id).not.toBe(left.group_id);
  const bridge = await s.send(171717);
  await n.drain();
  expect((await n.lookup(bridge)).dup_state).toBe('conflict');
});

it('Thu hồi sổ sai không tự di chuyển liên kết đã xác nhận', async () => {
  const s = await ready(n, '2203');
  const v = await n.voucher(182311);
  const event = await s.send(182311);
  await n.drain();
  const before = await n.lookup(event);
  await n.confirm(v);
  const close = {
    sourceId: s.sourceId,
    action: 'revoke',
    orgId: CTY,
    accountId: SO_B,
    mappingId: s.mapping.mappingId,
    rev: 1,
    reason: 'wrong_book',
  };
  await n.map(close);
  expect((await n.detail(v)).state).toBe('review_held');
  await n.map(bind(s.row, { accountId: SO_A }));
  await n.drain();
  expect(await n.lookup(event)).toMatchObject({
    tx_id: before.tx_id,
    account_id: SO_B,
    state: 'obsolete',
    reason: 'review_held',
  });
  expect((await n.detail(v)).state).toBe('review_held');
  expect(await n.lookup(s.e)).toMatchObject({ account_id: SO_A, state: 'done' });
  expect(await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [randomUUID(), close]])).toMatchObject({
    ma: 'PT409',
  });
});

it('Phân quyền, trùng đuôi, tin ra và thử, tạm dừng lô, từ chối dấu môi trường trống', async () => {
  const s = await n.source(), sourceId = s.sourceId;
  const a = await s.send('TK 0001004404 +113004 VND');
  await s.send('TK 0002004404 +113005 VND');
  const tail = await s.send('TK ****4404 +113006 VND');
  const out = await s.send('TK 0001004404 -113007 VND');
  const test = await s.send('TK 0001004404 +113004 VND', 'test');
  expect(await n.wake(test, sourceId)).toEqual({ queued: false });
  const { batchId } = await n.map({ action: 'inspect', sourceId, ...dates });
  await n.sql("UPDATE test_env.danh_dau SET ref=''");
  expect(await n.dispatch()).toEqual([]);
  await n.sql("UPDATE test_env.danh_dau SET ref='abcdefghijklmnopqrst'");
  await n.map({ action: 'pause', sourceId, batchId, ...dates });
  expect(await n.dispatch()).toEqual([]);
  await n.map({ action: 'resume', sourceId, batchId, ...dates });
  await n.drain();
  const rows = (await n.sources({ sourceId })).rows;
  expect(rows).toHaveLength(3);
  await n.map(bind(rows.find((r) => r.observationId === a)));
  await n.drain();
  expect(await n.lookup(tail)).toMatchObject({ state: 'unmapped', reason: 'ambiguous_account', tx_id: null });
  expect(await n.lookup(out)).toMatchObject({ state: 'ignored', reason: 'out', tx_id: null });
  expect((await n.sql('SELECT 1 FROM app_private.bank_transaction_events WHERE event_id=$1', [test])).rowCount)
    .toBe(0);
  expect(await n.bam(CHU, ['SELECT public.bank_rec_claim_v1($1) r', [randomUUID()]])).toMatchObject({
    ma: '42501',
  });
  expect(await n.bam(admin, ['SELECT public.bank_rec_sources_v1($1,NULL,50) r', [{ ...dates, extra: 'invalid' }]]))
    .toMatchObject({ ma: '22023' });
});

it('Lỗi giải mã thử lại có hạn, lý do và nhật ký không mang nội dung', async () => {
  const s = await ready(n, '2206');
  const e = await s.send(150923, 'ND: KHACH GIA chuyen tien');
  await n.sql("UPDATE app_private.bank_inbound_events SET ciphertext=repeat('z',40) WHERE id=$1", [e]);
  for (let i = 1; i <= 3; i++) {
    await n.drain();
    expect(await n.lookup(e)).toMatchObject({
      attempts: i,
      state: i === 3 ? 'failed' : 'queued',
      reason: 'decrypt',
      tx_id: null,
    });
    await n.sql('UPDATE app_private.bank_transaction_events SET next_at=now() WHERE event_id=$1', [e]);
  }
  expect(await n.drain()).toBe(0);
  const logs = await n.sql(`SELECT meta::text data FROM app_private.bank_audit UNION ALL
    SELECT detail::text FROM app_private.bank_event_audit UNION ALL SELECT reason FROM app_private.bank_transaction_events`);
  expect(JSON.stringify(logs.rows)).not.toMatch(/KHACH GIA|0000002206|150923 VND|chuyen tien/);
});

it('Có tài khoản thứ hai thì thu hồi bằng chứng thiếu đuôi cả trước và sau', async () => {
  const s = await n.source(), sourceId = s.sourceId;
  const e = await s.send('Báo có +113201 VND');
  await n.inspect(sourceId);
  const row = (await n.sources({ sourceId })).rows[0];
  await n.map(bind(row, { singleAccount: true }));
  await n.drain();
  expect((await n.lookup(e)).state).toBe('done');
  await s.send('TK 0000007733 +140003 VND');
  await n.drain();
  expect(await n.lookup(e)).toMatchObject({ state: 'unmapped', reason: 'ambiguous_account' });
  const after = await s.send('Báo có +113202 VND');
  await n.drain();
  expect(await n.lookup(after)).toMatchObject({ tx_id: null, reason: 'ambiguous_account' });
  expect(
    (await n.sql('SELECT 1 FROM app_private.bank_rec_tx_v1($1,NULL,$2)', [CTY, [(await n.lookup(e)).tx_id]]))
      .rowCount,
  ).toBe(0);
});

it('Đổi thiết bị không kẹt lô. Dừng khi đang thử lần 3 rồi tiếp tục được', async () => {
  const s = await n.source(), sourceId = s.sourceId;
  const event = await s.send('TK 0000007701 +123405 VND');
  const { batchId } = await n.map({ action: 'inspect', sourceId, ...dates });
  const [[ticket]] = await n.dispatch();
  await n.rpc('bank_rec_claim_v1', { ticket });
  await n.sql('UPDATE app_private.bank_transaction_events SET attempts=3 WHERE event_id=$1', [event]);
  for (const action of ['pause', 'resume']) await n.map({ action, sourceId, batchId, ...dates });
  expect(await n.drain()).toBe(1);
  expect((await n.lookup(event)).state).toBe('unmapped');
  await n.map({ action: 'inspect', sourceId, ...dates });
  await n.sql('UPDATE app_private.bank_event_sources SET device_id=gen_random_uuid() WHERE id=$1', [sourceId]);
  expect(await n.drain()).toBe(0);
  expect(await n.lookup(event)).toMatchObject({ state: 'unknown', reason: 'source_changed' });
});

it('Hai tin cùng mã, khác số dư thì xung đột. Đóng kỳ giữ giao dịch cũ', async () => {
  const s = await ready(n, '9301', homNay(-2) + 'T10:00:00+07:00');
  const time = homNay(-1) + 'T09:40:00+07:00';
  const one = await s.send(155500, 'Mã GD: DEMO99001. SD sau GD: 310001 VND', time);
  const two = await s.send(155500, 'Mã GD: DEMO99001. SD sau GD: 310002 VND', time);
  await n.drain();
  expect((await n.lookup(one)).dup_state).toBe('conflict');
  expect((await n.lookup(two)).dup_state).toBe('conflict');
  await n.map({
    action: 'close',
    sourceId: s.sourceId,
    mappingId: s.mapping.mappingId,
    accountId: SO_B,
    orgId: CTY,
    rev: 1,
    to: homNay(-1),
    reason: 'ended',
  });
  expect((await n.lookup(one)).state).toBe('obsolete');
  expect((await n.lookup(s.e)).state).toBe('done');
});

it('Hai công ty cùng dùng nguồn, công ty thứ hai bật sau vẫn có tin riêng và không lộ N/K', async () => {
  const s = await n.source(), sourceId = s.sourceId;
  await s.send('TK 0000008871 +184401 VND');
  const event = await s.send('TK 0000008872 +184402 VND');
  await n.inspect(sourceId);
  const rows = (await n.sources({ sourceId })).rows;
  await n.map(bind(rows.find((r) => r.tail4 === '8871')));
  const map2 = await n.map(bind(rows.find((r) => r.tail4 === '8872'), { orgId: CTY_KHAC, accountId: SO_KHAC }));
  await n.drain();
  expect(await n.lookup(event)).toMatchObject({ reason: 'disabled', mapping_id: map2.mappingId, tx_id: null });
  expect((await n.sources({ sourceId })).rows.map((r) => r.tail4)).toEqual(['8871']);
  expect((await n.sources({ sourceId, catalogOrgId: CTY_KHAC })).rows.map((r) => r.tail4)).toEqual(['8872']);
  await n.call('settings', { rev: 0, enabled: true }, randomUUID(), NGOAI, CTY_KHAC);
  expect(await n.drain()).toBe(1);
  expect(await n.lookup(event)).toMatchObject({ state: 'done', account_id: SO_KHAC });
  expect((await n.sources({ sourceId, eventIds: [event] })).rows).toHaveLength(0);
});

it('Vé của đúng môi trường và phiên bản ánh xạ. Đổi sổ giữa prepare và finish', async () => {
  const s = await ready(n, '8893');
  const e = await s.send(147158);
  await n.sql("INSERT INTO test_env.danh_dau VALUES('zzzzzzzzzzzzzzzzzzzz')");
  expect(await n.dispatch()).toEqual([]);
  await n.sql("DELETE FROM test_env.danh_dau WHERE ref='zzzzzzzzzzzzzzzzzzzz'");
  const [[ticket]] = await n.dispatch();
  const handle = createHandler({
    env: n.env,
    rpc: async (name, args) => {
      if (name === 'bank_rec_finish_v1') {
        await n.map({
          action: 'revoke',
          sourceId: s.sourceId,
          orgId: CTY,
          accountId: SO_B,
          mappingId: s.mapping.mappingId,
          rev: 1,
          reason: 'correction',
        });
        await n.map(bind(s.row, { accountId: SO_A }));
      }
      return n.rpc(name, args);
    },
  });
  expect((await handle(workerRequest([ticket]))).status).toBe(403);
  expect((await n.lookup(e)).tx_id).toBeNull();
  expect((await n.sources({ sourceId: s.sourceId })).mappings[0].accountId).toBe(SO_A);
  await n.sql("UPDATE app_private.bank_transaction_events SET lease_until=now()-interval '2 minutes' WHERE event_id=$1", [e]);
  await n.drain();
});

it('SMS che tài khoản và Gmail rõ số chỉ gộp sau khi chỉ định receiver, tách thủ công không bị ghi đè', async () => {
  const phone = await n.source(), mail = await n.source('gmail');
  const e = await phone.send('TK ****6712 +271200 VND. SD sau GD: 991234 VND');
  const f = await mail.send('TK 0000006712 +271200 VND. SD sau GD: 991234 VND', 'email');
  await n.inspect(phone.sourceId);
  await n.inspect(mail.sourceId);
  const row = async (sourceId) => (await n.sources({ sourceId })).rows[0];
  const first = await n.map(bind(await row(phone.sourceId)));
  const other = await row(mail.sourceId);
  expect(await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [randomUUID(), bind(other)]]))
    .toMatchObject({ ma: 'PT409' });
  await n.map(bind(other, { receiverId: first.receiverId }));
  await n.drain();
  const one = await n.lookup(e), two = await n.lookup(f);
  expect(one.group_id).toBeTruthy();
  expect(one.group_id).toBe(two.group_id);
  const { members } = await n.incoming(one.tx_id);
  await n.call('duplicates', {
    groupIds: [one.group_id],
    txRevs: Object.fromEntries(members.map((member) => [member.txId, member.rev])),
    partitions: [[one.tx_id], [two.tx_id]],
    reason: 'correction',
  }, randomUUID());
  const split = [(await n.lookup(e)).group_id, (await n.lookup(f)).group_id];
  expect(split[0]).not.toBe(split[1]);
  for (const sourceId of [phone.sourceId, mail.sourceId]) await n.map({ action: 'requeue', sourceId, ...dates });
  await n.drain();
  expect([(await n.lookup(e)).group_id, (await n.lookup(f)).group_id]).toEqual(split);
});

it('Một tin chưa đủ dấu nối hai nhóm đã xác nhận: giữ hai link chờ rà soát', async () => {
  const s = await ready(n, '7821');
  const amount = 173301;
  const vouchers = [];
  for (const balance of [210004, 320005]) {
    const id = await s.send(amount, 'SD sau GD: ' + balance + ' VND');
    await n.drain();
    const { tx_id } = await n.lookup(id);
    const voucherId = await n.voucher(amount);
    vouchers.push(voucherId);
    const match = await n.detail(voucherId);
    const { version } = match.candidates.find((r) => r.txId === tx_id);
    await n.call('confirm', {
      voucherId,
      txId: tx_id,
      version,
      days: 1,
      delta: 0,
      reason: 'verified_independently',
    }, randomUUID());
    expect((await n.detail(voucherId)).state).toBe('linked');
  }
  const bridge = await s.send(amount);
  await n.drain();
  expect((await n.lookup(bridge)).dup_state).toBe('conflict');
  for (const voucher of vouchers) expect((await n.detail(voucher)).state).toBe('review_held');
  const {candidates}=await n.detail(vouchers[0]);
  const weak=(await n.lookup(bridge)).tx_id;
  const groups=candidates.map(c=>c.groupId);
  const known=candidates.filter(c=>c.txId!==weak).map(c=>c.txId);
  const txRevs=Object.fromEntries(candidates.flatMap(c=>c.members.map(m=>[m.txId,m.rev])));
  const fix={groupIds:groups,txRevs,partitions:[[known[0],weak],[known[1]]],reason:'correction'};
  const partial=candidates.filter(c=>c.txId!==known[1]);
  const bad={...fix,groupIds:partial.map(c=>c.groupId),txRevs:Object.fromEntries(partial.map(c=>[c.txId,txRevs[c.txId]])),
    partitions:[fix.partitions[0]]};
  const apply=x=>n.bam(CHU,['SELECT public.bank_rec_duplicates_v1($1,$2,$3) r',[CTY,randomUUID(),x]]);
  expect(await apply(bad)).toMatchObject({ma:'PT409'});
  expect(await apply({...fix,partitions:[[...known,weak]]})).toMatchObject({ma:'PT409'});
  await n.call('duplicates',fix,randomUUID());
  for (const voucher of vouchers) expect((await n.detail(voucher)).state).toBe('linked');
});


it('12. đảo V5 trước thu hồi hoặc trước xử lý lại sẽ nhả chỗ, không kẹt review_held',async()=>{
  for (const [i,tail] of ['8821','8822'].entries()) {
    const s=await ready(n,tail), money=879100+i, v=await n.voucher(money);
    const event=await s.send(money);
    await n.drain();
    const link=await n.confirm(v);
    const {batch}=await n.mot('SELECT payment_collection_id batch FROM public.income_expenses WHERE id=$1',[v]);
    const revoke=()=>n.map({sourceId:s.sourceId,action:'revoke',orgId:CTY,accountId:SO_B,
      mappingId:s.mapping.mappingId,rev:1,reason:'wrong_book'});
    if(i) await revoke();
    await n.goiHoSo(CHU,'SELECT public.reverse_invoice_collection_v5($1,$2,$3,$4) r',[batch,homNay(),'đảo lần thu giả',maBam()]);
    if(!i) await revoke();
    await n.map(bind(s.row,{accountId:SO_A}));
    await n.drain();
    expect(await n.lookup(event)).toMatchObject({account_id:SO_A,state:'done'});
    expect(await n.mot('SELECT close_reason FROM app_private.bank_links WHERE id=$1',[link.linkId])).toEqual({close_reason:'expired'});
  }
});
