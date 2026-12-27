// Kỳ vọng trước khi chạy. 10 SMS gửi bù sau 6 giờ: 6 bỏ qua, 4 báo có vào 3 tài khoản.
// Hai khoản bằng tiền cách 2 phút vẫn riêng. Mã phòng phá hòa, tên sau MBVCB học sau xác nhận.
// Không có kết luận âm khi đang gửi bù. Khi đã chờ đủ, phiếu không có báo có mới là not_seen.
import { createHandler } from '../../supabase/functions/bank-reconcile-worker/index.ts';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CTY, CTY_KHAC, homNay, SO_A, SO_B, SO_KHAC } from './mot-duong-thu-chi-nen.mjs';
import { admin, bind, ready, receiveSetup, workerRequest } from './bank-reconcile-receive-fixture.mjs';

vi.setConfig({ testTimeout: 60000 });
let n;
beforeAll(async () => {
  n = await receiveSetup();
}, 120000);
afterAll(async () => {
  await n?.dong();
}, 60000);
beforeEach(async () => {
  await n.sql('UPDATE app_private.bank_source_mappings SET revoked_at=now() WHERE revoked_at IS NULL');
});
const sms = { smsEnabled: true, smsPermission: true };
const app = { notificationsEnabled: true, notificationAccess: true };
const daysAgo = (day) => homNay(-day) + 'T10:00:00+07:00';
const cover = async (account = SO_B, from = -1, to = 0) =>
  (await n.mot(
    'SELECT app_private.bank_rec_coverage_v1($1,$2,$3,$4) r',
    [CTY, account, homNay(from), homNay(to)],
  )).r;
