import assert from 'node:assert/strict';
import { createHandler } from './index.ts';
import { names } from '../../../scripts/__tests__/bank-reconcile-names.ts';
import { normalize, payer, roomCode } from './normalize.ts';
import { encryptPayload, JsonObject, object, sha256, validateEvent } from '../_shared/bank-events.ts';
import { reconciliationFields, summarizeBankPayload } from '../_shared/bank-events-parse.ts';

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
const mb = (body: string, title = 'Thông báo biến động số dư') => ({
  event: 'notification.received', packageName: 'com.mbmobile', title, body,
});
const mbBody = (party: string, sign = '+') =>
  'TK 00xxx789|GD: ' + sign + '345,678VND 09/10/26 07:45 |SD: 2,345,678VND|' + party + '|ND: NGUYEN VAN A CK P305';

Deno.test('MB đọc đúng báo có dù tên người gửi và số tài khoản được ngăn bằng dấu gạch ngang', async () => {
  for (const party of [
    'Từ: NGUYEN VAN A - 0123456789', 'Tu: TRẦN THỊ B - 0012345',
    'Tu: CONG TY  ABC. CHI NHANH D - 0000123456789',
  ]) {
    const event = mb(mbBody(party));
    const result = await normalize(event);
    assert('observation' in result, party);
    assert.equal(result.balance, 2345678);
    assert.equal(result.observation.direction, 'in');
    assert.equal(result.observation.amount, '345678');
    assert.equal(result.observation.bankAt, '2026-10-09T07:45:00+07:00');
    assert.equal(result.observation.tail4, '789');
    assert.equal(result.observation.accountTag, null);
    assert.equal(result.observation.roomCode, '305');
    assert.equal(result.observation.payerName, 'NGUYEN VAN A');
    const summary = summarizeBankPayload(event);
    assert.equal(summary?.direction, 'in');
    assert.equal(summary?.amount, 345678);
    assert.equal(summary?.balance, 2345678);
    assert.equal(summary?.account, null);
    assert.equal(summary?.description, 'NGUYEN VAN A CK P305');
    assert(!JSON.stringify(result).includes(party.split(' - ')[1]));
    assert.equal(event.body, mbBody(party));
  }
  for (const party of ['Đến: NGUYEN VAN B - 01234', 'Den: TRAN THI C - -000000008888']) {
    const event = mb(mbBody(party, '-'));
    assert.deepEqual(await normalize(event), { reason: 'out' });
    assert.equal(summarizeBankPayload(event)?.direction, 'out');
    assert.equal(summarizeBankPayload(event)?.amount, 345678);
  }
});

Deno.test('MB chỉ bổ sung tên từ người chuyển hợp lệ khi nội dung không nêu người nộp', async () => {
  for (const [party, expected] of [
    ['Từ: TRẦN THỊ B - 0123456789', 'TRAN THI B'],
    ['Tu: CONG TY ABC - 0123456789', null],
    ['Tu: NGUYEN VAN A CK - 0123456789', null],
    ['Tu: NGUYEN VAN PROMPT - 0123456789', null],
  ] as const) {
    const event = mb(mbBody(party).replace('NGUYEN VAN A CK P305', 'FT12345678'));
    const result = await normalize(event);
    assert('observation' in result);
    assert.equal(result.observation.payerName, expected);
    assert.equal(summarizeBankPayload(event)?.description, 'FT12345678');
    assert(!JSON.stringify(result).includes('0123456789'));
  }
});

Deno.test('MB không nhầm thành phần họ tên với nhãn phí hoặc thanh toán', async () => {
  for (const name of ['NGUYEN PHI LONG', 'NGUYỄN VĂN PHI', 'LE THANH TOAN']) {
    const event = mb(mbBody('Từ: ' + name + ' - 0123456789').replace('NGUYEN VAN A CK P305', 'P305'));
    const result = await normalize(event);
    assert('observation' in result, name);
    assert.equal(result.observation.amount, '345678');
    assert.equal(result.observation.direction, 'in');
  }
});

