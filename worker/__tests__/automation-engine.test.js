// Test tích hợp engine broadcast: giả lập Supabase + phiên Zalo rồi chạy một
// lượt thật, xem nó XẾP GÌ vào hàng đợi.
//
// Vì sao cần dù đã có test cho bộ quyết định: bộ quyết định chỉ trả lời "gửi
// hay không, chế độ nào". Phần dễ sai nằm ở sau đó — giãn nhịp có thật sự vào
// `not_before` không, trần tin có chặn giữa chừng không, hội thoại của tài
// khoản đã rớt phiên có bị bỏ qua không. Đó đều là những thứ chỉ lộ ra khi
// chạy, và khi chạy thật thì hậu quả là tin gửi nhầm cho khách.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/* ---------------------------------------------------------------- giả lập */

/** Bảng ghi lại mọi thứ engine chèn vào, để test soi. */
const daChen = { messages: [], queue: [], runs: [] };
let capNhatAutomations = [];
let duLieuAutomations = [];
let duLieuConversations = [];
let rpcError = null;
let rpcCalls = [];
let hermesCalls = [];
let hermesDue = [];
let hermesDueError = null;
let hermesRun = () => ({ data: { status: 'already_run' }, error: null });
const SWEEP_OK = () => ({ data: { prunedCommands: 0, expiredJobs: 0, observed: 0, closed: 0, expiry: 0, notified: 0, probes: [] }, error: null });
let hermesSweep = SWEEP_OK;
let hermesProbe = () => ({ data: { status: 'healthy' }, error: null });
let workerLogs = [];
let rpcFailureFor = () => null;
let uploadError = null;
let tableInputs = [];
let oneshotClaims = [];
let oneshotCalls = [];
let oneshotClaimError = null;
let locCapNhat = [];
let finishResult = null;
let recoveryPlan = null;
let recoveryResult = null;
let haltRuns = [];
let roomsForLock = [];
let priorGroupLocks = [];

/** Query builder giả — đủ chuỗi phương thức mà engine dùng, không hơn. */
function taoQuery(bang) {
  const ctx = { bang, loc: {} };
  const q = {
    select: () => q,
    eq: (c, v) => { ctx.loc[c] = v; return q; },
    like: (c, v) => { ctx.loc[c] = v; return q; },
    in: () => q,
    is: (c, v) => { ctx.loc[c] = v; return q; },
    gte: () => q,
    order: () => q,
    limit: () => q,
    maybeSingle: () => {
      if (bang === 'rooms') {
        expect(ctx.loc).toEqual({ id: expect.any(String), organization_id: 'org-1', deleted_at: null,
          'building.organization_id': 'org-1', 'building.deleted_at': null, 'building.is_virtual': false });
        return Promise.resolve({ data: roomsForLock.find(room => room.id === ctx.loc.id) ?? null, error: null });
      }
      return Promise.resolve({ data: bang === 'zalo_automations' ? structuredClone(duLieuAutomations[0] ?? null) : null, error: null });
    },
    single: () => Promise.resolve({ data: null, error: null }),
    then: (res) => Promise.resolve(ketQua(ctx)).then(res),
  };
  return q;
}
function ketQua(ctx) {
  if (ctx.bang === 'zalo_send_queue') {
    const pattern = ctx.loc['payload->>automation_request_key'];
    const receipts = rpcCalls.filter(({ args }) => args.p_request_key.startsWith(pattern.slice(0, -1))
      && duLieuConversations.some(c => c.id === args.p_conversation_id && c.thread_id === ctx.loc['conv.thread_id']));
    if (!pattern.startsWith('room-lock:')) return { data: receipts.map(({ args }) => ({ conversation_id: args.p_conversation_id })), error: null };
    return { data: priorGroupLocks.filter(row => row.thread === ctx.loc['conv.thread_id']
      && row.organization === ctx.loc.organization_id && row.cycle + ':%' === ctx.loc['payload->>automation_request_key']), error: null };
  }
  if (ctx.bang === 'zalo_automations') return { data: duLieuAutomations, error: null };
  if (ctx.bang === 'zalo_automation_runs') {
    return { data: haltRuns.filter(r => Object.entries(ctx.loc).every(([c, v]) =>
      String(c.startsWith('detail->>') ? r.detail[c.slice(9)] : r[c]) === String(v))), error: null };
  }
  if (ctx.bang === 'zalo_conversations') return { data: duLieuConversations, error: null };
  return { data: [], error: null };
}

