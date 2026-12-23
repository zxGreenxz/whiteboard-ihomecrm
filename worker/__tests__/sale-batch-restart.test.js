// Đợt đăng phòng trống khi worker khởi động lại giữa chừng (sự cố 15/12/2026):
// hàng đợi giả lập trong RAM, processJob thật, vòng tick chép đúng truy vấn của
// worker/index.js (queued + tới hạn, created_at tăng dần, 10 tin).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));

const fake = vi.hoisted(() => {
  const tables = { zalo_send_queue: [], zalo_messages: [], zalo_automation_runs: [] };
  const state = { admitted: [], admittedAt: [], validated: [], reads: [], failProvider: null, failBatch: null, failUpdate: null };
  const col = (row, key) => {
    const json = /^(\w+)->>(.+)$/.exec(key);
    if (json) {
      const value = row[json[1]]?.[json[2]];
      return value === undefined || value === null ? null : String(value);
    }
    return row[key] ?? null;
  };
  const likeRe = pattern => {
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      if (ch === '\\' && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      else if (ch === '%') re += '[\\s\\S]*';
      else if (ch === '_') re += '[\\s\\S]';
      else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
  };
  const cmp = (a, b) => {
    const da = Date.parse(a), dbb = Date.parse(b);
    return Number.isFinite(da) && Number.isFinite(dbb) ? da - dbb : String(a).localeCompare(String(b));
  };
  const from = table => {
    const q = { op: 'select', filters: [], orders: [], limit: null, patch: null, rows: null, returning: false };
    const filter = (key, test) => { q.filters.push(row => test(col(row, key))); return api; };
    const run = () => {
      const all = (tables[table] ??= []);
      if (q.op === 'select') state.reads.push({ table, columns: q.columns });
      if (q.op === 'insert') {
        const rows = [].concat(q.rows).map(row => ({ id: `${table}-${all.length + 1}`, created_at: new Date().toISOString(), ...structuredClone(row) }));
        all.push(...rows);
        return { data: q.returning ? structuredClone(rows) : null, error: null };
      }
      let rows = all.filter(row => q.filters.every(test => test(row)));
      if (q.op === 'update') {
        const error = state.failUpdate?.(table, q.patch);
        if (error) return { data: null, error: { message: error } };
        for (const row of rows) Object.assign(row, structuredClone(q.patch));
        return { data: q.returning ? structuredClone(rows) : null, error: null };
      }
      rows = [...rows].sort((a, b) => {
        for (const [key, ascending] of q.orders) {
          const x = col(a, key), y = col(b, key);
          if (x === y) continue;
          if (x === null) return ascending ? 1 : -1;
          if (y === null) return ascending ? -1 : 1;
          const order = cmp(x, y);
          if (order) return ascending ? order : -order;
        }
        return 0;
      });
      if (q.limit !== null) rows = rows.slice(0, q.limit);
      if (q.columns?.includes('message_ids:payload->message_ids')) {
        rows = rows.map(({ payload, ...row }) => ({ ...row, message_ids: payload?.message_ids ?? null }));
      }
      return { data: structuredClone(rows), error: null };
    };
    const api = {
      select: columns => { q.columns = columns; q.returning = true; return api; },
      update: patch => { q.op = 'update'; q.patch = patch; return api; },
      insert: rows => { q.op = 'insert'; q.rows = rows; return api; },
      eq: (key, value) => filter(key, v => v !== null && String(v) === String(value)),
      neq: (key, value) => filter(key, v => v === null || String(v) !== String(value)),
      is: (key, value) => filter(key, v => v === value),
      not: (key, op, value) => filter(key, v => !(op === 'is' && v === value)),
      in: (key, values) => filter(key, v => v !== null && values.map(String).includes(String(v))),
      lt: (key, value) => filter(key, v => v !== null && cmp(v, value) < 0),
      gte: (key, value) => filter(key, v => v !== null && cmp(v, value) >= 0),
      like: (key, pattern) => filter(key, v => v !== null && likeRe(pattern).test(v)),
      order: (key, { ascending = true } = {}) => { q.orders.push([key, ascending]); return api; },
      limit: n => { q.limit = n; return api; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
    };
    return api;
  };
  const queueRow = id => tables.zalo_send_queue.find(row => row.id === id);
  // zalo_worker_send_facts_v1 trên các bảng trong RAM (hàm thật chạy ở send-path-rules.test.js).
  const sendFacts = async ({ p_org: org, p_need: { batch: b, parts: p } }) => {
    state.reads.push({ facts: { batch: b, parts: p } });
    const error = b && state.failBatch;
    if (error) return { data: null, error: { message: error } };
    const list = async query => (await query).data;
    const facts = { automation: null };
    const mine = need => from('zalo_send_queue').select().eq('organization_id', org).eq('account_id', need.account).eq('conversation_id', need.conversation);
    if (b) {
      const ofBatch = query => query.eq('payload->>sale_batch_id', b.id);
      const earlier = await list(ofBatch(mine(b)).in('status', ['queued', 'processing']).lt('created_at', b.created_at).order('created_at').limit(100));
      facts.batch = {
        earlier: earlier.map(({ payload, ...row }) => ({ ...row, message_ids: payload.message_ids ?? null })),
        halted: (await list(from('zalo_automation_runs').select().eq('organization_id', org).eq('mode', 'failed')
          .eq('detail->>sale_batch', b.id).eq('detail->>auto_halt', 'true').gte('created_at', b.since))).length > 0,
        outcomes: await list(ofBatch(from('zalo_send_queue').select().eq('organization_id', org)).in('status', ['sent', 'failed'])
          .not('processed_at', 'is', null).gte('created_at', b.since).order('processed_at', { ascending: false }).limit(b.window)),
      };
      if (b.held) {
        const [last] = await list(ofBatch(mine(b)).not('provider_started_at', 'is', null).gte('created_at', b.since)
          .order('provider_started_at', { ascending: false }).limit(1));
        facts.batch.last_provider_started_at = last?.provider_started_at ?? null;
      }
    }
    if (p) {
      const rows = await list(p.like ? mine(p).like('payload->>automation_request_key', p.like).order('status').limit(1)
        : mine(p).in('payload->>automation_request_key', p.keys).lt('created_at', p.before));
      facts.parts = rows.map(row => row.status);
    }
    return { data: facts, error: null };
  };
  const rpc = async (name, args) => {
    if (name === 'zalo_worker_send_facts_v1') return sendFacts(args);
    const row = queueRow(args.p_job_id);
    const now = new Date().toISOString();
    if (name === 'zalo_worker_claim_job_v1') {
      if (row?.status !== 'queued') return { data: { ok: false }, error: null };
      Object.assign(row, { status: 'processing', processing_instance_id: args.p_instance_id, processing_started_at: now });
      return { data: { ok: true }, error: null };
    }
    if (name === 'zalo_worker_begin_provider_v1') {
      if (row?.status !== 'processing' || row.processing_instance_id !== args.p_instance_id) return { data: false, error: null };
      row.provider_started_at = now;
      state.admitted.push(row.id);
      state.admittedAt.push(Date.now());
      return { data: true, error: null };
    }
    if (name === 'zalo_worker_finalize_send_v1') {
      if (row?.status !== 'processing') return { data: { ok: false, reason: 'not_processing' }, error: null };
      Object.assign(row, { status: 'sent', last_error: null, processed_at: now, result: { outcome: 'sent' } });
      return { data: { ok: true, status: 'sent' }, error: null };
    }
    throw new Error(`RPC ngoài kịch bản: ${name}`);
  };
  const storage = { from: () => ({ download: async () => ({ data: new Blob(['jpeg']), error: null }) }) };
  return { tables, state, db: { from, rpc, storage }, sessions: new Map() };
});

vi.mock('../lib/ctx.js', () => ({
  sb: fake.db, sessions: fake.sessions, log: () => {}, orgOf: () => 'org',
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), SUPABASE_URL: 'https://storage.example.test',
}));
vi.mock('../lib/lease.js', () => ({ INSTANCE_ID: 'instance' }));
vi.mock('../lib/inbound.js', () => ({ syncAccountGroups: vi.fn(), upsertMessagesForThread: vi.fn(), emojiToZca: value => value }));
vi.mock('../lib/scope-guard.js', () => ({
  scopeNeeds: () => ({}), validateZaloCommandScope: (job, facts) => (facts.error ? { ok: false, reason: 'không đọc được account' } : { ok: true, account: { status: 'connected', user_id: 'owner' },
    conv: { thread_id: `thread-${job.conversation_id}`, thread_type: 'group' } }),
  formatScopeRejection: value => value.reason, logScopeRejection: vi.fn(), clampHistoryCount: value => value,
}));
// Cấu hình/khung giờ/nội dung đã có test riêng (automation-delivery.test.js).
vi.mock('../lib/automation-delivery.js', () => ({ deliveryNeeds: () => ({}), roomsUnread: () => false, validateAutomationDelivery: job => {
  fake.state.validated.push(job.id);
  return { ok: true };
} }));

import { processJob } from '../lib/queue.js';
import { wakeSessionJobs } from '../lib/queue-session.js';
import { HALT_FAILURES, isTransportFailure } from '../lib/sale-batch-guard.js';

const START = Date.parse('2026-12-15T00:30:00.000Z'); // 07:30 giờ Việt Nam
const BATCH = '3e812c92-0000-4000-8000-000000000001';
const queue = () => fake.tables.zalo_send_queue;
const row = id => queue().find(job => job.id === id);
let seq = 0;

function enqueue(conv, key, { batch = BATCH, image = false, payload = {}, at } = {}) {
  seq++;
  const id = `${conv}:${key}`;
  const messageId = `msg:${id}`;
  queue().push({
    id, channel: 'personal', status: 'queued', organization_id: 'org', account_id: 'account', conversation_id: conv,
    user_id: 'owner', message_id: messageId, attempts: 0, last_error: null, result: null,
    created_at: new Date(START + seq).toISOString(), not_before: new Date(at ?? START + seq * 20_000).toISOString(),
    processing_instance_id: null, processing_started_at: null, provider_started_at: null, processed_at: null,
    payload: batch === null ? { body: 'tin người gõ', ...payload } : {
      tu_dong: true, sale_batch_id: batch, automation_request_key: `scheduled:2026-12-15:${conv}:${key}`,
      ...(image ? { type: 'image', attachments: [{ path: `${id}.jpg` }], message_ids: [messageId] } : { body: `nội dung ${key}` }),
      ...payload,
    },
  });
  fake.tables.zalo_messages.push({ id: messageId, organization_id: 'org', account_id: 'account', conversation_id: conv, status: 'pending' });
  return id;
}

// Một nhóm đúng khuôn đợt đăng phòng: mỗi phòng chữ → album → vạch ngăn, cuối nhóm ảnh bảng + link.
// `start` cho lịch rải thật: tin cách nhau 20 giây; mặc định mọi tin đã tới hạn.
function groupPost(conv, rooms = ['A', 'B'], { start = null, gap = 20_000 } = {}) {
  let n = 0;
  const at = () => (start === null ? undefined : start + gap * n++);
  const ids = rooms.flatMap(room => [
    enqueue(conv, `room:${room}`, { at: at() }), enqueue(conv, `room:${room}:album`, { image: true, at: at() }),
    enqueue(conv, `room:${room}:divider`, { at: at() }),
  ]);
  ids.push(enqueue(conv, 'table_image', { image: true, at: at() }), enqueue(conv, 'link', { at: at() }));
  return ids;
}
const live = () => queue().some(job => job.status === 'queued' || job.status === 'processing');
const dead = (id, last_error, minute, extra = {}) => Object.assign(row(id), {
  status: 'failed', last_error, processed_at: new Date(START + minute * 60_000).toISOString(), ...extra,
});
const RECOVERED = 'UNKNOWN_EFFECT: worker dừng khi chưa xác nhận kết quả; không gửi lại tự động';

function connect() {
  const api = {
    sendMessage: vi.fn(async content => {
      if (fake.state.failProvider?.(content)) throw new Error('fetch failed');
      return content.attachments ? { attachment: content.attachments.map((_, i) => ({ msgId: `zalo-${seq}-${i}` })) } : { msgId: `zalo-${seq}` };
    }),
  };
  fake.sessions.set('account', { api });
  return api;
}

// = vòng tick của worker/index.js
async function tick({ afterJob } = {}) {
  const now = Date.now();
  const due = queue().filter(job => job.channel === 'personal' && job.status === 'queued'
      && (job.not_before === null || Date.parse(job.not_before) <= now))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).slice(0, 10).map(job => structuredClone(job));
  for (let i = 0; i < due.length; i++) {
    await processJob(due[i]);
    await afterJob?.(i, due[i]);
    vi.setSystemTime(Date.now() + 1_000); // nhịp rải 700–1500 ms giữa hai tin
  }
  return due.length;
}

