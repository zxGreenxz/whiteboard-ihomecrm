import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/outbound-presence.json', () => ({ default: { enabled: true } }));
import { finishObsoletePresence, nextSessionWait, wakeSessionJobs } from '../lib/queue-session.js';

const now = Date.parse('2026-12-01T12:00:00Z');
const job = (action, age = 0) => ({
  id: 'old', organization_id: 'org', account_id: 'account', conversation_id: 'thread',
  message_id: null, payload: { action }, created_at: new Date(now - age).toISOString(),
});

function database(latestId = 'old') {
  const query = {};
  for (const method of ['select', 'update', 'eq', 'is', 'in', 'gte', 'order', 'limit', 'like']) {
    query[method] = vi.fn(() => query);
  }
  query.maybeSingle = vi.fn(async () => ({ data: { id: latestId }, error: null }));
  return { query, from: vi.fn(() => query) };
}

describe('tín hiệu hội thoại và phiên chờ', () => {
  it.each([['typing', 10_000], ['seen', 300_000]])('hết hạn %s đúng ở ranh giới, cả với hàng cũ', async (action, ttl) => {
    const db = database();
    expect(await finishObsoletePresence(db, job(action, ttl - 1), now)).toBe(false);
    expect(await finishObsoletePresence(db, job(action, ttl), now)).toBe(true);
    expect(db.query.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', last_error: 'PRESENCE_EXPIRED' }));
    expect(db.query.eq).toHaveBeenCalledWith('status', 'queued');
    expect(db.query.is).toHaveBeenCalledWith('provider_started_at', null);
  });

  it('giữ mốc xem mới nhất của đúng hội thoại, tài khoản và tổ chức', async () => {
    const db = database('newer');
    expect(await finishObsoletePresence(db, job('seen', 1000), now)).toBe(true);
    for (const pair of [['account_id', 'account'], ['organization_id', 'org'], ['conversation_id', 'thread'], ['payload->>action', 'seen']]) {
      expect(db.query.eq).toHaveBeenCalledWith(...pair);
    }
    expect(db.query.update).toHaveBeenCalledWith(expect.objectContaining({ last_error: 'PRESENCE_SUPERSEDED' }));
    expect(await finishObsoletePresence(database(), job('seen'), now)).toBe(false);
  });

  it('tin có nội dung giữ nguyên qua nhiều lần chờ và sau khởi động lại', async () => {
    let row = { ...job(undefined, 100_000_000), message_id: 'message' };
    const db = database();
    expect(await finishObsoletePresence(db, row, now)).toBe(false);
    expect(db.from).not.toHaveBeenCalled();
    for (const seconds of [15, 30, 60, 120, 240, 300, 300]) {
      const patch = nextSessionWait(row, now);
      expect(Date.parse(patch.not_before) - now).toBe(seconds * 1000);
      expect(patch).not.toHaveProperty('attempts');
      row = { ...row, ...patch };
    }
    expect(Date.parse(nextSessionWait(job('typing', 9000), now).not_before)).toBe(now + 1000);
  });

  it('chỉ đánh thức tác vụ từng đến hạn, chưa gửi của đúng tài khoản', () => {
    const db = database();
    wakeSessionJobs(db, 'account', 'org');
    expect(db.query.eq.mock.calls).toEqual([['channel', 'personal'], ['account_id', 'account'], ['organization_id', 'org'], ['status', 'queued']]);
    expect(db.query.like).toHaveBeenCalledWith('last_error', 'WAITING\\_SESSION:%');
    expect(db.query.is).toHaveBeenCalledWith('provider_started_at', null);
    expect(db.query.update).toHaveBeenCalledWith({ not_before: null, last_error: null });
  });
});
