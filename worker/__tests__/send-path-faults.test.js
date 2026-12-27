// Cắt mạng và giết worker ở TỪNG lệnh database, từng lần tải ảnh và từng lần gọi Zalo, trước và sau khi bước đó
// có hiệu lực. Dù hỏng ở đâu, Zalo nhận mỗi nội dung tối đa một lần và không tin nào kẹt lại.
import { describe, expect, it } from 'vitest';
import { KINDS, ROOM, deliveries, drain, load, part, processOne, reset, survive, useSendWorld, world } from './helpers/send-scenarios.js';

useSendWorld();

const FAULTS = [['mất một lệnh', 'lose'], ['mất mạng từ bước này', 'outage'], ['worker chết', 'die']];

describe('đứt mạng hoặc worker chết ở từng bước', () => {
  it.each(['tin người gõ', 'ảnh người gõ', 'tin chữ của phòng', 'album của phòng', 'album có video', 'link cuối đợt', 'gửi một lần', 'báo Lock', 'tự trả lời', 'chuyển tiếp hai ảnh', 'thu hồi']
    .flatMap(kind => FAULTS.map(([label, mode]) => [kind, label, mode])))('%s, %s: Zalo nhận mỗi nội dung tối đa một lần', async (kind, _label, mode) => {
    const prepare = async () => { await reset(); const jobId = await KINDS[kind](); return [jobId, await load(jobId)]; };
    const [, healthy] = await prepare();
    await processOne(healthy);
    const total = world.steps.length;
    expect(deliveries().length).toBeGreaterThan(0);
    for (let at = 0; at < total; at++) {
      for (const phase of ['before', 'after']) {
        const [jobId, job] = await prepare();
        await survive(() => processOne(job), { at, phase, mode });
        const where = `${mode} ở bước ${at} (${phase})`;
        const [row] = await world.sql('SELECT status, last_error, provider_started_at FROM zalo_send_queue WHERE id = $1', [jobId]);
        const sent = deliveries().map(call => call.method);
        expect(new Set(sent).size, `${where}: ${sent}`).toBe(sent.length);
        expect(['sent', 'failed'], where).toContain(row.status);
        if (row.status === 'sent') expect(sent.length, where).toBe(kind === 'album có video' ? 2 : 1);
        // Đã gọi Zalo mà chưa chắc kết quả thì dừng lại để đối soát.
        else if (sent.length) expect(row.last_error, where).toMatch(/UNKNOWN_EFFECT/);
      }
    }
  }, 180_000);

  it.each(FAULTS)('cả đợt của một nhóm, %s: đúng thứ tự chữ, album, vạch ngăn, liên hệ và không phần nào ra hai lần', async (_label, mode) => {
    const prepare = async () => {
      await reset();
      for (const [name, options] of [[`room:${ROOM}`], [`room:${ROOM}:album`, { images: 2 }], [`room:${ROOM}:divider`], ['contact']].map(([name, more], i) => [name, { ...more, age: 60 - i }])) {
        await part(name, options.images ? { body: '' } : {}, options);
      }
      world.steps.length = 0;
    };
    const order = () => deliveries().map(call => call.args[0].attachments ? `room:${ROOM}:album` : call.args[0].msg.replace('nội dung ', ''));
    const all = [`room:${ROOM}`, `room:${ROOM}:album`, `room:${ROOM}:divider`, 'contact'];
    await prepare();
    await drain();
    expect(order()).toEqual(all);
    const total = world.steps.length;
    for (let at = 0; at < total; at++) {
      for (const phase of ['before', 'after']) {
        await prepare();
        await survive(drain, { at, phase, mode });
        const got = order();
        expect(got, `${mode} ở bước ${at} (${phase})`).toEqual(all.filter(name => got.includes(name)));
        const [{ n }] = await world.sql(`SELECT count(*)::int n FROM zalo_send_queue WHERE status IN ('queued', 'processing')`);
        expect(n, `còn tin treo: ${mode} ở bước ${at} (${phase})`).toBe(0);
      }
    }
  }, 180_000);
});
