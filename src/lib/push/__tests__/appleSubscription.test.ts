// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enableApplePush, disableApplePush, refreshApplePush } from '../appleSubscription';

const io = vi.hoisted(() => ({ actor: vi.fn(), db: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/authSession', () => ({ getSessionUserId: io.actor }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => {
  const filters: Record<string, unknown> = {};
  let mode = 'select';
  let input: unknown;
  const execute = () => io.db(mode, filters, input);
  const query = {
    eq: (field: string, value: unknown) => { filters[field] = value; return query; },
    is: (field: string, value: unknown) => { filters[field] = value; return query; },
    select: () => query,
    insert: (row: unknown) => { mode = 'insert'; input = row; return query; },
    update: (row: unknown) => { mode = 'update'; input = row; return query; },
    delete: () => { mode = 'delete'; return query; },
    maybeSingle: execute, single: execute,
    then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => execute().then(resolve, reject),
  };
  return query;
} } }));

const id = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const endpoint = 'apns://com.ihomecrm.mobile/abcdef';
const row = { id, user_id: userId, endpoint, is_active: true, revoked_at: null };

beforeEach(() => {
  vi.resetAllMocks();
  io.actor.mockResolvedValue(userId);
  const replies: Record<string, unknown> = { installation: id, request: 'granted', permission: 'granted', optedIn: true, register: 'abcdef', unregister: true };
  io.post.mockImplementation(async ({ action }) => replies[action]);
  vi.stubGlobal('webkit', { messageHandlers: { ihomePublicPush: { postMessage: io.post } } });
});
afterEach(() => vi.unstubAllGlobals());

it('bật chủ động lưu đăng ký theo đúng bản cài, tài khoản và công ty', async () => {
  io.db.mockImplementation(async (mode, _filters, input) => ({ data: mode === 'insert' ? input : null, error: null }));
  await expect(enableApplePush('org-a')).resolves.toBe('granted');
  expect(io.db).toHaveBeenCalledWith('insert', {}, expect.objectContaining({ ...row, organization_id: 'org-a', auth: '', p256dh: '' }));
});

it('xoay token dưới cùng ID mà không tự bật lại máy đã bị gỡ đồng thời', async () => {
  io.db.mockImplementation(async mode => ({ data: mode === 'select' ? { ...row, endpoint: endpoint + '00' } : row, error: null }));
  await expect(refreshApplePush('org-b')).resolves.toBe('saved');
  expect(io.db).toHaveBeenCalledWith('update', { id, user_id: userId, revoked_at: null },
    { endpoint, is_active: true, revoked_at: null });
});

it.each([[null, 'no-subscription'], [{ ...row, is_active: false, revoked_at: '2026-12-01' }, 'revoked']])(
  'đối chiếu không xin quyền hoặc đăng ký lại nếu chưa bật hoặc đã gỡ', async (stored, outcome) => {
    io.db.mockResolvedValue({ data: stored, error: null });
    await expect(refreshApplePush('org-a')).resolves.toBe(outcome);
    expect(io.post).not.toHaveBeenCalledWith({ action: 'register' });
    expect(io.post).not.toHaveBeenCalledWith({ action: 'request' });
  });

it('iPhone ngừng nhận khi việc xác nhận đăng ký máy chủ thất bại', async () => {
  io.db.mockResolvedValue({ data: null, error: new Error('write failed') });
  await expect(enableApplePush('org-a')).rejects.toThrow();
  expect(io.post).toHaveBeenCalledWith({ action: 'unregister' });
});

it('đăng xuất dừng push trước cả truy vấn phiên và chỉ gỡ dòng của chính tài khoản', async () => {
  io.db.mockResolvedValue({ data: [{ id, user_id: userId }], error: null });
  await expect(disableApplePush()).resolves.toBe('disabled');
  expect(io.post.mock.calls[0]).toEqual([{ action: 'unregister' }]);
  expect(io.db).toHaveBeenCalledWith('delete', { id, user_id: userId }, undefined);
});

it('không gắn token cho tài khoản mới nếu đổi phiên trong lúc iOS hỏi quyền', async () => {
  io.actor.mockResolvedValueOnce(userId).mockResolvedValue(id);
  await expect(enableApplePush('org-a')).rejects.toThrow('Phiên đăng nhập đã thay đổi');
  expect(io.db).not.toHaveBeenCalled();
  expect(io.post).toHaveBeenCalledWith({ action: 'unregister' });
});
