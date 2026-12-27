// Tin tới lúc database tạm hỏng: listener THẬT (attachSession) nhận tin, database giả hỏng theo từng ca.
// Hàm SQL thật sau khi mất câu trả lời được kiểm ở inbound-ingest-db.test.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));
const ACCOUNT = '11111111-1111-4111-8111-111111111111', ORG = '22222222-2222-4222-8222-222222222222';
const INSTANCE = '33333333-3333-4333-8333-333333333333', OWNER = '44444444-4444-4444-8444-444444444444';
const state = vi.hoisted(() => ({}));
vi.mock('../lib/ctx.js', () => {
  const answer = (name, args, signal) => {
    if (name === 'zalo_worker_ingest_message_v1') return state.save(args, signal);
    if (name !== 'hermes_zalo_ingress_v1') return { data: 0, error: null };
    state.asked.push(args.p.operation);
    const scope = { accountId: args.p.accountId, organizationId: args.p.organizationId };
    if (args.p.operation === 'register') return { data: { status: 'registered', ...scope, generation: '55555555-5555-4555-8555-555555555555' } };
    if (state.down) return state.down;
    return { data: args.p.operation === 'privacy' ? { status: 'shared', ...scope } : { status: 'observed' } };
  };
  return {
    log: (...args) => state.logs.push(args.join(' ')), orgOf: () => state.org, sessions: new Map(), chunk: rows => rows.length ? [rows] : [],
    sb: {
      rpc: (name, args) => ({ abortSignal: async signal => answer(name, args, signal), then: (...then) => Promise.resolve(answer(name, args)).then(...then) }),
      from: () => { const q = new Proxy({}, { get: (_, key) => key === 'then' ? undefined : key === 'maybeSingle' ? async () => ({ data: { profile: {} }, error: null }) : () => q }); return q; },
    },
  };
});
vi.mock('../lib/auto-reply.js', () => ({ xuLyTinDen: vi.fn(async () => {}) }));
vi.mock('../lib/lease.js', () => ({ INSTANCE_ID: INSTANCE, isLeaseActive: () => state.lease }));

const LOST = { data: null, error: { message: 'TypeError: fetch failed', code: '' }, status: 0 };
const failure = (code, status = 500) => ({ data: null, error: { code, message: `lỗi kèm nội dung ${code}` }, status });
/** Bản giả của hàm SQL: chống trùng theo mã Zalo, tin không mã luôn là dòng mới. */
function commit({ p_message: row, p_conversation: conv }) {
  const fresh = !row.zalo_msg_id || !state.rows.some(r => r.zalo_msg_id === row.zalo_msg_id);
  const created = !state.rows.some(r => r.thread === conv.thread_id);
  if (fresh) state.rows.push({ ...row, thread: conv.thread_id });
  return { data: { conversation: { id: `conv-${conv.thread_id}`, organization_id: ORG }, conversation_created: created, message_new: fresh }, error: null, status: 200 };
}
let lib;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  Object.assign(state, { org: ORG, lease: true, down: null, rows: [], calls: [], asked: [], logs: [] });
  state.save = args => { state.calls.push(args.p_message.body); return state.down ?? commit(args); };
  lib = { ...await import('../lib/inbound.js'), ...await import('../lib/inbound-hold.js'), ...await import('../lib/ctx.js'),
    ...await import('../lib/session-lifecycle.js'), ...await import('../lib/auto-reply.js') };
  lib.xuLyTinDen.mockClear();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const pass = ms => vi.advanceTimersByTimeAsync(ms);
const text = (thread, msgId, type = 0, extra = {}) => ({ type, isSelf: false, threadId: thread,
  data: { uidFrom: type ? '701' : thread, idTo: type ? thread : '100', dName: 'Người nhắn', msgId, msgType: 'webchat', content: `nội dung ${msgId}`, ts: Date.now(), ...extra } });
