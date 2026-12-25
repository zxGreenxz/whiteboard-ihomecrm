import assert from 'node:assert/strict';
import { createHandler } from './index.ts';
import { names } from '../../../scripts/__tests__/bank-reconcile-names.ts';
import { normalize, payer, roomCode } from './normalize.ts';
import { encryptPayload, JsonObject, object, sha256, validateEvent } from '../_shared/bank-events.ts';
import { summarizeBankPayload } from '../_shared/bank-events-parse.ts';

const ticket = crypto.randomUUID(), id = crypto.randomUUID(), lease = crypto.randomUUID();
const env = (k: string) =>
  ({ BANK_EVENT_KEY_ID: 'fake', BANK_EVENT_ENCRYPTION_KEYS: JSON.stringify({ fake: btoa('z'.repeat(32)) }) })[k];
const sms = (body: string) => ({
  schemaVersion: 1,
  event: 'sms.received',
  id: 'd'.repeat(64),
  deviceId: id,
  receivedAt: '2026-10-12T03:11:00Z',
  sender: 'VCB',
  body,
  subscriptionId: null,
});
const req = (body: unknown) =>
  new Request('https://fixture.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const example = sms(
  'TK 0000008891 +150008 VND. 12/10/2026 10:11. Mã GD: TA900011. SD sau GD: 777700 VND. ND: NGUYEN VAN A chuyen tien',
);
Deno.test('Tách tài khoản, giờ ngân hàng, tên và loại mã, không làm đổi parser chung', async () => {
  const result = await normalize(example);
  assert('observation' in result);
  assert.equal(result.balance, 777700);
  assert.deepEqual(result.observation, {
    amount: '150008',
    channel: 'sms',
    senderRule: 'vcb',
    tail4: '8891',
    accountTag: await sha256('Vietcombank:0000008891'),
    bankCode: 'Vietcombank',
    bankAt: '2026-10-12T10:11:00+07:00',
    direction: 'in',
    precision: 'minute',
    payerName: 'NGUYEN VAN A',
    roomCode: null,
    balanceLabel: 'after',
    refType: 'transaction',
    refCode: 'TA900011',
  });
  const available = sms('TK ****8891 +150008 VND. Số dư khả dụng: 777700 VND. Số tham chiếu: ZZZ9117');
  assert.equal(summarizeBankPayload(available)?.balance, 777700);
  const res = await normalize(available);
  assert('observation' in res);
  assert.equal(res.balance, 777700);
  assert.equal(res.observation.balanceLabel, 'so_du_kha_dung');
  assert.equal(res.observation.accountTag, null);
  assert.equal(res.observation.refType, 'reference');
  assert.equal(res.observation.precision, 'device');
});
Deno.test('Không nhận OTP, giao dịch chờ/lỗi, tin thử, quảng cáo, ngoại tệ, kênh không xác định, chiều ra', async () => {
  for (
    const body of [
      'OTP 123456',
      'đang xử lý',
      'thất bại',
      'không thành công',
      'khuyến mãi',
      'pending',
      'USD',
      'ghi nợ',
    ]
  ) {
    assert('reason' in await normalize(sms('TK 0000008891 +150008 VND ' + body)));
  }
  assert.deepEqual(await normalize(sms('TK ****8891 -150008 VND')), { reason: 'out' });
  assert.deepEqual(await normalize({ ...example, event: 'gateway.test' }), { reason: 'test' });
  assert.deepEqual(await normalize({ ...example, sender: 'unknown' }), { reason: 'sender' });
  assert.deepEqual(
    await normalize({ ...example, event: 'email.received', from: 'VCB <fake@vcb.com.vn.invalid>' }),
    { reason: 'sender' },
  );
  assert.deepEqual(await normalize({ ...example, event: 'notification.received', packageName: 'evil.com.vcb' }), {
    reason: 'sender',
  });
});
Deno.test('Chỉ nhận vé, không tin ID, không lộ lỗi', async () => {
  let calls = 0;
  const handle = createHandler({
    env,
    rpc: () => {
      calls++;
      return Promise.reject(new Error(example.body));
    },
  });
  for (
    const payload of [{}, { tickets: [] }, { tickets: [ticket], id }, { tickets: ['bad'] }, {
      tickets: Array(101).fill(ticket),
    }]
  ) {
    assert.equal((await handle(req(payload))).status, 400);
  }
  assert.equal(calls, 0);
  const res = await handle(req({ tickets: [ticket] }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'unavailable' });
});
Deno.test('Bản mã, metadata, hash và AAD khớp mới chuẩn hóa. Dấu số dư riêng theo receiver', async () => {
  const payload = validateEvent(example, example.id), payloadHash = await sha256(JSON.stringify(payload));
  const input = {
    ...await encryptPayload(env, payload, payloadHash),
    payloadHash,
    event: { externalId: example.id, deviceId: id, occurredAt: example.receivedAt, type: example.event },
  };
  const salt = crypto.randomUUID();
  for (const mode of ['ok', 'device', 'hash', 'time', 'type', 'ciphertext', 'schema']) {
    const record = structuredClone(input);
    if (mode === 'hash') record.payloadHash = 'a'.repeat(64);
    if (mode === 'device') record.event.deviceId = crypto.randomUUID();
    if (mode === 'type') record.event.type = 'gateway.test';
    if (mode === 'time') record.event.occurredAt = '2026-10-12T02:11:00Z';
    if (mode === 'ciphertext') record.ciphertext = 'aaaa';
    if (mode === 'schema') {
      const invalid = { ...payload, forged: true };
      record.payloadHash = await sha256(JSON.stringify(invalid));
      Object.assign(record, await encryptPayload(env, invalid, record.payloadHash));
    }
    const calls: JsonObject[] = [];
    const handle = createHandler({
      env,
      rpc: (name, args) => {
        calls.push(args);
        const data = name === 'bank_rec_claim_v1'
          ? { kind: 'normalize', id, lease, version: '1', input: record }
          : name === 'bank_rec_prepare_v1'
          ? { mappingId: crypto.randomUUID(), mapRev: 1, settingsRev: 2, salt }
          : { accepted: true };
        return Promise.resolve({ data, error: null });
      },
    });
    const response = await handle(req({ tickets: [ticket] }));
    assert.equal(response.status, 200);
    assert.deepEqual(calls[0], { ticket });
    assert(!/0000008891|777700|chuyen tien/.test(JSON.stringify(calls)));
    const x = calls.at(-1)?.x;
    assert(object(x));
    if (mode === 'ok') {
      assert.equal(x.balanceTag, await sha256(salt + ':777700'));
      assert.equal(calls.length, 3);
    } else {
      assert.equal(calls.length, 2);
      assert(['decrypt', 'metadata'].includes(String(x.reason)));
    }
  }
});

