// @vitest-environment jsdom
// Gửi chữ liên tiếp và đổi cờ cuộc chat: hai chỗ sửa bộ nhớ tạm trước khi máy chủ trả lời.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { ZaloConversation, ZaloMessage } from '@/components/chat-zalo/types';

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mock.rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ organization: { id: 'org-a' } }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u' } }) }));
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
import { QK, useSendZaloMessage } from '../useZaloChat';
import { useSetConversationFlags } from '../chat-zalo/useZaloConversationActions';

const KEY = QK.messages('c1');
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const shown = () => client.getQueryData<ZaloMessage[]>(KEY)?.map(message => message.text);
const answer = (id: string, body: string) => ({ data: { id, msg_type: 'text', body, direction: 'out', status: 'pending', created_at: '2026-12-28T10:00:00Z' }, error: null });
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData<ZaloMessage[]>(KEY, [{ id: 'cu', dir: 'in', text: 'Còn phòng không em' }]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('hai tin gõ nhanh hiện ngay cả hai nhưng đi lần lượt, đọc lại một lượt khi đã xong hết', async () => {
  const reply: ((value: unknown) => void)[] = [];
  mock.rpc.mockImplementation(() => new Promise(resolve => { reply.push(resolve); }));
  const refetch = vi.spyOn(client, 'invalidateQueries');
  const reads = () => refetch.mock.calls.filter(([filter]) => filter?.queryKey?.[1] === 'messages').length;
  const { result } = renderHook(() => useSendZaloMessage(), { wrapper });
  act(() => { result.current.mutate({ conversationId: 'c1', body: 'Dạ còn' }); result.current.mutate({ conversationId: 'c1', body: 'Phòng 302 ạ' }); });
  await waitFor(() => expect(shown()).toEqual(['Còn phòng không em', 'Dạ còn', 'Phòng 302 ạ']));
  await waitFor(() => expect(mock.rpc).toHaveBeenCalledTimes(1));
  expect(mock.rpc.mock.calls[0]?.[1]).toMatchObject({ p_body: 'Dạ còn' });
  await act(async () => { reply[0]?.(answer('m1', 'Dạ còn')); });
  await waitFor(() => expect(mock.rpc).toHaveBeenCalledTimes(2));
  expect(reads()).toBe(0);
  await act(async () => { reply[1]?.(answer('m2', 'Phòng 302 ạ')); });
  await waitFor(() => expect(reads()).toBe(1));
  expect(client.getQueryData<ZaloMessage[]>(KEY)?.map(message => message.id)).toEqual(['cu', 'm1', 'm2']);
});

it('gửi hỏng thì chỉ bong bóng của lượt đó biến mất, tin khách vừa nhắn vẫn còn', async () => {
  let fail: (reason: unknown) => void = () => undefined;
  mock.rpc.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const { result } = renderHook(() => useSendZaloMessage(), { wrapper });
  act(() => { result.current.mutate({ conversationId: 'c1', body: 'Dạ còn' }); });
  await waitFor(() => expect(mock.rpc).toHaveBeenCalled());
  act(() => { client.setQueryData<ZaloMessage[]>(KEY, now => [...(now ?? []), { id: 'moi', dir: 'in', text: 'Alo em' }]); });
  await act(async () => { fail(new TypeError('Failed to fetch')); });
  await waitFor(() => expect(shown()).toEqual(['Còn phòng không em', 'Alo em']));
});

it('đã mở một nhóm rồi thì ghim, tắt thông báo và đánh dấu chưa đọc vẫn chạy', async () => {
  mock.rpc.mockResolvedValue({ data: null, error: null });
  client.setQueryData([...QK.conversations, 'org-a'], [{ id: 'c1', pinned: false }, { id: 'c2', pinned: false }] as ZaloConversation[]);
  client.setQueryData([...QK.conversations, 'org-a', 'members', 'nick', 'c1'], { 12: { name: 'Anh Nam' } });
  const { result } = renderHook(() => useSetConversationFlags(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ conversationId: 'c2', pinned: true }); });
  expect(client.getQueryData<ZaloConversation[]>([...QK.conversations, 'org-a'])?.map(one => [one.id, one.pinned])).toEqual([['c2', true], ['c1', false]]);
  expect(client.getQueryData([...QK.conversations, 'org-a', 'members', 'nick', 'c1'])).toEqual({ 12: { name: 'Anh Nam' } });
});