async function connect() {
  const handlers = new Map();
  const api = { getOwnId: async () => '100', getAllFriends: async () => [], getAllGroups: async () => ({ gridVerMap: {} }), getLabels: async () => ({ labelData: [] }),
    getGroupInfo: vi.fn(async () => ({ gridInfoMap: {} })), getGroupMembersInfo: vi.fn(async () => ({ profiles: {} })), sendMessage: vi.fn(),
    listener: { on: (kind, handler) => handlers.set(kind, handler), start() {}, stop() {}, requestOldMessages() {} } };
  await lib.attachSession(ACCOUNT, OWNER, api);
  await pass(0);
  return { api, receive: async m => { void handlers.get('message')(m); await pass(0); } };
}
const saved = () => state.rows.map(r => r.zalo_msg_id);
const dropped = () => state.logs.filter(l => l.includes('BỎ'));

describe('tin tới lúc database tạm hỏng', () => {
  it('rớt mạng 12 giây rồi nối lại: đủ tin, đúng thứ tự, đúng giờ nhận, các bước sau chạy một lần', async () => {
    const { api, receive } = await connect();
    const from = Date.now();
    state.down = LOST;
    await receive(text('700', 'a1')); await pass(3_000);
    await receive(text('900', 'g1', 1)); await receive(text('700', 'a2')); await receive(text('900', 'g2', 1));
    await pass(9_000);
    expect(saved()).toEqual([]);
    state.down = null;
    await receive(text('700', 'a3')); // tới sau khi database về vẫn phải đứng sau a1, a2
    expect(saved()).toEqual([]);
    await pass(15_000);
    expect(state.rows.filter(r => r.thread === '700').map(r => r.zalo_msg_id)).toEqual(['a1', 'a2', 'a3']);
    expect(state.rows.filter(r => r.thread === '900').map(r => r.zalo_msg_id)).toEqual(['g1', 'g2']);
    expect(state.rows.map(r => Date.parse(r.created_at) - from).sort((a, b) => a - b)).toEqual([0, 3_000, 3_000, 3_000, 12_000]);
    expect(lib.xuLyTinDen.mock.calls.map(([p]) => p.zaloMsgId).sort()).toEqual(['a1', 'a2', 'a3', 'g1', 'g2']);
    expect(api.getGroupInfo).toHaveBeenCalledExactlyOnceWith(['900']);
    expect(dropped()).toEqual([]);
    expect(state.logs.filter(l => l.startsWith('tin đến: chưa lưu được'))).toEqual(['tin đến: chưa lưu được (hermes outcome_unknown), giữ lại thử tiếp; đang giữ 1', 'tin đến: chưa lưu được (mất kết nối), giữ lại thử tiếp; đang giữ 2']);
  });

  it('mất câu trả lời sau khi database đã ghi: một dòng, tên nhóm và trả lời tự động vẫn chạy đúng một lần', async () => {
    const { api, receive } = await connect();
    const save = state.save;
    state.save = args => { save(args); state.save = save; return LOST; };
    await receive(text('900', 'g1', 1));
    expect(saved()).toEqual(['g1']);
    expect(lib.xuLyTinDen).not.toHaveBeenCalled();
    await pass(1_000);
    expect(state.calls).toHaveLength(2);
    expect(saved()).toEqual(['g1']);
    expect(api.getGroupInfo).toHaveBeenCalledExactlyOnceWith(['900']);
    expect(lib.xuLyTinDen).toHaveBeenCalledTimes(1);
    await receive(text('900', 'g1', 1)); // Zalo gửi lại đúng tin đó
    expect(api.getGroupInfo).toHaveBeenCalledTimes(1);
    expect(lib.xuLyTinDen).toHaveBeenCalledTimes(1);
  });

  it('lệnh của tin trước còn treo: tin sau cùng hội thoại đợi, hội thoại khác đi ngay', async () => {
    const { receive } = await connect();
    const save = state.save, hung = Promise.withResolvers();
    let signal;
    state.save = (args, s) => { state.save = save; signal = s; return hung.promise; };
    await receive(text('700', 'a1')); await receive(text('700', 'a2')); await receive(text('701', 'b1'));
    expect(signal).toBeInstanceOf(AbortSignal); // lệnh treo có hạn, không khoá hội thoại mãi
    expect(saved()).toEqual(['b1']);
    hung.resolve(LOST);
    await pass(1_000);
    expect(saved()).toEqual(['b1', 'a1', 'a2']);
  });

  it.each([['22P02', 400], ['23503', 409], ['42501', 403], ['P0001', 400], ['PGRST202', 404]])('%s không thử lại và không chặn tin sau', async (code, status) => {
    const { receive } = await connect();
    const save = state.save;
    state.save = args => { save(args); state.rows.pop(); state.save = save; return failure(code, status); };
    await receive(text('900', 'g1', 1)); await receive(text('900', 'g2', 1));
    await pass(60_000);
    expect(state.calls).toEqual(['nội dung g1', 'nội dung g2']);
    expect(saved()).toEqual(['g2']);
    expect(state.logs.some(l => l.startsWith('tin đến:'))).toBe(false);
  });

  it.each([['57014', 500], ['40P01', 500], ['53300', 503], ['55P03', 500], ['PGRST003', 504], [undefined, 502], [undefined, 429]])('%s / HTTP %s là hỏng tạm thời', async (code, status) => {
    const { receive } = await connect();
    state.down = failure(code, status);
    await receive(text('900', 'g1', 1));
    state.down = null;
    await pass(1_000);
    expect(saved()).toEqual(['g1']);
    expect(state.calls).toHaveLength(2);
  });

  it('tin không có mã Zalo: chỉ thử lại khi chắc chắn database chưa ghi', async () => {
    const { receive } = await connect();
    state.down = failure('57014');
    await receive(text('900', undefined, 1));
    state.down = null; await pass(1_000);
    expect(state.rows).toHaveLength(1);
    const save = state.save;
    state.save = args => { save(args); state.save = save; return LOST; }; // ghi xong rồi mới đứt
    await receive(text('900', undefined, 1));
    await pass(60_000);
    expect(state.rows).toHaveLength(2);
    expect(state.logs).toContain('handleInbound error TypeError: fetch failed');
  });

  it('tin chờ quá một phút vẫn lưu nhưng máy không tự trả lời', async () => {
    const { receive } = await connect();
    state.down = failure('57014');
    await receive(text('900', 'g1', 1));
    await pass(50_000); await receive(text('900', 'g2', 1)); await pass(15_000);
    state.down = null; await pass(15_000);
    expect(saved()).toEqual(['g1', 'g2']);
    expect(lib.xuLyTinDen.mock.calls.map(([p]) => p.zaloMsgId)).toEqual(['g2']);
    expect(state.logs).toContain('auto-reply bỏ qua: tin đã chờ lưu quá lâu conv-900');
  });

  it('tin liên kết Hermes: log không có nội dung, chỉ báo nhận một lần', async () => {
    const { receive } = await connect();
    const secret = 'hz_' + 'a'.repeat(64);
    state.down = { data: null, error: { code: '57014', message: `lỗi kèm ${secret}` }, status: 500 };
    await receive(text('700', 'l1', 0, { content: `/hermes-link ${secret}` }));
    state.down = null; await pass(1_000);
    expect(state.rows).toMatchObject([{ zalo_msg_id: 'l1', body: '[Hermes link - hidden]' }]);
    expect(state.asked.filter(op => op === 'observe')).toHaveLength(1);
    expect(state.logs.join('\n')).not.toMatch(/hz_|kèm/);
    expect(lib.xuLyTinDen).not.toHaveBeenCalled();
  });

  it('chưa hỏi được quyền riêng tư thì chưa gửi nội dung đi; hỏi lại ra riêng tư thì không lưu', async () => {
    const { receive } = await connect();
    state.down = LOST;
    await receive(text('700', 'a1')); await pass(3_000);
    expect(state.calls).toEqual([]);
    state.down = { data: { status: 'private', accountId: ACCOUNT, organizationId: ORG } };
    await pass(5_000);
    expect(state.calls).toEqual([]);
    expect(state.logs).toContain('hermes private ingress suppressed');
    expect(dropped()).toEqual([]);
  });
});

