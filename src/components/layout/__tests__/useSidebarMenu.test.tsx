// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), profile: vi.fn() }));
vi.mock('@/lib/authSession', () => ({ getSessionUserId: async () => 'u1' }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: m.rpc,
    from: () => {
      const builder = { select: () => builder, eq: () => builder, single: m.profile };
      return builder;
    },
  },
}));
import { MENU_PREFERENCE_WAIT_MS, useSidebarMenu } from '../useSidebarMenu';

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const SAVED = { v: 1, groups: [{ id: 'g', items: ['/a'] }], hidden: ['/b'], removed: [] };

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
});

it('đọc được cách sắp xếp đã lưu', async () => {
  m.profile.mockResolvedValue({ data: { ui_preferences: { sidebar_menu: SAVED } }, error: null });
  const hook = renderHook(useSidebarMenu, { wrapper });
  expect(hook.result.current).toMatchObject({ waiting: true, canEdit: false, saved: null });
  await waitFor(() => expect(hook.result.current.canEdit).toBe(true));
  expect(hook.result.current).toMatchObject({ waiting: false, readFailed: false });
  expect(hook.result.current.saved?.hidden).toEqual(['/b']);
});

it('đọc lỗi: thôi chờ, menu mặc định, không cho sửa; đọc lại được thì trở lại bình thường', async () => {
  m.profile.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'x' } });
  const hook = renderHook(useSidebarMenu, { wrapper });
  await waitFor(() => expect(hook.result.current.readFailed).toBe(true));
  expect(hook.result.current).toMatchObject({ waiting: false, canEdit: false, saved: null });
  let answer: (value: unknown) => void = () => undefined;
  m.profile.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  act(() => hook.result.current.retryRead());
  await waitFor(() => expect(client.isFetching()).toBe(1));
  // Menu mặc định đang được dùng: đọc lại không được che nó đi.
  expect(hook.result.current.waiting).toBe(false);
  act(() => answer({ data: { ui_preferences: {} }, error: null }));
  await waitFor(() => expect(hook.result.current.canEdit).toBe(true));
  expect(hook.result.current.readFailed).toBe(false);
});

it('máy chủ trả lời chậm: hết thời gian chờ thì hiện menu mặc định thay vì để trống mãi', async () => {
  vi.useFakeTimers();
  m.profile.mockReturnValue(new Promise(() => undefined));
  const hook = renderHook(useSidebarMenu, { wrapper });
  expect(hook.result.current.waiting).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(MENU_PREFERENCE_WAIT_MS + 10); });
  expect(hook.result.current).toMatchObject({ waiting: false, canEdit: false });
});

it('lưu ghi đúng một khoá, không đụng tuỳ chọn khác; máy chủ từ chối thì ném lỗi và trả về bản cũ', async () => {
  m.profile.mockResolvedValue({ data: { ui_preferences: { home_favorites: ['x'], sidebar_menu: SAVED } }, error: null });
  const hook = renderHook(useSidebarMenu, { wrapper });
  await waitFor(() => expect(hook.result.current.canEdit).toBe(true));
  m.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'no' } });
  await act(async () => { await expect(hook.result.current.save(null)).rejects.toBeDefined(); });
  expect(hook.result.current.saved?.hidden).toEqual(['/b']);
  m.rpc.mockResolvedValueOnce({ data: { home_favorites: ['x'], sidebar_menu: null }, error: null });
  m.profile.mockResolvedValue({ data: { ui_preferences: { home_favorites: ['x'], sidebar_menu: null } }, error: null });
  await act(async () => { await hook.result.current.save(null); });
  expect(m.rpc).toHaveBeenLastCalledWith('set_my_ui_preference', { p_key: 'sidebar_menu', p_value: null });
  expect(hook.result.current.saved).toBeNull();
  expect(client.getQueryData(['ui-preferences'])).toMatchObject({ home_favorites: ['x'] });
});
