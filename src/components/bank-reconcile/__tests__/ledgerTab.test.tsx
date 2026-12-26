// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LedgerAccess } from '@/lib/bank-reconcile/useLedger';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
const reload = vi.hoisted(() => vi.fn());
vi.mock('@/lib/chunkReload', async original => ({
  ...await original<typeof import('@/lib/chunkReload')>(), reloadBustingChunkCache: reload,
}));
// Màn thật hỏng theo hai kiểu: không tải được tệp, hoặc tải được mà vẽ lỗi.
const screenFile = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/lib/lazyWithRetry', async original => {
  const real = await original<typeof import('@/lib/lazyWithRetry')>();
  return { ...real, lazyWithRetry: () => real.lazyWithRetry(screenFile.load) };
});

const access = (org: string) => ({ org, actor: 'a', permissions: 1 }) as LedgerAccess;
const missing = new Error('Failed to fetch dynamically imported module: /assets/Reconciliation-x.js');
async function open() {
  vi.resetModules();
  const { LedgerTab } = await import('../LedgerSlot');
  const page = (org: string) => <><button>Phiếu lẻ</button><LedgerTab access={access(org)} open={vi.fn()} /></>;
  const app = render(page('o'));
  return (org: string) => app.rerender(page(org));
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); reload.mockReset(); screenFile.load.mockReset(); });

it('mất mạng lúc mở tab: thử lại tại chỗ, báo rõ và chỉ tải lại trang khi người dùng bấm', async () => {
  screenFile.load.mockRejectedValue(missing);
  await open();
  const notice = await screen.findByRole('alert', {}, { timeout: 5000 });
  expect(screenFile.load).toHaveBeenCalledTimes(3);
  expect(notice.textContent).toContain('Chưa mở được phần đối soát. Kiểm tra mạng rồi tải lại trang.');
  expect(screen.getByText('Phiếu lẻ')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  expect(reload).toHaveBeenCalledExactlyOnceWith(missing);
  expect(screen.getByRole('status').textContent).toBe('Đang tải lại…');
  expect(screen.queryByRole('button', { name: 'Tải lại' })).toBeNull();
});
it('mạng chập chờn một nhịp thì tab vẫn mở, không báo lỗi', async () => {
  screenFile.load.mockRejectedValueOnce(missing).mockResolvedValue({ default: () => <p>Danh sách đối soát</p> });
  await open();
  await screen.findByText('Danh sách đối soát', {}, { timeout: 5000 });
  expect(screen.queryByRole('alert')).toBeNull();
});
it('màn vẽ lỗi thì không đổ cho mạng; đổi công ty thì mở lại từ đầu', async () => {
  let broken = true;
  screenFile.load.mockResolvedValue({ default: () => {
    if (broken) throw new Error('SELECT bí mật');
    return <p>Danh sách đối soát</p>;
  } });
  const change = await open();
  const notice = await screen.findByRole('alert');
  expect(notice.textContent).toContain('Chưa mở được phần đối soát. Hãy tải lại trang.');
  expect(notice.textContent).not.toMatch(/mạng|SELECT/);
  broken = false;
  change('p');
  await screen.findByText('Danh sách đối soát');
  expect(screen.queryByRole('alert')).toBeNull();
});
