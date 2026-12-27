// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBroadcast } from '../useZaloChat';

const ctx = vi.hoisted(() => ({ user: 'user-A', org: 'org-A', rpc: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: ctx.user } }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ organization: { id: ctx.org } }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: ctx.rpc } }));
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/actionFeedback', () => ({ notifyActionError: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  ctx.rpc.mockReset();
  ctx.user = 'user-A';
  ctx.org = 'org-A';
});

it.each(['đủ', 'một phần', 'từ chối', 'mất kết quả'])('giữ trạng thái đang gửi khi mở lại trang cùng người và công ty, đến khi RPC trả %s', async outcome => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const mount = () => renderHook(() => useBroadcast(), { wrapper });
  const first = mount();
  const request = { conversationIds: ['a', 'b'], body: 'Tin mẫu' };
  let resolve!: (result: unknown) => void;
  ctx.rpc.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let reply!: Promise<unknown>;
  act(() => { reply = first.result.current.mutateAsync(request).catch(() => null); });
  await waitFor(() => expect(ctx.rpc).toHaveBeenCalledTimes(1));
  first.unmount();

  ctx.org = 'org-B';
  const otherCompany = mount();
  expect(otherCompany.result.current.pendingInScope).toBe(false);
  otherCompany.unmount();
  ctx.org = 'org-A';
  ctx.user = 'user-B';
  const otherUser = mount();
  expect(otherUser.result.current.pendingInScope).toBe(false);
  otherUser.unmount();
  ctx.user = 'user-A';
  const reopened = mount();
  expect(reopened.result.current.pendingInScope).toBe(true);
  await act(async () => { await client.invalidateQueries(); });
  expect(reopened.result.current.pendingInScope).toBe(true);
  await act(async () => {
    resolve(outcome === 'mất kết quả' ? { error: new Error('TEST') } : { data: outcome === 'đủ' ? 2 : outcome === 'một phần' ? 1 : 0 });
    await reply;
  });
  await waitFor(() => expect(reopened.result.current.pendingInScope).toBe(false));
  expect(ctx.rpc).toHaveBeenCalledTimes(1);
  reopened.unmount();
  client.clear();
});
