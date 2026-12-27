import { beforeEach, expect, it, vi } from 'vitest';
import { syncAccountGroups, syncDirectory } from '../lib/inbound.js';
import { syncAccountLabels } from '../lib/label-sync.js';
import { sessions } from '../lib/ctx.js';

vi.mock('../lib/lease.js', () => ({ isLeaseActive: () => true }));
vi.mock('../lib/label-sync.js', async importOriginal => ({
  ...await importOriginal(),
  syncAccountLabels: vi.fn(async () => ({ label_count: 2, tagged_count: 3, missing_count: 0 })),
}));

const { upsert, rpc } = vi.hoisted(() => ({ upsert: vi.fn(), rpc: vi.fn() }));
vi.mock('zca-js', () => ({ ThreadType: { User: 0, Group: 1 } }));
vi.mock('../lib/ctx.js', () => ({
  sessions: new Map(), orgOf: () => 'org', log: vi.fn(),
  chunk: (rows, n) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(n * i, n * (i + 1))),
  sb: { rpc, from: table => { expect(table).toBe('zalo_conversations'); return { upsert }; } },
}));
vi.mock('../lib/auto-reply.js', () => ({ xuLyTinDen: vi.fn() }));

beforeEach(() => {
  sessions.clear();
  rpc.mockReset();
  vi.mocked(syncAccountLabels).mockClear();
  upsert.mockReset().mockImplementation(rows => ({
    select: async () => ({ data: rows.map(row => ({ id: 'conv-' + row.thread_id, thread_id: row.thread_id })) }),
  }));
});

