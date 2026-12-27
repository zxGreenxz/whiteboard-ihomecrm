// Chạy index.js thật với database giả trong RAM: worker chỉ hỏi khi được gọi, tới giờ hẹn
// hoặc khi chưa nghe được — và không bỏ sót việc nào ở những chỗ lời gọi có thể mất.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ pollOnly: false, db: null, sessions: new Map(), loggingIn: new Set() }));
const mocks = vi.hoisted(() => ({
  processJob: vi.fn(), startLoginQR: vi.fn(), tryRelogin: vi.fn(), shouldRelogin: vi.fn(() => true),
  watchdogTick: vi.fn(), pollHistory: vi.fn(), recover: vi.fn(async () => ({})),
}));
vi.mock('../lib/ctx.js', () => ({
  get sb() { return state.db; }, log: () => {}, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  POLL_MS: 2000, get POLL_ONLY() { return state.pollOnly; }, ORG_FILTER: [],
  SUPABASE_URL: 'http://fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  sessions: state.sessions, loggingIn: state.loggingIn, orgCache: new Map(),
}));
vi.mock('../lib/session-store.js', () => ({ sessionKeyReady: () => true }));
vi.mock('../lib/login.js', () => mocks);
vi.mock('../lib/watchdog.js', () => ({ watchdogTick: mocks.watchdogTick, WATCHDOG_MS: 90_000 }));
vi.mock('../lib/phone-runner.js', () => ({ pollHistory: mocks.pollHistory }));
vi.mock('../lib/queue.js', () => ({ processJob: mocks.processJob, recoverInterruptedJobs: mocks.recover }));
vi.mock('../lib/automation.js', () => ({ tickTuDongHoa: async () => {}, AUTOMATION_MS: 60_000 }));
vi.mock('../lib/hermes-native-bridge.js', () => ({ startNativeBridge: async () => null }));

vi.setConfig({ testTimeout: 20_000 }); // lượt nạp index.js đầu tiên mất vài giây khi máy bận
const START = Date.parse('2026-12-22T12:00:00Z');
const iso = at => new Date(at).toISOString();

// Database giả: đủ cho các câu index.js và lease.js gửi, kèm trigger gọi việc.
function database() {
  const jobs = [], accounts = [], reads = [];
  let subscriber = null, listener = null;
  const db = {
    jobs, accounts, reads, deaf: false, hasCheck: true, channels: 0, heartbeats: 0,
    count: table => reads.filter(row => row.table === table).length,
    call(kind) { if (listener && !db.deaf) listener({ event: kind }); },
    addJob({ call = true, ...job } = {}) {
      const row = { id: `job-${jobs.length + 1}`, channel: 'personal', status: 'queued', not_before: null, created_at: iso(Date.now() + jobs.length / 1000), ...job };
      jobs.push(row);
      // Trigger thật không gọi cho việc hẹn xa hơn 12 giây.
      if (call && (!row.not_before || Date.parse(row.not_before) <= Date.now() + 12_000)) db.call('queue');
      return row;
    },
    setAccount(patch, { call = true } = {}) { Object.assign(accounts[0], patch); if (call) db.call('accounts'); },
    rpc: vi.fn(name => name === 'work_ai_photo_wake_v1' ? {
      abortSignal: () => db.photos(),
    } : db.heartbeat(name)),
    photos: vi.fn(async () => ({ data: 0, error: null })),
    heartbeat: async name => {
      if (name !== 'zalo_worker_heartbeat_v1' || !db.hasCheck) return { data: null, error: { code: 'PGRST202', message: 'missing' } };
      if (db.checkFails) {
        db.failedChecks = (db.failedChecks || 0) + 1;
        await new Promise(resolve => setTimeout(resolve, db.checkFails.after));
        return { data: null, error: { code: db.checkFails.code, message: 'check failed' } };
      }
      db.heartbeats += 1;
      if (db.taken) return { data: { held: false }, error: null };
      const due = jobs.filter(row => row.status === 'queued').map(row => row.not_before ?? row.created_at).sort()[0] ?? null;
      return { data: { held: true, queue_due_at: due, accounts_rev: JSON.stringify(accounts) }, error: null };
    },
    from(table) {
      const filters = []; let write = null, sort = null, cap = Infinity;
      const run = async () => {
        if (table === 'zalo_worker_lease' && db.leaseDown) return { data: null, error: { message: 'down' } };
        if (table === 'zalo_worker_lease') { if (write?.heartbeat_at) db.leaseWrites = (db.leaseWrites || 0) + 1; return { data: [{ instance_id: 'mine' }], error: null }; }
        reads.push({ table, at: Date.now() });
        if (db.failReads) return { data: null, error: { message: 'down' } };
        const rows = (table === 'zalo_accounts' ? accounts : jobs).filter(row => filters.every(test => test(row)));
        if (sort) rows.sort((a, b) => ((a[sort] ?? '') < (b[sort] ?? '') ? -1 : 1));
        const data = structuredClone(rows.slice(0, cap));
        await db.reading?.(); // ảnh dữ liệu đã chụp, câu trả lời còn trên đường
        return { data, error: null };
      };
      const query = {
        select: () => query, update: patch => { write = patch; return query; }, insert: patch => { write = patch; return query; },
        lt: () => query, in: () => query,
        eq: (key, value) => { if (key === 'status') filters.push(row => row.status === value); return query; },
        or: () => { const now = Date.now(); filters.push(row => !row.not_before || Date.parse(row.not_before) <= now); return query; },
        order: key => { sort = key; return query; }, limit: value => { cap = value; return query; },
        then: (resolve, reject) => run().then(resolve, reject),
      };
      return query;
    },
    realtime: { setAuth: async () => {} },
    removeAllChannels: async () => { listener = null; subscriber = null; },
    channel: (topic, options) => {
      db.channels += 1; db.topic = topic; db.options = options;
      const channel = {
        on: (_type, _filter, handler) => { listener = handler; return channel; },
        subscribe: callback => {
          subscriber = callback;
          if (db.offline) setTimeout(() => callback('TIMED_OUT'), 10_000);
          else queueMicrotask(() => callback('SUBSCRIBED'));
          return channel;
        },
      };
      return channel;
    },
    drop() { listener = null; subscriber?.('CHANNEL_ERROR', new Error('socket closed')); },
  };
  return db;
}