async function drain(maxTicks = 80, step = 16_000) {
  for (let i = 0; i < maxTicks; i++) {
    await tick();
    if (!live()) return;
    vi.setSystemTime(Date.now() + step);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const rows of Object.values(fake.tables)) rows.length = 0;
  fake.sessions.clear();
  Object.assign(fake.state, { admitted: [], admittedAt: [], validated: [], reads: [], failProvider: null, failBatch: null, failUpdate: null });
  seq = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('đợt đăng phòng khi worker khởi động lại (15/12)', () => {
  it.each([
    ['đăng nhập xong nhưng lệnh đánh thức hàng đợi rớt mạng', false],
    ['đăng nhập xong và đánh thức các tin đang chờ phiên', true],
  ])('giữ đúng thứ tự trong nhóm: %s', async (_, wake) => {
    const ids = groupPost('group-1');
    // Worker bật lại lúc 08:00: cả đợt đã tới hạn, tài khoản 'connected' nhưng chưa có phiên RAM.
    vi.setSystemTime(START + 30 * 60_000);
    await tick({ afterJob: async index => {
      if (index !== 2) return;
      // Ba tin đầu đã bị nextSessionWait lùi +15 giây; đăng nhập xong giữa lượt tick.
      connect();
      if (wake) await wakeSessionJobs(fake.db, 'account', 'org');
    } });
    expect(ids.slice(0, 3).map(id => row(id).status)).toEqual(['queued', 'queued', 'queued']);
    if (!wake) expect(ids.slice(0, 3).map(id => row(id).last_error)).toEqual(Array(3).fill(expect.stringMatching(/^WAITING_SESSION:/)));
    await drain();
    expect(fake.state.admitted).toEqual(ids);
    expect(ids.map(id => row(id).status)).toEqual(Array(ids.length).fill('sent'));
    // Phần dồn sau tin đầu ra theo nhịp 20 giây của nhóm. Lệnh đánh thức xoá last_error nên ba tin
    // đầu đi liền nhau như bắt kịp lịch ở origin/main (có sẵn, ngoài phạm vi); không đánh thức thì cả ba cũng giãn.
    const at = fake.state.admittedAt.slice(wake ? 2 : 0);
    expect(Math.min(...at.slice(1).map((t, i) => t - at[i]))).toBeGreaterThanOrEqual(20_000);
  });

  it('tin phải chờ được dời giờ, không chiếm chỗ trong 10 tin của tick nên tin người gõ vẫn đi ngay', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    vi.setSystemTime(START + 30 * 60_000);
    const typed = enqueue('khach-1', 'typed', { batch: null, at: START + 30 * 60_000 });
    await tick({ afterJob: async index => { if (index === 0) connect(); } });
    expect(row(ids[0]).last_error).toMatch(/^WAITING_SESSION:/);
    expect(fake.state.admitted).toEqual([]);
    const waiting = ids.slice(1, 10).map(row);
    expect(waiting.every(job => job.status === 'queued' && /^WAITING_PREVIOUS:/.test(job.last_error)
      && Date.parse(job.not_before) > Date.now())).toBe(true);
    expect(fake.state.validated).toEqual([]); // tin phải chờ không tốn lượt đọc nội dung sale
    // Lượt tick kế tiếp: đầu đợt chưa tới hạn, các tin chờ đã ra khỏi cửa sổ ⇒ tin người gõ được lấy.
    vi.setSystemTime(Date.now() + 2_000);
    await tick();
    expect(fake.state.admitted).toEqual([typed]);
    await drain();
    expect(fake.state.admitted).toEqual([typed, ...ids]);
  });

  it('không đụng tin người gõ và thông báo Lock phòng trong cùng nhóm, kể cả khi tin đợt đứng trước đang chờ', async () => {
    const [first] = groupPost('group-1');
    row(first).not_before = new Date(START + 60 * 60_000).toISOString(); // tin đầu đợt đang bị hoãn
    row(first).last_error = 'WAITING_DATABASE: chưa xác minh được phạm vi';
    const typed = enqueue('group-1', 'typed', { batch: null });
    const lock = enqueue('group-1', 'lock', { batch: null, payload: { tu_dong: true, automation_request_key: 'room-lock:room-1:1765760000000:group-1', body: '@all Lock phòng' } });
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    fake.state.reads.length = 0;
    await tick();
    expect(fake.state.admitted.slice(0, 2)).toEqual([typed, lock]);
    expect(fake.state.admitted).not.toContain(first);
    expect(fake.state.reads.some(read => read.facts?.batch)).toBe(true);
    // Hai tin không thuộc đợt không đọc thêm gì về đợt.
    fake.state.reads.length = 0;
    const another = enqueue('khach-2', 'typed-2', { batch: null, at: Date.now() });
    await processJob(structuredClone(row(another)));
    expect(fake.state.reads.some(read => read.facts?.batch)).toBe(false);
    expect(row(another).status).toBe('sent');
  });

  it('không kẹt vĩnh viễn: tin trước kết thúc bằng lỗi thì phần sau của nhóm tiếp tục theo luật phòng sẵn có', async () => {
    const ids = groupPost('group-1');
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    Object.assign(row(ids[1]), { status: 'failed', last_error: 'UNKNOWN_EFFECT: worker dừng khi chưa xác nhận kết quả; không gửi lại tự động',
      processed_at: new Date(START + 29 * 60_000).toISOString(), result: { outcome: 'unknown' } });
    await drain();
    expect(row(ids[1]).status).toBe('failed'); // không tự gửi lại tin chưa rõ kết quả
    expect(row(ids[2]).last_error).toBe('Chưa gửi đủ nội dung trước đó của phòng.');
    expect(fake.state.admitted).toEqual([ids[0], ...ids.slice(3)]);
  });

  it('database chưa trả lời câu hỏi thứ tự thì hoãn, không gửi liều', async () => {
    const ids = groupPost('group-1');
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    fake.state.failBatch = 'fetch failed';
    await tick();
    expect(fake.state.admitted).toEqual([]);
    expect(row(ids[0])).toMatchObject({ status: 'queued', last_error: expect.stringMatching(/^WAITING_DATABASE:/) });
    fake.state.failBatch = null;
    await drain();
    expect(fake.state.admitted).toEqual(ids);
  });
  it('tin chờ lâu được hoãn giãn dần 15 → 30 → 60 giây, không dội lại mỗi 15 giây', async () => {
    const ids = groupPost('group-1');
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    // Lúc đầu tin trước còn giờ hẹn: tin sau bám theo giờ đó, không tính bậc giãn.
    Object.assign(row(ids[0]), { not_before: new Date(Date.now() + 250_000).toISOString(), last_error: 'WAITING_DATABASE: chưa xác minh được phạm vi' });
    await processJob(structuredClone(row(ids[1])));
    expect(row(ids[1]).last_error).toMatch(/^WAITING_PREVIOUS: theo giờ hẹn/);
    expect(Date.parse(row(ids[1]).not_before) - Date.now()).toBe(270_000);
    vi.setSystemTime(Date.parse(row(ids[1]).not_before));
    // Rồi tin trước bị instance khác giữ (chưa tới lượt recover): không còn giờ hẹn để bám, giãn dần lại từ 15 giây.
    Object.assign(row(ids[0]), { status: 'processing', processing_instance_id: 'instance-khac', not_before: new Date(START).toISOString() });
    const waits = [];
    for (let i = 0; i < 3; i++) {
      await processJob(structuredClone(row(ids[1])));
      waits.push((Date.parse(row(ids[1]).not_before) - Date.now()) / 1000);
      vi.setSystemTime(Date.parse(row(ids[1]).not_before));
    }
    expect(waits).toEqual([15, 30, 60]);
    expect(row(ids[1]).last_error).toMatch(/^WAITING_PREVIOUS: 60s/);
    expect(fake.state.admitted).toEqual([]);
  });

  it('thả phần dồn lại theo nhịp 20 giây/tin của nhóm, xếp hàng sau giờ hẹn của tin đầu chứ không đợi giãn dần', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    // Tin đầu đợt bị hoãn 40 giây (chưa xác minh được phạm vi), 13 tin sau đã quá hạn.
    const head = Date.now() + 40_000;
    Object.assign(row(ids[0]), { not_before: new Date(head).toISOString(), last_error: 'WAITING_DATABASE: chưa xác minh được phạm vi' });
    await tick();
    // Mười tin trong cửa sổ tick xếp hàng sau tin đầu, mỗi tin trước một nhịp, không cùng một giờ.
    expect(ids.slice(1, 11).map(id => Date.parse(row(id).not_before) - head)).toEqual(ids.slice(1, 11).map((_, i) => (i + 1) * 20_000));
    await drain(400, 2_000);
    expect(fake.state.admitted).toEqual(ids);
    const gaps = fake.state.admittedAt.slice(1).map((at, i) => at - fake.state.admittedAt[i]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(26_000); // không chờ thêm tới 300 giây khi tin chặn đã xong
    expect(fake.state.admittedAt[0]).toBeLessThanOrEqual(head + 2_000);
  });

  it('đúng lịch rải thì cổng thứ tự không hoãn thêm và không hỏi nhịp gửi', async () => {
    const ids = groupPost('group-1', ['A', 'B'], { start: START });
    connect();
    vi.setSystemTime(START);
    while (live() && Date.now() < START + 600_000) { await tick(); vi.setSystemTime(Date.now() + 2_000); }
    expect(fake.state.admitted).toEqual(ids);
    expect(fake.state.admittedAt.map((at, i) => at - (START + i * 20_000)).every(late => late >= 0 && late <= 2_000)).toBe(true);
    expect(fake.state.reads.some(read => read.facts?.batch?.held)).toBe(false);
  });

  it('tin trước kẹt «processing» của chính worker, chưa gọi Zalo: xếp lại lên trước, không làm đói tick', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    // finalize/jobFail cùng rớt mạng: tin nằm processing của instance đang chạy, recover không nhận.
    Object.assign(row(ids[0]), { status: 'processing', processing_instance_id: 'instance', processing_started_at: new Date(START).toISOString() });
    const typed = enqueue('khach-1', 'typed', { batch: null });
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    await drain(400, 2_000); // tick mỗi 2 giây như POLL_MS
    expect(fake.state.admitted.filter(id => id !== typed)).toEqual(ids);
    expect(fake.state.admitted.indexOf(typed)).toBe(1); // ngay sau tin vừa được xếp lại
    // Mười tin chờ cùng giãn 15 giây rồi cùng tới hạn: vẫn ra từng tin một, cách nhau một nhịp.
    const sentAt = ids.map(id => fake.state.admittedAt[fake.state.admitted.indexOf(id)]);
    expect(Math.min(...sentAt.slice(1).map((at, i) => at - sentAt[i]))).toBeGreaterThanOrEqual(20_000);
  });

  it('tin trước kẹt «processing» đã gọi Zalo: ghi UNKNOWN_EFFECT như lúc recover, không gửi lại, phòng sau vẫn đi', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C']);
    row(ids[0]).payload.message_ids = ['extra-message'];
    fake.tables.zalo_messages.push({ ...fake.tables.zalo_messages[0], id: 'extra-message' });
    Object.assign(row(ids[0]), { status: 'processing', processing_instance_id: 'instance',
      processing_started_at: new Date(START).toISOString(), provider_started_at: new Date(START).toISOString() });
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    await drain();
    expect(row(ids[0])).toMatchObject({ status: 'failed', last_error: expect.stringMatching(/^UNKNOWN_EFFECT:/),
      result: { requires_reconciliation: true } });
    expect(fake.tables.zalo_messages.find(m => m.id === row(ids[0]).message_id).status).toBe('failed');
    expect(fake.tables.zalo_messages.find(m => m.id === 'extra-message').status).toBe('failed');
    expect(fake.state.admitted).not.toContain(ids[0]);
    // Album/vạch ngăn phòng A hỏng theo dây chuyền như luật phòng sẵn có; các phòng sau đi tiếp.
    expect([ids[1], ids[2]].map(id => row(id).last_error)).toEqual(Array(2).fill('Chưa gửi đủ nội dung trước đó của phòng.'));
    expect(fake.state.admitted).toEqual(ids.slice(3));
  });
});

