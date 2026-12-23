// @vitest-environment jsdom
//
// Hâm bốn trang nặng ở màn chính chỉ được bắt đầu sau khi số của CHÍNH màn chính đã về. Quyền nay về sớm hơn số liệu, nên
// chỉ chờ "trình duyệt rảnh" là chưa đủ: lúc đợi mạng cũng là rảnh, mã của bốn trang chạy xen vào làm số về mà chưa hiện.
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const warm = vi.hoisted(() => vi.fn(() => () => undefined));
const perms = vi.hoisted(() => ({ invoices: { view: true } }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: perms }) }));
vi.mock('@/lib/prefetchPages', () => ({ prefetchHeavyPages: warm }));

const mount = async (client: QueryClient) => {
  vi.resetModules(); // mốc 60 giây giữa hai lần hâm nằm ở mức module
  const { usePrefetchHeavyPages } = await import('../usePrefetchHeavyPages');
  return renderHook(() => usePrefetchHeavyPages(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  warm.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal('requestIdleCallback', (run: () => void) => window.setTimeout(run, 0));
  vi.stubGlobal('cancelIdleCallback', (id: number) => window.clearTimeout(id));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('usePrefetchHeavyPages', () => {
  it('đợi số của màn chính về rồi mới hâm', async () => {
    const client = new QueryClient();
    let answer: (value: number) => void = () => undefined;
    void client.prefetchQuery({ queryKey: ['dashboard-summary', null], queryFn: () => new Promise<number>((resolve) => { answer = resolve; }) });
    await mount(client);
    await pass(1_000);
    await vi.dynamicImportSettled();
    expect(warm).not.toHaveBeenCalled();
    answer(1);
    await pass(400);
    await vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(1));
  });

  it('màn chính treo quá lâu thì vẫn hâm, không chờ mãi', async () => {
    const client = new QueryClient();
    void client.prefetchQuery({ queryKey: ['dashboard-summary', null], queryFn: () => new Promise<number>(() => undefined) });
    await mount(client);
    await pass(8_000);
    await vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(1));
  });

  it('rời màn chính trong lúc đợi thì thôi', async () => {
    const client = new QueryClient();
    void client.prefetchQuery({ queryKey: ['dashboard-summary', null], queryFn: () => new Promise<number>(() => undefined) });
    const view = await mount(client);
    await pass(1_000);
    view.unmount();
    await pass(10_000);
    await vi.dynamicImportSettled();
    expect(warm).not.toHaveBeenCalled();
  });
});
