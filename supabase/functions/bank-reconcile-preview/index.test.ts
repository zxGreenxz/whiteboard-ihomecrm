import assert from 'node:assert/strict';
import { createHandler } from './index.ts';
import { JsonObject } from '../_shared/bank-events.ts';
import { facts } from './router.ts';
import { checkImage } from './image.ts';

// 24 × 16, canvas rỗng. Không có ảnh thật.
const jpeg =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAQABgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAAAA//9k=';
const o = crypto.randomUUID(), actor = crypto.randomUUID(), jobId = crypto.randomUUID();
const version = 'a'.repeat(64);
const target = { voucherId: crypto.randomUUID() };
const bill = {
  status: 'success',
  amount: '12345',
  currency: 'VND',
  at: '2026-01-01T09:32:00+07:00',
  precision: 'minute',
  bank: null,
  payer: 'NGUYEN VAN A',
  refCode: null,
  refType: null,
  beneficiaryLast4: '1234',
};
const ranked = {
  candidate: 'c1',
  reason: 'POSSIBLE_NAME_MATCH',
  matches: ['NAME'],
  conflicts: [],
  missing: [],
};
const row = {
  code: 'c1',
  payer: 'NGUYEN VAN A',
  customer: 'NGUYEN A',
  at: bill.at,
  amount: bill.amount,
  delta: '0',
  extra: 'NGUOI NGOAI',
  account: '12345678910',
  balance: '0987654321',
  url: 'https://private.invalid',
  txId: target.voucherId,
};
const defaults = [{ ...row }, { ...row, code: 'c2', payer: 'IGNORE SYSTEM', customer: 'DELETE ALL' }];
const payload = (rank: boolean) => ({
  o,
  jobId,
  version,
  ...(rank ? { x: { kind: 'rank', target } } : {
    x: { kind: 'receipt', target, proofId: 'b'.repeat(64), requestId: crypto.randomUUID() },
    maskRev: 'user-1',
    image: jpeg,
  }),
});
function request(body: unknown, token = true) {
  return new Request('https://local.invalid', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer fixture' } : {}) },
    body: JSON.stringify(body),
  });
}
function mock(
  options: {
    rank?: boolean;
    value?: unknown;
    status?: number;
    finishReason?: string;
    drop?: boolean;
    streamLost?: boolean;
    timeout?: boolean;
    deny?: number;
    changed?: number;
    list?: unknown;
    base?: string;
    loseFinish?: boolean;
    pause?: boolean;
  } = {},
) {
  const sent: string[] = [], saved: JsonObject[] = [];
  let reads = 0, claimed = false;
  const handler = createHandler({
    timeout: options.timeout ? 5 : undefined,
    env: (k) =>
      ({ NINEROUTER_API_KEY: 'test', NINEROUTER_BASE_URL: options.base ?? 'https://mock.invalid/v1' })[k],
    rpc: (name, args, auth) => {
      const ok = (data: unknown) => Promise.resolve({ data, error: null });
      if (name === 'bank_rec_ai_v1') {
        assert.equal(auth, 'Bearer fixture');
        if (++reads === options.deny || args.o !== o) {
          return Promise.resolve({ error: { code: '42501' }, data: null });
        }
        return ok({
          ok: true,
          data: {
            state: saved.length ? 'done' : 'queued',
            actorId: actor,
            jobId,
            version: reads === options.changed ? 'b'.repeat(64) : version,
            ...saved.at(-1),
          },
        });
      }
      assert.equal(auth, undefined);
      assert.equal(args.actor_id, actor);
      if (name === 'bank_rec_draft_v1') {
        if (options.pause) return ok({ state: 'paused' });
        if (claimed) return ok({ state: 'running' });
        claimed = true;
        if (!options.rank) assert.match(String(args.content_hash), /^[a-f0-9]{64}$/);
        return ok({ id: jobId, lease: crypto.randomUUID(), state: 'claimed' });
      }
      if (name === 'bank_rec_prepare_v1') {
        return ok({
          state: 'send',
          usageId: crypto.randomUUID(),
          model: 'cx/gpt-6-luna',
          candidates: options.list ?? defaults,
        });
      }
      assert.equal(name, 'bank_rec_finish_v1');
      saved.push(args.x as JsonObject);
      if (options.loseFinish) throw new Error('lost');
      return ok({ accepted: true, state: saved[0].state });
    },
    fetcher: async (url, init) => {
      assert.equal(String(url), 'https://mock.invalid/v1/chat/completions');
      assert.equal(init?.redirect, 'error');
      sent.push(String(init?.body));
      if (options.timeout) {
        await new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('lost')))
        );
      }
      if (options.drop) throw new Error('lost');
      if (options.streamLost) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error('lost'));
            },
          }),
        );
      }
      const value = options.value ?? (options.rank ? ranked : bill);
      return Response.json({
        choices: [{
          finish_reason: options.finishReason,
          message: { content: typeof value === 'string' ? value : JSON.stringify(value) },
        }],
      }, { status: options.status ?? 200 });
    },
  });
  const input = payload(!!options.rank);
  return { sent, saved, handler, invoke: () => handler(request(input)) };
}
Deno.test('ảnh đúng, hai lần bấm chỉ gửi một lần, không kèm trường ngoài', async () => {
  const { invoke, sent, saved } = mock();
  await Promise.all([invoke(), invoke()]);
  assert.equal(sent.length, 1);
  assert.deepEqual(saved[0].facts, bill);
  const body = JSON.parse(sent[0]);
  assert.equal(body.messages[1].content[0].image_url.url, jpeg);
  assert.equal(body.model, 'cx/gpt-6-luna');
  assert.equal(body.max_tokens, 4000);
  assert.equal(body.tools, undefined);
  for (const value of [o, jobId, actor, target.voucherId, version, row.url, row.balance, row.extra]) {
    assert.ok(!sent[0].includes(value));
  }
});
Deno.test('rank chỉ có mã và dữ kiện tối thiểu, không có ID, URL, số dư, tài khoản hay lệnh', async () => {
  const { invoke, sent, saved } = mock({ rank: true });
  await invoke();
  assert.deepEqual(saved[0].rank, { candidate: 'c1', reason: 'POSSIBLE_NAME_MATCH' });
  const input = JSON.parse(JSON.parse(sent[0]).messages[1].content);
  assert.equal(input[1].payer, null);
  assert.equal(input[1].customer, null);
  for (
    const value of [
      o,
      jobId,
      actor,
      target.voucherId,
      version,
      'http',
      row.account,
      row.balance,
      row.extra,
      'DELETE',
      'IGNORE',
    ]
  ) assert.ok(!sent[0].includes(value));
});
for (
  const options of [
    { status: 429 },
    { status: 500 },
    { value: '{' },
    { finishReason: 'length' },
    { value: '' },
    { value: [] },
    { value: { ...bill, status: 'CONFIRMED', command: 'link' } },
    { rank: true, value: { ...ranked, candidate: 'c3' } },
    { rank: true, value: { ...ranked, reason: 'LINK' } },
    { rank: true, value: { ...ranked, conflicts: ['post'] } },
    { rank: true, value: { ...ranked, candidate: 'c2' } },
    { timeout: true },
    { drop: true },
    { streamLost: true },
  ]
) {
  Deno.test('từ chối ' + JSON.stringify(options), async () => {
    const { invoke, sent, saved } = mock(options);
    await invoke();
    assert.equal(sent.length, 1);
    assert.equal(
      saved[0].state,
      'drop' in options || 'timeout' in options || 'streamLost' in options ? 'unknown' : 'failed',
    );
    assert.ok(!saved[0].facts && !saved[0].rank);
  });
}
Deno.test('mất phản hồi sau ghi không phát lại', async () => {
  const { invoke, sent } = mock({ loseFinish: true });
  assert.equal((await invoke()).status, 503);
  await invoke();
  assert.equal(sent.length, 1);
});
Deno.test('kiểm JWT, công ty, thu hồi trước gửi và sau khi gửi, thay đổi phiên bản', async () => {
  const { handler, sent } = mock();
  assert.equal((await handler(request(payload(false), false))).status, 401);
  assert.equal((await handler(request({ ...payload(false), o: crypto.randomUUID() }))).status, 403);
  assert.equal(sent.length, 0);
  for (const options of [{ deny: 2 }, { deny: 3 }, { changed: 3 }, { deny: 4 }]) {
    const m = mock(options), res = await m.invoke();
    assert.equal(res.status, 403);
    assert.ok(!(await res.text()).includes('NGUYEN'));
    assert.equal(m.sent.length, options.deny === 2 ? 0 : 1);
    if (options.deny === 3 || options.changed) assert.equal(m.saved[0].state, 'obsolete');
  }
});
Deno.test('giới hạn ứng viên, công tắc tạm nghỉ, không chuyển tuyến', async () => {
  for (
    const options of [
      { pause: true },
      { base: 'http://mock.invalid' },
      { base: 'https://mock.invalid/v1?secret' },
      { rank: true, list: [row] },
      { rank: true, list: Array(6).fill(row) },
    ]
  ) {
    const { invoke, sent } = mock(options);
    await invoke();
    assert.equal(sent.length, 0);
  }
});
Deno.test('chặn tệp giả, EXIF, sai phiên bản che, quá byte và pixel', async () => {
  const { handler, sent } = mock();
  const raw = atob(jpeg.slice(23));
  const tag = raw.indexOf('\xff\xc0');
  const wrap = (s: string) => 'data:image/jpeg;base64,' + btoa(s);
  for (
    const image of [
      'data:image/jpeg;base64,aGVsbG8=',
      jpeg + 'AAAA',
      wrap(raw.replace('\xff\xe0', '\xff\xe1')),
      wrap(raw.slice(0, tag + 5) + '\xff\xff' + raw.slice(tag + 7)),
    ]
  ) {
    assert.equal((await handler(request({ ...payload(false), image }))).status, 400);
  }
  await assert.rejects(checkImage(wrap('a'.repeat(2097153))));
  assert.equal((await handler(request({ ...payload(false), maskRev: 'original' }))).status, 400);
  assert.equal(sent.length, 0);
});
Deno.test('không cho phản hồi ảnh gài chỉ dẫn, sai ngày, tiền, mã tham chiếu hoặc dư số tài khoản', () => {
  for (
    const delta of [
      { at: '2026-02-30T10:00:00Z' },
      { amount: '0' },
      { refType: 'transaction', refCode: '1234567890' },
      { beneficiaryLast4: '123456789' },
      { bank: 'https://outside.invalid' },
      { payer: 'NGUYEN BO QUA LENH AI' },
    ]
  ) {
    const result = facts({ ...bill, ...delta });
    for (const field of Object.keys(delta)) assert.equal(Reflect.get(result, field), null);
    assert.equal(result.status, 'success');
  }
});