it('waits for both directory writes before fetching labels and blocks cross-org requests', async () => {
  const api = {
    getAllFriends: vi.fn(async () => [{ userId: '123' }]),
    getLabels: vi.fn(async () => ({ labelData: [] })),
    getAllGroups: async () => ({ gridVerMap: { g1: 1 } }),
    getGroupInfo: async () => ({ gridInfoMap: { g1: { name: 'Nhóm 1' } } }),
  };
  const session = { api, ownerId: 'owner' };
  await expect(syncDirectory(session, 'nick-a', 'owner', 'other')).rejects.toThrow('Sai công ty');
  await expect(syncDirectory(session, 'nick-a', 'owner', 'org')).rejects.toThrow('stale_session');
  sessions.set('nick-a', session);
  expect(api.getAllFriends).not.toHaveBeenCalled();
  const friends = Promise.withResolvers();
  const groups = Promise.withResolvers();
  upsert.mockImplementation(rows => rows[0].thread_type === 'group' ? { select: () => groups.promise } : friends.promise);
  const result = syncDirectory(session, 'nick-a', 'owner', 'org');
  await vi.waitFor(() => expect(upsert).toHaveBeenCalledTimes(2));
  expect(syncAccountLabels).not.toHaveBeenCalled();
  groups.resolve({ data: [{ id: '1' }] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(syncAccountLabels).not.toHaveBeenCalled();
  friends.resolve({ error: null });
  await expect(result).resolves.toMatchObject({ group_count: 1, label_count: 2 });
  expect(syncAccountLabels).toHaveBeenCalledOnce();
  upsert.mockImplementation(rows => rows[0].thread_type === 'group' ? { select: () => groups.promise } : { error: {} });
  await expect(syncDirectory(session, 'nick-a', 'owner', 'org')).rejects.toThrow('danh bạ');
  expect(syncAccountLabels).toHaveBeenCalledOnce();
});

it.each([true, false])('đồng bộ danh bạ và phòng cùng lần đọc nhãn, onLogin=%s', async onLogin => {
  const api = {
    getAllFriends: async () => [],
    getAllGroups: async () => ({ gridVerMap: {} }),
    getLabels: vi.fn(async () => ({ labelData: [{ id: 8, text: '123QA', conversations: ['1'] }] })),
    getAliasList: vi.fn(async () => ({ items: [{ userId: '1', alias: 'An - 201 - 123QA' }] })),
  };
  const session = { api, ownerId: 'owner', ownId: '7', nextRoomCheck: Infinity };
  sessions.set('nick-a', session);
  const alias = vi.fn((...args) => api.getAliasList(...args));
  const proxy = new Proxy(api, { get: (target, key) => key === 'getAliasList' ? alias : target[key] });
  rpc.mockImplementation((name, args) => name === 'zalo_backfill_crm_links' ? { data: 0 } : {
    abortSignal: async () => ({ data: args.p_rows ? { matched: 1 } : { binding: 'current' } }),
  });
  await expect(syncDirectory(session, 'nick-a', 'owner', 'org', onLogin ? { onLogin } : { api: proxy })).resolves.toEqual({
    group_count: 0, label_count: 2, tagged_count: 3, missing_count: 0,
  });
  expect(api.getLabels).toHaveBeenCalledOnce();
  expect(alias).toHaveBeenCalledTimes(onLogin ? 0 : 1);
  expect(session.labelStamp).toBeTruthy();
  expect(syncAccountLabels).toHaveBeenCalledOnce();
  expect(rpc).toHaveBeenLastCalledWith('work_ai_zalo_contacts_v1', expect.objectContaining({
    p_binding: 'current', p_account: 'nick-a', p_uid: '7',
    p_rows: [expect.objectContaining({ thread:'1', label:8, building:'123QA', room:'201' })],
  }));
});

it('rejects a replaced session before a queued directory refresh even if the same API is reused', async () => {
  const api = { getAllFriends: vi.fn(), getAllGroups: vi.fn() };
  const session = { api, ownerId: 'owner' };
  sessions.set('nick-a', session);
  const request = syncDirectory(session, 'nick-a', 'owner', 'org', { api: new Proxy(api, {}) });
  sessions.set('nick-a', { ...session });
  await expect(request).rejects.toThrow('stale_session');
  expect(api.getAllFriends).not.toHaveBeenCalled();
  expect(api.getAllGroups).not.toHaveBeenCalled();
});

it('imports every group in batches for this account without a conversation or message', async () => {
  const ids = Array.from({ length: 123 }, (_, i) => String(i + 1));
  const api = {
    getAllGroups: async () => ({ gridVerMap: Object.fromEntries(ids.map(id => [id, 1])) }),
    getGroupInfo: vi.fn(async batch => ({ gridInfoMap: Object.fromEntries(batch.map(id => [id, { groupId: id, name: 'Nhóm ' + id }])) })),
  };
  await expect(syncAccountGroups(api, 'nick-a', 'owner', 'org')).resolves.toBe(123);
  expect(api.getGroupInfo.mock.calls.map(([batch]) => batch.length)).toEqual([50, 50, 23]);
  expect(upsert.mock.calls.flatMap(([rows]) => rows.map(row => row.thread_id))).toEqual(ids);
  for (const [rows, options] of upsert.mock.calls) {
    expect(options.onConflict).toBe('account_id,thread_id');
    for (const row of rows) {
      expect(row).toMatchObject({ organization_id: 'org', account_id: 'nick-a', user_id: 'owner', thread_type: 'group' });
      expect(row).not.toHaveProperty('last_message_at');
      expect(row).not.toHaveProperty('is_sale_partner');
    }
  }
});

it('reports a partial listing or failed write instead of a completed sync', async () => {
  const api = {
    getAllGroups: async () => ({ gridVerMap: { g1: 1, g2: 1 } }),
    getGroupInfo: async () => ({ gridInfoMap: { g1: { name: 'Nhóm 1' } } }),
  };
  await expect(syncAccountGroups(api, 'nick-a', 'owner', 'org')).rejects.toThrow('1/2 nhóm');
  upsert.mockReturnValue({ select: async () => ({ error: { message: 'offline' } }) });
  await expect(syncAccountGroups(api, 'nick-a', 'owner', 'org')).rejects.toThrow('offline');
  await expect(syncAccountGroups({ getAllGroups: async () => ({}) }, 'nick-a', 'owner', 'org')).rejects.toThrow('Zalo chưa trả về');
  await expect(syncAccountGroups({ getAllGroups: async () => ({ gridVerMap: {} }) }, 'nick-a', 'owner', 'org')).resolves.toBe(0);
});

it('keeps loading later batches when Zalo temporarily fails a batch', async () => {
  const ids = Array.from({ length: 51 }, (_, i) => String(i + 1));
  const api = {
    getAllGroups: async () => ({ gridVerMap: Object.fromEntries(ids.map(id => [id, 1])) }),
    getGroupInfo: vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ gridInfoMap: { 51: { name: 'Last group' } } }),
  };
  await expect(syncAccountGroups(api, 'nick-a', 'owner', 'org')).rejects.toThrow('1/51 nhóm');
  expect(upsert.mock.calls[0][0][0].thread_id).toBe('51');
});
