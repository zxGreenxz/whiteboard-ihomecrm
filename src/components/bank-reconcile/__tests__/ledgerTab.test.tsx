// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LedgerAccess } from '@/lib/bank-reconcile/useLedger';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
const reload = vi.hoisted(() => vi.fn());
// Màn thật hỏng theo hai kiểu: không tải được tệp, hoặc tải được mà vẽ lỗi.
const screenFile = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/lib/chunkReload', async original => ({
  ...await original<typeof import('@/lib/chunkReload')>(), reloadBustingChunkCache: reload,
  importInBackground: () => screenFile.load(),
}));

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

it('mất mạng lúc mở tab: báo rõ và chỉ tải lại trang khi người dùng bấm', async () => {
  screenFile.load.mockRejectedValue(missing);
  await open();
  const notice = await screen.findByRole('alert');
  expect(notice.textContent).toContain('Chưa mở được phần đối soát. Kiểm tra mạng rồi tải lại trang.');
  expect(screen.getByText('Phiếu lẻ')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  expect(reload).toHaveBeenCalledExactlyOnceWith(missing);
  expect(screen.getByRole('status').textContent).toBe('Đang tải lại…');
  expect(screen.queryByRole('button', { name: 'Tải lại' })).toBeNull();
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
