// Đợt đăng phòng trống khi worker khởi động lại giữa chừng (sự cố 15/12/2026):
// hàng đợi giả lập trong RAM, processJob thật, vòng tick chép đúng truy vấn của
// worker/index.js (queued + tới hạn, created_at tăng dần, 10 tin).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));

const fake = vi.hoisted(() => {
  const tables = { zalo_send_queue: [], zalo_messages: [], zalo_automation_runs: [] };
  const state = { admitted: [], reads: [], failProvider: null, failSelect: null };
  const col = (row, key) => {
    const json = /^payload->>(.+)$/.exec(key);
    if (json) {
      const value = row.payload?.[json[1]];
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
    const q = { op: 'select', filters: [], orders: [], limit: null, patch: null, rows: null, returning: false, keys: [] };
    const filter = (key, test) => { q.keys.push(key); q.filters.push(row => test(col(row, key))); return api; };
    const run = () => {
      const all = (tables[table] ??= []);
      if (q.op === 'select') {
        const error = state.failSelect?.(table, q.keys);
        state.reads.push({ table, keys: [...q.keys] });
        if (error) return { data: null, error: { message: error } };
      }
      if (q.op === 'insert') {
        const rows = [].concat(q.rows).map(row => ({ id: `${table}-${all.length + 1}`, created_at: new Date().toISOString(), ...structuredClone(row) }));
        all.push(...rows);
        return { data: q.returning ? structuredClone(rows) : null, error: null };
      }
      let rows = all.filter(row => q.filters.every(test => test(row)));
      if (q.op === 'update') {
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
      return { data: structuredClone(rows), error: null };
    };
    const api = {
      select: () => { q.returning = true; return api; },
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
  const rpc = async (name, args) => {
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
  validateZaloCommandScope: async job => ({ ok: true, account: { status: 'connected', user_id: 'owner' },
    conv: { thread_id: `thread-${job.conversation_id}`, thread_type: 'group' } }),
  formatScopeRejection: value => value.reason, logScopeRejection: vi.fn(), clampHistoryCount: value => value,
}));
// Cấu hình/khung giờ/nội dung đã có test riêng (automation-delivery.test.js).
vi.mock('../lib/automation-delivery.js', () => ({ validateAutomationDelivery: async () => ({ ok: true }) }));

import { processJob } from '../lib/queue.js';
import { wakeSessionJobs } from '../lib/queue-session.js';
import { HALT_FAILURES } from '../lib/sale-batch-guard.js';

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
function groupPost(conv, rooms = ['A', 'B']) {
  const ids = rooms.flatMap(room => [
    enqueue(conv, `room:${room}`), enqueue(conv, `room:${room}:album`, { image: true }), enqueue(conv, `room:${room}:divider`),
  ]);
  ids.push(enqueue(conv, 'table_image', { image: true }), enqueue(conv, 'link'));
  return ids;
}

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

async function drain(maxTicks = 40) {
  for (let i = 0; i < maxTicks; i++) {
    await tick();
    if (!queue().some(job => job.status === 'queued' || job.status === 'processing')) return;
    vi.setSystemTime(Date.now() + 16_000);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const rows of Object.values(fake.tables)) rows.length = 0;
  fake.sessions.clear();
  Object.assign(fake.state, { admitted: [], reads: [], failProvider: null, failSelect: null });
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
    expect(fake.state.reads.filter(read => read.keys.includes('payload->>sale_batch_id')).length).toBeGreaterThan(0);
    // Hai tin không thuộc đợt không đọc thêm gì về đợt.
    fake.state.reads.length = 0;
    const another = enqueue('khach-2', 'typed-2', { batch: null, at: Date.now() });
    await processJob(structuredClone(row(another)));
    expect(fake.state.reads.some(read => read.keys.includes('payload->>sale_batch_id'))).toBe(false);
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
    fake.state.failSelect = (table, keys) => (keys.includes('payload->>sale_batch_id') ? 'fetch failed' : null);
    await tick();
    expect(fake.state.admitted).toEqual([]);
    expect(row(ids[0])).toMatchObject({ status: 'queued', last_error: expect.stringMatching(/^WAITING_DATABASE:/) });
    fake.state.failSelect = null;
    await drain();
    expect(fake.state.admitted).toEqual(ids);
  });
});

describe('tự dừng đợt khi hỏng liên tiếp', () => {
  it('mất album hàng loạt: dừng cả đợt, huỷ tin chờ ở mọi nhóm, ghi nhật ký, không gửi thêm mảnh vụn', async () => {
    const first = groupPost('group-1', ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    const second = groupPost('group-2', ['A', 'B']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    fake.state.failProvider = content => Boolean(content.attachments); // chữ tới nơi, ảnh rớt mạng
    await drain();
    const failedAlbums = first.filter(id => row(id).last_error?.startsWith('UNKNOWN_EFFECT'));
    expect(failedAlbums).toHaveLength(HALT_FAILURES);
    const halted = queue().filter(job => job.last_error?.startsWith('SALE_BATCH_HALTED'));
    expect(halted.length).toBeGreaterThan(0);
    expect(halted.every(job => job.status === 'failed' && job.provider_started_at === null
      && job.result.sale_batch_unreserved === true)).toBe(true);
    // Nhóm thứ hai chưa nhận gì thì không nhận mảnh nào.
    expect(fake.state.admitted.some(id => second.includes(id))).toBe(false);
    expect(second.every(id => row(id).status === 'failed')).toBe(true);
    expect(queue().some(job => job.status === 'queued')).toBe(false);
    const haltedMessages = new Set(halted.map(job => job.message_id));
    expect(fake.tables.zalo_messages.filter(m => haltedMessages.has(m.id)).every(m => m.status === 'failed')).toBe(true);
    expect(fake.tables.zalo_automation_runs).toEqual([expect.objectContaining({
      organization_id: 'org', kind: 'broadcast_vacant', mode: 'failed',
      reason: expect.stringContaining('Tự dừng đợt đăng phòng trống'),
      detail: expect.objectContaining({ sale_batch: BATCH, auto_halt: true, so_loi: HALT_FAILURES, so_tin_huy: halted.length, so_hoi_thoai: 2 }),
    })]);
    // Tin chưa rõ kết quả giữ nguyên để đối soát.
    expect(failedAlbums.every(id => row(id).result?.requires_reconciliation === true)).toBe(true);
  });

  it('đếm cả tin dở dang do worker chết ở các lần khởi động trước', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C', 'D']);
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    // Năm lần khởi động lại, mỗi lần zalo_worker_recover_jobs_v1 ghi một tin đang gửi dở là UNKNOWN_EFFECT.
    for (const [i, id] of ids.slice(0, HALT_FAILURES).entries()) {
      Object.assign(row(id), { status: 'failed', processed_at: new Date(START + i * 60_000).toISOString(),
        last_error: 'UNKNOWN_EFFECT: worker dừng khi chưa xác nhận kết quả; không gửi lại tự động', result: { outcome: 'unknown' } });
    }
    await tick();
    expect(fake.state.admitted).toEqual([]);
    expect(ids.slice(HALT_FAILURES).every(id => row(id).last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(true);
    expect(fake.tables.zalo_automation_runs).toHaveLength(1);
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
