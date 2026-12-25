import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CTY, homNay, SO_B } from './mot-duong-thu-chi-nen.mjs';
import { dates } from './bank-reconcile-fixture.mjs';
import { bind, ready, receiveSetup } from './bank-reconcile-receive-fixture.mjs';

vi.setConfig({ testTimeout: 60000 });
let n;
beforeAll(async () => {
  n = await receiveSetup();
}, 120000);
afterAll(async () => {
  await n?.dong();
}, 60000);
const coverage = async (lo = homNay(-1), hi = homNay()) =>
  (await n.mot(
    'SELECT app_private.bank_rec_coverage_v1($1,$2,$3,$4) r',
    [CTY, SO_B, lo, hi],
  )).r;
async function beat(s, minutes = 0, options = { smsPermission: true, smsEnabled: true }) {
  await n.sql(
    `UPDATE app_private.bank_event_sources SET last_seen_at=now(),heartbeat=$2::jsonb||
    jsonb_build_object('receivedAt',now()-make_interval(mins=>$3)) WHERE id=$1`,
    [s.sourceId, options, minutes],
  );
  await n.sql(
    "UPDATE app_private.bank_source_mappings SET checked_at=now()-interval '5 minutes' WHERE source_id=$1",
    [s.sourceId],
  );
  await n.dispatch();
}

it('Tin qua nửa đêm, trễ 11 giờ, thiếu giờ ngân hàng, not_seen thành suggested ở phiếu cũ. Không suy trước ngày đầu', async () => {
  const s = await ready(n, '5501', homNay(-3) + 'T10:00:00+07:00');
  await beat(s);
  expect(await coverage()).toMatchObject({ covered: true, mapped: true, estimated: true, firstDay: homNay(-3) });
  expect((await coverage(homNay(-4))).covered).toBe(false);
  const v = await n.voucher(135791);
  expect((await n.detail(v)).state).toBe('not_seen');
  const at = homNay(-1) + 'T23:40:00+07:00';
  const e = await s.send(135791, '', at);
  await n.sql(
    "UPDATE app_private.bank_inbound_events SET received_at=occurred_at+interval '11 hours' WHERE id=$1",
    [e],
  );
  expect((await n.detail(v)).state).toBe('unavailable');
  await n.drain();
  const tx = await n.lookup(e);
  expect(tx.effective_at.toISOString()).toBe(new Date(at).toISOString());
  const m = await n.pair(v, tx.tx_id, 'suggested');
  expect(m.candidates[0]).toMatchObject({ basis: 'occurred', at: expect.any(String) });
  expect(new Date(m.candidates[0].at).toISOString()).toBe(new Date(at).toISOString());
  await beat(s, 0, { smsPermission: false, smsEnabled: true });
  expect((await coverage()).covered).toBe(false);
  await n.pair(v, tx.tx_id, 'suggested');
  await beat(s);
  expect((await coverage()).covered).toBe(false);
  expect(
    await n.mot(
      'SELECT count(*)::int total FROM app_private.bank_source_gaps WHERE end_at IS NOT NULL AND mapping_id=$1',
      [s.mapping.mappingId],
    ),
  ).toEqual({ total: 1 });
});

it('Mất nhịp Android, Gmail vẫn sống dù nhiều ngày không thư. Khóa lại thiết bị và lịch gián đoạn', async () => {
  const gmail = await ready(n, '5502', homNay(-8) + 'T10:00:00+07:00', 'email');
  await beat(gmail, 29, { channel: 'gmail' });
  const health = async () =>
    n.mot(
      `SELECT count(*)::int cnt FROM app_private.bank_source_gaps
    WHERE mapping_id=$1 AND end_at IS NULL`,
      [gmail.mapping.mappingId],
    );
  expect((await health()).cnt).toBe(0);
  await beat(gmail, 31, { channel: 'gmail' });
  expect((await health()).cnt).toBe(1);
  await beat(gmail, 0, { channel: 'gmail' });
  expect((await health()).cnt).toBe(0);
  await n.sql('UPDATE app_private.bank_event_sources SET device_id=NULL WHERE id=$1', [gmail.sourceId]);
  await beat(gmail, 0, { channel: 'gmail' });
  expect((await health()).cnt).toBe(1);
  const android = await ready(n, '5503');
  await beat(android, 44);
  const gaps = () =>
    n.mot('SELECT count(*)::int cnt FROM app_private.bank_source_gaps WHERE mapping_id=$1', [
      android.mapping.mappingId,
    ]);
  expect((await gaps()).cnt).toBe(0);
  await beat(android, 46);
  expect((await gaps()).cnt).toBe(1);
  await beat(android);
  await n.sql(
    "UPDATE app_private.bank_source_mappings SET checked_at=now()-interval '20 minutes',seen_at=now()-interval '21 minutes',monitor_at=now()-interval '2 hours' WHERE id=$1",
    [android.mapping.mappingId],
  );
  await n.dispatch();
  expect((await gaps()).cnt).toBe(2);
});

it('600 tin mã hoá, 1 POST 100 vé mỗi nhịp, tối đa 2 RPC song song, không gọi lúc trống', async () => {
  const s = await n.source(), sourceId = s.sourceId;
  for (let i = 0; i < 600; i += 3) {
    await Promise.all([0, 1, 2].map((j) => s.send('TK 0000005511 +' + (270000 + i + j) + ' VND')));
  }
  async function sweep() {
    let requests = 0;
    n.concurrency.peak = 0;
    const start = performance.now();
    for (let i = 0; i < 6; i++) {
      const batches = await n.dispatch();
      expect(batches).toHaveLength(1);
      expect(await n.dispatch()).toEqual([]);
      for (const group of batches) {
        expect(group).toHaveLength(100);
        expect(await n.run(group)).toBe(100);
        requests++;
      }
    }
    expect(await n.dispatch()).toEqual([]);
    expect(requests).toBe(6);
    expect(n.concurrency.peak).toBe(2);
    return Math.round(performance.now() - start);
  }
  expect((await n.map({ action: 'inspect', sourceId, ...dates })).queued).toBe(600);
  const msInspect = await sweep();
  const row = (await n.sources({ sourceId })).rows[0];
  expect(row.n).toBe(600);
  expect((await n.map(bind(row), randomUUID())).queued).toBe(600);
  const msBind = await sweep();
  expect(
    await n.mot(
      "SELECT count(*)::int total FROM app_private.bank_transaction_events WHERE state='done' AND source_id=$1",
      [sourceId],
    ),
  ).toEqual({ total: 600 });
  console.info({ msInspect, msBind, requests: 12, peak: n.concurrency.peak });
}, 120000);
