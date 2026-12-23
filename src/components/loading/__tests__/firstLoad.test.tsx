// @vitest-environment jsdom
// Chạy trên TanStack Query thật: các test của Báo cáo lợi nhuận giả trạng thái query, nên chỗ này giữ cho phần giả đó đúng
// với thư viện (đang tải lần đầu, đang thử lại, mất mạng, tải lại sau lỗi, đang tắt).
import { act, cleanup, renderHook } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stillFirstLoad, useBoundedWait } from '../firstLoad';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); onlineManager.setOnline(true); vi.useRealTimers(); });

type Reply = { resolve: (value: string) => void; reject: (error: Error) => void };
function mount(enabled = true) {
  const replies: Reply[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 1_000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(({ on }: { on: boolean }) => {
    const query = useQuery({
      queryKey: ['phu'], enabled: on, queryFn: () => new Promise<string>((resolve, reject) => { replies.push({ resolve, reject }); }),
    });
    return { query, waiting: stillFirstLoad(query) };
  }, { wrapper, initialProps: { on: enabled } });
  const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  return { ...view, replies, flush, waiting: () => view.result.current.waiting };
}

it('tải lần đầu thì đợi, có số thì thôi; tải lại nền không đợi nữa', async () => {
  const q = mount();
  expect(q.waiting()).toBe(true);
  q.replies[0].resolve('số');
  await q.flush();
  expect(q.waiting()).toBe(false);
  act(() => { void q.result.current.query.refetch(); });
  await q.flush();
  expect(q.waiting()).toBe(false);
});

it('hỏng một lượt là thôi đợi, kể cả lúc đang thử lại và lúc tải lại sau khi hỏng hẳn', async () => {
  const q = mount();
  q.replies[0].reject(new Error('hỏng'));
  await q.flush(1);
  expect(q.result.current.query.isLoading).toBe(true); // còn đang thử lại
  expect(q.waiting()).toBe(false);
  await q.flush(1_000);
  q.replies[1].reject(new Error('hỏng'));
  await q.flush(1);
  expect(q.result.current.query.isError).toBe(true);
  act(() => { void q.result.current.query.refetch(); });
  await q.flush();
  expect(q.result.current.query.isError).toBe(false); // thư viện xoá cờ lỗi khi tải lại
  expect(q.waiting()).toBe(false);
});

it('mất mạng hoặc nguồn đang tắt thì không đợi; bật nguồn thì đợi ngay từ lượt vẽ đó', async () => {
  onlineManager.setOnline(false);
  const offline = mount();
  expect(offline.result.current.query.fetchStatus).toBe('paused');
  expect(offline.waiting()).toBe(false);
  cleanup();
  onlineManager.setOnline(true);
  const off = mount(false);
  expect(off.waiting()).toBe(false);
  off.rerender({ on: true });
  expect(off.waiting()).toBe(true);
});

it('không đợi quá 8 giây; lượt đợi sau tính lại từ đầu', () => {
  const view = renderHook(({ on }: { on: boolean }) => useBoundedWait(on), { initialProps: { on: true } });
  act(() => { vi.advanceTimersByTime(7_999); });
  expect(view.result.current).toBe(true);
  act(() => { vi.advanceTimersByTime(1); });
  expect(view.result.current).toBe(false);
  view.rerender({ on: false });
  expect(view.result.current).toBe(false);
  view.rerender({ on: true });
  expect(view.result.current).toBe(true);
});
