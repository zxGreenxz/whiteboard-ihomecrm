// Đợt đăng phòng trống khi worker khởi động lại giữa chừng (sự cố 15/12/2026):
// hàng đợi giả lập trong RAM, processJob thật, vòng tick chép đúng truy vấn của
// worker/index.js (queued + tới hạn, created_at tăng dần, 10 tin).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));

const fake = vi.hoisted(() => {
  const tables = { zalo_send_queue: [], zalo_messages: [], zalo_automation_runs: [], zalo_automations: [] };
  const state = { admitted: [], admittedAt: [], validated: [], reads: [], deferrals: [], failProvider: null, failSelect: null, failUpdate: null,
    latency: {}, advance: null };
  // Độ trễ giả (ms) của từng lượt đọc/ghi, RPC, tải ảnh từ storage và lượt kiểm nội dung: đồng hồ giả chạy theo.
  const pause = ms => { if (ms > 0) state.advance(ms); };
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
  // Nhánh của .or() PostgREST: `cột.phép.giá trị`, giá trị có thể trong ngoặc kép hoặc (a,b).
  const orTests = expr => {
    const parts = [];
    let depth = 0, quoted = false, current = '';
    for (const ch of expr) {
      if (ch === '"') quoted = !quoted;
      else if (!quoted && ch === '(') depth++;
      else if (!quoted && ch === ')') depth--;
      if (!quoted && !depth && ch === ',') { parts.push(current); current = ''; } else current += ch;
    }
    parts.push(current);
    return parts.map(part => {
      const [, key, op, raw] = /^(.+?)\.(in|gte|is)\.(.+)$/.exec(part) ?? [];
      if (!key) throw new Error(`.or() ngoài kịch bản: ${part}`);
      const value = raw.replace(/^"(.*)"$/, '$1');
      if (op === 'in') { const values = value.slice(1, -1).split(','); return { key, test: row => values.includes(String(col(row, key))) }; }
      if (op === 'is') return { key, test: row => col(row, key) === (value === 'null' ? null : value) };
      return { key, test: row => col(row, key) !== null && cmp(col(row, key), value) >= 0 };
    });
  };
  const from = table => {
    const q = { op: 'select', filters: [], orders: [], limit: null, patch: null, rows: null, returning: false, keys: [] };
    const filter = (key, test) => { q.keys.push(key); q.filters.push(row => test(col(row, key))); return api; };
    const run = () => {
      pause(q.op === 'select' ? state.latency.read : state.latency.write);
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
        const error = state.failUpdate?.(table, q.patch);
        if (error) return { data: null, error: { message: error } };
        for (const row of rows) Object.assign(row, structuredClone(q.patch));
        if (table === 'zalo_send_queue' && q.patch.not_before && typeof q.patch.last_error === 'string') {
          state.deferrals.push(...rows.map(row => ({ id: row.id, reason: q.patch.last_error })));
        }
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
      or: expr => {
        const tests = orTests(expr);
        q.keys.push(...tests.map(t => t.key));
        q.filters.push(row => tests.some(t => t.test(row)));
        return api;
      },
      order: (key, { ascending = true } = {}) => { q.orders.push([key, ascending]); return api; },
      limit: n => { q.limit = n; return api; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
    };
    return api;
  };
  const queueRow = id => tables.zalo_send_queue.find(row => row.id === id);
  const rpc = async (name, args) => {
    pause(state.latency.rpc);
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
    if (name === 'zalo_worker_recover_jobs_v1') {
      // = SQL: tin của instance khác chưa gọi Zalo ⇒ queued + last_error NULL; đã gọi ⇒ UNKNOWN_EFFECT.
      let requeued = 0, unknown = 0;
      for (const job of tables.zalo_send_queue.filter(r => r.status === 'processing' && r.processing_instance_id !== args.p_instance_id)) {
        if (job.processing_started_at && !job.provider_started_at) {
          Object.assign(job, { status: 'queued', processing_started_at: null, processing_instance_id: null, last_error: null });
          requeued++;
        } else {
          Object.assign(job, { status: 'failed', processed_at: now, last_error: 'UNKNOWN_EFFECT: worker dừng khi chưa xác nhận kết quả; không gửi lại tự động',
            result: { outcome: 'unknown', requires_reconciliation: true } });
          unknown++;
        }
      }
      return { data: { requeued, unknown }, error: null };
    }
    if (name === 'zalo_worker_finalize_send_v1') {
      if (row?.status !== 'processing') return { data: { ok: false, reason: 'not_processing' }, error: null };
      Object.assign(row, { status: 'sent', last_error: null, processed_at: now, result: { outcome: 'sent' } });
      return { data: { ok: true, status: 'sent' }, error: null };
    }
    throw new Error(`RPC ngoài kịch bản: ${name}`);
  };
  const storage = { from: () => ({ download: async () => { pause(state.latency.download); return { data: new Blob(['jpeg']), error: null }; } }) };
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
vi.mock('../lib/automation-delivery.js', () => ({ validateAutomationDelivery: async job => {
  fake.state.validated.push(job.id);
  if (fake.state.latency.validate) fake.state.advance(fake.state.latency.validate);
  // Như bản thật: tin của đợt nhận kèm nhịp gapBetweenRoomMsgsSec vừa đọc (mặc định 20 giây).
  return job.payload?.sale_batch_id ? { ok: true, roomGapMs: fake.state.gapMs } : { ok: true };
} }));

import { processJob, recoverInterruptedJobs } from '../lib/queue.js';
import { wakeSessionJobs } from '../lib/queue-session.js';
import { BACKLOG_AFTER_MS, HALT_FAILURES, forgetKnownGaps, isTransportFailure, lateAfter, paceDefer, saleBatchOrderGate, saleBatchPace } from '../lib/sale-batch-guard.js';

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
// Khoảng cách giữa hai lần gọi Zalo liên tiếp của các tin `ids` (cùng một nhóm), theo thứ tự đã gửi.
const gapsOf = ids => {
  const at = fake.state.admitted.map((id, i) => [id, fake.state.admittedAt[i]]).filter(([id]) => ids.includes(id)).map(([, t]) => t);
  return at.slice(1).map((t, i) => t - at[i]);
};

// `upload`: thời gian zca tải album lên trước khi trả kết quả (tick đứng chờ trong lúc đó).
function connect({ upload = 0 } = {}) {
  const api = {
    sendMessage: vi.fn(async content => {
      if (content.attachments && upload) vi.setSystemTime(Date.now() + upload);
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
  Object.assign(fake.state, { admitted: [], admittedAt: [], validated: [], reads: [], deferrals: [], failProvider: null, failSelect: null, failUpdate: null,
    latency: {}, gapMs: 20_000, advance: ms => vi.setSystemTime(Date.now() + ms) });
  seq = 0;
  forgetKnownGaps();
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
    // Cả phần dồn ra theo nhịp 20 giây của nhóm, kể cả ba tin đầu vừa được đánh thức (lệnh này xoá last_error).
    expect(Math.min(...gapsOf(ids))).toBeGreaterThanOrEqual(20_000);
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

  it('đúng lịch rải thì cổng thứ tự không hoãn thêm và không đọc cấu hình nhịp', async () => {
    const ids = groupPost('group-1', ['A', 'B'], { start: START });
    connect();
    vi.setSystemTime(START);
    while (live() && Date.now() < START + 600_000) { await tick(); vi.setSystemTime(Date.now() + 2_000); }
    expect(fake.state.admitted).toEqual(ids);
    expect(fake.state.admittedAt.map((at, i) => at - (START + i * 20_000)).every(late => late >= 0 && late <= 2_000)).toBe(true);
    expect(fake.state.reads.some(read => read.table === 'zalo_automations')).toBe(false);
  });

  it('không quyết trên danh sách bị cắt: quá 200 tin trước của đợt trong một hội thoại thì hoãn, không gửi', async () => {
    // Không xảy ra với cấu hình thật (tối đa 92 tin mỗi hội thoại mỗi đợt); nếu xảy ra, tin chặn hay lần gọi gần nhất có thể bị cắt mất.
    vi.setSystemTime(START + 30 * 60_000);
    const earlier = Array.from({ length: 200 }, (_, i) => enqueue('group-1', `old-${i}`));
    for (const id of earlier) Object.assign(row(id), { status: 'sent', provider_started_at: new Date(Date.now() - 300_000).toISOString() });
    const job = enqueue('group-1', 'room:Z', { at: Date.now() });
    connect();
    await processJob(structuredClone(row(job)));
    expect(row(job)).toMatchObject({ status: 'queued', last_error: expect.stringMatching(/^WAITING_DATABASE: quá nhiều tin trước/) });
    expect(fake.state.admitted).toEqual([]);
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
    Object.assign(row(ids[0]), { status: 'processing', processing_instance_id: 'instance',
      processing_started_at: new Date(START).toISOString(), provider_started_at: new Date(START).toISOString() });
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    await drain();
    expect(row(ids[0])).toMatchObject({ status: 'failed', last_error: expect.stringMatching(/^UNKNOWN_EFFECT:/),
      result: { requires_reconciliation: true } });
    expect(fake.tables.zalo_messages.find(m => m.id === row(ids[0]).message_id).status).toBe('failed');
    expect(fake.state.admitted).not.toContain(ids[0]);
    // Album/vạch ngăn phòng A hỏng theo dây chuyền như luật phòng sẵn có; các phòng sau đi tiếp.
    expect([ids[1], ids[2]].map(id => row(id).last_error)).toEqual(Array(2).fill('Chưa gửi đủ nội dung trước đó của phòng.'));
    expect(fake.state.admitted).toEqual(ids.slice(3));
  });
});

describe('đợt bắt kịp lịch: mọi tin của đợt trong một nhóm cách lần gọi Zalo trước một nhịp', () => {
  const T = START + 30 * 60_000;
  const onTime = { not_before: new Date(T - 1_000).toISOString(), last_error: null };
  const LATE = lateAfter(20_000); // nửa nhịp
  it.each([
    ['chưa có lần gọi nào của đợt trong nhóm', onTime, null, null],
    ['tin trước đi đúng giờ hẹn: tin sau tới giờ hẹn của mình là đi', onTime, { slot: T - 21_000, claimed: T - 20_000, started: T - 16_000 }, null],
    ['tin trước chiếm đúng giờ, tải album lâu: tin sau theo giờ hẹn như trước', onTime, { slot: T - 21_000, claimed: T - 19_000, started: T - 3_000 }, null],
    ['tin trước được dời giờ hẹn (nhóm đã lùi): giữ nhịp theo giờ đó', onTime, { slot: T - 5_000, claimed: T - 4_000, started: T - 3_000 }, ['PACE_SLOT', T + 15_000]],
    ['tin trước bị chiếm trễ hơn tin này quá nửa nhịp (tick bị album nhóm khác giữ): một nhịp sau lần gọi Zalo của nó', onTime,
      { slot: T - 21_000, claimed: T - 21_000 + LATE + 1_001, started: T - 8_000 }, ['WAITING_PACE', T + 12_000]],
    ['tin trước bị chiếm trễ hơn tin này chưa quá nửa nhịp: theo giờ hẹn, không hoãn', onTime,
      { slot: T - 21_000, claimed: T - 21_000 + LATE + 1_000, started: T - LATE + 1 }, null],
    ['hai tin cùng trễ như nhau (nhóm đứng thứ tư trong tick bốn nhóm cùng giây): theo giờ hẹn, không hoãn', { not_before: new Date(T - 13_000).toISOString(), last_error: null },
      { slot: T - 33_000, claimed: T - 20_000, started: T - 19_000 }, null],
    ['tin trước không có giờ chiếm: một nhịp sau lần gọi Zalo của nó', onTime,
      { slot: T - 21_000, claimed: NaN, started: T - 5_000 }, ['WAITING_PACE', T + 15_000]],
    ['tin trước vừa được đánh thức (mất giờ hẹn): nhóm đang bắt kịp, một nhịp sau lần gọi Zalo', onTime,
      { slot: NaN, claimed: T - 2_000, started: T - 1_000 }, ['WAITING_PACE', T + 19_000]],
    ['tin từng bị hoãn: một nhịp sau lần gọi Zalo, không theo giờ hẹn', { ...onTime, last_error: 'WAITING_PREVIOUS: 15s — chờ 1 tin trước' },
      { slot: T - 21_000, claimed: T - 20_000, started: T - 16_000 }, ['WAITING_PACE', T + 4_000]],
    ['tin vừa được đánh thức (mất giờ hẹn): một nhịp sau lần gọi Zalo', { not_before: null, last_error: null },
      { slot: T - 21_000, claimed: T - 20_000, started: T - 16_000 }, ['WAITING_PACE', T + 4_000]],
    ['tin quá hạn (worker tắt lâu, recover xếp lại): một nhịp sau lần gọi Zalo', { not_before: new Date(T - 240_000).toISOString(), last_error: null },
      { slot: T - 260_000, claimed: T - 2_000, started: T - 1_000 }, ['WAITING_PACE', T + 19_000]],
    ['tin quá hạn cùng tin trước (bị nhặt trễ như nhau), tin trước đã đi được một nhịp: đi ngay', { not_before: new Date(T - 240_000).toISOString(), last_error: null },
      { slot: T - 260_000, claimed: T - 21_000, started: T - 20_000 }, null],
    ['phần dồn (quá hạn hơn một phút cùng tin trước): vẫn chờ đủ một nhịp sau lần gọi Zalo', { not_before: new Date(T - BACKLOG_AFTER_MS - 1).toISOString(), last_error: null },
      { slot: T - BACKLOG_AFTER_MS - 20_001, claimed: T - 20_000, started: T - 15_000 }, ['WAITING_PACE', T + 5_000]],
    ['quá hạn đúng một phút cùng tin trước: chưa là phần dồn, theo giờ hẹn', { not_before: new Date(T - BACKLOG_AFTER_MS).toISOString(), last_error: null },
      { slot: T - BACKLOG_AFTER_MS - 20_000, claimed: T - 20_000, started: T - 15_000 }, null],
    ['tin trễ vì chính tin trước giữ tick (tải album), tin trước chiếm đúng giờ: theo giờ hẹn như trước, không hoãn', { not_before: new Date(T - LATE - 2_000).toISOString(), last_error: null },
      { slot: T - LATE - 22_000, claimed: T - LATE - 21_000, started: T - 15_000 }, null],
    ['nhóm đã lùi: tin tới giờ hẹn gốc khi tin trước vừa lùi không bị coi là trễ', { not_before: new Date(T - 15_000).toISOString(), last_error: null },
      { slot: T - 10_000, claimed: T - 9_000, started: T - 8_000 }, ['PACE_SLOT', T + 10_000]],
    ['tin «giữ nhịp» tới giờ: không bị coi là từng bị hoãn', { ...onTime, last_error: 'PACE_SLOT: giữ nhịp 20s theo tin trước' },
      { slot: T - 21_000, claimed: T - 20_000, started: T - 16_000 }, null],
  ])('paceDefer: %s', (_, job, previous, expected) => {
    expect(paceDefer(job, previous, 20_000, T)).toEqual(expected === null ? null
      : { defer: true, until: expected[1], reason: expect.stringMatching(new RegExp(`^${expected[0]}: `)) });
  });

  it('paceDefer: «bắt kịp» xét tại lúc nhặt tin, các lượt đọc sau đó không đổi quyết định', () => {
    const previous = { slot: T - 21_000, claimed: T - 9_000, started: T - 8_000 }; // tin trước bị chiếm trễ 12 s
    // Nhặt 1 s sau lượt của nó: nhóm sẽ dồn 11 s, quá nửa nhịp.
    expect(paceDefer(onTime, previous, 20_000, T + 2_000, T)).toMatchObject({ until: T + 12_000, reason: expect.stringMatching(/^WAITING_PACE: /) });
    // Cùng tin, xét theo đồng hồ sau hai giây đọc thì đã thành «đúng lịch»: không được dùng.
    expect(paceDefer(onTime, previous, 20_000, T + 2_000)).toBeNull();
    // Cổng nhịp sau lượt kiểm nội dung dùng lúc cổng thứ tự nhặt tin.
    expect(saleBatchPace(onTime, { previous, at: T }, 20_000, T + 2_000)).toMatchObject({ until: T + 12_000, reason: expect.stringMatching(/^WAITING_PACE: /) });
  });

  it('cổng thứ tự so với đồng hồ sau lượt đọc: không hoãn tới một giờ đã qua', async () => {
    const ids = groupPost('group-1', ['A'], { start: START });
    Object.assign(row(ids[0]), { status: 'sent', processing_started_at: new Date(START + 500).toISOString(), provider_started_at: new Date(START + 1_000).toISOString() });
    Object.assign(row(ids[1]), { last_error: 'WAITING_PACE: giãn 20s sau tin trước', not_before: new Date(START + 21_000).toISOString() });
    saleBatchPace(row(ids[1]), { previous: null }, 20_000); // worker đã đọc nhịp của công ty
    fake.state.latency.read = 300;
    vi.setSystemTime(START + 20_900);
    // Tới mốc START + 21 s thì lượt đọc (0,3 s) đã qua: thả, không ghi một lượt hoãn tới giờ đã qua.
    expect(await saleBatchOrderGate(fake.db, structuredClone(row(ids[1])))).toEqual({
      previous: { started: START + 1_000, slot: Date.parse(row(ids[0]).not_before), claimed: START + 500 }, at: START + 20_900 });
  });

  it('paceDefer: ngưỡng «dồn» là nửa nhịp nhưng không dưới 10 giây (độ lệch nhặt tin của tick khi lịch đúng giờ)', () => {
    expect([5_000, 20_000, 60_000].map(lateAfter)).toEqual([10_000, 10_000, 30_000]);
    const job = { not_before: new Date(T).toISOString(), last_error: null };
    // Nhịp 60 s: tin trước bị chiếm trễ hơn tin này quá 30 s mới là dồn.
    expect(paceDefer(job, { slot: T - 60_000, claimed: T - 29_999, started: T - 29_000 }, 60_000, T))
      .toMatchObject({ defer: true, until: T + 31_000, reason: expect.stringMatching(/^WAITING_PACE: /) });
    expect(paceDefer(job, { slot: T - 60_000, claimed: T - 30_000, started: T - 29_000 }, 60_000, T)).toBeNull();
    // Nhịp 5 s: tin trước bị tick giữ gần trọn một nhịp vẫn chỉ là lệch của tick, như trước.
    expect(paceDefer(job, { slot: T - 5_000, claimed: T - 1, started: T - 1 }, 5_000, T)).toBeNull();
  });

  it('tin đứng sau tin vừa lùi để giữ nhịp thì xếp hàng theo nhịp (PACE_SLOT), kể cả khi tin đó tới hạn giữa lượt tick', async () => {
    const ids = groupPost('group-1', ['A'], { start: START });
    connect();
    vi.setSystemTime(START + 25_000);
    // Tin đầu vừa lùi giữ nhịp tới START + 30 s, tin thứ hai tới giờ hẹn gốc START + 20 s.
    Object.assign(row(ids[0]), { not_before: new Date(START + 30_000).toISOString(), last_error: 'PACE_SLOT: giữ nhịp 20s theo tin trước' });
    await processJob(structuredClone(row(ids[1])));
    expect(row(ids[1])).toMatchObject({ status: 'queued', last_error: expect.stringMatching(/^PACE_SLOT: theo giờ hẹn của tin đầu/),
      not_before: new Date(START + 50_000).toISOString() });
    // Tin đầu đã tới hạn nhưng tick đang bận (album nhóm khác): vẫn bám giờ hẹn của nó, không giãn 15 giây như tin kẹt.
    vi.setSystemTime(START + 38_000);
    Object.assign(row(ids[1]), { not_before: new Date(START + 38_000).toISOString(), last_error: null });
    await processJob(structuredClone(row(ids[1])));
    expect(row(ids[1])).toMatchObject({ last_error: expect.stringMatching(/^PACE_SLOT: theo giờ hẹn của tin đầu/),
      not_before: new Date(START + 50_000).toISOString() });
    // Phần dồn (quá hạn hơn một phút, worker vừa bật lại): là bị hoãn, ra theo lần gọi Zalo thật.
    vi.setSystemTime(START + 20_000 + BACKLOG_AFTER_MS + 1);
    Object.assign(row(ids[0]), { not_before: new Date(START + 90_000).toISOString(), last_error: 'WAITING_PACE: giãn 20s sau tin trước' });
    Object.assign(row(ids[1]), { not_before: new Date(START + 20_000).toISOString(), last_error: null });
    await processJob(structuredClone(row(ids[1])));
    expect(row(ids[1]).last_error).toMatch(/^WAITING_PREVIOUS: theo giờ hẹn của tin đầu/);
    // Quá hạn chưa tới một phút sau một tin đầu bị hoãn: vẫn chỉ xếp hàng theo nhịp.
    vi.setSystemTime(START + 20_000 + BACKLOG_AFTER_MS);
    Object.assign(row(ids[1]), { not_before: new Date(START + 20_000).toISOString(), last_error: null });
    await processJob(structuredClone(row(ids[1])));
    expect(row(ids[1]).last_error).toMatch(/^PACE_SLOT: theo giờ hẹn của tin đầu/);
    expect(fake.state.admitted).toEqual([]);
  });

  it('worker bật lại sau 30 phút, phiên lên chậm, wakeSessionJobs đánh thức cả phần dồn (xoá dấu chờ)', async () => {
    const ids = groupPost('group-1', ['A', 'B']);
    vi.setSystemTime(START + 30 * 60_000);
    await tick(); // tài khoản 'connected' nhưng chưa có phiên RAM: cả 8 tin quá hạn đều WAITING_SESSION
    expect(ids.map(id => row(id).last_error)).toEqual(Array(ids.length).fill(expect.stringMatching(/^WAITING_SESSION:/)));
    connect();
    expect((await wakeSessionJobs(fake.db, 'account', 'org')).error).toBeNull();
    expect(ids.every(id => row(id).last_error === null && row(id).not_before === null)).toBe(true);
    await drain(400, 2_000);
    expect(fake.state.admitted).toEqual(ids);
    const gaps = gapsOf(ids);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(26_000); // giãn đúng một nhịp, không chờ thêm
  });

  it('worker chết giữa đợt, lần khởi động sau recover xếp lại tin dở dang (last_error = NULL) cùng phần quá hạn', async () => {
    const ids = groupPost('group-1', ['A', 'B', 'C'], { start: START });
    // Instance cũ gửi đúng lịch ba tin đầu, đã chiếm tin thứ tư (chưa gọi Zalo) thì chết.
    ids.slice(0, 3).forEach((id, i) => Object.assign(row(id), { status: 'sent', processed_at: new Date(START + i * 20_000 + 500).toISOString(),
      provider_started_at: new Date(START + i * 20_000).toISOString() }));
    Object.assign(row(ids[3]), { status: 'processing', processing_instance_id: 'instance-cu',
      processing_started_at: new Date(START + 60_000).toISOString(), last_error: 'WAITING_PACE: giãn 20s sau tin trước của đợt trong hội thoại này' });
    connect();
    // Container dựng lại sau 4 phút (vòng khởi động lại 15/12): bảy tin còn lại đã quá hạn.
    vi.setSystemTime(START + 4 * 60_000);
    await recoverInterruptedJobs();
    expect(row(ids[3])).toMatchObject({ status: 'queued', last_error: null });
    await drain(400, 2_000);
    expect(fake.state.admitted).toEqual(ids.slice(3));
    expect(fake.state.admittedAt[0]).toBeLessThanOrEqual(START + 4 * 60_000 + 2_000); // tin đầu không phải chờ
    const gaps = gapsOf(ids.slice(3));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(26_000);
  });

  it('tick nghẽn vì album tải lâu: tin dồn sau album vẫn cách một nhịp, nhóm chỉ lùi theo thời gian nghẽn', async () => {
    // Hai nhóm theo lịch rải thật; nhóm sau bắt đầu sau 180 giây = 9 nhịp nên album hai nhóm trùng giờ.
    // Mỗi album tải 40 giây = hai nhịp: tick đứng chờ, tin của cả hai nhóm tới hạn trong lúc đó dồn lại.
    const UPLOAD = 40_000;
    const groups = ['group-0', 'group-1'].map((conv, i) => groupPost(conv, ['A', 'B', 'C', 'D'], { start: START + i * 180_000 }));
    connect({ upload: UPLOAD });
    vi.setSystemTime(START);
    // Tick mỗi giây khi rảnh: phần đúng lịch cách đúng 20 giây, chênh lệch chỉ còn do nghẽn.
    while (live() && Date.now() < START + 3_600_000) { await tick(); vi.setSystemTime(Date.now() + 1_000); }
    expect(queue().every(job => job.status === 'sent')).toBe(true);
    for (const ids of groups) {
      expect(fake.state.admitted.filter(id => ids.includes(id))).toEqual(ids);
      expect(Math.min(...gapsOf(ids))).toBeGreaterThanOrEqual(20_000);
    }
    // Lùi có giới hạn: cả đợt xong muộn hơn lịch không quá tổng thời gian tick bị album giữ. Giả lập này không có
    // độ trễ đọc/ghi; khi có (describe «độ trễ như thật»), tin đang bắt kịp còn cộng độ trễ xử lý của chính nó.
    const albums = groups.flat().filter(id => row(id).payload.attachments).length;
    const scheduledLast = START + 180_000 + 13 * 20_000;
    expect(Math.max(...fake.state.admittedAt) - scheduledLast).toBeLessThanOrEqual(albums * UPLOAD);
  });
});

// Độ trễ như production (review lượt 1 và 2): mỗi lượt đọc 0,3 s, ghi 0,1 s, RPC 0,2 s,
// kiểm nội dung 0,5 s; tick 2 s (POLL_MS) cộng 1 s rải giữa hai tin của một lượt.
// Lịch thật: nhóm sau bắt đầu sau 180 giây = 9 nhịp nên hai nhóm luôn có tin (và album) cùng giây.
describe('độ trễ như thật: lịch đúng giờ không bị hoãn dây chuyền', () => {
  const REAL = { read: 300, write: 100, rpc: 200, validate: 500 };
  const GAP = 20_000;
  const groupsOf = (n, rooms, gap = GAP) => Array.from({ length: n }, (_, i) => groupPost(`group-${i}`, rooms.split(''), { start: START + i * 180_000, gap }));
  // Nhịp chủ cấu hình (mặc định 20 giây): cả lượt kiểm nội dung lẫn bảng cấu hình mà cổng thứ tự đọc.
  function setGap(gap) {
    fake.state.gapMs = gap;
    fake.tables.zalo_automations.push({ organization_id: 'org', kind: 'broadcast_vacant', config: { antiSpam: { gapBetweenRoomMsgsSec: gap / 1000 } } });
  }
  async function run(groups, { download = 0, upload = 0 } = {}) {
    const slots = new Map(groups.flat().map(id => [id, Date.parse(row(id).not_before)]));
    Object.assign(fake.state.latency, REAL, { download });
    connect({ upload });
    vi.setSystemTime(START);
    while (live() && Date.now() < START + 7_200_000) { await tick(); vi.setSystemTime(Date.now() + 2_000); }
    expect(queue().every(job => job.status === 'sent')).toBe(true);
    for (const ids of groups) expect(fake.state.admitted.filter(id => ids.includes(id))).toEqual(ids);
    // Mỗi tin kiểm nội dung đúng hai lần như trước (trước khi chiếm, ngay trước lúc gọi Zalo):
    // tin chưa tới nhịp được hoãn ngay ở cổng thứ tự, trước lượt đọc nội dung sale.
    expect(groups.flat().map(id => fake.state.validated.filter(v => v === id).length)).toEqual(Array(groups.flat().length).fill(2));
    // Không vòng hoãn: mỗi tin bị giãn vì nhịp nhiều nhất một lần (xếp hàng sau tin trước là cổng thứ tự, đếm riêng).
    const paced = fake.state.deferrals.filter(d => /^(WAITING_PACE: giãn|PACE_SLOT: giữ nhịp) /.test(d.reason)).map(d => d.id);
    expect(new Set(paced).size).toBe(paced.length);
    const sentAt = id => fake.state.admittedAt[fake.state.admitted.indexOf(id)];
    return {
      maxLate: Math.max(...groups.flat().map(id => sentAt(id) - slots.get(id))),
      minPair: Math.min(...groups.flatMap(ids => gapsOf(ids))),
    };
  }

  it('đợt dày (4 nhóm × 15 phòng chồng giờ, nhóm thứ tư luôn bị nhặt trễ 12–15 giây), album không trễ: không hoãn, trễ như bản cũ', async () => {
    const { maxLate } = await run(groupsOf(4, 'ABCDEFGHIJKLMNO'));
    // Bản sửa lượt 3 hoãn 139 lượt ở đây (27 WAITING_PREVIOUS), tin trễ nhất 204 giây. #614: 0 lượt, 15,8 giây.
    expect(fake.state.deferrals).toEqual([]);
    expect(fake.state.reads.some(read => read.table === 'zalo_automations')).toBe(false);
    expect(maxLate).toBeLessThanOrEqual(16_000);
  });

  it.each([[1, 'ABCDEFGHIJ'], [2, 'ABCDEFGHIJ']])('nhịp 5 giây (%i nhóm × 10 phòng), album không trễ: không hoãn, như bản cũ', async (n, rooms) => {
    setGap(5_000);
    const { maxLate } = await run(groupsOf(n, rooms, 5_000));
    // Bản sửa lượt 3 đỏ ở đây (review lượt 3 đo một nhóm: 34 lượt hoãn, 18 WAITING_PREVIOUS, trễ 83 giây trên lịch 80 giây).
    expect(fake.state.deferrals).toEqual([]);
    expect(maxLate).toBeLessThanOrEqual(9_000); // = #614: 8,3 giây
  });

  it('3 nhóm × 10 phòng (96 tin, trong trần 120 tin/ngày), tải về 2 s / lên 5 s: tick bị album giữ quá 10 giây thì giãn, không dồn chuỗi, trễ không quá gấp đôi bản cũ', async () => {
    const { maxLate, minPair } = await run(groupsOf(3, 'ABCDEFGHIJ'), { download: 2_000, upload: 5_000 });
    // Bản sửa lượt 3: 131 lượt hoãn, tin trễ nhất 263 giây. #614: 0 lượt, trễ 28,5 giây, cặp ngắn nhất 9,0 giây.
    expect(fake.state.deferrals.filter(d => /^WAITING_PREVIOUS:/.test(d.reason))).toEqual([]);
    expect(maxLate).toBeLessThanOrEqual(2 * 28_500);
    expect(minPair).toBeGreaterThanOrEqual(GAP / 2);
  });

  it('cấu hình mặc định (7 nhóm × 5 phòng = 119 tin), album không trễ: không hoãn, không đọc thêm, trễ như bản cũ', async () => {
    const { maxLate } = await run(groupsOf(7, 'ABCDE'));
    // Bản sửa lượt 2 hoãn 60 lượt ở đây, tin trễ nhất 18,8 giây.
    expect(fake.state.deferrals).toEqual([]);
    expect(fake.state.reads.some(read => read.table === 'zalo_automations')).toBe(false);
    expect(maxLate).toBeLessThanOrEqual(9_000); // = #614: 8,3 giây
  });

  it('nhóm nào cũng tối đa 3 nhóm chồng giờ (4 nhóm × 6 phòng), album không trễ: không hoãn', async () => {
    await run(groupsOf(4, 'ABCDEF'));
    expect(fake.state.deferrals).toEqual([]);
  });

  it.each([4_000, 10_000, 15_000])('một nhóm, album tải về %i ms, tải lên 5 s: không hoãn tin nào, trễ chỉ là độ trễ của chính tin', async download => {
    const { maxLate } = await run(groupsOf(1, 'ABCDE'), { download, upload: 5_000 });
    // Bản sửa lượt 1 hoãn 24 lượt ở tải về 4 s; lượt 2 hoãn 27 lượt, tin trễ nhất 108,7 giây ở tải về 10 s.
    expect(fake.state.deferrals).toEqual([]);
    expect(maxLate).toBeLessThanOrEqual(download + 5_000);
  });

  it('cấu hình mặc định, album tải về 2 s rồi tải lên 5 s: không hoãn dây chuyền, không cặp nào dưới nửa nhịp', async () => {
    const { maxLate, minPair } = await run(groupsOf(7, 'ABCDE'), { download: 2_000, upload: 5_000 });
    // Bản sửa lượt 2: 174 lượt hoãn (90 WAITING_PREVIOUS), tin trễ nhất 164,6 giây. #614: 0 lượt, trễ nhất 17,2 giây, cặp ngắn nhất 12,8 giây.
    expect(fake.state.deferrals.filter(d => /^WAITING_PREVIOUS:/.test(d.reason))).toEqual([]);
    expect(fake.state.deferrals.length).toBeLessThanOrEqual(40);
    expect(maxLate).toBeLessThanOrEqual(30_000);
    expect(minPair).toBeGreaterThanOrEqual(GAP / 2);
  });

  it('tick nghẽn vì album tải lên 40 s (độ trễ như thật): mọi cặp tin liên tiếp trong nhóm cách nhau ≥ một nhịp', async () => {
    const groups = groupsOf(2, 'ABCD');
    const { maxLate, minPair } = await run(groups, { download: 2_000, upload: 40_000 });
    // #614: cặp ngắn nhất 3,5 giây (12 cặp dưới 10 giây).
    expect(minPair).toBeGreaterThanOrEqual(GAP);
    // Lùi có giới hạn: không quá tổng thời gian tick bị album giữ (tải về + tải lên).
    const albums = groups.flat().filter(id => row(id).payload.attachments).length;
    expect(maxLate).toBeLessThanOrEqual(albums * 42_000);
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
    connect();
    vi.setSystemTime(START + 30 * 60_000);
    // Năm lần khởi động lại, mỗi lần zalo_worker_recover_jobs_v1 ghi một tin đang gửi dở là UNKNOWN_EFFECT.
    ids.slice(0, HALT_FAILURES).forEach((id, i) => dead(id, RECOVERED, i, { result: { outcome: 'unknown' } }));
    await tick();
    expect(fake.state.admitted).toEqual([]);
    expect(ids.slice(HALT_FAILURES).every(id => row(id).last_error?.startsWith('SALE_BATCH_HALTED'))).toBe(true);
    expect(fake.tables.zalo_automation_runs).toHaveLength(1);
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
    // Phần quá hạn của group-1 giãn theo nhịp nên tin của nhóm khác và tin người gõ đi xen giữa.
    expect(fake.state.admitted.filter(id => ids.includes(id))).toEqual(ids.slice(9));
    expect(fake.state.admitted).toEqual(expect.arrayContaining([other, typed]));
    expect(fake.state.admitted).toHaveLength(ids.length - 9 + 2);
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