describe('thôi giữ tin', () => {
  const GONE = 'tin đến: BỎ 2 tin chưa lưu được (phiên đã đóng, đổi công ty hoặc mất lease); từ lúc chạy đã bỏ 2, còn giữ 0';
  it.each([
    ['mất lease', () => { state.lease = false; }],
    ['ngắt nick', () => lib.stopAccountSession(ACCOUNT, lib.sessions)],
    ['đăng nhập lại bằng phiên mới', () => connect()],
    ['nick đổi công ty', () => { state.org = '99999999-9999-4999-8999-999999999999'; }],
  ])('%s trong lúc chờ: không lưu, log số tin bị bỏ', async (_, change) => {
    const { receive } = await connect();
    state.down = LOST;
    await receive(text('900', 'g1', 1)); await receive(text('900', 'g2', 1));
    await change();
    state.down = null; state.calls.length = 0;
    await pass(60_000);
    expect(state.calls).toEqual([]);
    expect(state.rows).toEqual([]);
    expect(dropped()).toEqual([GONE]);
    expect(lib.xuLyTinDen).not.toHaveBeenCalled();
  });

  it('chạm trần số tin: bỏ tin mới tới, tin đang giữ còn nguyên và vẫn đúng thứ tự', async () => {
    const hold = lib.createInboundHold({ maxHeld: 2 });
    let down = true; const done = [];
    const put = (line, name) => hold.save(line, async () => (down ? { retry: 'thử' } : done.push(name)), () => true);
    for (const [line, name] of [['x', 'x1'], ['x', 'x2'], ['x', 'x3'], ['y', 'y1']]) { void put(line, name); await pass(0); }
    expect(dropped()).toEqual([1, 2].map(n => `tin đến: BỎ 1 tin chưa lưu được (đã giữ đủ 2 tin); từ lúc chạy đã bỏ ${n}, còn giữ 2`));
    down = false; void put('x', 'x4'); void put('z', 'z1'); await pass(1_000);
    expect(done).toEqual(['z1', 'x1', 'x2']); // x4 tới lúc còn đầy; z1 không phải chờ nên vẫn đi
    await put('x', 'x5');
    expect(done).toEqual(['z1', 'x1', 'x2', 'x5']);
  });

  it('chạm trần thời gian: bỏ rồi cho tin sau đi tiếp', async () => {
    const { receive } = await connect();
    state.down = failure('57014');
    await receive(text('900', 'g1', 1));
    await pass(4 * 60_000); await receive(text('900', 'g2', 1)); await pass(75_000);
    expect(dropped()).toEqual(['tin đến: BỎ 1 tin chưa lưu được (chờ quá 300 giây); từ lúc chạy đã bỏ 1, còn giữ 1']);
    state.down = null; await pass(15_000);
    expect(saved()).toEqual(['g2']);
  });

  it('tắt êm: tin đang giữ, cả tin riêng, thử lại ngay dù phiên đã đóng; nhả lease thì thôi', async () => {
    const { receive } = await connect();
    state.down = LOST;
    await receive(text('700', 'a1')); await receive(text('900', 'g1', 1)); await receive(text('900', 'g2', 1));
    await pass(8_000); // đang nghỉ 8 giây
    const left = lib.inboundHold.flush(lib.sessions);
    lib.stopAccountSession(ACCOUNT, lib.sessions);
    state.down = null; await pass(0);
    expect(saved().sort()).toEqual(['a1', 'g1', 'g2']);
    expect(left()).toBe(0);
  });

  it('tắt êm mà database chưa về: thử mỗi giây tới khi nhả lease', async () => {
    const { receive } = await connect();
    state.down = LOST;
    await receive(text('900', 'g1', 1)); await pass(20_000);
    const left = lib.inboundHold.flush(lib.sessions);
    lib.stopAccountSession(ACCOUNT, lib.sessions);
    state.calls.length = 0; await pass(3_000);
    expect(state.calls).toHaveLength(4);
    expect(left()).toBe(1);
    state.lease = false; state.down = null; await pass(1_000);
    expect(state.rows).toEqual([]);
    expect(left()).toBe(0);
  });
});