const sbGia = {
  rpc: async (name, args) => {
    if (name === 'zalo_worker_register_sale_batch_v1') return { data: true };
    if (name === 'zalo_worker_sale_batches_due_v1') return { data: recoveryPlan ? ['batch'] : [] };
    if (name === 'zalo_worker_advance_sale_batch_v1') {
      if (args.p_finish) recoveryResult = args.p_finish;
      return { data: args.p_finish ? { phase: 'closed' } : recoveryPlan };
    }
    if (name === 'zalo_worker_stop_sale_batch_v1') { recoveryResult = args.p_job; return { data: true }; }
    if (name === 'hermes_room_schedule_due_v1') {
      expect(Object.keys(args).sort()).toEqual(['p_instance_id', 'p_organization_ids']);
      expect(args.p_instance_id).toBe(INSTANCE_ID);
      expect(Array.isArray(args.p_organization_ids)).toBe(true);
      hermesCalls.push({ name, args });
      return { data: structuredClone(hermesDue), error: hermesDueError };
    }
    if (name === 'hermes_room_schedule_run_v2' || name === 'hermes_room_schedule_run_v1') {
      expect(Object.keys(args).sort()).toEqual(['p_expected_revision', 'p_instance_id', 'p_schedule_id']);
      expect(args.p_instance_id).toBe(INSTANCE_ID);
      hermesCalls.push({ name, args });
      return hermesRun(args, name);
    }
    if (name === 'hermes_room_schedule_sweep_v1') {
      expect(Object.keys(args).sort()).toEqual(['p_instance_id', 'p_organization_ids']);
      expect(args.p_instance_id).toBe(INSTANCE_ID);
      hermesCalls.push({ name, args });
      return hermesSweep(args);
    }
    if (name === 'hermes_room_schedule_probe_v1') {
      expect(Object.keys(args).sort()).toEqual(['p_instance_id', 'p_schedule_id']);
      hermesCalls.push({ name, args });
      return hermesProbe(args);
    }
    if (name === 'zalo_worker_claim_oneshot_v1') {
      expect(Object.keys(args).sort()).toEqual(['p_instance_id', 'p_organization_ids']);
      expect(args.p_instance_id).toBe(INSTANCE_ID);
      oneshotCalls.push({ name, args });
      if (oneshotClaimError) return { data: null, error: oneshotClaimError };
      return { data: structuredClone(oneshotClaims.shift() ?? { status: 'none' }), error: null };
    }
    if (name === 'zalo_worker_retry_sale_oneshot_v1') { oneshotCalls.push({name,args}); return {data:true}; }
    if (name === 'zalo_worker_finish_oneshot_v1') {
      expect(Object.keys(args).sort()).toEqual(['p_instance_id', 'p_ok', 'p_oneshot_id', 'p_result']);
      expect(args.p_instance_id).toBe(INSTANCE_ID);
      oneshotCalls.push({ name, args });
      return { data: finishResult ?? { ok: true, status: args.p_ok ? 'done' : 'failed' }, error: null };
    }
    if (name === 'zalo_enqueue_broadcast_oneshot_v2') {
      expect(Object.keys(args).sort()).toEqual(['p_attachment', 'p_body', 'p_content_guard', 'p_conversation_id', 'p_instance_id',
        'p_not_before', 'p_oneshot_id', 'p_request_key']);
      expect(args.p_instance_id).toBe(INSTANCE_ID);
    } else if (name !== 'zalo_enqueue_broadcast_v2') throw new Error(`unexpected_fixture_rpc:${name}`);
    expect(args.p_content_guard).toMatchObject({ version: 1, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    // Legacy assertions observe only its exact enqueue boundary. Hermes due
    // reads and runs have their own strict contract and never fabricate a send.
    rpcCalls.push({ name, args });
    const failure = rpcError || rpcFailureFor(args);
    if (failure) return { data: null, error: failure };
    const id = `msg-${daChen.messages.length + 1}`;
    daChen.messages.push({ id, body: args.p_body });
    daChen.queue.push({ conversation_id: args.p_conversation_id, not_before: args.p_not_before,
      payload: args.p_attachment ? { type: 'image', attachments: Array.isArray(args.p_attachment) ? args.p_attachment : [args.p_attachment] } : { body: args.p_body } });
    return { data: { status: 'queued', message_id: id, job_id: `job-${id}` }, error: null };
  },
  from(bang) {
    if (bang === 'zalo_messages') {
      return {
        insert: (row) => ({
          select: () => ({
            single: () => {
              const id = `msg-${daChen.messages.length + 1}`;
              daChen.messages.push({ id, ...row });
              return Promise.resolve({ data: { id }, error: null });
            },
          }),
        }),
      };
    }
    if (bang === 'zalo_send_queue') {
      return { ...taoQuery(bang), insert: (row) => { daChen.queue.push(row); return Promise.resolve({ error: null }); } };
    }
    if (bang === 'zalo_automation_runs') {
      return { ...taoQuery(bang), insert: (row) => { daChen.runs.push(row); return Promise.resolve({ error: null }); } };
    }
    if (bang === 'zalo_automations') {
      const q = taoQuery(bang);
      q.update = (patch) => {
        const loc = [];
        const u = { eq: (c, v) => { loc.push([c, v]); return u; },
          then: (res, rej) => { capNhatAutomations.push(patch); locCapNhat.push(loc); return Promise.resolve({ error: null }).then(res, rej); } };
        return u;
      };
      return q;
    }
    return taoQuery(bang);
  },
  storage: {
    from: () => ({
      upload: () => Promise.resolve({ error: uploadError }),
      getPublicUrl: (p) => ({ data: { publicUrl: `https://x.test/storage/v1/object/public/zalo-media/${p}` } }),
    }),
  },
};

const phienDangSong = new Map();

vi.mock('../lib/ctx.js', () => ({
  sb: sbGia,
  log: (...args) => { workerLogs.push(args); },
  orgOf: () => 'org-1',
  sessions: phienDangSong,
  SUPABASE_URL: 'https://x.test',
}));

// Không gọi DB thật để lấy phòng, và không vẽ ảnh thật (chậm + cần font).
const phongGia = [];
let trangSaleGia = 1;
const roomReads = vi.fn();
vi.mock('../lib/vacant-rooms.js', () => ({
  docPhongTrong: (...args) => {
    roomReads(...args);
    return Promise.resolve({ buildings: [{ id: 'b1', hotline: '', phone: '0911', address: '12 Đường A, Phường B, Quận C', rooms: phongGia }], rooms: phongGia, hotline: '0900', trangSale: trangSaleGia });
  },
}));
vi.mock('../lib/room-list-image.js', () => ({
  veAnhDanhSach: () => Promise.resolve(Buffer.from('png-gia')),
}));
vi.mock('../lib/room-list-table.js', () => ({
  buildRoomListTable: buildings => { tableInputs.push(buildings); return { totalRooms: phongGia.length, groups: [], title: '', contactLines: [], infoLines: [] }; },
}));

const { tickTuDongHoa } = await import('../lib/automation.js');
const { INSTANCE_ID } = await import('../lib/lease.js');

/* ------------------------------------------------------------- dữ liệu nền */

const phong = (id, over = {}) => ({
  id, code: id, price: 4.5, status: 'free', availDate: null,
  buildingAddr: 'Địa chỉ', buildingName: 'Toà', area: 25, type: 'Studio',
  amenities: ['Máy lạnh'], images: [], description: null, saleNote: null, ...over,
});

const conv = (id, accountId = 'acc-1') => ({
  id, user_id: 'u1', organization_id: 'org-1', account_id: accountId,
  peer_name: `Hội thoại ${id}`, thread_type: 'group', is_sale_partner: true,
});

/** Thứ Hai 31/08/2026, 08:30 giờ VN — trùng giờ hẹn mặc định. */
const THU_HAI_0830 = new Date('2026-08-31T01:30:00Z');

function datCauHinh(over = {}, stats = {}) {
  duLieuAutomations = [{
    id: 'auto-1', organization_id: 'org-1', kind: 'broadcast_vacant', enabled: true,
    config: {
      recipients: ['c1', 'c2'],
      schedule: { time: '08:30', days: { mon: 'compact', tue: 'compact', wed: 'compact', thu: 'compact', fri: 'compact', sat: 'compact', sun: 'off' } },
      template: { blocks: ['link', 'table_image'], shareUrl: 'https://ptcrm.test/r/abc' },
      antiSpam: { gapBetweenRecipientsSec: 180, gapBetweenRoomMsgsSec: 20, dailyCap: 120, maxRoomsPerRun: 5 },
      ...over,
    },
    stats: { roomLockWatch: phongGia.map(room => ({ id: room.id, since: THU_HAI_0830.getTime() })), ...stats },
  }];
}

beforeEach(() => {
  roomReads.mockClear();
  duLieuAutomations = [];
  daChen.messages = []; daChen.queue = []; daChen.runs = [];
  capNhatAutomations = [];
  rpcCalls = []; rpcError = null;
  hermesCalls = []; hermesDue = []; hermesDueError = null;
  hermesRun = () => ({ data: { status: 'already_run' }, error: null });
  hermesSweep = SWEEP_OK; hermesProbe = () => ({ data: { status: 'healthy' }, error: null });
  workerLogs = [];
  recoveryPlan = null; recoveryResult = null; haltRuns = [];
  roomsForLock = [];
  priorGroupLocks = [];
  rpcFailureFor = () => null;
  uploadError = null;
  tableInputs = [];
  oneshotClaims = []; oneshotCalls = []; oneshotClaimError = null; trangSaleGia = 1; locCapNhat = []; finishResult = null;
  duLieuConversations = [conv('c1'), conv('c2')];
  phienDangSong.clear();
  phienDangSong.set('acc-1', { api: {}, ownId: 'own' });
  phongGia.length = 0;
  phongGia.push(phong('r1'), phong('r2'));
  vi.setSystemTime(THU_HAI_0830);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

/* -------------------------------------------------------------------- test */

describe('engine broadcast — xếp hàng', () => {
  it('bỏ lượt đọc phòng khi chưa có việc, giữ việc dò phòng mới, Lock và lịch chính', async () => {
    vi.setSystemTime(new Date('2026-08-31T00:45:00Z'));
    duLieuConversations = [{ ...conv('c1'), thread_type: 'user' }];
    datCauHinh({ eventDriven: { enabled: false } }, { roomLockWatch: [] });
    await tickTuDongHoa();
    expect(roomReads).not.toHaveBeenCalled();
    datCauHinh({ eventDriven: { enabled: true } }, { roomLockWatch: [], knownRoomIds: [] });
    await tickTuDongHoa();
    expect(roomReads).toHaveBeenCalledTimes(1);
    datCauHinh({ eventDriven: { enabled: false } });
    await tickTuDongHoa();
    expect(roomReads).toHaveBeenLastCalledWith('org-1', { draft: false });
    expect(roomReads).toHaveBeenCalledTimes(2);
    datCauHinh({ eventDriven: { enabled: false } }, { roomLockWatch: [] });
    vi.setSystemTime(THU_HAI_0830);
    await tickTuDongHoa();
    expect(roomReads).toHaveBeenCalledTimes(3);
    expect(roomReads).toHaveBeenLastCalledWith('org-1', { draft: true });
  });
  it('chỉ chọn tin chữ đã sửa và bảng tổng, không chọn tin phòng còn đúng', async () => {
    recoveryPlan = { phase: 'comparing', org: 'org-1', mode: 'full', recipients: ['c1','c2'],
      config: { recipients: ['c1','c2'], template: { blocks: ['room_details','table_image'], roomTemplate: '{ma_phong}' } },
      posted: [
        { id: 'old', conv: 'c1', account: 'acc-1', part: 'room:r1', body: 'giá cũ' },
        { id: 'kept', conv: 'c1', account: 'acc-1', part: 'room:r2', body: 'r2\nChờ cập nhật ảnh\n\\--------------------------------/' },
        { id: 'table', conv: 'c1', account: 'acc-1', part: 'table_image' },
        { id: 'unknown', conv: 'c2', account: 'acc-1', part: 'room:r1', uncertain: true },
      ] };
    await tickTuDongHoa(['org-1']);
    expect(recoveryResult).toMatch(/^select-v1:/);
    expect(JSON.parse(recoveryResult.slice(10))).toEqual({ replace: ['old','table'], needed: 4, duration: 266, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(rpcCalls).toEqual([]);
    trangSaleGia = 0;
    await tickTuDongHoa(['org-1']);
    expect(JSON.parse(recoveryResult.slice(10))).toEqual({ stop: true });
  });

  it('nhóm đã nhận chỉ được tin sửa và phòng mới trước bảng tổng, nhóm đang chờ nhận đủ', async () => {
    phongGia.push(phong('r3'));
    recoveryPlan = { phase: 'rebuilding', org: 'org-1', mode: 'full', run_key: 'refresh:batch', remaining: 40,
      recipients: ['c1','c2'], retained: [{conv:'c1',part:'room:r2'}, {conv:'c1',part:'link'}],
      config: { recipients: ['c1','c2'], template: { blocks: ['link','table_image','room_details'] } } };
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls.map(r => r.args.p_request_key.replace('refresh:batch:', ''))).toEqual([
      'c1:room:r1','c1:room:r3','c1:table_image',
      'c2:room:r1','c2:room:r2','c2:room:r3','c2:table_image','c2:link',
    ]);
    expect(rpcCalls.at(-1).args.p_body).toContain('3 phòng');
  });

  it('giữ chỗ cho phòng vừa sửa khi bị đẩy khỏi giới hạn, chốt lượt có album quá lớn', async () => {
    phongGia.unshift(phong('new'),phong('large',{images:Array(18).fill('https://example.invalid/photo.jpg')}));
    recoveryPlan = { phase: 'rebuilding', org: 'org-1', mode: 'full', run_key: 'refresh:batch', remaining: 40,
      recipients: ['c1'], retained: [], priority_rooms:['r2'],
      config: { recipients: ['c1'], antiSpam:{maxRoomsPerRun:3}, template: { blocks: ['room_details','table_image'] } } };
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls.map(r => r.args.p_request_key)).toEqual([
      'refresh:batch:c1:room:r2','refresh:batch:c1:room:new','refresh:batch:c1:table_image',
    ]);
    expect(recoveryResult).toContain('còn 3 tin chưa xếp');
  });

  it('so sánh và đăng lại bằng chính tài khoản đang giữ tin dù nhóm có hai tài khoản', async () => {
    duLieuConversations = ['c2','c1'].map(id => ({ ...conv(id,id), thread_id:'shared' }));
    for (const id of ['c1','c2']) phienDangSong.set(id,{api:{}});
    phongGia.forEach(r => { r.buildingId = 'b1'; });
    const plan = { org:'org-1',mode:'full',recipients:['c2','c1'],config:{
      recipients:['c2','c1'],groupBuildings:{shared:'b1'},template:{roomTemplate:'{ma_phong}'},
    } };
    recoveryPlan = { ...plan,phase:'comparing',posted:[{id:'changed',conv:'c1',account:'c1',part:'room:r1',body:'cũ'}] };
    await tickTuDongHoa(['org-1']);
    expect(JSON.parse(recoveryResult.slice(10)).replace).toEqual(['changed']);
    recoveryPlan = { ...plan,phase:'rebuilding',retained:[{conv:'c2',part:'room:r2'}],run_key:'refresh:batch',remaining:40 };
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls.map(c=>c.args.p_conversation_id)).toEqual(['c2','c2']);
  });

  it('kiểm lại đợt đang gửi trong khoảng chờ giữa hai nhóm', async () => {
    recoveryPlan = { phase: 'watching', org: 'org-1', job: 'pending', fingerprint: 'a'.repeat(64), config: {} };
    await tickTuDongHoa(['org-1']);
    expect(recoveryResult).toBe('pending');
    expect(rpcCalls).toHaveLength(0);
  });

  it('dựng lại nội dung từ dữ liệu mới và rải nhịp theo cài đặt hiện tại', async () => {
    phongGia[0].saleNote = 'Chính sách mới';
    recoveryPlan = { phase: 'rebuilding', org: 'org-1', run_key: 'refresh:batch', mode: 'full', remaining: 40,
      recipients: ['c2','c1'], config: { recipients: ['c1','c2'], antiSpam: { gapBetweenRecipientsSec: 240 },
        template: { blocks: ['room_details'], roomTemplate: '{ma_phong} {khuyen_mai}' } } };
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls.map(r => r.args.p_conversation_id)).toEqual(['c2','c2','c1','c1']);
    expect(rpcCalls[0].args.p_body).toContain('Chính sách mới');
    expect(Date.parse(rpcCalls[2].args.p_not_before)-Date.parse(rpcCalls[0].args.p_not_before)).toBe(240000);
    expect(rpcCalls.every(r => r.args.p_request_key.startsWith('refresh:batch:'))).toBe(true);
    expect(recoveryResult).toContain('xếp lại 4 tin');
    const keys = rpcCalls.map(row => row.args.p_request_key);
    rpcFailureFor = args => args.p_conversation_id === 'c2' ? { message: 'temporary timeout' } : null;
    recoveryResult = null; rpcCalls = [];
    await tickTuDongHoa(['org-1']);
    expect(recoveryResult).toBeNull();
    rpcFailureFor = () => null; rpcCalls = [];
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls.map(row => row.args.p_request_key)).toEqual(keys);
    expect(recoveryResult).toContain('xếp lại 4 tin');
  });

  it('đợt đã tự dừng vì lỗi mạng (sale-batch-guard) thu hồi xong thì không dựng lại, không gửi lại cả đợt', async () => {
    const rebuilding = { phase: 'rebuilding', org: 'org-1', run_key: 'refresh:batch', mode: 'full', remaining: 40,
      recipients: ['c1', 'c2'], config: { recipients: ['c1', 'c2'], template: { blocks: ['room_details'] } } };
    // Dấu dừng của đợt khác hoặc dòng nhật ký không phải tự dừng: vẫn dựng lại như thường.
    haltRuns = [
      { organization_id: 'org-1', kind: 'broadcast_vacant', mode: 'failed', detail: { sale_batch: 'batch-khac', auto_halt: true } },
      { organization_id: 'org-1', kind: 'broadcast_vacant', mode: 'failed', detail: { sale_batch: 'batch' } },
    ];
    recoveryPlan = rebuilding;
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls.length).toBeGreaterThan(0);
    rpcCalls = []; recoveryResult = null;
    haltRuns.push({ organization_id: 'org-1', kind: 'broadcast_vacant', mode: 'failed', detail: { sale_batch: 'batch', auto_halt: true } });
    recoveryPlan = { ...rebuilding, run_key: 'refresh:batch-2' };
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls).toEqual([]);
    expect(recoveryResult).toMatch(/^Không gửi lại: đợt đã tự dừng/);
  });

  it('báo từng lần phòng đang đăng bị lock, kể cả phòng cuối và khi nhóm rớt phiên', async () => {
    phongGia.splice(1);
    roomsForLock = [{ id: 'r1', code: 'P.201', building: { name: 'Tòa Sen' } }];
    duLieuConversations = [conv('c1'), conv('c2', 'acc-2'), { ...conv('private'), thread_type: 'user' }];
    datCauHinh({ recipients: ['c1', 'c2', 'private'], eventDriven: { enabled: false } },
      { lastScheduledDate: '2026-08-31', roomLockWatch: undefined });
    async function tick(minute) {
      vi.setSystemTime(new Date(THU_HAI_0830.getTime() + minute * 60000));
      await tickTuDongHoa();
      duLieuAutomations[0].stats = structuredClone(capNhatAutomations.at(-1).stats);
    }
    await tick(0);
    expect(rpcCalls).toHaveLength(0);
    phongGia.length = 0;
    await tick(1);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].args).toMatchObject({ p_conversation_id: 'c1', p_body: '@all Lock P.201 – Tòa Sen', p_attachment: null });
    phienDangSong.set('acc-2', {});
    await tick(2);
    await tick(3);
    expect(rpcCalls.map(c => c.args.p_conversation_id)).toEqual(['c1', 'c2']);
    expect(duLieuAutomations[0].stats.sentToday).toBe(2);
    const firstCycle = duLieuAutomations[0].stats.roomLockWatch[0];
    expect(firstCycle).toMatchObject({ id: 'r1', since: THU_HAI_0830.getTime(), pending: [], completedOn: '2026-08-31' });
    phongGia.push(phong('r1'));
    await tick(8);
    expect(duLieuAutomations[0].stats.roomLockWatch[0].since).toBeGreaterThan(firstCycle.since);
    phongGia.length = 0;
    await tick(9);
    expect(rpcCalls.map(c => c.args.p_conversation_id)).toEqual(['c1', 'c2', 'c1', 'c2']);
    expect(new Set(rpcCalls.map(c => c.args.p_request_key)).size).toBe(4);
  });

  it('giữ khóa gửi ổn định khi enqueue lỗi, bỏ thông báo khi gỡ link hoặc xóa phòng', async () => {
    datCauHinh({}, { lastScheduledDate: '2026-08-31' });
    roomsForLock = [{ id: 'r1', code: '101', building: { name: 'Tòa Sen' } }];
    phongGia.length = 0;
    rpcError = { message: 'timeout' };
    await tickTuDongHoa();
    const keys = rpcCalls.map(c => c.args.p_request_key);
    expect(keys).toHaveLength(2);
    expect(keys.every(key => key.startsWith('room-lock:r1:'))).toBe(true);
    duLieuAutomations[0].stats = structuredClone(capNhatAutomations.at(-1).stats);
    rpcCalls = [];
    await tickTuDongHoa();
    expect(rpcCalls.map(c => c.args.p_request_key)).toEqual(keys);
    rpcCalls = []; rpcError = null; trangSaleGia = 0;
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
    expect(capNhatAutomations.at(-1).stats.roomLockWatch).toEqual([]);
  });
  it('xếp mỗi nhóm một tin Lock cách 3 giây, kể cả khi lô bài đăng còn lịch dài', async () => {
    const start = THU_HAI_0830.getTime();
    const nextBroadcast = start + 3_600_000;
    const recipients = ['c1', 'c2', 'c3', 'c4'];
    duLieuConversations = [conv('c2'), { ...conv('c4', 'acc-2'), thread_id: 'same-group' },
      { ...conv('c1'), thread_id: 'same-group' }, conv('c3')];
    phienDangSong.set('acc-2', {});
    datCauHinh({ recipients }, { lastScheduledDate: '2026-08-31', nextScheduledStart: nextBroadcast });
    roomsForLock = ['r1', 'r2'].map(id => ({ id, code: id, building: { name: 'Tòa Sen' } }));
    phongGia.splice(0, 1);
    const tick = async () => {
      await tickTuDongHoa();
      duLieuAutomations[0].stats = structuredClone(capNhatAutomations.at(-1).stats);
    };
    await tick();
    const first = rpcCalls.map(c => c.args);
    expect(first.map(call => call.p_conversation_id).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(first.map(call => Date.parse(call.p_not_before) - start)).toEqual([0, 3000, 6000]);
    expect(duLieuAutomations[0].stats.nextScheduledStart).toBe(nextBroadcast);
    // Một phòng khác vừa khóa khi các nhóm của đợt trước vẫn đang chờ gửi.
    phongGia.length = 0;
    await tick();
    await tick();
    expect(rpcCalls.slice(3).map(c => Date.parse(c.args.p_not_before) - start)).toEqual([9000, 12000, 15000]);
    expect(new Set(rpcCalls.map(c => c.args.p_request_key)).size).toBe(6);
  });
  it.each([
    [null, null, ['c2']], ['queued', null, []], ['failed', '2026-08-31T01:29:00Z', []], ['failed', null, ['c2']],
  ])('gộp nhóm chờ cũ và phân biệt lỗi trước hoặc sau khi gọi Zalo: %s %s', async (status, providerStart, expected) => {
    const since = THU_HAI_0830.getTime();
    duLieuConversations = [{ ...conv('c2'), thread_id: 'group' }, { ...conv('c1', 'offline'), thread_id: 'group' }];
    datCauHinh({}, { lastScheduledDate: '2026-08-31', roomLockWatch: [{ id: 'r1', since, pending: status ? ['c2'] : ['c1', 'c2'] }] });
    phongGia.length = 0;
    roomsForLock = [{ id: 'r1', code: '201', building: { name: 'Tòa Sen' } }];
    if (status) {
      phienDangSong.set('offline', {});
      priorGroupLocks.push({ organization: 'org-1', thread: 'group', cycle: `room-lock:r1:${since}`,
        conversation_id: 'c1', status, provider_started_at: providerStart });
    }
    await tickTuDongHoa();
    expect(rpcCalls.map(c => c.args.p_conversation_id)).toEqual(expected);
    expect(capNhatAutomations.at(-1).stats.roomLockWatch[0].pending).toEqual([]);
  });
  it('cùng một lượt rút gọn gửi danh sách chung và chỉ chi tiết của tòa cho nhóm riêng', async () => {
    phongGia.splice(0, phongGia.length, phong('other', { buildingId: 'b2' }), phong('own', { buildingId: 'b1' }));
    duLieuConversations = ['c1', 'c2', 'c3'].map(id => ({ ...conv(id), thread_id: id }));
    duLieuConversations.unshift({ ...conv('c4'), thread_id: 'c2' });
    datCauHinh({ recipients: ['c1', 'c2', 'c3', 'c4'], groupBuildings: { c2: 'b1', c3: 'empty' },
      schedule: { time: '08:30', days: { mon: 'compact' }, upgradeOnNewRooms: false, skipIfUnchanged: false },
      antiSpam: { maxRoomsPerRun: 1 }, template: { blocks: ['table_image', 'link'], shareUrl: 'https://example.test/all',
        introText: 'Tổng {so_phong} phòng\nLiên hệ admin {hotline}\n{link}\n@all', roomTemplate: 'Phòng {ma_phong}' } });
    await tickTuDongHoa();
    const sent = id => rpcCalls.filter(call => call.args.p_conversation_id === id).map(call => call.args);
    expect(sent('c1').map(x => x.p_request_key.split(':').at(-1))).toEqual(['table_image', 'link']);
    expect(sent('c2').map(x => x.p_request_key.split(':').at(-1))).toEqual(['own', 'contact']);
    expect(sent('c2')[0].p_body).toContain('Phòng own');
    expect(sent('c2')[1].p_body).toBe('Liên hệ admin 0911\n@all');
    expect(sent('c3')).toEqual([]);
    expect(sent('c4')).toEqual([]);
  });

  it('báo Lock cho nhóm chung và đúng nhóm của tòa đang khóa', async () => {
    duLieuConversations = ['c1', 'c2', 'c3'].map(id => ({ ...conv(id), thread_id: id }));
    datCauHinh({ recipients: ['c1', 'c2', 'c3'], groupBuildings: { c2: 'b1', c3: 'b2' } },
      { lastScheduledDate: '2026-08-31' });
    phongGia.shift();
    roomsForLock = [{ id: 'r1', code: '201', building_id: 'b1', building: { name: 'Tòa A' } }];
    await tickTuDongHoa();
    expect(rpcCalls.map(c => c.args.p_conversation_id)).toEqual(['c1', 'c2']);
  });
  it('lượt chính vẫn gửi khi nick đã gửi lượt phụ trước đó rớt phiên', async () => {
    const aliases = ['c1', 'c2'].map(id => ({ ...conv(id, id), thread_id: 'shared' }));
    duLieuConversations = aliases;
    phienDangSong.set('c1', {}); phienDangSong.set('c2', {});
    datCauHinh({ recipients: ['c1', 'c2'], groupBuildings: { shared: 'b1' },
      schedule: { time: '08:31', extraTimes: ['08:30'], days: { mon: 'full' }, skipIfUnchanged: false } });
    phongGia.forEach(r => { r.buildingId = 'b1'; });
    await tickTuDongHoa();
    expect(rpcCalls.filter(c => c.args.p_request_key.endsWith(':contact')).map(c => c.args.p_conversation_id)).toEqual(['c1']);
    duLieuAutomations[0].stats = structuredClone(capNhatAutomations.at(-1).stats);
    phienDangSong.delete('c1');
    vi.setSystemTime(new Date(THU_HAI_0830.getTime() + 60000));
    await tickTuDongHoa();
    expect(rpcCalls.filter(c => c.args.p_request_key.endsWith(':contact')).map(c => c.args.p_conversation_id)).toEqual(['c1','c2']);
  });
  it('runs each slot once, queues close slots in order, and shares the daily quota', async () => {
    datCauHinh({ schedule: { time: '08:30', extraTimes: ['08:31', '09:10'], days: { mon: 'compact' }, skipIfUnchanged: false },
      antiSpam: { dailyCap: 8, gapBetweenRecipientsSec: 180, gapBetweenRoomMsgsSec: 5 } });
    const tick = async (minute) => {
      vi.setSystemTime(new Date(THU_HAI_0830.getTime() + minute * 60000));
      await tickTuDongHoa();
      duLieuAutomations[0].stats = structuredClone(capNhatAutomations.at(-1).stats);
    };
    await tick(0);
    await tick(1);
    await tick(2);
    await tick(40);
    expect(daChen.runs.map(r => r.detail.gio_hen)).toEqual(['08:30', '08:31', '09:10']);
    expect(daChen.runs[2].reason).toContain('chạm trần');
    expect(duLieuAutomations[0].stats.sentToday).toBe(8);
    expect(new Set(rpcCalls.map(call => call.args.p_request_key)).size).toBe(8);
    expect(daChen.queue.map(q => (Date.parse(q.not_before) - THU_HAI_0830.getTime()) / 1000))
      .toEqual([0, 5, 180, 185, 360, 365, 540, 545]);
  });

  it('polls the exact Hermes due RPC once through the real tick without inventing a queued message', async () => {
    duLieuAutomations = [];
    await tickTuDongHoa(['org-1']);
    expect(hermesCalls).toEqual([{ name: 'hermes_room_schedule_due_v1', args: {
      p_instance_id: INSTANCE_ID, p_organization_ids: ['org-1'],
    } }, { name: 'hermes_room_schedule_sweep_v1', args: { p_instance_id: INSTANCE_ID, p_organization_ids: ['org-1'] } }]);
    expect(rpcCalls).toEqual([]);
    expect(daChen).toEqual({ messages: [], queue: [], runs: [] });
    await expect(sbGia.rpc('unexpected_rpc', {})).rejects.toThrow('unexpected_fixture_rpc');
    expect(daChen).toEqual({ messages: [], queue: [], runs: [] });
  });

  it('runs each Hermes candidate once with its revision and does not retry an unknown run while legacy still executes', async () => {
    datCauHinh();
    hermesDue = [{ scheduleId: 'schedule-a', revision: 2 }, { scheduleId: 'schedule-b', revision: 7 }];
    hermesRun = args => args.p_schedule_id === 'schedule-a'
      ? { data: null, error: { code: 'network_ack_lost' } }
      : { data: { status: 'already_run' }, error: null };
    await tickTuDongHoa(['org-1']);
    expect(hermesCalls).toEqual([
      { name: 'hermes_room_schedule_due_v1', args: { p_instance_id: INSTANCE_ID, p_organization_ids: ['org-1'] } },
      ...hermesDue.map(row => ({ name: 'hermes_room_schedule_run_v2', args: {
        p_schedule_id: row.scheduleId, p_expected_revision: row.revision, p_instance_id: INSTANCE_ID,
      } })),
      { name: 'hermes_room_schedule_sweep_v1', args: { p_instance_id: INSTANCE_ID, p_organization_ids: ['org-1'] } },
    ]);
    expect(workerLogs).toContainEqual(['hermes schedule run rejected', 'schedule-a', 'network_ack_lost']);
    expect(rpcCalls).toHaveLength(4);
    expect(rpcCalls.every(call => call.name === 'zalo_enqueue_broadcast_v2')).toBe(true);
    expect(daChen.queue).toHaveLength(4);
  });

  it('a failed or malformed Hermes due read dispatches no runs and leaves legacy scheduling available', async () => {
    for (const invalid of ['failed', 'malformed']) {
      datCauHinh(); hermesCalls = []; rpcCalls = []; daChen.queue = []; daChen.messages = [];
      hermesDueError = invalid === 'failed' ? { code: '42501' } : null;
      hermesDue = invalid === 'malformed' ? [{ scheduleId: 'schedule-a', revision: 0 }] : [];
      await tickTuDongHoa();
      expect(hermesCalls.map(call => call.name)).toEqual(['hermes_room_schedule_due_v1', 'hermes_room_schedule_sweep_v1']);
      expect(workerLogs.at(-1)[0]).toBe('hermes schedule tick unverified');
      expect(daChen.queue).toHaveLength(4);
      expect(rpcCalls).toHaveLength(4);
    }
  });

  it('records a blocked run, falls back to run_v1 only when run_v2 is not deployed, and probes sweep candidates once', async () => {
    datCauHinh();
    const PROBE = '12345678-1234-4123-8123-123456789abc';
    hermesDue = [{ scheduleId: 'schedule-a', revision: 2 }, { scheduleId: 'schedule-b', revision: 7 }];
    hermesRun = (args, name) => args.p_schedule_id === 'schedule-a'
      ? { data: { status: 'blocked', reason: 'user_permission_revoked' }, error: null }
      : name === 'hermes_room_schedule_run_v2' ? { data: null, error: { code: 'PGRST202' } } : { data: { status: 'already_run' }, error: null };
    hermesSweep = () => ({ data: { ...SWEEP_OK().data, notified: 1, probes: [PROBE] }, error: null });
    hermesProbe = () => ({ data: { status: 'blocked', reason: 'scope_narrowed' }, error: null });
    await tickTuDongHoa(['org-1']);
    expect(hermesCalls.map(call => [call.name, call.args.p_schedule_id ?? null])).toEqual([
      ['hermes_room_schedule_due_v1', null], ['hermes_room_schedule_run_v2', 'schedule-a'],
      ['hermes_room_schedule_run_v2', 'schedule-b'], ['hermes_room_schedule_run_v1', 'schedule-b'],
      ['hermes_room_schedule_sweep_v1', null], ['hermes_room_schedule_probe_v1', PROBE],
    ]);
    expect(workerLogs).toContainEqual(['hermes schedule blocked', 'schedule-a', 'user_permission_revoked']);
    expect(rpcCalls).toHaveLength(4);
  });

  it('a failed or malformed sweep is logged and neither retries runs nor blocks legacy scheduling', async () => {
    for (const sweep of [() => ({ data: null, error: { code: '42501' } }), () => ({ data: { probes: 'all' }, error: null })]) {
      datCauHinh(); hermesCalls = []; rpcCalls = []; daChen.queue = []; daChen.messages = []; workerLogs = [];
      hermesDue = [{ scheduleId: 'schedule-a', revision: 2 }]; hermesSweep = sweep;
      await tickTuDongHoa();
      expect(hermesCalls.map(call => call.name)).toEqual(['hermes_room_schedule_due_v1', 'hermes_room_schedule_run_v2', 'hermes_room_schedule_sweep_v1']);
      expect(workerLogs.some(entry => entry[0] === 'hermes schedule sweep unverified')).toBe(true);
      expect(rpcCalls).toHaveLength(4);
    }
  });

  it('sends room information, its complete album and a divider before the next room', async () => {
    vi.stubEnv('R2_PUBLIC_BASE', 'https://images.example.test');
    const bytes = Buffer.alloc(32); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);
    bytes.writeUInt32BE(640,16); bytes.writeUInt32BE(480,20);
    const request = vi.fn(async () => new Response(bytes)); vi.stubGlobal('fetch', request);
    phongGia[0].images = ['https://images.example.test/room-sale-images/u/one.jpg', 'https://images.example.test/room-sale-images/u/two.jpg'];
    datCauHinh({ schedule: { time: '08:30', days: { mon: 'full' } }, template: { blocks: ['room_details'] } });
    await tickTuDongHoa();
    const rooms = rpcCalls.map(c => c.args);
    expect(rooms).toHaveLength(8); // (information + native album + divider + room without photos) × 2
    expect(request).toHaveBeenCalledTimes(2); // all photos reused for this organization's recipients
    const divider = '\\--------------------------------/';
    const [info, album, end, noPhoto] = rooms;
    expect(info).toMatchObject({ p_request_key: 'scheduled:2026-08-31:c1:room:r1', p_attachment: null });
    expect(info.p_body).toContain('PHÒNG r1');
    expect(info.p_body).not.toContain(divider);
    expect(album).toMatchObject({ p_request_key: 'scheduled:2026-08-31:c1:room:r1:album', p_body: '' });
    expect(album.p_attachment).toHaveLength(2);
    expect(album.p_attachment.every(a => a.bucket === 'zalo-media' && a.width === 640 && a.height === 480)).toBe(true);
    expect(end).toMatchObject({ p_request_key: 'scheduled:2026-08-31:c1:room:r1:divider', p_attachment: null, p_body: divider });
    expect(noPhoto.p_body).toContain('PHÒNG r2');
    expect(noPhoto.p_body.endsWith('\nChờ cập nhật ảnh\n' + divider)).toBe(true);
    expect(new Set(rooms.map(r => r.p_request_key)).size).toBe(8);
    expect(rooms.map(r => (Date.parse(r.p_not_before) - THU_HAI_0830.getTime()) / 1000)).toEqual([0, 20, 40, 60, 180, 200, 220, 240]);
    expect(daChen.runs[0]).toMatchObject({ mode: 'full', messages_count: 8 });
    const first = rooms.filter(r => r.p_attachment).map(r => r.p_request_key);
    rpcCalls = []; phongGia[0].images.reverse();
    duLieuAutomations[0].config.template.roomTemplate = '{khuyen_mai}\n{mo_ta}';
    await tickTuDongHoa();
    expect(rpcCalls[0].args.p_body).toBe('Phòng r1');
    expect(rpcCalls.filter(c => c.args.p_attachment).map(c => c.args.p_request_key)).toEqual(first);
  });
  it('marks a partial run when an existing room photo fails, instead of sending a misleading text-only room', async () => {
    vi.stubEnv('R2_PUBLIC_BASE', 'https://images.example.test');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    phongGia[0].images = ['https://images.example.test/room-sale-images/u/one.jpg'];
    datCauHinh({ schedule: { time: '08:30', days: { mon: 'full' } }, template: { blocks: ['room_details'] } });
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls.every(c => c.args.p_request_key.endsWith(':room:r2'))).toBe(true);
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', messages_count: 2, detail: { partial: true, khong_xep_duoc: 6 } });
  });
  it.each(['quota', 'window'])('does not start a photographed room that cannot fit wholly within the %s', async boundary => {
    vi.stubEnv('R2_PUBLIC_BASE', 'https://images.example.test');
    const bytes = Buffer.alloc(32); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);
    bytes.writeUInt32BE(640,16); bytes.writeUInt32BE(480,20);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
    phongGia.splice(1); phongGia[0].images = ['https://images.example.test/room-sale-images/u/one.jpg'];
    duLieuConversations = [conv('c1')];
    if (boundary === 'window') vi.setSystemTime(new Date('2026-08-31T13:00:50Z'));
    datCauHinh({ schedule: { time: boundary === 'window' ? '20:00' : '08:30', days: { mon: 'full' } }, template: { blocks: ['room_details'] } },
      boundary === 'quota' ? { sentDate: '2026-08-31', sentToday: 118 } : {});
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', messages_count: 0 });
    expect(daChen.runs[0].detail[boundary === 'quota' ? 'bo_qua_tran' : 'bo_qua_khung_gio']).toBe(3);
  });
  it.each(['download', 'enqueue'])('does not close a room after a photo %s fails', async failure => {
    vi.stubEnv('R2_PUBLIC_BASE', 'https://images.example.test');
    const bytes = Buffer.alloc(32); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);
    bytes.writeUInt32BE(640,16); bytes.writeUInt32BE(480,20);
    vi.stubGlobal('fetch', vi.fn(async url => failure === 'download' && url.includes('two')
      ? new Response(null, { status: 404 }) : new Response(bytes)));
    phongGia[0].images = ['https://images.example.test/room-sale-images/u/one.jpg', 'https://images.example.test/room-sale-images/u/two.jpg'];
    duLieuConversations = [conv('c1')];
    if (failure === 'enqueue') rpcFailureFor = args => args.p_attachment ? { message: 'unavailable' } : null;
    datCauHinh({ schedule: { time: '08:30', days: { mon: 'full' } }, template: { blocks: ['room_details'] } });
    await tickTuDongHoa();
    expect(rpcCalls.some(c => c.args.p_request_key.endsWith(':room:r1'))).toBe(failure === 'enqueue');
    expect(rpcCalls.some(c => c.args.p_request_key.endsWith(':room:r1:divider'))).toBe(false);
    expect(rpcCalls.at(-1).args.p_request_key).toBe('scheduled:2026-08-31:c1:room:r2');
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', detail: { partial: true,
      khong_xep_duoc: failure === 'enqueue' ? 2 : 3, bo_qua_tran: 0 } });
  });
  it('shortens addresses before rendering the outgoing table without changing the room data', async () => {
    datCauHinh(); await tickTuDongHoa();
    expect(tableInputs[0][0].address).toBe('12 Đường A');
  });
  it('enqueues atomically with stable keys if the schedule state was not saved', async () => {
    datCauHinh();
    await tickTuDongHoa();
    const first = rpcCalls.map(call => call.args.p_request_key);
    expect(rpcCalls.every(call => call.name === 'zalo_enqueue_broadcast_v2')).toBe(true);
    expect(new Set(first).size).toBe(4);
    rpcCalls = [];
    // After a lost response, adding an extra time must reuse the primary receipt.
    duLieuAutomations[0].config.schedule.extraTimes = ['12:30'];
    await tickTuDongHoa();
    expect(rpcCalls.map(call => call.args.p_request_key)).toEqual(first);
  });

  it('reports enqueue failure without leaving an orphan pending message', async () => {
    datCauHinh(); rpcError = { message: 'database unavailable' };
    await tickTuDongHoa();
    expect(daChen.messages).toHaveLength(0);
    expect(daChen.queue).toHaveLength(0);
    expect(daChen.runs[0].detail.khong_xep_duoc).toBe(4);
    expect(daChen.runs[0].mode).toBe('failed');
    expect(capNhatAutomations).toHaveLength(0);
    // The next tick still owns the same unfinished logical run.
    const firstKeys = rpcCalls.map(call => call.args.p_request_key);
    rpcError = null; rpcCalls = [];
    await tickTuDongHoa();
    expect(rpcCalls.map(call => call.args.p_request_key)).toEqual(firstKeys);
    expect(daChen.queue).toHaveLength(4);
    expect(capNhatAutomations.at(-1).stats.lastScheduledDate).toBe('2026-08-31');
  });

  it('keeps room and block idempotency keys stable when their display order changes', async () => {
    datCauHinh({ schedule: { time: '08:30', days: { mon: 'full' } },
      template: { blocks: ['link', 'room_details', 'table_image'], shareUrl: 'https://ptcrm.test/r/abc' } });
    await tickTuDongHoa();
    const keysByContent = () => Object.fromEntries(rpcCalls.map(({ args }) => [
      `${args.p_conversation_id}:${args.p_attachment ? 'table_image' : args.p_body}`, args.p_request_key,
    ]));
    const first = keysByContent();
    rpcCalls = []; phongGia.reverse();
    duLieuAutomations[0].config.template.blocks = ['table_image', 'room_details', 'link'];
    await tickTuDongHoa();
    expect(keysByContent()).toEqual(first);
  });

  it('reports a partially queued run explicitly and does not retry it implicitly', async () => {
    datCauHinh();
    rpcFailureFor = args => args.p_conversation_id === 'c2' ? { message: 'lost response' } : null;
    await tickTuDongHoa();
    expect(daChen.queue).toHaveLength(2);
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', messages_count: 2,
      detail: { partial: true, khong_xep_duoc: 2 } });
    expect(daChen.runs[0].reason).toMatch(/một phần/);
    // Mirror the successful stats save, then verify the schedule is closed.
    duLieuAutomations[0].stats = capNhatAutomations.at(-1).stats;
    rpcCalls = []; rpcFailureFor = () => null;
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
  });

  it('keeps an all-failed supplemental room event pending until enqueue succeeds', async () => {
    const previous = { lastScheduledDate: '2026-08-31', knownRoomIds: ['r1'],
      pendingSince: '2026-08-31T01:00:00Z', sentDate: '2026-08-31', sentToday: 4 };
    datCauHinh({ template: { blocks: ['room_details'] }, eventDriven: { enabled: true, debounceMinutes: 5 } }, previous);
    rpcError = { message: 'database unavailable' };
    await tickTuDongHoa();
    const firstKeys = rpcCalls.map(call => call.args.p_request_key);
    expect(capNhatAutomations).toHaveLength(0);
    expect(duLieuAutomations[0].stats).toMatchObject(previous);
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', detail: { retry_pending: true } });
    rpcError = null; rpcCalls = [];
    await tickTuDongHoa();
    expect(rpcCalls.map(call => call.args.p_request_key)).toEqual(firstKeys);
    expect(capNhatAutomations.at(-1).stats).toMatchObject({ knownRoomIds: ['r1', 'r2'], pendingSince: null, sentToday: 6 });
  });

  it('does not finish an image-only run when the table image failed to upload', async () => {
    datCauHinh({ template: { blocks: ['table_image'] } });
    uploadError = { message: 'storage unavailable' };
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
    expect(capNhatAutomations).toHaveLength(0);
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', detail: { retry_pending: true, khong_xep_duoc: 2 } });
  });

  it('không xếp người nhận sau giờ đóng cửa dù lượt bắt đầu còn trong giờ', async () => {
    vi.setSystemTime(new Date('2026-08-31T12:59:00Z'));
    datCauHinh({
      schedule: { time: '19:59', days: { mon: 'compact' } },
      template: { blocks: ['link'], shareUrl: 'https://ptcrm.test/r/abc' },
      antiSpam: { allowedHours: { from: '08:00', to: '20:00' }, gapBetweenRecipientsSec: 180 },
    });
    await tickTuDongHoa();
    expect(daChen.queue.map(j => j.conversation_id)).toEqual(['c1']);
    expect(daChen.runs[0].detail.bo_qua_khung_gio).toBe(1);
  });

  it('không trừ quota hôm nay cho tin hẹn sang ngày mai trong khung xuyên đêm', async () => {
    vi.setSystemTime(new Date('2026-08-31T16:59:00Z'));
    datCauHinh({
      schedule: { time: '23:59', days: { mon: 'compact' } },
      template: { blocks: ['link'], shareUrl: 'https://ptcrm.test/r/abc' },
      antiSpam: { allowedHours: { from: '20:00', to: '08:00' }, gapBetweenRecipientsSec: 180 },
    });
    await tickTuDongHoa();
    expect(daChen.queue.map(j => j.conversation_id)).toEqual(['c1']);
    expect(capNhatAutomations.at(-1).stats.sentToday).toBe(1);
  });

  it('xếp đủ 2 khối × 2 người nhận và ghi nhật ký', async () => {
    datCauHinh();
    await tickTuDongHoa();

    expect(daChen.queue).toHaveLength(4);          // (link + ảnh) × 2 người
    expect(daChen.messages).toHaveLength(4);
    expect(daChen.runs).toHaveLength(1);
    expect(daChen.runs[0]).toMatchObject({ kind: 'broadcast_vacant', mode: 'compact', recipients_count: 2, messages_count: 4 });
  });

  it('GIÃN NHỊP thật sự nằm trong not_before, không phải chỉ trong log', async () => {
    datCauHinh();
    await tickTuDongHoa();

    const moc = daChen.queue.map((j) => Date.parse(j.not_before)).sort((a, b) => a - b);
    const dau = moc[0];
    const lech = moc.map((t) => Math.round((t - dau) / 1000));
    // Người 1: 0s và 20s (giãn giữa tin). Người 2: 180s và 200s (giãn giữa người).
    expect(lech).toEqual([0, 20, 180, 200]);
  });

  it('TRẦN NGÀY chặn giữa chừng, không xếp quá phần còn lại', async () => {
    datCauHinh({}, { sentDate: '2026-08-31', sentToday: 118 });   // trần 120 → còn 2
    await tickTuDongHoa();
    expect(daChen.queue).toHaveLength(2);
    expect(daChen.runs[0].messages_count).toBe(2);
  });

  it('đã chạm trần thì bỏ lượt và NÓI RÕ lý do', async () => {
    datCauHinh({}, { sentDate: '2026-08-31', sentToday: 120 });
    await tickTuDongHoa();
    expect(daChen.queue).toHaveLength(0);
    expect(daChen.runs[0].mode).toBe('skipped');
    expect(daChen.runs[0].reason).toContain('trần');
  });

  it('NGOÀI KHUNG GIỜ thì không gửi', async () => {
    // 22:00 giờ VN, lịch hẹn 22:00 để qua được cửa "tới giờ" — cửa khung giờ mới là cửa chặn.
    vi.setSystemTime(new Date('2026-08-31T15:00:00Z'));
    datCauHinh({ schedule: { time: '22:00', days: { mon: 'compact', tue: 'compact', wed: 'compact', thu: 'compact', fri: 'compact', sat: 'compact', sun: 'off' } } });
    await tickTuDongHoa();
    expect(daChen.queue).toHaveLength(0);
    expect(daChen.runs[0].mode).toBe('skipped');
    expect(daChen.runs[0].reason).toContain('Ngoài khung giờ');
  });

  it('BỎ QUA hội thoại của tài khoản đã rớt phiên', async () => {
    duLieuConversations = [conv('c1', 'acc-1'), conv('c2', 'acc-DA-ROT')];
    datCauHinh();
    await tickTuDongHoa();
    // Chỉ c1 được xếp: xếp cho tài khoản không có phiên chỉ tạo ra job failed
    // và một khung chat đầy tin đỏ.
    expect(daChen.queue).toHaveLength(2);
    expect(new Set(daChen.queue.map((j) => j.conversation_id))).toEqual(new Set(['c1']));
  });

  it('KHÔNG gửi bảng rỗng khi hết phòng', async () => {
    phongGia.length = 0;
    datCauHinh();
    await tickTuDongHoa();
    expect(daChen.queue).toHaveLength(0);
    expect(daChen.runs[0].reason).toContain('bảng rỗng');
  });

  it('chế độ ĐẦY ĐỦ xếp thêm tin chi tiết từng phòng', async () => {
    datCauHinh({
      schedule: { time: '08:30', days: { mon: 'full', tue: 'full', wed: 'full', thu: 'full', fri: 'full', sat: 'full', sun: 'off' } },
      template: { blocks: ['link', 'table_image', 'room_details'], shareUrl: '' },
    });
    await tickTuDongHoa();
    // (link + ảnh + 2 phòng) × 2 người = 8
    expect(daChen.queue).toHaveLength(8);
    expect(daChen.runs[0].mode).toBe('full');
  });

  it('ĐÓNG SỔ ngày ngay cả khi bỏ lượt — không xét lại mỗi phút', async () => {
    datCauHinh({}, { lastRoomsHash: 'khac', knownRoomIds: ['r1', 'r2'] });
    await tickTuDongHoa();
    // Sổ chỉ ghi khi dòng còn bật: sau dừng khẩn cấp, updated_at phải đứng yên ở mốc dừng.
    expect(locCapNhat.at(-1)).toEqual([['id', 'auto-1'], ['enabled', true]]);
    const so = capNhatAutomations.at(-1)?.stats;
    expect(so.lastScheduledDate).toBe('2026-08-31');
    expect(so.sentToday).toBe(4);
  });

  it('automation TẮT thì không đụng gì', async () => {
    datCauHinh();
    duLieuAutomations = [];      // engine lọc enabled=true ở tầng query
    await tickTuDongHoa();
    expect(daChen.queue).toHaveLength(0);
    expect(daChen.runs).toHaveLength(0);
  });
});

