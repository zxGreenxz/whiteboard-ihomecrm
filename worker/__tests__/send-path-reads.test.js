// Số lệnh database cho mỗi tin, và cách xử lý khi lệnh đọc gộp hỏng.
import { describe, expect, it, vi } from 'vitest';
import { ACC, FOREIGN_ACC, FOREIGN_CONV, KINDS, ORG, ORG2, ROOM, drain, id, load, outcome, part, processOne, reset, sentPart, useSendWorld, world } from './helpers/send-scenarios.js';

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
  it('hỏi quyền nhiều ảnh trong một lệnh, trả lời theo đúng thứ tự', async () => {
    await reset();
    await world.sql(`INSERT INTO storage.objects VALUES('zalo-media',$1),('zalo-media',$2)`, [`${ACC}/a.jpg`, `${FOREIGN_ACC}/b.jpg`]);
    const items = [`${ACC}/thieu.jpg`, `${ACC}/a.jpg`, `${FOREIGN_ACC}/b.jpg`, `${ACC}/a.jpg`].map(path => ({ bucket: 'zalo-media', path }));
    expect((await read({ attachments: { account: ACC, items } })).data.attachments).toEqual([false, true, false, true]);
  });
});
