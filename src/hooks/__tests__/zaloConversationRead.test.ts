import { afterEach, expect, it, vi } from 'vitest';
import type { ZaloConversation, ZaloLabel } from '@/components/chat-zalo/types';
const mock = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], cap: 1000, select: vi.fn(), afterPage: vi.fn() }));
afterEach(() => { mock.cap = 1000; });
vi.mock('@tanstack/react-query', () => ({ useQuery: (query: unknown) => query }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ organization: { id: 'org-a' } }) }));
vi.mock('@/integrations/supabase/client', () => {
  const from = () => {
    const sort: string[] = [];
    let after = '';
    let scope = '';
    const filters: ((row: Record<string, unknown>) => boolean)[] = [];
    const q = {
      select: (columns: string) => { mock.select(columns); return q; },
      eq: (key: string, value: string) => {
        filters.push(row => key === 'organization_id' ? (row[key] ?? 'org-a') === value : row[key] === value);
        return q;
      },
      in: (key: string, values: string[]) => { filters.push(row => values.includes(String(row[key]))); return q; },
      order: (key: string) => { sort.push(key); return q; },
      gt: (_key: string, id: string) => { after = id; return q; },
      or: (expression: string) => { scope = expression; return q; },
      range: (start: number, end: number) => {
        const limitId = scope.match(/id\.lte\.([^,)]+)/)?.[1];
        const sorted = mock.rows.filter(row => filters.every(matches => matches(row)) && String(row.id) > after && (!limitId || row.last_message_at || String(row.id) <= limitId)).sort((a, b) => {
          const time = sort[0] === 'last_message_at' ? String(b.last_message_at ?? '').localeCompare(String(a.last_message_at ?? '')) : 0;
          return time || String(a.id).localeCompare(String(b.id));
        });
        const data = sorted.slice(start, Math.min(start + mock.cap, end + 1)).map(row => ({ ...row }));
        if (data.length === 1000) mock.afterPage();
        return Promise.resolve({ data, count: sorted.length, error: null });
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: mock.rows, error: null })),
    };
    return q;
  };
  return { supabase: { from } };
});
import { useZaloConversations, useZaloGroupDirectory, useZaloLabels } from '../useZaloChat';

it('includes archived personal threads when viewing one large account, within its organization', async () => {
  mock.rows = [
    { id: 'private', thread_type: 'user', account_id: 'a' },
    { id: 'other', thread_type: 'user', account_id: 'b' },
    { id: 'other-org', organization_id: 'org-b', thread_type: 'user', account_id: 'a' },
  ];
  const query = useZaloGroupDirectory(['a'], true, true) as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  expect((await query.queryFn()).map(c => c.id)).toEqual(['private']);
});

it('keeps equal label IDs from separate accounts instead of deduplicating them together', async () => {
  mock.cap = 1;
  mock.rows = [{ account_id: 'account-a', label_id: 7, name: 'Sale A' }, { account_id: 'account-b', label_id: 7, name: 'Sale B' }];
  const query = useZaloLabels() as unknown as { queryFn: () => Promise<ZaloLabel[]> };
  await expect(query.queryFn()).resolves.toEqual(expect.arrayContaining([
    expect.objectContaining({ accountId: 'account-a', labelId: 7, name: 'Sale A' }),
    expect.objectContaining({ accountId: 'account-b', labelId: 7, name: 'Sale B' }),
  ]));
  expect(mock.select).toHaveBeenCalledWith(expect.stringContaining('account_id'));
});

it('đọc đủ nhiều nick khi trần PostgREST thấp, bỏ tên gợi nhớ đã mất thẻ hoặc của nhóm', async () => {
  mock.cap = 2;
  const tagged = { account_id: 'a', peer_name: 'Tên gốc', thread_type: 'user', label_ids: [7], work_alias: 'Tên lưu - 103 - Tòa A', work_building: 'Tòa A' };
  mock.rows = [
    { ...tagged, id: '1' },
    { ...tagged, id: '2', account_id: 'b', work_alias: null },
    { ...tagged, id: '3', label_ids: [] },
    { ...tagged, id: '4', label_ids: [7, 8] },
    { ...tagged, id: '5', thread_type: 'group' },
    { ...tagged, id: '6', organization_id: 'org-b' },
    { ...tagged, id: '7', account_id: 'c' },
  ];
  const inbox = useZaloConversations() as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const directory = useZaloGroupDirectory(['a', 'b'], true, true) as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  expect((await inbox.queryFn()).map(c => c.id)).toEqual(['1', '2', '3', '4', '5', '7']);
  const rows = await directory.queryFn();
  expect(rows.map(c => c.id)).toEqual(['1', '2', '3', '4', '5']);
  expect(rows[0]).toMatchObject({ name: tagged.work_alias, peerName: 'Tên gốc', workBuilding: 'Tòa A' });
  expect(rows[1]).toMatchObject({ name: 'Tên gốc', workBuilding: 'Tòa A' });
  for (const row of rows.slice(2)) {
    expect(row.name).toBe('Tên gốc');
    expect(row.workBuilding).toBeUndefined();
  }
});