/* ------------------------------------------------- lượt gửi MỘT LẦN (CRM/Hermes) */

const SHOT = 'shot-1';
const claimOf = (over = {}, config = {}, extra = {}) => ({
  status: 'claimed', con_lai: 120,
  oneshot: { id: SHOT, organization_id: 'org-1', recipients: ['c1', 'c2'], mode: 'full', origin: 'hermes',
    status: 'running', attempts: 1, ...over },
  config: { recipients: [], schedule: { time: '08:30', skipIfUnchanged: true },
    template: { shareUrl: 'https://ptcrm.test/r/abc' },
    antiSpam: { gapBetweenRecipientsSec: 180, gapBetweenRoomMsgsSec: 20, dailyCap: 120, maxRoomsPerRun: 5 }, ...config },
  ...extra,
});
const finishCalls = () => oneshotCalls.filter(c => c.name === 'zalo_worker_finish_oneshot_v1');

describe('engine broadcast — lượt gửi một lần', () => {
  it('gửi ngay khi lịch định kỳ TẮT: mặc định ĐẦY ĐỦ (link + ảnh bảng + chi tiết từng phòng) qua cổng SQL của lượt', async () => {
    duLieuAutomations = [];
    oneshotClaims = [claimOf()];
    await tickTuDongHoa(['org-1']);
    expect(oneshotCalls[0]).toMatchObject({ name: 'zalo_worker_claim_oneshot_v1', args: { p_organization_ids: ['org-1'] } });
    expect(rpcCalls).toHaveLength(8); // (link + ảnh bảng + 2 phòng) × 2 nhóm
    expect(rpcCalls.every(c => c.name === 'zalo_enqueue_broadcast_oneshot_v2' && c.args.p_oneshot_id === SHOT)).toBe(true);
    expect(rpcCalls.map(c => c.args.p_request_key).slice(0, 4)).toEqual([
      `oneshot:${SHOT}:c1:link`, `oneshot:${SHOT}:c1:table_image`, `oneshot:${SHOT}:c1:room:r1`, `oneshot:${SHOT}:c1:room:r2`]);
    expect(rpcCalls[0].args.p_body).toContain('https://ptcrm.test/r/abc');
    // Same pacing as the schedule: 20 s between messages, 180 s between groups.
    expect(rpcCalls.map(c => (Date.parse(c.args.p_not_before) - THU_HAI_0830.getTime()) / 1000)).toEqual([0, 20, 40, 60, 180, 200, 220, 240]);
    expect(finishCalls()).toHaveLength(1);
    expect(finishCalls()[0].args).toMatchObject({ p_oneshot_id: SHOT, p_ok: true, p_result: { so_tin: 8, so_nguoi_nhan: 2, che_do: 'full', partial: false } });
    expect(daChen.runs[0]).toMatchObject({ mode: 'full', messages_count: 8, recipients_count: 2, detail: { oneshot_id: SHOT, luot_mot_lan: true } });
  });

  it('lượt một lần tạo lại giữ cùng mã khi lỗi tạm ở nhóm thứ hai', async () => {
    duLieuAutomations = [];
    const replacement = { result: { sale_refresh_parent: 'old' } };
    oneshotClaims = [claimOf(replacement)];
    rpcFailureFor = args => args.p_conversation_id === 'c2' ? { message:'timeout' } : null;
    await tickTuDongHoa();
    expect(finishCalls()).toHaveLength(0);
    expect(oneshotCalls.some(c => c.name==='zalo_worker_retry_sale_oneshot_v1')).toBe(true);
    const keys = rpcCalls.map(c => c.args.p_request_key);
    rpcCalls=[]; rpcFailureFor=()=>null;
    oneshotClaims=[claimOf({result:{sale_refresh_parent:'old',rebuild_budget:120}}, {}, {con_lai:0})];
    await tickTuDongHoa();
    expect(rpcCalls.map(c=>c.args.p_request_key)).toEqual(keys);
    expect(finishCalls()[0].args.p_ok).toBe(true);
  });

  it('lượt một lần tạo lại từ đợt đã tự dừng vì lỗi mạng thì không gửi lại cả đợt', async () => {
    duLieuAutomations = [];
    haltRuns = [{ organization_id: 'org-1', kind: 'broadcast_vacant', mode: 'failed', detail: { sale_batch: 'old', auto_halt: true } }];
    oneshotClaims = [claimOf({ result: { sale_refresh_parent: 'old' } })];
    await tickTuDongHoa(['org-1']);
    expect(rpcCalls).toEqual([]);
    expect(finishCalls()).toHaveLength(1);
    expect(finishCalls()[0].args).toMatchObject({ p_ok: false, p_result: { code: 'dot_truoc_tu_dung' } });
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', reason: expect.stringContaining('Không gửi lại: đợt đã tự dừng') });
  });

  it('chế độ GỌN chỉ gửi link + ảnh bảng', async () => {
    duLieuAutomations = [];
    oneshotClaims = [claimOf({ mode: 'compact' })];
    await tickTuDongHoa();
    expect(rpcCalls.map(c => c.args.p_request_key.split(':').at(-1))).toEqual(['link', 'table_image', 'link', 'table_image']);
    expect(daChen.runs[0]).toMatchObject({ mode: 'compact', messages_count: 4 });
  });

  it('KHÔNG áp skipIfUnchanged: danh sách y hệt lần gửi trước vẫn gửi, và chỉ cộng sổ trần (không đụng updated_at)', async () => {
    const { vanTayDanhSach } = await import('../lib/automation-scenario.js');
    datCauHinh({}, { lastScheduledDate: '2026-08-31', lastRoomsHash: vanTayDanhSach(phongGia), knownRoomIds: ['r1', 'r2'],
      sentDate: '2026-08-31', sentToday: 4 });
    oneshotClaims = [claimOf({ mode: 'compact' })];
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(4);
    expect(rpcCalls.every(c => c.name === 'zalo_enqueue_broadcast_oneshot_v2')).toBe(true);
    expect(capNhatAutomations).toHaveLength(1);
    expect(capNhatAutomations[0]).toEqual({ stats: expect.objectContaining({ sentToday: 8, lastRoomsHash: vanTayDanhSach(phongGia) }) });
    expect(locCapNhat[0]).toContainEqual(['enabled', true]);
  });

  it('ngoài khung giờ lúc chạy thì chốt thất bại có mã, không xếp tin nào', async () => {
    vi.setSystemTime(new Date('2026-08-31T15:00:00Z')); // 22:00 giờ VN
    duLieuAutomations = [];
    oneshotClaims = [claimOf()];
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
    expect(finishCalls()[0].args).toMatchObject({ p_ok: false, p_result: { code: 'ngoai_khung_gio' } });
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', detail: { code: 'ngoai_khung_gio', oneshot_id: SHOT } });
  });

  it('trần ngày còn lại do SQL cấp chặn giữa chừng và báo một phần', async () => {
    duLieuAutomations = [];
    oneshotClaims = [claimOf({ mode: 'compact' }, {}, { con_lai: 3 })];
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(3);
    expect(finishCalls()[0].args).toMatchObject({ p_ok: true, p_result: { so_tin: 3, so_chua_xep: 1, partial: true } });
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', messages_count: 3 });
    oneshotCalls = []; rpcCalls = [];
    oneshotClaims = [claimOf({}, {}, { con_lai: 0 })];
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
    expect(finishCalls()[0].args).toMatchObject({ p_ok: false, p_result: { code: 'het_tran_ngay' } });
  });

  it('chỉ gửi NHÓM sale còn hợp lệ có phiên sống; không còn nhóm nào thì chốt thất bại', async () => {
    duLieuAutomations = [];
    duLieuConversations = [conv('c1'), { ...conv('c2'), thread_type: 'user' }, { ...conv('c3'), is_sale_partner: false }, conv('c4', 'acc-DA-ROT')];
    oneshotClaims = [claimOf({ mode: 'compact', recipients: ['c1', 'c2', 'c3', 'c4'] })];
    await tickTuDongHoa();
    expect(new Set(rpcCalls.map(c => c.args.p_conversation_id))).toEqual(new Set(['c1']));
    oneshotCalls = []; rpcCalls = [];
    oneshotClaims = [claimOf({ recipients: ['c2', 'c3'] })];
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(0);
    expect(finishCalls()[0].args).toMatchObject({ p_ok: false, p_result: { code: 'khong_co_nhom_san_sang' } });
  });

  it('lượt quá hạn được ghi nhật ký rồi chạy tiếp lượt kế; chạy lại cùng lượt dùng lại đúng khoá (không gửi trùng)', async () => {
    duLieuAutomations = [];
    oneshotClaims = [{ status: 'expired', code: 'qua_han', reason: 'Quá hạn', oneshot: { id: 'old', organization_id: 'org-1' } }, claimOf()];
    await tickTuDongHoa();
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', detail: { oneshot_id: 'old', code: 'qua_han' } });
    const first = rpcCalls.map(c => c.args.p_request_key);
    expect(first).toHaveLength(8);
    rpcCalls = []; phongGia.reverse();
    oneshotClaims = [claimOf({ attempts: 2 })]; // reclaimed after a worker crash
    await tickTuDongHoa();
    expect(new Set(rpcCalls.map(c => c.args.p_request_key))).toEqual(new Set(first));
  });

  it('công ty chưa có link chia sẻ trang Sale: báo đúng lý do, không gọi là hết phòng (cả lượt theo lịch)', async () => {
    phongGia.length = 0; trangSaleGia = 0;
    duLieuAutomations = [];
    oneshotClaims = [claimOf()];
    await tickTuDongHoa();
    expect(finishCalls()[0].args).toMatchObject({ p_ok: false, p_result: { code: 'khong_co_trang_sale' } });
    daChen.runs = [];
    datCauHinh();
    await tickTuDongHoa();
    expect(daChen.runs[0]).toMatchObject({ mode: 'skipped' });
    expect(daChen.runs[0].reason).toContain('chưa có link chia sẻ');
    daChen.runs = []; trangSaleGia = 1; datCauHinh();
    await tickTuDongHoa();
    expect(daChen.runs[0].reason).toContain('bảng rỗng');
  });

  it('P3b: bị dừng khẩn cấp giữa lượt thì nhật ký nói bị huỷ, không nói "đã xếp hàng", không cộng sổ trần', async () => {
    datCauHinh({}, { lastScheduledDate: '2026-08-31' });
    oneshotClaims = [claimOf({ mode: 'compact' })];
    finishResult = { ok: false, reason: 'cancelled', status: 'cancelled' };
    await tickTuDongHoa();
    expect(rpcCalls).toHaveLength(4);
    expect(daChen.runs[0]).toMatchObject({ mode: 'failed', messages_count: 4, detail: { huy_giua_chung: true, oneshot_id: SHOT } });
    expect(daChen.runs[0].reason).toContain('bị huỷ giữa chừng');
    expect(daChen.runs[0].reason).not.toContain('đã xếp hàng');
    expect(capNhatAutomations).toHaveLength(0);
  });

  it('lỗi chiếm lượt một lần không chặn lượt theo lịch', async () => {
    datCauHinh();
    oneshotClaimError = { message: 'offline' };
    await tickTuDongHoa();
    expect(workerLogs).toContainEqual(['automation: chiếm lượt một lần lỗi', 'offline']);
    expect(rpcCalls).toHaveLength(4);
    expect(rpcCalls.every(c => c.name === 'zalo_enqueue_broadcast_v2')).toBe(true);
  });
});
