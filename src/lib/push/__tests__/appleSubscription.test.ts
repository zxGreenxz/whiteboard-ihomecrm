// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { enableApplePush, disableApplePush, refreshApplePush } from '../appleSubscription';

const io = vi.hoisted(() => ({ actor: vi.fn(), db: vi.fn(), post: vi.fn(), invoke: vi.fn() }));
vi.mock('@/lib/authSession', () => ({ getSessionUserId: io.actor }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: io.invoke }, from: () => {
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
const record = { deviceId: id, userId, proof: 'ab'.repeat(32) };
const digest = createHash('sha256').update(record.proof).digest('hex');
const row = { id, user_id: userId, endpoint, auth: digest, is_active: true, revoked_at: null };

beforeEach(() => {
  vi.resetAllMocks();
  io.actor.mockResolvedValue(userId);
  vi.stubGlobal('crypto', webcrypto);
  const replies: Record<string, unknown> = { installation: id, generation: '0', binding: record, bind: record, request: 'granted', permission: 'granted', optedIn: true, register: 'abcdef', unregister: true };
  io.post.mockImplementation(async ({ action }) => replies[action]);
  vi.stubGlobal('webkit', { messageHandlers: { ihomePublicPush: { postMessage: io.post } } });
});
afterEach(() => vi.unstubAllGlobals());

it('bật chủ động lưu đăng ký theo đúng bản cài, tài khoản và công ty', async () => {
  io.db.mockImplementation(async (mode, _filters, input) => ({ data: mode === 'insert' ? input : null, error: null }));
  await expect(enableApplePush('org-a')).resolves.toBe('granted');
  expect(io.db).toHaveBeenCalledWith('insert', {}, expect.objectContaining({ ...row, organization_id: 'org-a', p256dh: '' }));
});

it('xoay token dưới cùng ID mà không tự bật lại máy đã bị gỡ đồng thời', async () => {
  io.db.mockImplementation(async mode => ({ data: mode === 'select' ? { ...row, endpoint: endpoint + '00' } : row, error: null }));
  await expect(refreshApplePush('org-b')).resolves.toBe('saved');
  expect(io.db).toHaveBeenCalledWith('update', { id, user_id: userId, revoked_at: null },
    { endpoint, auth: digest, is_active: true, revoked_at: null });
});

it('đăng ký lại cùng token sau khi Apple đã prune thiết bị', async () => {
  io.db.mockImplementation(async mode => ({ data: mode === 'select' ? { ...row, is_active: false } : row, error: null }));
  await expect(refreshApplePush('org-a')).resolves.toBe('saved');
  expect(io.db).toHaveBeenCalledWith('update', { id, user_id: userId, revoked_at: null }, expect.objectContaining({ is_active: true }));
});

it('lượt refresh đang chờ server không đăng ký lại APNs sau khi native đã dừng phiên', async () => {
  let finishRead!: (value: unknown) => void;
  io.db.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  const respond = io.post.getMockImplementation()!;
  let generation = '0';
  io.post.mockImplementation(async request => {
    if (request.action === 'generation') return generation;
    if (request.action === 'register' && request.generation !== generation) throw new Error('Phiên đăng ký đã thay đổi');
    return respond(request);
  });
  const pending = refreshApplePush('org-a');
  await vi.waitFor(() => expect(io.db).toHaveBeenCalled());
  generation = '1';
  finishRead({ data: row, error: null });
  await expect(pending).rejects.toThrow('Phiên đăng ký đã thay đổi');
  expect(io.post).toHaveBeenCalledWith({ action: 'register', generation: '0' });
  expect(io.db).toHaveBeenCalledTimes(1);
});

it.each([true, false])('đổi tài khoản sau logout offline chỉ đăng ký với Apple sau biên nhận gỡ đúng dòng (%s)', async released => {
  const old = { ...record, userId: '33333333-3333-4333-8333-333333333333' };
  const replies: Record<string, unknown> = { installation: id, generation: '0', request: 'granted', binding: old, bind: record, register: 'abcdef', unregister: true };
  io.post.mockImplementation(async ({ action }) => replies[action]);
  io.db.mockImplementation(async (mode, _filters, input) => ({ data: mode === 'insert' ? input : null, error: null }));
  io.invoke.mockResolvedValue({ data: { id, user_id: old.userId, released }, error: null });
  const result = enableApplePush('org-b');
  if (released) {
    await expect(result).resolves.toBe('granted');
    const tokenCall = io.post.mock.calls.findIndex(([request]) => request.action === 'register');
    expect(io.invoke.mock.invocationCallOrder[0]).toBeLessThan(io.post.mock.invocationCallOrder[tokenCall]!);
  } else {
    await expect(result).rejects.toThrow();
    expect(io.post).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'register' }));
  }
  expect(io.invoke).toHaveBeenCalledWith('send-push', { body: { operation: 'release-ios-binding', binding: old } });
});

it.each([[null, 'no-subscription'], [{ ...row, is_active: false, revoked_at: '2026-12-01' }, 'revoked']])(
  'đối chiếu không xin quyền hoặc đăng ký lại nếu chưa bật hoặc đã gỡ', async (stored, outcome) => {
    io.db.mockResolvedValue({ data: stored, error: null });
    await expect(refreshApplePush('org-a')).resolves.toBe(outcome);
    expect(io.post).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'register' }));
    expect(io.post).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'request' }));
  });

it('iPhone ngừng nhận khi việc xác nhận đăng ký máy chủ thất bại', async () => {
  io.db.mockResolvedValue({ data: null, error: new Error('write failed') });
  await expect(enableApplePush('org-a')).rejects.toThrow();
  expect(io.post).toHaveBeenCalledWith({ action: 'unregister', generation: '0' });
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
  expect(io.post).toHaveBeenCalledWith({ action: 'unregister', generation: '0' });
});