it('an explicit personal thread cannot become a group from an outdated profile snapshot', async () => {
  mock.rows = [
    { id: 'personal', peer_name: 'A', thread_type: 'user', profile: { isGroup: true } },
    { id: 'group', peer_name: 'B', thread_type: 'group', profile: { isGroup: false } },
  ];
  const query = useZaloConversations() as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const rows = await query.queryFn();
  expect(rows.find(row => row.id === 'personal')?.isGroup).toBe(false);
  expect(rows.find(row => row.id === 'group')?.isGroup).toBe(true);
});

it('includes groups after the first PostgREST page in the inbox and recipient list', async () => {
  mock.rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i).padStart(5, '0'), peer_name: 'Group', thread_type: 'group', is_sale_partner: i === 1000 }));
  const query = useZaloConversations() as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const rows = await query.queryFn();
  expect(rows).toHaveLength(1001);
  expect(rows[1000]).toMatchObject({ id: '01000', isGroup: true, isSalePartner: true });
});

it('keeps a group that becomes the latest conversation between pages', async () => {
  mock.rows = Array.from({ length: 1001 }, (_, index) => ({
    id: String(index).padStart(5, '0'), peer_name: 'Group', thread_type: 'group',
  }));
  mock.afterPage.mockImplementationOnce(() => { mock.rows[1000].last_message_at = '2026-01-01T00:00:00Z'; });
  const query = useZaloConversations() as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const rows = await query.queryFn();
  expect(rows).toHaveLength(1001);
  expect(rows[0].id).toBe('01000');
});

it('keeps the newest 5000 when many contacts have no messages', async () => {
  mock.rows = Array.from({ length: 5002 }, (_, index) => ({
    id: String(index).padStart(5, '0'), peer_name: 'Group', thread_type: 'group',
    last_message_at: index === 5001 ? '2026-01-01T00:00:00Z' : null,
  }));
  const query = useZaloConversations() as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const rows = await query.queryFn();
  expect(rows).toHaveLength(5000);
  expect(rows[0].id).toBe('05001');
  expect(rows.at(-1)?.id).toBe('04998');
});

it('keeps the newest threads when activity moves another contact across the 5000 cutoff', async () => {
  mock.rows = Array.from({ length: 5001 }, (_, index) => ({
    id: String(index).padStart(5, '0'), peer_name: 'Group', thread_type: 'group',
    last_message_at: index === 5000 ? '2026-01-03T00:00:00Z' : null,
  }));
  mock.afterPage.mockImplementationOnce(() => { mock.rows[4999].last_message_at = '2026-01-02T00:00:00Z'; });
  const query = useZaloConversations() as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const rows = await query.queryFn();
  expect(rows).toHaveLength(5000);
  expect(rows.slice(0, 2).map(row => row.id)).toEqual(['05000', '04999']);
  expect(rows.at(-1)?.id).toBe('04997');
});

it('paginates the selected account directory including silent groups beyond the inbox limit', async () => {
  mock.rows = Array.from({ length: 5005 }, (_, i) => ({
    id: String(i).padStart(5, '0'), thread_type: 'group', account_id: 'nick-a',
  }));
  mock.rows.push({ id: 'other-account', account_id: 'nick-b', thread_type: 'group' },
    { id: 'contact', account_id: 'nick-a', thread_type: 'user' },
    { id: 'other-company', organization_id: 'org-b', account_id: 'nick-a', thread_type: 'group' });
  const query = useZaloGroupDirectory(['nick-a'], true) as unknown as { queryFn: () => Promise<ZaloConversation[]> };
  const groups = await query.queryFn();
  expect(groups).toHaveLength(5005);
  expect(groups.at(-1)).toMatchObject({ id: '05004', isGroup: true, hasMessages: false });
});
