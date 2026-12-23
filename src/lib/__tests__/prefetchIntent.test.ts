// @vitest-environment jsdom
// Rê chuột hoặc chạm mục menu: sáu màn hay mở chỉ tải sẵn MÃ, bốn trang danh sách tải cả dữ liệu, mục khác thì thôi.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const load = vi.hoisted(() => ({ page: vi.fn(async (_href: string) => undefined as unknown), list: vi.fn() }));
vi.mock('@/app/opening', () => ({ preloadPageAt: load.page }));
vi.mock('../prefetchPages', () => ({ prefetchDomain: load.list }));

const stale = new Error('Failed to fetch dynamically imported module: https://crm.example/assets/ThuTien-Ab12.js');
let qc: QueryClient;
let hover: (href: string) => Promise<void>;
let reloadsPage: (error: unknown) => boolean;

beforeEach(async () => {
  load.page.mockReset().mockResolvedValue(undefined);
  load.list.mockReset();
  sessionStorage.clear();
  qc = new QueryClient();
  vi.resetModules(); // sổ «đã tải» nằm ở mức module
  const { prefetchOnIntent } = await import('../prefetchIntent');
  reloadsPage = (await import('../chunkReload')).recoverFromPreloadError;
  hover = async (href) => { prefetchOnIntent(qc, href); await vi.dynamicImportSettled(); };
});
afterEach(() => { vi.restoreAllMocks(); });

describe('tải sẵn khi rê chuột hoặc chạm mục menu', () => {
  it.each(['/my-day', '/thu-tien', '/chat-zalo', '/sale-phong', '/reports/finance/profit-distribution', '/finance/salary'])(
    '%s: tải mã đúng một lần, không gọi dữ liệu',
    async (href) => {
      const fetch = vi.spyOn(qc, 'prefetchQuery');
      await hover(href);
      await hover(href);
      expect(load.page.mock.calls).toEqual([[href]]);
      expect(load.list).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('trang danh sách vẫn tải cả dữ liệu như trước, mục khác không tải gì', async () => {
    await hover('/contracts');
    await hover('/settings/finance/cashbooks');
    expect(load.list).toHaveBeenCalledExactlyOnceWith(qc, 'contracts');
    expect(load.page).not.toHaveBeenCalled();
  });

  it('tải hỏng: trang không tự tải lại, lần sau thử lại', async () => {
    const reloads: boolean[] = [];
    // Vite báo mảnh hỏng TRƯỚC khi import() trả lỗi, tức là lúc lượt tải còn mở.
    load.page.mockImplementationOnce(async () => { await Promise.resolve(); reloads.push(reloadsPage(stale)); throw stale; });
    await hover('/thu-tien');
    expect(reloads).toEqual([false]);
    expect(sessionStorage.getItem('chunk-reload')).toBeNull();
    await hover('/thu-tien');
    expect(load.page).toHaveBeenCalledTimes(2);
  });

  it('vừa có bản mới, mảnh của trang danh sách đã đổi tên: hỏng thì thôi, không kéo trang tải lại', async () => {
    const reloads: boolean[] = [];
    load.list.mockImplementationOnce(async () => { await Promise.resolve(); reloads.push(reloadsPage(stale)); throw stale; });
    await hover('/contracts');
    expect(reloads).toEqual([false]);
    expect(sessionStorage.getItem('chunk-reload')).toBeNull();
  });

  it('đang mất mạng thì chưa tải, có mạng rồi mới tải', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await hover('/my-day');
    await hover('/contracts');
    expect(load.page).not.toHaveBeenCalled();
    expect(load.list).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    await hover('/my-day');
    expect(load.page).toHaveBeenCalledExactlyOnceWith('/my-day');
  });
});