async function heartbeat(s, minutes = 0, flags = sms) {
  await n.sql(
    `UPDATE app_private.bank_event_sources SET last_seen_at=now(),
    heartbeat=$2::jsonb||jsonb_build_object('receivedAt', now()-make_interval(mins=>$3)) WHERE id=$1`,
    [s.sourceId, flags, minutes],
  );
  await n.sql(
    "UPDATE app_private.bank_source_mappings SET checked_at=now()-interval '5 minutes' WHERE source_id=$1",
    [s.sourceId],
  );
  await n.sql('SELECT app_private.bank_rec_monitor_v1()');
}
async function silence(s, hours, flags = sms) {
  await n.sql(
    `UPDATE app_private.bank_source_mappings SET monitor_at=now()-interval '4 days',
    seen_at=now()-make_interval(hours=>$2) WHERE source_id=$1`,
    [s.sourceId, hours],
  );
  await heartbeat(s, hours * 60, flags);
  expect((await cover()).covered).toBe(false);
}
async function afterDrainTime(s) {
  await n.sql(
    `UPDATE app_private.bank_source_gaps g SET recover_at=now()-interval '1 minute'
    FROM app_private.bank_source_mappings m WHERE m.id=g.mapping_id AND m.source_id=$1 AND recover_at IS NOT NULL`,
    [s.sourceId],
  );
}
async function attach(s, targets) {
  await heartbeat(s);
  await n.inspect(s.sourceId);
  const { rows } = await n.sources({ sourceId: s.sourceId });
  for (const [tail, accountId] of targets) {
    const row = rows.find((r) => r.tail4 === tail);
    expect(row).toBeDefined();
    await n.map(bind(row, { accountId }));
  }
  await n.drain();
}
it('N1. Hai vé nhanh chặn cấp thêm, khi còn lease lịch thì wake chỉ xếp hàng, hết việc mới gửi tiếp', async () => {
  const s = await ready(n, '6201');
  const ids = await Promise.all([1, 2, 3].map((i) => s.send(140000 + i)));
  const fast = await Promise.all(ids.map((e) => n.wake(e, s.sourceId)));
  const tickets = fast.map((x) => x.ticket).filter(Boolean);
  expect(tickets).toHaveLength(2);
  expect(fast.every((x) => x.queued)).toBe(true);
  expect(await n.dispatch()).toEqual([]);
  await n.run(tickets);
  const [[ticket]] = await n.dispatch();
  const job = (await n.rpc('bank_rec_claim_v1', { ticket })).data;
  const late = await s.send(141004);
  expect(await n.wake(late, s.sourceId)).toEqual({ queued: true });
  expect(await n.dispatch()).toEqual([]);
  await n.sql(
    "UPDATE app_private.bank_transaction_events SET lease_until=now()-interval '2 minutes' WHERE event_id=$1",
    [job.id],
  );
  expect(await n.drain()).toBe(2);
});
it('N2. Chặn theo sender, ngày thiết bị ở VN, hoặc mọi ngân hàng nếu chưa đọc được người gửi', async () => {
  const s = await n.source();
  await s.send('TK 0000006202 +180001 VND', 'sms', daysAgo(8));
  await s.send('TK 0000006203 +180002 VND', 'sms', daysAgo(8), 'ACB');
  await attach(s, [['6202', SO_B], ['6203', SO_A]]);
  const ad = await s.send('Tin rác +120000 VND', 'sms', daysAgo(2), '0000000123');
  const notice = await s.send('Vừa đăng nhập', 'sms', daysAgo(2));
  const unknown = await s.send('TK 0000006202 12,345 VND', 'sms', daysAgo(2));
  expect((await cover(SO_A, -2, -2)).covered).toBe(false);
  await n.drain();
  expect(await n.lookup(ad)).toMatchObject({ state: 'ignored', reason: 'sender', sender_rule: null });
  expect(await n.lookup(notice)).toMatchObject({ state: 'ignored', reason: 'no_amount' });
  expect(await n.lookup(unknown)).toMatchObject({ state: 'unknown', reason: 'unparsed', sender_rule: 'vcb' });
  expect((await cover(SO_A, -3)).covered).toBe(true);
  expect((await cover(SO_B, -3)).missing).toEqual([{
    from: homNay(-2) + 'T00:00:00+07:00',
    to: homNay(-1) + 'T00:00:00+07:00',
  }]);
  expect((await cover()).covered).toBe(true);
  const e = await s.send('Tin chưa giải mã', 'sms', daysAgo(1));
  const { ticket } = await n.wake(e, s.sourceId);
  expect((await cover(SO_A)).covered).toBe(false);
  await n.rpc('bank_rec_claim_v1', { ticket });
  expect((await cover()).covered).toBe(false);
  for (const reason of ['timeout', 'decrypt']) {
    await n.sql(
      "UPDATE app_private.bank_transaction_events SET state='failed',reason=$2,lease=NULL,lease_until=NULL WHERE event_id=$1",
      [e, reason],
    );
    expect((await cover(SO_A)).covered).toBe(false);
    expect((await cover(SO_B, 0)).covered).toBe(true);
  }
});
it.each([3, 6, 11])('N3. Im %i giờ, SMS chỉ bù sau thời gian xả', async (hours) => {
  const s = await ready(n, '630' + hours % 10, daysAgo(8));
  await silence(s, hours);
  await heartbeat(s);
  expect((await cover()).covered).toBe(false);
  expect(
    await n.mot(
      `SELECT reason,recover_at BETWEEN now()+interval '29 minutes' AND now()+interval '30 minutes' AS waits
    FROM app_private.bank_source_gaps WHERE mapping_id=$1`,
      [s.mapping.mappingId],
    ),
  ).toEqual({ reason: 'heartbeat_lost', waits: true });
  await afterDrainTime(s);
  expect((await cover()).covered).toBe(true);
});
it.each(['app', 'email'])('N3. Sau gián đoạn, bù được email nhưng giữ lỗ app (%s)', async (channel) => {
  const flags = channel === 'app' ? app : { channel: 'gmail' };
  const s = await ready(n, channel === 'app' ? '6321' : '6322', daysAgo(8), channel);
  await silence(s, 6, flags);
  await heartbeat(s, 0, flags);
  await afterDrainTime(s);
  expect((await cover()).covered).toBe(channel === 'email');
});
it.each(['permission', 'disabled', 'device', 'revoked', 'channel'])(
  'N3. Không bù mất quyền, kênh, thiết bị, nguồn một giờ (%s)',
  async (kind) => {
    const s = await ready(n, '6330', daysAgo(8));
    await silence(s, 1);
    if (kind === 'disabled') {
      await n.sql('UPDATE app_private.bank_event_sources SET enabled=false WHERE id=$1', [
        s.sourceId,
      ]);
    }
    if (kind === 'revoked') {
      await n.sql(
        'UPDATE app_private.bank_event_sources SET revoked_at=now() WHERE id=$1',
        [s.sourceId],
      );
    }
    if (kind === 'device') {
      await n.sql(
        'UPDATE app_private.bank_event_sources SET device_id=gen_random_uuid() WHERE id=$1',
        [s.sourceId],
      );
    }
    await heartbeat(s, 0, { smsEnabled: kind !== 'channel', smsPermission: kind !== 'permission' });
    await n.sql('UPDATE app_private.bank_event_sources SET enabled=true,revoked_at=NULL WHERE id=$1', [
      s.sourceId,
    ]);
    await heartbeat(s);
    await afterDrainTime(s);
    expect((await cover()).covered).toBe(false);
    expect(
      await n.mot('SELECT reason,recover_at FROM app_private.bank_source_gaps WHERE mapping_id=$1', [
        s.mapping.mappingId,
      ]),
    )
      .toEqual({ reason: 'channel_off', recover_at: null });
  },
);
it('N5. App đăng lại, cùng mẫu thì gộp. Nhãn khác và kênh khác không được so dấu', async () => {
  const s = await ready(n, '6501', daysAgo(5), 'app');
  const a = await s.send(165005, 'SD: 350010 VND'), b = await s.send(165005, 'SD: 350010 VND');
  await n.drain();
  expect((await n.lookup(a)).dup_state).toBe('merged');
  expect((await n.lookup(b)).group_id).toBe((await n.lookup(a)).group_id);
  const c = await s.send(165006, 'SD: 350010 VND'), d = await s.send(165006, 'SD khả dụng: 350011 VND');
  await n.drain();
  expect((await n.lookup(c)).dup_state).toBe('suspect');
  expect((await n.lookup(c)).group_id).toBe((await n.lookup(d)).group_id);
  const other = await n.source();
  const e = await other.send('TK 0000006501 +165005 VND. SD: 999991 VND', 'sms', daysAgo(5));
  await n.inspect(other.sourceId);
  await n.map(bind((await n.sources({ sourceId: other.sourceId })).rows[0], { receiverId: s.mapping.receiverId }));
  await n.drain();
  expect(await n.lookup(e)).toMatchObject({ dup_state: 'suspect', group_id: (await n.lookup(a)).group_id });
});
it('N6. Khi xuất hiện đuôi thứ hai, giữ lại khoản đã ghép, không tự gán lại tin chỉ thấy ba số cuối', async () => {
  const s = await n.source();
  await s.send('TK 0000001789 +180061 VND');
  await attach(s, [['1789', SO_B]]);
  const e = await s.send('TK 00000xxx789 +180062 VND');
  await n.drain();
  const v = await n.voucher(180062);
  await n.pair(v, (await n.lookup(e)).tx_id, 'suggested');
  await n.confirm(v);
  await s.send('TK 0000002789 +180063 VND');
  await n.drain();
  expect(await n.lookup(e)).toMatchObject({ state: 'unmapped', reason: 'ambiguous_account' });
  expect((await n.detail(v)).state).toBe('review_held');
  const next = await s.send('TK 00000xxx789 +180064 VND');
  await n.drain();
  expect(await n.lookup(next)).toMatchObject({ state: 'unmapped', reason: 'ambiguous_account', tx_id: null });
});
it('N7. Không có dấu TEST dùng đích của work_ai_tick, pg_net chỉ ghi vào bảng tạm', async () => {
  const s = await ready(n, '6701');
  await s.send(170007);
  await n.sql('DROP TABLE test_env.danh_dau');
  try {
    const [tickets] = await n.dispatch('tryymsxyyckgbrmmvozx');
    expect(await n.run(tickets)).toBe(1);
  } finally {
    await n.sql(
      "CREATE TABLE test_env.danh_dau(ref text); INSERT INTO test_env.danh_dau VALUES('abcdefghijklmnopqrst')",
    );
  }
});
it('Xuyên suốt. Điện thoại ba tài khoản, hai ngân hàng, ngủ sáu giờ, 60% rác và hai khách cùng giá', async () => {
  const s = await n.source();
  for (const [tail, sender] of [['6811', 'VCB'], ['6822', 'VCB'], ['6833', 'ACB']]) {
    await s.send('TK 000000' + tail + ' +16000' + tail[3] + ' VND', 'sms', daysAgo(7), sender);
  }
  await attach(s, [['6811', SO_B], ['6822', SO_A], ['6833', SO_A]]);
  const h = await n.hopDong(), other = await n.hopDong();
  await n.sql("UPDATE public.rooms SET name='L04' WHERE id=$1", [h.phong]);
  const invoice = await n.hoaDon(160011, h);
  await n.hoaDon(160011, other);
  const none = await n.voucher(169999);
  await silence(s, 6);
  await heartbeat(s);
  const at = (min) => new Date(Date.now() - (330 - min) * 60000).toISOString();
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(await s.send('Tin riêng mẫu', 'sms', at(i), '00000000' + i));
  ids.push(
    await s.send(
      'TK 0000xxx811 +160011 VND. SD: 810001 VND. ND: MBVCB.990001.NGUYEN VAN A CK phong L04',
      'sms',
      at(6),
    ),
  );
  ids.push(await s.send('TK 0000006811 +160011 VND. SD: 970012 VND. ND: TRAN THI B nop tien phong', 'sms', at(8)));
  ids.push(await s.send('TK 0000006822 +160022 VND', 'sms', at(10)));
  ids.push(await s.send('TK 0000006833 +160033 VND', 'sms', at(12), 'ACB'));
  expect(await n.drain()).toBe(10);
  const rows = await Promise.all(ids.map(n.lookup));
  expect(rows.filter((r) => r.state === 'ignored' && r.reason === 'sender')).toHaveLength(6);
  expect(rows.slice(6).map((r) => r.account_id)).toEqual([SO_B, SO_B, SO_A, SO_A]);
  expect(new Set(rows.slice(6).map((r) => r.group_id)).size).toBe(4);
  const tx = rows[6].tx_id;
  expect(await n.incoming(tx)).toMatchObject({
    payerName: 'NGUYEN VAN A',
    canOpen: true,
    roomHints: [{ reason: 'crm:room_and_due', invoiceId: invoice, roomId: h.phong }],
  });
  expect((await n.incoming(rows[7].tx_id)).canOpen).toBe(false);
  expect((await n.detail(none)).state).toBe('unavailable');
  await afterDrainTime(s);
  expect((await n.detail(none)).state).toBe('not_seen');
  const v = await n.thuHoaDon(invoice, 160011, SO_B);
  const m = await n.detail(v);
  expect(m.state).toBe('review');
  const candidate = m.candidates.find((c) => c.txId === tx);
  await n.call('confirm', {
    voucherId: v,
    txId: tx,
    version: candidate.version,
    days: 1,
    delta: 0,
    reason: 'verified_independently',
  }, crypto.randomUUID());
  const next = await s.send('TK 0000006811 +160044 VND. ND: FT99001 NGUYEN VAN A CK');
  await n.drain();
  expect((await n.incoming((await n.lookup(next)).tx_id)).roomHints)
    .toMatchObject([{ reason: 'crm:confirmed_payer', count: 1, roomId: h.phong }]);
});