Deno.test('MB vẫn nhận tiền chuyển hộ nhưng không đoán người nộp từ tên chủ tài khoản', async () => {
  for (const note of [
    'CHUYEN HO TRAN THI B P201', 'NGUYEN VAN A CK HO P201', 'Nộp thay tiền phòng 201', 'NOP HO TRAN THI B P201',
    'NGUYEN VAN A nộp tiền phòng hộ P201', 'Thanh toán tiền thuê nhà thay P201', 'Đóng tiền điện nước giùm P201',
  ]) {
    const event = mb(mbBody('Tu: NGUYEN VAN A - 0123456789').replace('NGUYEN VAN A CK P305', note));
    const result = await normalize(event);
    assert('observation' in result, note);
    assert.equal(result.observation.payerName, null);
    assert.equal(result.observation.roomCode, '201');
  }
});

Deno.test('MB không bỏ dấu trừ của phí, giao dịch khác hoặc số ngoài mẫu đối tác', async () => {
  const body = mbBody('Tu: NGUYEN VAN A - 0123456789');
  for (const event of [
    mb(mbBody('Tu: NGUYEN VAN A - 7654321 VND')),
    mb(mbBody('Tu: NGUYEN VAN A - 7,654,321')),
    mb(mbBody('Tu: PHI GIAO DICH - 7654321')),
    mb(mbBody('Tu: THU PHI DICH VU - 7654321')),
    mb(mbBody('Tu: THANH TOAN - 7654321')),
    mb(mbBody('Tu: NGUYEN VAN A - -7654321')),
    mb(mbBody('Den: NGUYEN VAN A - 7654321')),
    mb(mbBody('Tu: NGUYEN VAN A - 12345')),
    mb(mbBody('Tu: NGUYEN VAN A - 7654321 |GD: -120,000VND')),
    mb(body.replace('|Tu:', '|GD: +34,567VND|Tu:')),
    mb(body.replace('|SD:', '|Phí: -98,765VND|SD:')),
    mb(body.replace('SD: 2,345,678VND|', '')),
    mb(body.replace('07:45', '25:97')),
    mb(body.replace('|ND:', '|Phí: -55000 VND|ND:')),
    mb(body + '|GD: -55555VND'),
    mb(body, 'Tin khác'), { ...mb(body), packageName: 'com.vcb' }, { ...sms(body), sender: 'MB' },
  ]) {
    const result = await normalize(event);
    assert('reason' in result && result.reason === 'ambiguous', event.body);
  }
});

Deno.test('MB bỏ tin gọi lượt và xác nhận rút tại quầy, không chặn báo có cùng tiêu đề', async () => {
  for (const [title, body] of [
    ['Đến lượt giao dịch', 'Mời bạn đến quầy giao dịch 3 để được phục vụ'],
    ['Rút tiền tại quầy', 'Bạn đã nhận đủ 345,678 VND từ TK 001122333444 tại MB - Số 1 Đường A lúc 08:12:30 ngày 09/10/2026. '],
  ]) {
    assert.deepEqual(await normalize(mb(body, title)), { reason: 'excluded' });
    assert.equal(summarizeBankPayload(mb(body, title)), null);
    const incoming = mb('TK ****4567 | GD: +345,678VND | SD: 2,345,678VND', title);
    assert('observation' in await normalize(incoming));
    const extra = mb(body + ' | GD: +345,678VND', title);
    assert.equal(summarizeBankPayload(extra)?.direction, 'in');
  }
});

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

Deno.test('MB app. Số dư tài khoản không sinh đuôi hay dấu vết tài khoản thứ hai', async () => {
  const app = (body: string) => ({
    event: 'notification.received', packageName: 'com.mbmobile', title: 'Thông báo biến động số dư', body,
  });
  for (const label of ['Số dư tài khoản', 'Số dư TK', 'SD TK']) {
    for (const value of ['880,000VND', '880.000 VND', '880000 đồng', '880000 đ', '880000 ₫']) {
      const balance = label + ': ' + value;
      assert('reason' in await normalize(app(balance)));
      for (const account of ['', 'TK 0xxx5847|', 'TK 001122334455|']) {
        const body = account + 'GD: +120,000VND 09/10/26 12:30|' + balance + '|ND: PHONG 101';
        const result = await normalize(app(body));
        assert('observation' in result, body);
        assert.equal(result.observation.amount, '120000', body);
        assert.equal(result.observation.tail4, !account ? null : account.includes('xxx') ? '5847' : '4455', body);
        assert.equal(result.observation.accountTag, account.includes('0011') ? await sha256('MB:001122334455') : null, body);
        assert.equal(result.balance, 880000, body);
        assert.equal(result.observation.balanceLabel, label.startsWith('SD') ? 'sd' : 'so_du', body);
      }
    }
  }
});