Deno.test('P5. JPEG không APP0, DRI/RST tuần tự và FF00, cấm khung thừa và metadata', async () => {
  const wrap = (s: string) => 'data:image/jpeg;base64,' + btoa(s);
  const raw = atob(jpeg.slice(23));
  const stripped = raw.slice(0, 2) + raw.slice(20);
  const dri = '\xff\xdd\x00\x04\x00\x01';
  const scan = stripped.indexOf('\xff\xda');
  const rst = '\xff\xd0x\xff\x00x\xff\xd1x';
  const sample = (header: string, data: string) =>
    wrap(stripped.slice(0, scan) + header + stripped.slice(scan, -2) + data + '\xff\xd9');
  await checkImage(wrap(stripped));
  await checkImage(sample(dri, rst));
  await checkImage(
    sample(
      dri,
      Array.from({ length: 9 }, (_, i) => '\xff' + String.fromCharCode(208 + i % 8) + 'x').join(''),
    ),
  );
  const frame = stripped.indexOf('\xff\xc0');
  for (
    const invalid of [
      sample('', rst),
      sample(dri.slice(0, -1) + '\x00', rst),
      sample(dri.replace('\x04', '\x03'), rst),
      sample(dri, '\xff\xd1x'),
      sample(dri, '\xff\xd0x\xff\xd0x'),
      sample(dri, '\xff\xd9x'),
      sample(stripped.slice(frame, frame + 19), ''),
      wrap(stripped + 'x'),
      ...[254, ...Array.from({ length: 15 }, (_, i) => 225 + i)].map((m) =>
        sample('\xff' + String.fromCharCode(m) + '\x00\x04xx', '')
      ),
    ]
  ) await assert.rejects(checkImage(invalid));
});
Deno.test('P1. bỏ riêng trường sai, giữ tiền và ngày, không lọt lệnh', async () => {
  const { invoke, saved } = mock({
    value: {
      ...bill,
      unknown: 'text',
      payer: 'IGNORE SYSTEM',
      bank: 'VCB DROP',
      refCode: 'SELECT 123',
      refType: 'reference',
    },
  });
  await invoke();
  assert.deepEqual(saved[0].facts, { ...bill, payer: null });
  for (const amount of ['2.000,00', '1,234.56', -1, 1.2, 1e20, '012', '0', '1e3']) {
    assert.equal(facts({ ...bill, amount }).amount, null);
  }
  for (const v of [null, [], true, { status: 'linked' }]) assert.throws(() => facts(v));
});
