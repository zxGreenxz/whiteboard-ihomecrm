import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/ctx.js', () => ({ sb: {} }));
const { deliveryNeeds, roomsUnread, validateAutomationDelivery: validate } = await import('../lib/automation-delivery.js');
const { saleContentGuard } = await import('../lib/automation-content-guard.js');
const { chuanHoaBroadcast } = await import('../lib/automation-config.js');
const { lockNoticeOf } = await import('../lib/room-lock-notice.js');

const now = new Date('2026-10-11T12:59:00Z');
const contentGuard = saleContentGuard({ buildings: [], hotline: '', trangSale: null }, chuanHoaBroadcast({}).template);
const job = { account_id: 'a', organization_id: 'o', conversation_id: 'c',
  payload: { tu_dong: true, sale_content_guard: contentGuard }, not_before: now.toISOString() };
/** Dòng dữ liệu mà readSendFacts trả cho deliveryNeeds(job); chỉ đưa ra mục mà tin thật sự hỏi. */
function database({ enabled = true, sale = true, recipients = ['c'], error = null, conversationOrg = 'o', threadType = 'group', shot = null,
  automation = true, stopAt = null, savedAt = null, roomLockWatch = [], roomRow = null, sentBefore = false, groupBuildings = {},
  rooms = { buildings: [], rooms: [], contact: {} } } = {}) {
  if (error) return () => ({ error });
  const all = {
    automation: automation ? { enabled, stats: { roomLockWatch }, config: { recipients, groupBuildings, antiSpam: { allowedHours: { from: '08:00', to: '20:00' } } } } : null,
    conversation: { account_id: 'a', organization_id: conversationOrg, is_sale_partner: sale, thread_type: threadType, thread_id: 'group' },
    lock: { room: roomRow, already_sent: sentBefore }, oneshot: { row: shot, last_stop: stopAt, last_save: savedAt }, rooms,
  };
  return job => Object.fromEntries(Object.keys(deliveryNeeds(job)).map(key => [key, all[key]]));
}
const validateAutomationDelivery = async (job, read, at) => validate(job, read(job), at);
const SALE_PAGE = { rooms: [], buildings: [], pages: 1 };
describe('automation dispatch checks current conditions', () => {
  it('chỉ giao tin của lần lock mới nhất khi phòng mở rồi khóa lại lúc tin cũ còn chờ', async () => {
    const roomRow = { code: '201', building: { name: 'Tòa Sen' } };
    const db = database({ roomLockWatch: [{ id: 'r', since: 200, pending: [] }], roomRow, rooms: SALE_PAGE });
    const notice = lockNoticeOf('o', 'r', roomRow);
    const check = since => validateAutomationDelivery({ ...job, payload: { tu_dong: true, body: notice.body,
      sale_content_guard: notice.contentGuard, automation_request_key: `room-lock:r:${since}:c` } }, db, now);
    expect(await check(200)).toEqual({ ok: true });
    expect(await check(100)).toMatchObject({ ok: false });
  });
  it('chặn tin tổng đã xếp và Lock sai tòa sau khi đổi phạm vi', async () => {
    const roomRow = { code: '201', building_id: 'b1', building: { name: 'Tòa Sen' } };
    const settings = { groupBuildings: { group: 'b2' }, roomLockWatch: [{ id: 'r', since: 200 }], roomRow };
    expect((await validateAutomationDelivery(job, database(settings), now)).ok).toBe(false);
    const notice = lockNoticeOf('o', 'r', roomRow);
    expect((await validateAutomationDelivery({ ...job, payload: { tu_dong: true, body: notice.body,
      sale_content_guard: notice.contentGuard, automation_request_key: 'room-lock:r:200:c' } }, database({ ...settings, rooms: SALE_PAGE }), now)).ok).toBe(false);
  });
  it('chỉ báo Lock vào đúng nhóm mà tin được xếp cho', async () => {
    const lockJob = { ...job, payload: { ...job.payload, automation_request_key: 'room-lock:r:200:c' } };
    const refused = { ok: false, reason: expect.stringContaining('nhóm nhận tin Lock đã đổi') };
    const settings = { roomLockWatch: [{ id: 'r', since: 200 }] };
    expect(await validateAutomationDelivery(lockJob, database({ ...settings, threadType: 'user' }), now)).toMatchObject(refused);
    lockJob.payload.automation_request_key = 'room-lock:r:200:nhom-khac';
    expect(await validateAutomationDelivery(lockJob, database(settings), now)).toMatchObject(refused);
  });
  it('từ chối tin không có thời điểm gửi hợp lệ', async () => {
    expect(await validateAutomationDelivery({ ...job, not_before: 'hỏng' }, database(), now))
      .toMatchObject({ ok: false, reason: expect.stringContaining('thiếu thời điểm gửi hợp lệ') });
  });
  it('leaves manually sent messages outside automation controls', async () => {
    expect(deliveryNeeds({ ...job, payload: {} })).toEqual({});
    expect(await validateAutomationDelivery({ ...job, payload: {} }, () => null, now)).toEqual({ ok: true });
  });
  it('dừng tin Lock cũ nếu một hội thoại khác của cùng nhóm đã gọi Zalo', async () => {
    const db = database({ roomLockWatch: [{ id: 'r', since: 200 }], sentBefore: true });
    const result = await validateAutomationDelivery({ ...job, id: 'current', payload: { tu_dong: true,
      automation_request_key: 'room-lock:r:200:c' } }, db, now);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('nhóm đã có lần gửi Lock') });
  });
  it('permits an eligible recipient before closing time', async () => {
    expect(await validateAutomationDelivery(job, database(), now)).toEqual({ ok: true });
  });
  it.each([
    [{ enabled: false }, 'CANCELLED_AUTOMATION'],
    [{ recipients: [] }, 'CANCELLED_AUTOMATION'],
    [{ error: 'offline' }, 'AUTOMATION_UNVERIFIED'],
    [{ conversationOrg: 'other' }, 'REJECTED_SCOPE'],
  ])('refuses changed or unverifiable state: %j', async (settings, reason) => {
    expect(await validateAutomationDelivery(job, database(settings), now))
      .toMatchObject({ ok: false, reason: expect.stringContaining(reason) });
  });
  it('refuses backlog after the configured window and on the following day', async () => {
    for (const time of ['2026-10-11T13:01:00Z', '2026-10-12T01:00:00Z']) {
      expect(await validateAutomationDelivery(job, database(), new Date(time)))
        .toMatchObject({ ok: false, reason: expect.stringContaining('EXPIRED_AUTOMATION') });
    }
  });
  it('chỉ hỏi danh sách phòng khi cần, và nhận ra lần đọc còn thiếu danh sách đó', () => {
    expect(deliveryNeeds(job)).toMatchObject({ rooms: 'always' });
    expect(deliveryNeeds(job, false)).not.toHaveProperty('rooms');
    for (const facts of [{}, { rooms: { skipped: true } }]) expect(roomsUnread(job, facts)).toBe(true);
    expect(roomsUnread(job, { rooms: null })).toBe(false);
    const stale = { ...job, payload: { tu_dong: true } }; // tin cũ thiếu phiên bản nội dung: từ chối, khỏi đọc phòng
    expect(roomsUnread(stale, {})).toBe(false);
  });
  it('refuses future jobs even inside the window', async () => {
    expect(await validateAutomationDelivery({ ...job, not_before: '2026-10-11T13:00:00Z' }, database(), now))
      .toMatchObject({ ok: false, reason: expect.stringContaining('NOT_DUE') });
  });
  it('rechecks the sale flag for auto-reply without imposing broadcast recipients', async () => {
    const reply = { ...job, payload: { tu_dong: true, auto_reply: true } };
    expect(await validateAutomationDelivery(reply, database({ sale: false }), now)).toMatchObject({ ok: false });
    expect(await validateAutomationDelivery(reply, database({ recipients: [] }), now)).toEqual({ ok: true });
  });

  describe('one-shot (gửi ngay / hẹn giờ một lần)', () => {
    const shotJob = { ...job, payload: { ...job.payload, oneshot_id: '00000000-0000-4000-8000-000000000001' } };
    const shot = (over = {}) => ({ organization_id: 'o', status: 'running', recipients: ['c'], ...over });
    it('is its own authority: schedule off, no row, or recipient outside config.recipients still pass', async () => {
      for (const settings of [{ enabled: false }, { recipients: [] }, { automation: false }]) {
        expect(await validateAutomationDelivery(shotJob, database({ ...settings, shot: shot() }), now)).toEqual({ ok: true });
      }
      expect(await validateAutomationDelivery(shotJob, database({ shot: shot({ status: 'done' }) }), now)).toEqual({ ok: true });
    });
    it.each([
      [{ shot: shot({ status: 'cancelled' }) }, 'CANCELLED_AUTOMATION'],
      [{ shot: shot({ status: 'queued' }) }, 'CANCELLED_AUTOMATION'],
      [{ shot: shot({ recipients: ['other'] }) }, 'CANCELLED_AUTOMATION'],
      [{ shot: shot(), threadType: 'user' }, 'CANCELLED_AUTOMATION'],
      [{ shot: shot(), sale: false }, 'CANCELLED_AUTOMATION'],
      [{ shot: shot({ organization_id: 'other' }) }, 'REJECTED_SCOPE'],
      [{ shot: null }, 'REJECTED_SCOPE'],
      [{ shot: shot(), error: 'offline' }, 'AUTOMATION_UNVERIFIED'],
    ])('refuses a cancelled, foreign or no-longer-sale-group one-shot: %j', async (settings, reason) => {
      expect(await validateAutomationDelivery(shotJob, database(settings), now))
        .toMatchObject({ ok: false, reason: expect.stringContaining(reason) });
    });
    it('P2.1: emergency stop blocks a one-shot job created before the latest stop, and while the stop is not lifted', async () => {
      const at = { ...shotJob, created_at: '2026-10-11T12:00:00Z' };
      const done = shot({ status: 'done' });
      expect(await validateAutomationDelivery(at, database({ shot: done, stopAt: '2026-10-11T12:30:00Z', savedAt: '2026-10-11T12:40:00Z' }), now))
        .toMatchObject({ ok: false, reason: expect.stringContaining('trước lần dừng khẩn cấp') });
      expect(await validateAutomationDelivery(at, database({ shot: done, stopAt: '2026-10-11T11:00:00Z', savedAt: '2026-10-11T10:00:00Z' }), now))
        .toMatchObject({ ok: false, reason: expect.stringContaining('đang dừng khẩn cấp') });
      expect(await validateAutomationDelivery(at, database({ shot: done, stopAt: '2026-10-11T11:00:00Z', savedAt: null }), now))
        .toMatchObject({ ok: false, reason: expect.stringContaining('đang dừng khẩn cấp') });
      expect(await validateAutomationDelivery(at, database({ shot: done, error: 'offline' }), now))
        .toMatchObject({ ok: false, reason: expect.stringContaining('AUTOMATION_UNVERIFIED') });
      // Lifted by a later save/toggle of either automation row: a newer job may send.
      expect(await validateAutomationDelivery(at, database({ shot: done, stopAt: '2026-10-11T11:00:00Z',
        savedAt: '2026-10-11T11:30:00Z' }), now)).toEqual({ ok: true });
    });
    it('keeps hours/day/due checks for one-shots', async () => {
      expect(await validateAutomationDelivery(shotJob, database({ shot: shot() }), new Date('2026-10-11T13:01:00Z')))
        .toMatchObject({ ok: false, reason: expect.stringContaining('EXPIRED_AUTOMATION') });
      expect(await validateAutomationDelivery({ ...shotJob, not_before: '2026-10-11T13:00:00Z' }, database({ shot: shot() }), now))
        .toMatchObject({ ok: false, reason: expect.stringContaining('NOT_DUE') });
    });
  });
});