it('N6. Gắn bằng ba số rồi thấy hai đuôi bốn khác nhau, cả hai bị cách ly', async () => {
  const s = await n.source();
  const original = await s.send('TK 000xxx721 +166101 VND');
  await attach(s, [['721', SO_B]]);
  const a = await s.send('TK 000xxx1721 +166102 VND');
  await n.drain();
  expect((await n.lookup(a)).state).toBe('done');
  const b = await s.send('TK 000xxx2721 +166103 VND');
  await n.drain();
  for (const id of [original, a, b]) {
    expect(await n.lookup(id)).toMatchObject({ reason: 'ambiguous_account', state: 'unmapped' });
  }
  const row = (await n.sources({ sourceId: s.sourceId })).rows.find((r) => r.tail4 === '721');
  expect(await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [crypto.randomUUID(), bind(row)]]))
    .toMatchObject({ ma: 'PT409' });
});
it('N6. So cả receiver Gmail 4 số và quan sát SMS khác chưa gắn', async () => {
  const mail = await ready(n, '1722', daysAgo(3), 'email'), s = await n.source();
  const e = await s.send('TK 000xxx722 +166104 VND');
  await n.inspect(s.sourceId);
  await n.map(bind((await n.sources({ sourceId: s.sourceId })).rows[0], { receiverId: mail.mapping.receiverId }));
  await n.drain();
  expect((await n.lookup(e)).state).toBe('done');
  await s.send('TK 000xxx2722 +166105 VND');
  await n.drain();
  const next = await s.send('TK 000xxx722 +166106 VND');
  await n.drain();
  for (const id of [e, next]) expect((await n.lookup(id)).reason).toBe('ambiguous_account');
});
it('N6. Từ chối ánh xạ chéo công ty bắt đầu trước kỳ cũ nhưng chồng lên giao dịch yếu', async () => {
  const s = await n.source();
  await s.send('TK 0000001723 +166107 VND', 'sms', daysAgo(3));
  await n.inspect(s.sourceId);
  await n.map(bind((await n.sources({ sourceId: s.sourceId })).rows[0], { from: homNay(-4) }));
  await n.drain();
  const e = await s.send('TK 000xxx723 +166108 VND');
  await n.drain();
  expect((await n.lookup(e)).state).toBe('done');
  const b = await s.send('TK 0000002723 +166109 VND', 'sms', daysAgo(5));
  await n.inspect(s.sourceId);
  const row = (await n.sources({ sourceId: s.sourceId, eventIds: [b] })).rows[0];
  const cmd = bind(row, { orgId: CTY_KHAC, accountId: SO_KHAC, from: homNay(-6) });
  expect(await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [crypto.randomUUID(), cmd]]))
    .toMatchObject({ ma: 'PT409' });
  expect((await n.sources({ sourceId: s.sourceId, catalogOrgId: CTY_KHAC, eventIds: [e] })).rows).toEqual([]);
});