Deno.test('Giữ số TK thật, không bỏ rào nhiều tài khoản, bên chuyển hoặc nhiều giao dịch', async () => {
  for (const token of ['12345', '001122334455', '0xxx5847']) {
    const balance = 'Số dư TK ' + token + ': 880,000 VND';
    assert('reason' in await normalize(sms(balance)));
    const result = await normalize(sms('GD: +120,000VND | ' + balance));
    assert('observation' in result);
    assert.equal(result.observation.tail4, token.slice(-4));
    assert.equal(result.observation.accountTag, token.length === 12 ? await sha256('Vietcombank:' + token) : null);
    assert.equal(result.balance, 880000);
  }
  for (const label of ['Số dư TK: 12345678', 'Số dư tài khoản: 12.345.678', 'SD TK: VND 12345678']) {
    const result = await normalize(sms('GD: +120,000VND | ' + label));
    assert.deepEqual(result, { reason: 'ambiguous', senderRule: 'vcb' }, label);
  }
  for (const other of [
    'TK 998877667788', 'Từ TK 998877667788', 'Số dư TK 998877667788: 123.456 VND', 'GD: +120,000VND',
  ]) {
    const body = 'TK 0xxx5847|GD: +120,000VND|' + other + '|Số dư tài khoản: 880,000VND';
    assert.deepEqual(await normalize(sms(body)), { reason: 'ambiguous', senderRule: 'vcb' }, body);
  }
});

Deno.test('Không lấy số dư thiếu dấu hoặc xuống dòng làm tài khoản. Giữ tài khoản sau ND', async () => {
  for (const [label, account] of [
    ['Số dư tài khoản 12.345.678 VND', null],
    ['SD TK:\n12.345.678 VND', null],
    ['ND: PHONG 101. Số dư tài khoản 0011223344: 12.345.678 VND', '0011223344'],
  ] as const) {
    const body = 'GD: +120.000 VND|' + label;
    const fields = reconciliationFields(body);
    assert.deepEqual(fields.accounts, account ? [account] : [], body);
    assert.equal(fields.credit, 120000, body);
    const result = await normalize(sms(body));
    assert('observation' in result, body);
    assert.equal(result.observation.tail4, account?.slice(-4) ?? null, body);
    assert.equal(result.observation.accountTag, account ? await sha256('Vietcombank:' + account) : null, body);
    assert.equal(result.observation.roomCode, account ? '101' : null, body);
    assert.equal(result.balance, 12345678, body);
  }
});

Deno.test('Tách tiền vào, ra khỏi số dư sau giao dịch. Giữ rào nhiều tài khoản, tin thất bại và nội dung', async () => {
  const body = 'Số dư TK 0xxx5847: +120.000 VND SD: 880.000 VND';
  const result = await normalize(sms(body + '. ND: Giao dịch thất bại đang xử lý'));
  assert('observation' in result);
  assert.equal(result.observation.tail4, '5847');
  assert.equal(result.observation.amount, '120000');
  assert.equal(result.balance, 880000);
  assert.deepEqual(await normalize(sms('Số dư TK 0011223344: -120.000 VND. Số dư sau GD: 880.000 VND')), { reason: 'out' });
  assert.deepEqual(await normalize(sms(body + '|TK 0011223344')), { reason: 'ambiguous', senderRule: 'vcb' });
  assert.deepEqual(await normalize(sms('Giao dịch thất bại. ' + body)), { reason: 'excluded' });
  assert('reason' in await normalize(sms('Nạp tiền +50.000đ. Số dư thuê bao 100.000đ')));
});