Deno.test('Không lấy tiền từ nội dung, tài khoản bên chuyển hay báo nợ mâu thuẫn. Giờ ISO tính ở Việt Nam', async () => {
  for (
    const body of [
      'TK 0000008891. ND: +150008 VND',
      'Nhận tiền từ TK 0000008891 +150008 VND',
      'TK gửi 0000008891 +150008 VND',
      'TK ****8891 đã bị trừ +150008 VND',
      'TK ****8891 +150008 VND | -42000 VND',
    ]
  ) {
    assert('reason' in await normalize(sms(body)));
  }
  const result = await normalize(sms('TK ****8891 +150008 VND 2026-10-12T18:05:00Z'));
  assert('observation' in result);
  assert.equal(result.observation.bankAt, '2026-10-13T01:05:00+07:00');
  assert.equal(result.observation.precision, 'second');
});

Deno.test('N4. Cùng bảng tên với hàm SQL, không học người nhận hay câu lệnh', () => {
  assert(names.length >= 40);
  for (const [input, expected] of names) assert.equal(payer(input), expected, input);
});

Deno.test('N2. Bỏ tin rác, giữ senderRule chỉ khi cần khoanh vùng lỗi ngân hàng', async () => {
  assert.deepEqual(await normalize({ ...example, sender: '000000000' }), { reason: 'sender' });
  assert.deepEqual(await normalize(sms('TK ****8891 -150008 VND | +42000 VND')), {
    reason: 'ambiguous',
    senderRule: 'vcb',
  });
  for (const body of ['VCB bảo trì', 'Vừa đăng nhập lúc 09:15', 'TK 0000008891 bị khóa']) {
    assert.deepEqual(await normalize(sms(body)), { reason: 'no_amount' });
  }
  assert.deepEqual(await normalize(sms('TK 0000008891 12,345 VND')), { reason: 'unparsed', senderRule: 'vcb' });
});

Deno.test('N4–N6. Đuôi 3, mã ngân hàng, tên, phòng và nhãn số dư trên mẫu có thật trong bộ parser', async () => {
  const e = sms(
    'SD TK 0011004xxx789 +500,000VND luc 09-10-2026 10:20:30. SD 12,345,678VND. Ref MBVCB.1234567890.NGUYEN VAN A chuyen tien phong 101',
  );
  assert.equal(summarizeBankPayload(e)?.account, null);
  const v = await normalize(e);
  assert('observation' in v);
  assert.equal(v.observation.tail4, '789');
  assert.equal(v.observation.payerName, 'NGUYEN VAN A');
  assert.equal(v.observation.roomCode, '101');
  assert.equal(v.observation.balanceLabel, 'sd');
  const both = await normalize(sms('TK ****8891 +150008 VND. SD: 777700 VND. SD khả dụng: 776600 VND'));
  assert('observation' in both);
  assert.equal(both.balance, 777700);
  assert.equal(both.observation.balanceLabel, 'sd');
  for (
    const [label, kind] of [
      ['SDC', 'sdc'],
      ['SDKD', 'sdkd'],
      ['SD', 'sd'],
      ['Số dư', 'so_du'],
      ['Số dư cuối', 'so_du_cuoi'],
      ['Số dư sau giao dịch', 'after'],
      ['SD sau GD', 'after'],
      ['Available balance', 'available_balance'],
    ]
  ) {
    const r = await normalize(sms('TK ****8891 +150008 VND. ' + label + ': 777700 VND. ND: TRAN THI B CK'));
    assert('observation' in r);
    assert.equal(r.balance, 777700);
    assert.equal(r.observation.balanceLabel, kind);
  }
});

Deno.test('N8. Mã phòng độc nhất, không lấy mã ngân hàng, tiền, ngày, số điện thoại', () => {
  for (
    const [input, expected] of [
      ['phòng 101', '101'],
      ['P305', '305'],
      ['a-12', 'A-12'],
      ['L04', 'L04'],
      ['B999', 'B999'],
      ['P305, phòng 305', '305'],
      ['101 và P305', null],
      ['A-12 L04', null],
      ['MBVCB.123.NGUYEN VAN A CK phong 101', '101'],
      ['FT123456789', null],
      ['15/10/2026', null],
      ['0000000000', null],
      ['180.000 VND', null],
    ]
  ) assert.equal(roomCode(input), expected, input ?? '');
});