describe('tự dừng đợt khi hỏng liên tiếp', () => {
  it('lịch rải thật, album rớt mạng: dừng sau lỗi thứ 5, nhóm chưa tới lượt không nhận mảnh nào', async () => {
    // Như sáng 15/12: nhóm sau bắt đầu sau nhóm trước 180 giây, mỗi tin cách 20 giây; chữ tới, ảnh rớt.
    const groups = ['group-0', 'group-1', 'group-2', 'group-3']
      .map((conv, i) => groupPost(conv, ['A', 'B', 'C', 'D'], { start: START + i * 180_000 }));
    connect();
    vi.setSystemTime(START);
    fake.state.failProvider = content => Boolean(content.attachments);
    while (live() && Date.now() < START + 1_800_000) { await tick(); vi.setSystemTime(Date.now() + 2_000); }
    const [log] = fake.tables.zalo_automation_runs;
    expect(fake.tables.zalo_automation_runs).toEqual([expect.objectContaining({
      organization_id: 'org', kind: 'broadcast_vacant', mode: 'failed',
      reason: expect.stringContaining('Tự dừng đợt đăng phòng trống'),
      detail: expect.objectContaining({ sale_batch: BATCH, auto_halt: true, so_loi: HALT_FAILURES }),
    })]);
    const failedAlbums = groups.flat().filter(id => row(id).last_error?.startsWith('UNKNOWN_EFFECT'));
    expect(failedAlbums).toHaveLength(HALT_FAILURES);
    expect(failedAlbums.every(id => row(id).result?.requires_reconciliation === true)).toBe(true); // giữ để đối soát
    // Không gửi gì sau lúc dừng; hai nhóm chưa tới giờ bắt đầu không nhận mảnh nào.
    expect(Math.max(...fake.state.admittedAt)).toBeLessThanOrEqual(Date.parse(log.created_at));
    expect(fake.state.admitted.some(id => [...groups[2], ...groups[3]].includes(id))).toBe(false);
    const halted = queue().filter(job => job.last_error?.startsWith('SALE_BATCH_HALTED'));
    expect(halted.length).toBe(log.detail.so_tin_huy);
    expect(log.detail.so_hoi_thoai).toBe(4);
    expect(halted.every(job => job.status === 'failed' && job.provider_started_at === null
      && job.result.sale_batch_unreserved === true)).toBe(true);
    const haltedMessages = new Set(halted.map(job => job.message_id));
    expect(fake.tables.zalo_messages.filter(m => haltedMessages.has(m.id)).every(m => m.status === 'failed')).toBe(true);
    expect(live()).toBe(false);
  });

  it('đếm cả tin dở dang do worker chết ở các lần khởi động trước', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    row(ids.at(-1)).payload.message_ids = ['extra-message'];
    fake.tables.zalo_messages.push({ ...fake.tables.zalo_messages[0], id: 'extra-message' });
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    // Năm lần khởi động lại, mỗi lần zalo_worker_recover_jobs_v1 ghi một tin đang gửi dở là UNKNOWN_EFFECT.
    ids.slice(0, HALT_FAILURES).forEach((id, i) => dead(id, RECOVERED, i, { result: { outcome: 'unknown' } }));
    await tick();
    expect(fake.state.admitted).toEqual([]);
    expect(ids.slice(HALT_FAILURES).every(id => row(id).last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(true);
    expect(fake.tables.zalo_messages.find(m => m.id === 'extra-message').status).toBe('failed');
    expect(fake.state.reads.some(r => r.table === 'zalo_send_queue' && r.columns?.split(',').includes('payload'))).toBe(false);
    expect(fake.tables.zalo_automation_runs).toHaveLength(1);
  });

  it('tin kẹt vừa được chốt trong chính lượt này cũng được đếm: phòng kế tiếp không lọt ra', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    ids.slice(0, HALT_FAILURES - 1).forEach((id, i) => dead(id, RECOVERED, i));
    const started = new Date(START).toISOString();
    Object.assign(row(ids[HALT_FAILURES - 1]), { status: 'processing', processing_instance_id: 'instance', processing_started_at: started, provider_started_at: started });
    await tick();
    expect(fake.state.admitted).toEqual([]);
    expect(ids.slice(HALT_FAILURES).every(id => row(id).last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(true);
  });
  it('dừng là dừng hẳn: tin cùng đợt xuất hiện sau đó cũng bị huỷ, nhật ký không ghi trùng', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    ids.slice(0, HALT_FAILURES).forEach((id, i) => dead(id, RECOVERED, i));
    // Một tin instance cũ đã chiếm nhưng chưa gọi Zalo: lệnh dừng không đụng tin đang được chiếm.
    Object.assign(row(ids[13]), { status: 'processing', processing_instance_id: 'instance-cu', processing_started_at: new Date().toISOString() });
    await tick();
    expect(row(ids[13]).status).toBe('processing');
    // Lần khởi động sau, recover đưa nó về queued; lượt theo lịch chạy lại cùng khoá xếp thêm tin cho nhóm khác.
    Object.assign(row(ids[13]), { status: 'queued', processing_instance_id: null, processing_started_at: null });
    const late = groupPost('group-2', ['A']);
    vi.setSystemTime(Date.now() + 60_000);
    await drain();
    expect(fake.state.admitted).toEqual([]);
    expect([ids[13], ...late].every(id => row(id).last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(true);
    expect(fake.tables.zalo_automation_runs).toHaveLength(1);
  });

  it('lệnh dừng rớt mạng giữa chừng thì làm lại cho xong: một dòng nhật ký, tin chờ đều đánh dấu hỏng', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    ids.slice(0, HALT_FAILURES).forEach((id, i) => dead(id, RECOVERED, i));
    let failures = 1;
    fake.state.failUpdate = table => (table === 'zalo_messages' && failures-- > 0 ? 'fetch failed' : null);
    await drain();
    expect(fake.state.admitted).toEqual([]);
    expect(fake.tables.zalo_automation_runs).toHaveLength(1);
    expect(ids.slice(HALT_FAILURES).every(id => row(id).last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(true);
    const cancelled = new Set(ids.slice(HALT_FAILURES).map(id => row(id).message_id));
    expect(fake.tables.zalo_messages.filter(m => cancelled.has(m.id)).every(m => m.status === 'failed')).toBe(true);
  });

  it.each([
    ['UNKNOWN_EFFECT: worker dừng khi chưa xác nhận kết quả; không gửi lại tự động', true],
    ['UNKNOWN_EFFECT: PROVIDER_TIMEOUT: chưa xác nhận kết quả sau 180 giây', true],
    ['UNKNOWN_EFFECT: worker chưa ghi được kết quả sau khi đã gọi Zalo; không gửi lại tự động', true],
    ['Không ghi nhận được biên nhận gửi: TypeError: fetch failed', true],
    ['Không ghi nhận được kết quả job: claim đã đổi chủ', true],
    ['PROVIDER_NOT_ADMITTED: fetch failed', true],
    ['Không ghi nhận được biên nhận gửi: Biên nhận không khớp phạm vi gửi', false],
    ['PROVIDER_NOT_ADMITTED: lease, tài khoản hoặc job đã thay đổi', false],
    ['UNKNOWN_EFFECT: cần đối soát, không tự gửi lại. Chỉ trưởng và phó nhóm được gửi tin', false],
    ['SALE_BATCH_HALTED: đợt đã tự dừng vì nhiều tin hỏng do mạng, database hoặc worker khởi động lại giữa chừng', false],
  ])('phân loại lỗi hạ tầng: %s ⇒ %s', (last_error, expected) => {
    expect(isTransportFailure({ status: 'failed', last_error })).toBe(expected);
  });

  it('lỗi Zalo từ chối (không do mạng) không làm dừng đợt dù mang tiền tố UNKNOWN_EFFECT', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    ids.slice(0, 6).forEach((id, i) => dead(id, i % 2
      ? 'PROVIDER_NOT_ADMITTED: lease, tài khoản hoặc job đã thay đổi'
      : 'UNKNOWN_EFFECT: cần đối soát, không tự gửi lại. Chỉ trưởng và phó nhóm được gửi tin', i));
    await drain();
    expect(fake.tables.zalo_automation_runs).toEqual([]);
    expect(fake.state.admitted).toEqual(ids.slice(6));
  });

  it('không dừng khi lỗi mạng chưa đủ ngưỡng hay lỗi không do mạng, không đụng đợt khác và tin người gõ', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    const other = enqueue('group-9', 'room:Z', { batch: 'batch-khac' });
    const typed = enqueue('khach-1', 'typed', { batch: null });
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    [
      'UNKNOWN_EFFECT: PROVIDER_TIMEOUT: chưa xác nhận kết quả sau 180 giây', // mạng 1
      'Chưa gửi đủ nội dung trước đó của phòng.',
      'fetch failed', // mạng 2
      'EXPIRED_AUTOMATION: ngoài khung giờ',
      'AUTOMATION_UNVERIFIED: không đọc được cấu hình hiện tại', // mạng 3
      'CANCELLED_AUTOMATION: hội thoại đã bỏ khỏi danh sách nhận',
      'PROVIDER_NOT_ADMITTED: fetch failed', // mạng 4
      'SALE_BATCH_REPLACED: dừng đợt cũ vì danh sách phòng đã đổi',
      'Chưa gửi đủ nội dung trước đó của phòng.',
    ].forEach((last_error, i) => Object.assign(row(ids[i]), { status: 'failed', last_error,
      processed_at: new Date(START + i * 60_000).toISOString() }));
    await drain();
    expect(fake.tables.zalo_automation_runs).toEqual([]);
    expect(queue().some(job => job.last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(false);
    expect(fake.state.admitted).toEqual([...ids.slice(9), other, typed]);
  });

  it('lỗi cũ đã bị mười tin gửi được đẩy khỏi cửa sổ 10 tin thì không dừng', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    ids.slice(0, 15).forEach((id, i) => Object.assign(row(id), {
      status: i < 5 ? 'failed' : 'sent', last_error: i < 5 ? 'fetch failed' : null,
      processed_at: new Date(START + i * 60_000).toISOString(),
    }));
    await drain();
    expect(fake.tables.zalo_automation_runs).toEqual([]);
    expect(fake.state.admitted).toEqual(ids.slice(15));
  });
});