Deno.test('Số dư trần không sinh dấu vết TK hoặc tiền vào chắc chắn', async () => {
  for (const label of ['Số dư TK 12.345.678', 'SD TK 12345678', 'Số dư tài khoản 12,345,678 | ND: PHONG 101']) {
    const body = 'GD +500.000 VND | ' + label;
    const fields = reconciliationFields(body);
    assert.deepEqual(fields.accounts, [], body);
    assert.equal(fields.credit, null, body);
    assert.deepEqual(await normalize(sms(body)), { reason: 'ambiguous', senderRule: 'vcb' }, body);
  }
  for (const separator of [' ', '\n']) {
    const result = await normalize(sms('SD TK 1234567890' + separator + '+120.000 VND. SD: 880.000 VND'));
    assert('observation' in result);
    assert.equal(result.observation.tail4, '7890');
    assert.equal(result.observation.accountTag, await sha256('Vietcombank:1234567890'));
    assert.equal(result.observation.amount, '120000');
    assert.equal(result.balance, 880000);
  }
});

Deno.test('Loại giao dịch từ chối và tiền cộng di động, giữ ghi có có nội dung trùng từ khóa', async () => {
  for (const body of [
    'GD: +500.000 VND. Trạng thái: từ chối',
    'GD: +500.000 VND. Tình trạng: bị từ chối',
    'GD: +500.000 VND. GD: từ chối',
    'GD: +500.000 VND. Giao dịch chưa thành công',
    'Quý khách được cộng +50000đ vào tài khoản di động',
  ]) {
    const fields = reconciliationFields(body);
    assert.equal(fields.credit, null, body);
    assert.equal(fields.blocked, true, body);
    assert.deepEqual(await normalize(sms(body)), { reason: 'excluded' }, body);
  }
  for (const note of ['Trạng thái: từ chối', 'Giao dịch bị từ chối', 'Quý khách được cộng +50000đ vào tài khoản di động']) {
    const posted = await normalize(sms('TK 0xxx5847 +500.000 VND | ND: Hoàn tiền. ' + note));
    assert('observation' in posted, note);
    assert.equal(posted.observation.amount, '500000', note);
    assert.equal(posted.observation.tail4, '5847', note);
  }
});

Deno.test('Loại thông báo nhận quà trước khi tìm tài khoản, kể cả ngưỡng ghi bằng VND', async () => {
  for (const [title, body] of [
    ['🎁 Tặng đến 20 cổ phiếu!', 'Nhận 2 cổ phiếu\nGiao dịch 15 triệu - Nhận thêm 18 cổ phiếu\nTham gia ngay!'],
    ['Tặng bạn cổ phiếu', 'Mở mới tặng 3 cổ phiếu, giao dịch 7 triệu tặng thêm 12 cổ phiếu\nMỞ TÀI KHOẢN ngay'],
    ['MB', 'Nhan 2 co phieu, giao dich 7.000.000 VND tang them 5 co phieu'],
    ['Biến động số dư', 'Nhận quà khi giao dịch 500.000 VND. Tham gia ngay!'],
    ['Nhận thưởng', 'Giao dịch +800.000 VND để nhận thêm 2 cổ phiếu'],
    ['MB', 'Nhận tới 20 cổ phiếu khi giao dịch 15 triệu trở lên'],
    ['Tặng tới 20 cổ phiếu', 'Giao dịch 15 triệu trở lên'],
    ['MB', 'Nhận 2 CP MBB khi giao dịch 15 triệu trong tháng 12'],
    ['MB', 'Nhận lên tới 20 cổ phiếu khi giao dịch 15.000.000 VND trở lên'],
    ['MB', 'Nhận 2 CP MBB khi giao dịch 15.000.000 VND trong tháng 12'],
  ]) {
    const event = { event: 'notification.received', packageName: 'com.mbmobile', title, body };
    assert.deepEqual(await normalize(event), { reason: 'excluded' }, body);
    assert.equal(reconciliationFields(title + '\n' + body).credit, null, body);
  }
  const posted = await normalize(sms('Ghi có +120.000 VND | ND: Nhận quà khi giao dịch 15 triệu. Tham gia ngay!'));
  assert('observation' in posted);
  assert.equal(posted.observation.amount, '120000');
  assert.equal(posted.observation.tail4, null);
  const footer = await normalize(sms('Ghi có TK ****5678 +120000 VND. Giao dịch 900.000 VND nhận 7 cổ phiếu.'));
  assert('observation' in footer);
  assert.equal(footer.observation.amount, '120000');
  assert.equal(footer.observation.tail4, '5678');
  const reward = await normalize({ event: 'notification.received', packageName: 'com.mbmobile',
    title: 'Bạn đã nhận thưởng!', body: 'TK ****5678 +120.000 VND. SD: 880.000 VND' });
  assert('observation' in reward);
  assert.equal(reward.observation.amount, '120000');
  assert.equal(reward.observation.tail4, '5678');
  assert.equal(reward.balance, 880000);
  const small = await normalize(sms('TK ****5678 | GD: +500 LAN TRA TIEN | SD: 880000 VND'));
  assert('observation' in small);
  assert.equal(small.observation.amount, '500');
  assert.equal((await normalize(sms('TK ****5678 +120000 VND. Giao dịch +900.000 VND nhận 7 cổ phiếu.')) as
    { reason: string }).reason, 'ambiguous');
});