it('N6. Phát hiện tài khoản khác giữa prepare và finish phải cách ly ngay, không chiếm lease', async () => {
  const s = await n.source();
  await s.send('TK 0000001724 +166110 VND');
  await attach(s, [['1724', SO_B]]);
  const masked = await s.send('TK 000xxx724 +166110 VND');
  const other = await s.send('TK 0000002724 +166111 VND');
  const { ticket } = await n.wake(masked, s.sourceId);
  const competing = await n.wake(other, s.sourceId);
  const handler = createHandler({
    env: n.env,
    rpc: async (name, args) => {
      if (name === 'bank_rec_finish_v1') {
        expect(args.x.state).toBe('done');
        expect(await n.run([competing.ticket])).toBe(1);
      }
      return n.rpc(name, args);
    },
  });
  expect((await handler(workerRequest([ticket]))).status).toBe(200);
  expect(await n.lookup(masked)).toMatchObject({
    state: 'unmapped',
    reason: 'ambiguous_account',
    lease: null,
    tx_id: null,
  });
});

it('N6. Không nâng đuôi từ Gmail khi mâu thuẫn với SMS bốn số đã gắn', async () => {
  const s = await n.source(), mail = await n.source('gmail');
  await s.send('TK 000xxx725 +166120 VND');
  await attach(s, [['725', SO_B]]);
  const { receiverId } = (await n.sources({ sourceId: s.sourceId })).mappings[0];
  const prior = await s.send('TK 000xxx1725 +166121 VND');
  await n.drain();
  await mail.send('TK 0000002725 +166122 VND', 'email');
  await n.inspect(mail.sourceId);
  const row = (await n.sources({ sourceId: mail.sourceId })).rows[0];
  expect(
    await n.bam(admin, ['SELECT public.bank_rec_map_v1($1,$2) r', [
      crypto.randomUUID(),
      bind(row, { receiverId }),
    ]]),
  )
    .toMatchObject({ ma: 'PT409' });
  expect((await n.incoming((await n.lookup(prior)).tx_id)).match.state).toBe('no_voucher');
});
