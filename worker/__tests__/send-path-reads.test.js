// Số lệnh database cho mỗi tin, và cách xử lý khi lệnh đọc gộp hỏng.
import { describe, expect, it, vi } from 'vitest';
import { ACC, ACC2, ALIAS, BATCH, BUILDING, CHANGES, CUSTOMER, FOREIGN_ACC, FOREIGN_CONV, GROUP, KINDS, LOCKED, ORG, ORG2, ROOM, RUN, SHOT, drain, enqueue, id, load, outcome, part, processOne, reset, sentPart, sessions, useSendWorld, world } from './helpers/send-scenarios.js';

useSendWorld();

const [READ, CLAIM, ADMIT, FINALIZE] = ['send_facts', 'claim_job', 'begin_provider', 'finalize_send'].map(name => `rpc:zalo_worker_${name}_v1`);
const QUEUE = 'PATCH zalo_send_queue';

describe('số lệnh database cho mỗi tin', () => {
  it.each([
    ['tin người gõ', [READ, CLAIM, ADMIT, FINALIZE]],
    ['ảnh người gõ', [READ, CLAIM, ADMIT, FINALIZE]],
    ['tin chữ của phòng', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['album của phòng', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['vạch ngăn', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['link cuối đợt', [READ, CLAIM, 'GET zalo_send_queue', READ, ADMIT, FINALIZE]],
    ['liên hệ cuối đợt', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['gửi một lần', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['báo Lock', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['tự trả lời', [READ, CLAIM, READ, ADMIT, FINALIZE]],
    ['chuyển tiếp hai ảnh', [READ, CLAIM, READ, READ, READ, ADMIT, FINALIZE]],
    ['thu hồi', [READ, CLAIM, ADMIT, QUEUE]],
  ])('%s', async (kind, expected) => {
    await reset();
    await processOne(await load(await KINDS[kind]()));
    expect(world.requests).toEqual(expected);
  });
  it('album không tốn thêm lệnh theo số ảnh', async () => {
    for (const images of [1, 12]) {
      await reset();
      await sentPart(`room:${ROOM}`);
      await processOne(await load(await part(`room:${ROOM}:album`, { body: '' }, { images })));
      expect(world.requests).toHaveLength(5);
      expect(world.calls[0].args[0].attachments).toHaveLength(images);
    }
  });
  it('tin còn phải chờ tin trước chỉ tốn một lệnh đọc, không đọc danh sách phòng', async () => {
    await reset();
    await part(`room:${id(53)}`, {}, { age: 300 });
    const job = await load(await part(`room:${ROOM}`));
    const read = vi.spyOn(world.sb, 'rpc');
    await processOne(job);
    expect(world.requests).toEqual([READ, QUEUE]);
    expect((await read.mock.results[0].value).data.rooms).toEqual({ skipped: true });
    read.mockRestore();
  });
});

describe('chưa đọc được thì chờ, không đoán', () => {
  const breakReads = async run => {
    await world.db.exec('ALTER FUNCTION public.zalo_worker_send_facts_v1(uuid, jsonb) RENAME TO tam_vang');
    try { return await run(); } finally { await world.db.exec('ALTER FUNCTION public.tam_vang(uuid, jsonb) RENAME TO zalo_worker_send_facts_v1'); }
  };
  it.each(Object.keys(KINDS))('%s: không đọc được trước khi nhận việc ⇒ hoãn 15 giây, chưa nhận, chưa gọi Zalo', async kind => {
    await reset();
    const jobId = await KINDS[kind]();
    const job = await load(jobId);
    await breakReads(() => processOne(job));
    expect(await outcome(jobId)).toMatch(/^không gọi Zalo \| queued sau 15s \| WAITING_DATABASE: chưa xác minh được phạm vi/);
    expect(world.requests).toEqual([READ, QUEUE]);
  });
  it.each(['tin chữ của phòng', 'album của phòng', 'gửi một lần', 'báo Lock', 'tự trả lời'])('%s: không đọc lại được ngay trước khi gọi Zalo ⇒ trả việc, hoãn 15 giây', async kind => {
    await reset();
    const jobId = await KINDS[kind]();
    const job = await load(jobId);
    world.after[CLAIM] = () => world.db.exec('ALTER FUNCTION public.zalo_worker_send_facts_v1(uuid, jsonb) RENAME TO tam_vang');
    try { await processOne(job); } finally { await world.db.exec('ALTER FUNCTION public.tam_vang(uuid, jsonb) RENAME TO zalo_worker_send_facts_v1'); }
    expect(await outcome(jobId)).toBe('không gọi Zalo | queued sau 15s | AUTOMATION_UNVERIFIED: không đọc được cấu hình hiện tại | pending');
    await drain();
    expect(await outcome(jobId)).toMatch(/^sendMessage[^|]* \| sent/);
  });
  it('phiên Zalo vừa lên sau lần đọc đầu ⇒ đọc lại để có danh sách phòng rồi mới gửi', async () => {
    await reset();
    const jobId = await KINDS['tin chữ của phòng']();
    const job = await load(jobId);
    const [[account, session]] = sessions;
    sessions.clear();
    world.after[READ] = () => sessions.set(account, session);
    await processOne(job);
    expect(await outcome(jobId)).toBe('sendMessage | sent | sent');
    expect(world.requests).toEqual([READ, READ, CLAIM, READ, ADMIT, FINALIZE]);
  });
  it('vừa chốt tin trước bị kẹt mà không đọc lại được ⇒ hoãn 15 giây, không dùng dữ liệu cũ', async () => {
    await reset();
    const jobId = await KINDS['tin chữ của phòng']();
    await CHANGES['phòng trước kẹt giữa chừng, đã gọi Zalo']();
    const job = await load(jobId);
    world.after[READ] = () => world.db.exec('ALTER FUNCTION public.zalo_worker_send_facts_v1(uuid, jsonb) RENAME TO tam_vang');
    try { await processOne(job); } finally { await world.db.exec('ALTER FUNCTION public.tam_vang(uuid, jsonb) RENAME TO zalo_worker_send_facts_v1'); }
    expect(await outcome(jobId)).toMatch(/^không gọi Zalo \| queued sau 15s \| WAITING_DATABASE: chưa đọc lại được/);
  });
  it.each([[{ account: {} }], [null], [undefined]])('câu trả lời thiếu mục đã hỏi là lỗi đọc: %j', async data => {
    const { readSendFacts } = await import('../lib/send-facts.js');
    const db = { rpc: async () => ({ data, error: null, status: 200 }) };
    expect(await readSendFacts({ organization_id: ORG }, { account: ACC, rooms: 'always' }, db)).toEqual({ error: expect.stringContaining('rooms') });
  });
  it('chỉ hàm danh sách phòng báo lỗi ⇒ đọc lại các mục khác, tin kết thúc đúng lý do chứ không chờ mãi', async () => {
    await reset();
    const jobId = await KINDS['tin chữ của phòng']();
    await CHANGES['hàm danh sách phòng báo lỗi']();
    const job = await load(jobId);
    await processOne(job);
    expect(await outcome(jobId)).toBe('không gọi Zalo | failed | AUTOMATION_UNVERIFIED: chưa kiểm được nội dung phòng hiện tại | failed');
    expect(world.requests.filter(name => name === READ)).toHaveLength(3);
  });
  // Mọi mục chung một hạn câu lệnh: database khựng một nhịp không được làm hỏng hẳn tin phòng.
  it.each([
    ['tin chữ của phòng', 1], ['album của phòng', 1], ['gửi một lần', 1], ['báo Lock', 1],
    ['tin chữ của phòng', 2], ['album của phòng', 2], ['gửi một lần', 2], ['báo Lock', 2],
  ])('%s: lần đọc gộp thứ %i quá hạn câu lệnh một lần ⇒ hỏi lại từng phần, tin vẫn đi đúng một lần', async (kind, nth) => {
    await reset();
    const jobId = await KINDS[kind]();
    const job = await load(jobId);
    const real = world.sb.rpc.bind(world.sb);
    let reads = 0;
    const rpc = vi.spyOn(world.sb, 'rpc').mockImplementation((name, args) => (name === 'zalo_worker_send_facts_v1' && ++reads === nth
      ? Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout', code: '57014' }, status: 500 }) : real(name, args)));
    try { await processOne(job); } finally { rpc.mockRestore(); }
    expect(await outcome(jobId)).toMatch(/^sendMessage[^|]* \| sent \| sent$/);
    expect(world.calls).toHaveLength(1);
    expect(reads).toBe(4);
  });
  it('chỉ lỗi của chính database mới được coi là danh sách phòng hỏng; lỗi cổng mạng là lỗi đọc', async () => {
    const { readSendFacts } = await import('../lib/send-facts.js');
    const ask = async (...answers) => {
      const rpc = vi.fn();
      for (const answer of answers) rpc.mockResolvedValueOnce(answer);
      return [await readSendFacts({ organization_id: ORG }, { account: ACC, rooms: 'always' }, { rpc }), rpc.mock.calls.map(([, args]) => Object.keys(args.p_need))];
    };
    const timedOut = { data: null, error: { message: 'canceling statement due to statement timeout', code: '57014' }, status: 500 };
    const others = { data: { account: null }, error: null, status: 200 }, asked = [['account', 'rooms'], ['account'], ['rooms']];
    expect(await ask(timedOut, others, { data: { rooms: { pages: 1 } }, error: null, status: 200 })).toEqual([{ account: null, rooms: { pages: 1 } }, asked]);
    expect(await ask(timedOut, others, timedOut)).toEqual([{ account: null, rooms: null }, asked]);
    expect(await ask(timedOut, others, { data: null, error: { message: 'x' }, status: 504 })).toEqual([expect.objectContaining({ error: 'x' }), asked]);
    expect(await ask(timedOut, timedOut)).toEqual([expect.objectContaining({ error: expect.any(String) }), asked.slice(0, 2)]);
    for (const [status, code] of [[504, undefined], [429, undefined], [404, 'PGRST202']]) {
      expect(await ask({ data: null, error: { message: 'x', code }, status })).toEqual([expect.objectContaining({ error: 'x' }), [['account', 'rooms']]]);
    }
  });
  it('rớt mạng một nhịp khi đọc thì đọc lại ngay, tin vẫn đi đúng một lần', async () => {
    for (const at of [0, 2]) {
      await reset();
      const jobId = await KINDS['tin chữ của phòng']();
      const job = await load(jobId);
      world.fault = { at, phase: 'before', mode: 'lose' };
      await processOne(job);
      expect(await outcome(jobId)).toBe('sendMessage | sent | sent');
      expect(world.requests.filter(name => name === READ)).toHaveLength(3);
    }
  });
});

describe('zalo_worker_send_facts_v1', () => {
  const read = need => world.sb.rpc('zalo_worker_send_facts_v1', { p_org: ORG, p_need: need });
  it('từ chối khoá lạ, không lặng lẽ bỏ qua', async () => {
    await reset();
    expect((await read({ account: ACC, la: true })).error.code).toBe('22023');
    expect((await read([])).error.code).toBe('22023');
  });
  it('trả cả dòng ngoài công ty kèm organization_id để luật ở JavaScript từ chối đúng lý do', async () => {
    await reset();
    const { data } = await read({ account: FOREIGN_ACC, conversation: FOREIGN_CONV });
    expect(data.account.organization_id).toBe(ORG2);
    expect(data.conversation).toMatchObject({ organization_id: ORG2, account_id: FOREIGN_ACC });
  });
  it('cấu hình: đúng công ty, đúng loại, và chỉ kèm thống kê khi được hỏi', async () => {
    await reset();
    await world.sql(`INSERT INTO zalo_automations(organization_id,kind,enabled,config) VALUES($1,'broadcast_vacant',false,'{"cua":"khac"}'),($1,'auto_reply',false,'{"cua":"khac"}')`, [ORG2]);
    const broadcast = (await read({ automation: { kind: 'broadcast_vacant', stats: true } })).data.automation;
    expect(broadcast).toMatchObject({ enabled: true, config: { recipients: [GROUP] }, stats: { roomLockWatch: [{ id: LOCKED }] } });
    expect((await read({ automation: { kind: 'auto_reply', stats: false } })).data.automation).toEqual({ enabled: true, config: {} });
  });
  it('nhóm và tin đích: đúng nick khi nick khác cũng có mã đó', async () => {
    await reset();
    await world.sql(`INSERT INTO zalo_messages(id,organization_id,account_id,conversation_id,direction,status,zalo_msg_id)
      VALUES($1,$2,$3,$4,'out','sent','m-9'),($5,$2,$6,$7,'in','seen','m-9')`, [id(91), ORG, ACC2, ALIAS, id(92), ACC, GROUP]);
    for (const [account, conversation, message] of [[ACC, GROUP, id(92)], [ACC2, ALIAS, id(91)]]) {
      const { data } = await read({ thread: { account, thread_id: 'g-1' }, target: { account, zalo_msg_id: 'm-9' } });
      expect([data.thread.id, data.target.id, data.target.conversation_id]).toEqual([conversation, message, conversation]);
    }
  });
  it('dừng khẩn cấp của công ty khác không tính', async () => {
    await reset();
    await world.sql(`INSERT INTO zalo_automation_runs(organization_id,kind,mode) VALUES($1,'broadcast_vacant','stopped')`, [ORG2]);
    expect((await read({ oneshot: SHOT })).data.oneshot).toMatchObject({ last_stop: null, row: { status: 'running', recipients: [GROUP] } });
  });
  it('phòng để báo Lock: bỏ phòng đã xoá, tòa đã xoá, tòa ảo; lần báo trước phải cùng đợt và không phải chính tin này', async () => {
    const lock = job => ({ lock: { job, conversation: GROUP, room: LOCKED, like: `room-lock:${LOCKED}:1:%` } });
    const notify = (since, row) => enqueue({ tu_dong: true, automation_request_key: `room-lock:${LOCKED}:${since}:${GROUP}` }, { row });
    await reset();
    expect((await read(lock(id(1)))).data.lock).toEqual({ room: { code: '102', name: null, building_id: BUILDING, building: { name: 'Tòa Sen' } }, already_sent: false });
    for (const [broken, fixed] of [['rooms SET deleted_at = now()', 'rooms SET deleted_at = NULL'], ['buildings SET deleted_at = now()', 'buildings SET deleted_at = NULL'], ['buildings SET is_virtual = true', 'buildings SET is_virtual = false']]) {
      await world.sql(`UPDATE ${broken}`);
      expect((await read(lock(id(1)))).data.lock.room).toBeNull();
      await world.sql(`UPDATE ${fixed}`);
    }
    await notify(2, { status: 'sent' });
    const mine = await notify(1, { status: 'processing', provider_started_at: new Date().toISOString() });
    expect((await read(lock(mine))).data.lock.already_sent).toBe(false);
    expect((await read(lock(id(1)))).data.lock.already_sent).toBe(true);
  });
  it('đợt: chỉ tin trước của đúng đợt trong đúng hội thoại, cũ trước mới sau; kết quả tính mọi hội thoại của đợt', async () => {
    await reset();
    const other = { sale_batch_id: id(72) }, now = Date.now();
    const time = seconds => new Date(now + seconds * 1000).toISOString();
    const done = (seconds, error) => ({ row: { status: error ? 'failed' : 'sent', last_error: error ?? null, processed_at: time(seconds), provider_started_at: time(seconds) } });
    await part('khac-hoi-thoai', {}, { conv: CUSTOMER, age: 90 });
    await part('khac-dot', other, { age: 90 });
    const second = await part('sau', {}, { age: 80, row: { status: 'processing' } });
    const first = await part('truoc', {}, { age: 85 });
    await part('xep-sau-tin-nay', {}, { age: 10 });
    await part('xong-1', {}, { age: 95, ...done(-50, 'fetch failed') });
    await part('xong-2', {}, { conv: CUSTOMER, age: 95, ...done(-40) });
    await part('xong-dot-khac', other, { age: 95, ...done(-30) });
    await world.sql(`INSERT INTO zalo_automation_runs(organization_id,kind,mode,detail) VALUES($1,'broadcast_vacant','failed',$2),($1,'broadcast_vacant','failed',$3)`,
      [ORG, { sale_batch: id(72), auto_halt: true }, { sale_batch: BATCH, ly_do: 'khac' }]);
    const need = { id: BATCH, account: ACC, conversation: GROUP, created_at: time(-60), since: time(-86_400), window: 60, held: true };
    const { batch } = (await read({ batch: need })).data;
    expect(batch.earlier.map(row => row.id)).toEqual([first, second]);
    expect(batch.halted).toBe(false);
    expect(batch.outcomes).toEqual([{ status: 'sent', last_error: null }, { status: 'failed', last_error: 'fetch failed' }]);
    expect(Date.parse(batch.last_provider_started_at)).toBe(now - 50_000);
    expect((await read({ batch: { ...need, window: 1 } })).data.batch.outcomes).toEqual([{ status: 'sent', last_error: null }]);
    expect((await read({ batch: { ...need, id: id(72) } })).data.batch.halted).toBe(true);
  });
  it('các phần của một phòng: đúng hội thoại, xếp trước tin này; tin liên hệ lấy trạng thái xấu nhất của cả lô', async () => {
    await reset();
    const at = { account: ACC, conversation: GROUP }, keys = [`${RUN}:${GROUP}:room:1`, `${RUN}:${GROUP}:room:2`];
    await enqueue({ automation_request_key: keys[0] }, { conv: CUSTOMER, age: 90, row: { status: 'failed' } });
    await enqueue({ automation_request_key: keys[0] }, { age: 90, row: { status: 'sent' } });
    await enqueue({ automation_request_key: keys[1] }, { age: 10 });
    const before = new Date(Date.now() - 60_000).toISOString();
    expect((await read({ parts: { ...at, keys, before } })).data.parts).toEqual(['sent']);
    expect((await read({ parts: { ...at, like: `${RUN}:${GROUP}:room:%` } })).data.parts).toEqual(['queued']);
  });
  it('hỏi quyền nhiều ảnh trong một lệnh, trả lời theo đúng thứ tự', async () => {
    await reset();
    await world.sql(`INSERT INTO storage.objects VALUES('zalo-media',$1),('zalo-media',$2)`, [`${ACC}/a.jpg`, `${FOREIGN_ACC}/b.jpg`]);
    const items = [`${ACC}/thieu.jpg`, `${ACC}/a.jpg`, `${FOREIGN_ACC}/b.jpg`, `${ACC}/a.jpg`].map(path => ({ bucket: 'zalo-media', path }));
    expect((await read({ attachments: { account: ACC, items } })).data.attachments).toEqual([false, true, false, true]);
  });
});