Deno.test('Tên người sau số tiền không làm mất khoản thứ hai, tiền phí không trở thành báo có', async () => {
  for (const body of [
    'TK ****5678 | Ghi có 120000 TRIEU VAN AN CHUYEN TIEN | Phí 5000 VND | SD: 880000 VND',
    'TK ****5678 +120000 VND | Ghi có 900000 LAN NGUYEN CK',
    'TK ****5678 | GD: 500 TRIEU VAN AN CK | Ghi có 900000 LAN NGUYEN CK',
    'TK ****5678 | GD: 500 LAN | Ghi có 900000 NGAN TRA TIEN PHONG',
  ]) {
    assert.equal(reconciliationFields(body).multipleTransfers, true, body);
    const result = await normalize(sms(body));
    assert('reason' in result && result.reason === 'ambiguous', body);
  }
  for (const [title, body] of [
    ['Bạn đã nhận thưởng!', 'Ghi có TK ****5678 +120.000 VND'],
    ['MB', 'TK ****5678 | Số dư tăng 120.000 VND khi giao dịch thành công. SD: 880000 VND'],
    ['MB', 'TK ****5678 | Ghi có 120000 NGAN TRA TIEN PHONG | SD: 880000 LAN TRA TIEN PHONG'],
  ]) {
    const result = await normalize({ event: 'notification.received', packageName: 'com.mbmobile', title, body });
    assert('observation' in result, body);
    assert.equal(result.observation.amount, '120000', body);
    assert.equal(result.observation.tail4, '5678', body);
    if (body.includes('SD:')) assert.equal(result.balance, 880000, body);
  }
});

Deno.test('tiêu đề báo biến động trên tài khoản và dòng giao dịch riêng giữ đúng tài khoản', async () => {
  for (const title of ['Biến động số dư TK 1234567890', 'Thay đổi số dư tài khoản 1234567890']) {
    for (const line of ['GD: +500.000 VND. SD: 880.000 VND', 'Ghi có +500.000 VND. SD: 880.000 VND']) {
      const body = title + '\n' + line;
      const fields = reconciliationFields(body);
      assert.deepEqual(fields.accounts, ['1234567890'], body);
      assert.equal(fields.credit, 500000, body);
      const observation = await normalize(sms(body));
      assert('observation' in observation, body);
      assert.equal(observation.observation.tail4, '7890');
    }
  }
  for (const title of ['Số dư TK 12.345.678', 'Số dư TK 12345678', 'Biến động số dư TK 12.345.678']) {
    const body = title + '\nGD: +500.000 VND. SD: 880.000 VND';
    assert.deepEqual(reconciliationFields(body).accounts, [], body);
    assert.equal(reconciliationFields(body).credit, null, body);
  }
});