let db;
const advance = ms => vi.advanceTimersByTimeAsync(ms);
const sent = () => mocks.processJob.mock.calls.map(([job]) => job.id);
const finish = job => { db.jobs.find(row => row.id === job.id).status = 'sent'; };

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.resetModules();
  vi.clearAllMocks();
  Object.assign(state, { pollOnly: false, db: db = database() });
  state.sessions.clear(); state.loggingIn.clear();
  mocks.shouldRelogin.mockReturnValue(true);
  mocks.processJob.mockImplementation(async job => finish(job));
  vi.spyOn(process, 'exit').mockImplementation(() => undefined);
  const on = process.on.bind(process);
  vi.spyOn(process, 'on').mockImplementation((event, handler) => (event.startsWith('SIG') ? process : on(event, handler)));
});
afterEach(() => { vi.clearAllTimers(); vi.restoreAllMocks(); vi.useRealTimers(); });

// Khởi động tới lúc yên: đã nghe được và nhịp còn sống đầu tiên đã trả lời.
async function boot({ settle = 6_000 } = {}) {
  await import('../index.js');
  await advance(settle);
}
const quiet = () => { db.reads.length = 0; };

describe('worker được database gọi', () => {
  it('gom tín hiệu ảnh riêng, không đọc Zalo và không chặn gửi khi xếp ảnh chậm', async () => {
    await boot();
    quiet();
    expect(db.photos).toHaveBeenCalledTimes(1); // đọc bù khi kết nối
    let release;
    db.photos.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    for (let i = 0; i < 10; i++) db.call('work-photo');
    await advance(400);
    expect(db.reads).toEqual([]);
    expect(db.photos).toHaveBeenCalledTimes(2);
    expect(db.rpc).toHaveBeenLastCalledWith('work_ai_photo_wake_v1', {
      p_instance_id: expect.any(String), p_org_ids: null,
    });
    db.call('work-photo');
    db.addJob();
    await advance(500);
    expect(sent()).toEqual(['job-1']);
    expect(db.photos).toHaveBeenCalledTimes(2);
    release({ error: { code: 'timeout' } });
    await advance(400);
    expect(db.photos).toHaveBeenCalledTimes(3);
    db.drop();
    await advance(5500);
    expect(db.photos).toHaveBeenCalledTimes(4);
  });

  it('lúc rảnh chỉ còn nhịp còn sống, danh sách nick đọc lại mỗi giờ', async () => {
    db.accounts.push({ id: 'nick', organization_id: 'org', status: 'disconnected' });
    await boot();
    quiet(); db.heartbeats = 0;
    await advance(2 * 60_000);
    expect(db.reads).toEqual([]);
    expect(db.heartbeats).toBe(24);
    expect(mocks.pollHistory.mock.calls.length).toBeGreaterThan(58); // vòng 2 giây trong RAM vẫn chạy
    vi.setSystemTime(Date.now() + 56 * 60_000); // chưa đủ một giờ kể từ lượt đọc lúc khởi động
    await advance(4_000);
    expect(db.reads).toEqual([]);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await advance(4_000);
    expect(db.count('zalo_accounts')).toBe(1);
    expect(db.count('zalo_send_queue')).toBe(0);
    expect(mocks.watchdogTick.mock.calls.at(-1)[0]).toEqual(db.accounts);
    expect(db).toMatchObject({ topic: 'zalo-worker', options: { config: { private: true } } });
  });

  it('được gọi là nhận việc ngay, không đợi nhịp 2 giây', async () => {
    await boot();
    await advance(1);
    db.addJob();
    await advance(5);
    expect(sent()).toEqual(['job-1']);
  });

  it('lời gọi rớt: nhịp còn sống thấy việc sót trong 5 giây, cả tin gửi lẫn nick', async () => {
    db.accounts.push({ id: 'nick', organization_id: 'org', status: 'disconnected' });
    await boot();
    await advance(1);
    db.addJob({ call: false });
    db.setAccount({ status: 'connecting' }, { call: false });
    await advance(5_000);
    expect(sent()).toEqual(['job-1']);
    expect(mocks.startLoginQR).toHaveBeenCalledWith(expect.objectContaining({ id: 'nick', status: 'connecting' }));
  });

  it('mất kênh thì hỏi mỗi 2 giây; nghe lại được thì đọc đủ một lượt rồi mới thôi', async () => {
    await boot();
    quiet();
    db.offline = true;
    db.drop();
    await advance(20_000);
    expect(db.count('zalo_send_queue')).toBe(10);
    expect(db.count('zalo_accounts')).toBe(10);
    db.addJob(); // không ai nghe
    await advance(2_100);
    expect(sent()).toEqual(['job-1']);
    db.offline = false;
    const opened = db.channels;
    // Việc ghi đúng lúc kênh đang nối: lời gọi không tới, lượt đọc sau khi nghe phải thấy.
    const channel = db.channel;
    let heardAt, sentAt;
    db.channel = (...args) => { db.addJob(); heardAt = Date.now(); return channel(...args); };
    mocks.processJob.mockImplementation(async job => { sentAt = Date.now(); finish(job); });
    await advance(20_000);
    expect(db.channels).toBe(opened + 1);
    expect(sent()).toEqual(['job-1', 'job-2']);
    expect(sentAt - heardAt).toBeLessThan(100); // không phải đợi nhịp còn sống
    quiet();
    await advance(60_000);
    expect(db.reads).toEqual([]);
  });

  it('tin hẹn giờ: không gửi sớm, tới giờ thì gửi, không hỏi trong lúc chờ', async () => {
    await boot();
    db.addJob({ not_before: iso(Date.now() + 60_000) });
    await advance(10_000);
    quiet();
    await advance(48_000);
    expect(sent()).toEqual([]);
    expect(db.reads).toEqual([]);
    await advance(4_000);
    expect(sent()).toEqual(['job-1']);
  });

  it('hẹn giờ gần (có lời gọi) cũng đúng giờ', async () => {
    await boot();
    db.addJob({ not_before: iso(Date.now() + 3_000) });
    await advance(2_900);
    expect(sent()).toEqual([]);
    await advance(2_100);
    expect(sent()).toEqual(['job-1']);
  });

  it('hơn 10 việc một lúc: gửi hết theo thứ tự, mỗi việc một lần, luôn cách nhau ít nhất 0,7 giây', async () => {
    await boot();
    vi.spyOn(Math, 'random').mockReturnValue(0); // khoảng nghỉ đúng 0,7 giây, để thấy chỗ đứt giữa hai lô
    const times = [];
    mocks.processJob.mockImplementation(async job => { times.push(Date.now()); finish(job); });
    for (let i = 0; i < 25; i++) db.addJob({ call: i === 0 });
    await advance(40_000);
    expect(sent()).toEqual(Array.from({ length: 25 }, (_, i) => `job-${i + 1}`));
    expect(Math.min(...times.slice(1).map((at, i) => at - times[i]))).toBeGreaterThanOrEqual(700);
    expect(Math.max(...times.slice(1).map((at, i) => at - times[i]))).toBeLessThanOrEqual(800);
  });

  it('lời gọi tới giữa lúc đang gửi không mất và không phải chờ nhịp sau', async () => {
    await boot();
    const gate = Promise.withResolvers();
    mocks.processJob.mockImplementationOnce(async job => { await gate.promise; finish(job); });
    db.addJob();
    await advance(100);
    db.addJob(); // tick đang giữ job-1
    await advance(100);
    expect(sent()).toEqual(['job-1']);
    gate.resolve();
    await advance(1_500);
    expect(sent()).toEqual(['job-1', 'job-2']);
  });

  it('lời gọi tới giữa lúc đang đọc hàng đợi cũng không mất', async () => {
    await boot();
    const gate = Promise.withResolvers();
    db.reading = () => gate.promise;
    db.call('queue');
    await advance(10);
    db.addJob(); // câu đọc đang bay không có việc này
    db.reading = null;
    gate.resolve();
    await advance(100);
    expect(sent()).toEqual(['job-1']);
  });

  it('nick đổi giữa lúc đang đọc danh sách nick: đọc lại ngay', async () => {
    db.accounts.push({ id: 'nick', organization_id: 'org', status: 'disconnected' });
    await boot();
    const gate = Promise.withResolvers();
    db.reading = () => gate.promise;
    db.call('accounts');
    await advance(10);
    db.setAccount({ status: 'connecting' });
    db.reading = null;
    gate.resolve();
    await advance(100);
    expect(mocks.startLoginQR).toHaveBeenCalledOnce();
  });

  it('khởi động khi đã có việc chờ thì đọc ngay, sau bước đối soát', async () => {
    db.addJob({ call: false });
    const recovery = Promise.withResolvers();
    mocks.recover.mockImplementationOnce(() => recovery.promise);
    await boot({ settle: 12_000 }); // hai nhịp còn sống đã trả lời mà vẫn chưa được đụng hàng đợi
    expect(db.reads).toEqual([]);
    recovery.resolve({});
    await advance(10);
    expect(sent()).toEqual(['job-1']);
  });

  it('tin chờ phiên đi ngay khi nick nối lại', async () => {
    await boot();
    mocks.processJob.mockImplementationOnce(async job => {
      Object.assign(db.jobs.find(row => row.id === job.id), { not_before: iso(Date.now() + 300_000), last_error: 'WAITING_SESSION: 300s' });
    });
    db.addJob();
    await advance(10_000);
    expect(sent()).toEqual(['job-1']);
    Object.assign(db.jobs[0], { not_before: null, last_error: null }); // wakeSessionJobs
    db.call('queue');
    await advance(10);
    expect(sent()).toEqual(['job-1', 'job-1']);
    expect(db.jobs[0].status).toBe('sent');
  });

  it.each([[true, 10], [false, 5_000]])('người dùng ngắt kết nối (có lời gọi: %s) thì đóng phiên và không tự nối lại', async (call, wait) => {
    db.accounts.push({ id: 'nick', organization_id: 'org', status: 'connected' });
    const stop = vi.fn();
    state.sessions.set('nick', { api: { listener: { stop } } });
    await boot();
    await advance(1);
    expect(stop).not.toHaveBeenCalled();
    db.setAccount({ status: 'disconnected' }, { call });
    await advance(wait);
    expect(stop).toHaveBeenCalledOnce();
    await advance(60_000);
    expect(mocks.tryRelogin).not.toHaveBeenCalled();
  });

  it('lời gọi do chính worker gây ra không thành vòng hỏi liên tục', async () => {
    await boot();
    // Mỗi lần đụng việc đều hoãn 15 giây và (xấu hơn trigger thật) luôn tự gọi lại mình.
    mocks.processJob.mockImplementation(async job => {
      Object.assign(db.jobs.find(row => row.id === job.id), { not_before: iso(Date.now() + 15_000) });
      setTimeout(() => db.call('queue'), 70);
    });
    db.addJob();
    quiet();
    await advance(60_000);
    expect(sent().length).toBeLessThanOrEqual(5);
    expect(db.count('zalo_send_queue')).toBeLessThanOrEqual(4 * sent().length + 2);
  });

  it('việc tới hạn mà chưa đi được thì hỏi lại mỗi 2 giây, không quay vòng', async () => {
    await boot();
    mocks.processJob.mockImplementation(async () => {}); // roomPartReady: chờ phần đứng trước, không ghi gì
    db.addJob();
    await advance(20_000);
    expect(sent().length).toBeGreaterThanOrEqual(9);
    expect(sent().length).toBeLessThanOrEqual(12);
  });

  it('đọc lỗi thì giữ cờ và thử lại', async () => {
    await boot();
    db.failReads = true;
    db.addJob();
    await advance(1_000);
    expect(sent()).toEqual([]);
    db.failReads = false;
    await advance(2_000); // vòng 2 giây kế tiếp, trước nhịp còn sống ở giây thứ 10
    expect(sent()).toEqual(['job-1']);
  });

  it('lượt quét QR vừa hỏng: không mở lượt mới theo bản nhớ cũ', async () => {
    db.accounts.push({ id: 'nick', organization_id: 'org', status: 'waiting_scan' });
    mocks.startLoginQR.mockImplementation(account => { state.loggingIn.add(account.id); });
    await boot();
    mocks.startLoginQR.mockClear();
    db.setAccount({ status: 'error' }, { call: false }); // lời gọi còn đang trên đường
    state.loggingIn.delete('nick');
    await advance(2_000);
    expect(mocks.startLoginQR).not.toHaveBeenCalled();
    db.setAccount({ status: 'connecting' });
    await advance(10);
    expect(mocks.startLoginQR).toHaveBeenCalledOnce();
  });

  it('kênh báo sống mà câm: sau ba việc không ai gọi thì dựng lại kênh', async () => {
    await boot();
    db.deaf = true;
    for (let i = 0; i < 3; i++) { db.addJob(); await advance(5_000); }
    expect(sent()).toHaveLength(3);
    const opened = db.channels;
    db.deaf = false;
    await advance(6_000);
    expect(db.channels).toBe(opened + 1);
    db.addJob();
    await advance(10);
    expect(sent()).toHaveLength(4);
  });

  it('database chưa có hàm kiểm sót: vẫn giữ lease và hỏi mỗi 2 giây như cũ', async () => {
    db.hasCheck = false;
    await boot();
    quiet(); db.leaseWrites = 0;
    await advance(20_000);
    expect(db.leaseWrites).toBe(4);
    expect(db.count('zalo_send_queue')).toBeGreaterThanOrEqual(10);
    db.addJob({ call: false });
    await advance(2_100);
    expect(sent()).toEqual(['job-1']);
    expect(process.exit).not.toHaveBeenCalled();
  });

  // Hỏng ngay (hàm lỗi), bị huỷ vì quá giờ, và treo hẳn không trả lời.
  it.each([['42703', 50], ['', 50], ['57014', 8_500], ['treo', 3_600_000]])('phần kiểm việc sót hỏng (mã %s sau %s ms): vẫn giữ lease, hỏi mỗi 2 giây, hết hỏng thì thôi hỏi', async (code, after) => {
    await boot();
    db.checkFails = { code, after }; db.leaseWrites = 0;
    await advance(3 * 60_000);
    expect(process.exit).not.toHaveBeenCalled();
    if (after < 5_000) expect(db.leaseWrites).toBe(36); // hỏng nhanh thì gia hạn bù ngay: không nhịp nào bị thiếu
    else expect(db.leaseWrites).toBeGreaterThanOrEqual(30);
    expect(db.failedChecks).toBeLessThanOrEqual(4); // mỗi phút thử lại một lần
    quiet();
    await advance(20_000);
    expect(db.count('zalo_send_queue')).toBeGreaterThanOrEqual(9);
    db.checkFails = null;
    await advance(70_000);
    quiet(); db.leaseWrites = 0;
    await advance(30_000);
    expect(db.reads).toEqual([]);
    expect(db.leaseWrites).toBe(0);
  });

  it('worker khác đã giữ lease thì dừng ngay, không đụng hàng đợi nữa', async () => {
    await boot();
    db.taken = true;
    await advance(5_100);
    expect(process.exit).toHaveBeenCalled();
    quiet();
    db.addJob();
    await advance(60_000);
    expect(sent()).toEqual([]);
    expect(db.reads).toEqual([]);
  });

  it('không gia hạn được bằng cách nào thì dừng khi hết hạn lease, như cũ', async () => {
    await boot();
    db.checkFails = { code: '', after: 50 }; db.leaseDown = true;
    await advance(20_000);
    expect(process.exit).not.toHaveBeenCalled();
    await advance(15_100);
    expect(process.exit).toHaveBeenCalled();
  });

  it('đồng hồ máy bị chỉnh lùi: tin kế tiếp vẫn đi ngay', async () => {
    await boot();
    db.addJob();
    await advance(1_000);
    vi.setSystemTime(Date.now() - 10 * 60_000);
    db.addJob();
    await advance(1_500);
    expect(sent()).toEqual(['job-1', 'job-2']);
  });

  it('công tắc ZALO_WORKER_POLL_ONLY: đúng nhịp hỏi cũ, không mở kênh, không gọi hàm mới', async () => {
    state.pollOnly = true;
    await boot();
    quiet(); db.leaseWrites = 0;
    await advance(20_000);
    expect(db.count('zalo_send_queue')).toBe(10);
    expect(db.count('zalo_accounts')).toBe(10);
    expect(db.leaseWrites).toBe(4);
    expect(db.channels).toBe(0);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
