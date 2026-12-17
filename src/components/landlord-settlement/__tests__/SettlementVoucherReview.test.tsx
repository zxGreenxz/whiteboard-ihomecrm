// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ShareLinkDialog } from '../ShareLinkDialog';
import LandlordSettlementPublicPage from '@/pages/public/LandlordSettlementPublicPage';
import { closedMonth, overviewV3, VOUCHERS_V3 } from './settlementFixtures';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), error: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('sonner', () => ({ toast: { error: mocks.error, success: vi.fn() } }));

const token = 'a'.repeat(32);
const incomeKey = 'b'.repeat(64);
const expenseKey = 'c'.repeat(64);
const checked = { name: 'Mai', at: '2026-11-02T08:30:00Z' };
const overview = overviewV3();
overview.months = overview.months.map(m => ({ ...m, visible_to_landlord: true }));
const originalWidth = window.innerWidth;
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
});

function show(accountant: boolean, ownKeys: string[], isStale = false) {
  const result = () => ({
    accountant: accountant ? { name: 'Mai', own_keys: [...ownKeys] } : null,
    overview,
    month: closedMonth({ is_stale: isStale }, {
      vouchers: VOUCHERS_V3.map(v => {
        const key = v.code === 'PT1' ? incomeKey : v.code === 'PC1' ? expenseKey : null;
        return key ? { ...v, review: { key, checked: ownKeys.includes(key) ? checked : null } } : v;
      }),
    }),
  });
  mocks.rpc.mockImplementation(async (name: string, p: { p_key: string; p_checked: boolean }) => {
    if (name === 'landlord_settlement_public_v1') return { data: result(), error: null };
    if (name !== 'landlord_voucher_check_v1') throw new Error(name);
    if (p.p_checked) ownKeys.push(p.p_key);
    else ownKeys.splice(ownKeys.indexOf(p.p_key), 1);
    return { data: { key: p.p_key, checked: p.p_checked }, error: null };
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/qt/${token}`]}>
        <Routes><Route path="/qt/:token" element={<LandlordSettlementPublicPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('tên kế toán bắt buộc và phân biệt nhãn chủ nhà với người kiểm khi cấp link', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  mocks.rpc.mockImplementation(async (name: string) => ({
    data: name === 'landlord_share_links_v1' ? [] : { token, accountant_name: 'Mai' }, error: null,
  }));
  render(
    <QueryClientProvider client={client}>
      <ShareLinkDialog open onOpenChange={vi.fn()} buildingId="toa" buildingName="Toà A" />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText(/Nhãn/), { target: { value: 'Nhãn riêng' } });
  fireEvent.click(screen.getByRole('button', { name: 'Kế toán' }));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo link' }));
  expect(screen.getByRole('alert').textContent).toContain('Nhập tên kế toán');
  fireEvent.change(screen.getByLabelText('Tên kế toán'), { target: { value: '  Mai ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tạo link' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/qt/${token}`));
  expect(mocks.rpc).toHaveBeenCalledWith('landlord_accountant_link_create_v1', { p_building_id: 'toa', p_name: 'Mai' });
});

it('kế toán đánh dấu thu, bỏ dấu chi, đọc lại dữ liệu và không thể xác nhận bàn giao', async () => {
  show(true, [expenseKey]);
  const thu = await screen.findByRole('checkbox', { name: /PT1/ }) as HTMLInputElement;
  expect(thu.checked).toBe(false);
  fireEvent.click(thu);
  await screen.findByText('Đã kiểm 2/2 khoản');
  expect(mocks.rpc).toHaveBeenCalledWith('landlord_voucher_check_v1', {
    p_token: token, p_month: '2026-10-01', p_key: incomeKey, p_checked: true,
  });
  const chi = screen.getByRole('checkbox', { name: /PC1/ }) as HTMLInputElement;
  await waitFor(() => expect(chi.disabled).toBe(false));
  fireEvent.click(chi);
  await screen.findByText('Đã kiểm 1/2 khoản');
  expect(mocks.rpc).toHaveBeenCalledWith('landlord_voucher_check_v1', {
    p_token: token, p_month: '2026-10-01', p_key: expenseKey, p_checked: false,
  });
  fireEvent.click(screen.getByRole('tab', { name: /Bàn giao/ }));
  expect(screen.queryByRole('button', { name: /Xác nhận đã xem/ })).toBeNull();
});

it('link chủ nhà đặt người đã kiểm ngay sau sổ thu và sổ chi, không có ô kiểm', async () => {
  show(false, [incomeKey, expenseKey]);
  await screen.findByTestId('settlement-income-card');
  const rows = screen.getAllByTestId('settlement-cash-row');
  expect(rows.filter(row => within(row).queryByText('Mai đã kiểm'))).toHaveLength(2);
  expect(rows[0].textContent).toMatch(/Sổ thu · Sổ chủ nhàMai đã kiểm/);
  expect(rows.at(-1)?.textContent).toMatch(/Sổ quản lýMai đã kiểm/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: /Bàn giao/ }));
  expect(screen.getByRole('button', { name: /Xác nhận đã xem/ })).toBeTruthy();
});

it('điện thoại đổi sang danh sách chi, khoá kiểm kỳ đã thay đổi sau khi chốt', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  show(true, [], true);
  await screen.findByTestId('settlement-stale');
  fireEvent.click(screen.getByRole('button', { name: /Khoản chi ·/ }));
  const chi = screen.getByRole('checkbox', { name: /PC1/ }) as HTMLInputElement;
  expect(chi.disabled).toBe(true);
});

it('biên nhận sai dòng không được báo thành công', async () => {
  show(true, []);
  const input = await screen.findByRole('checkbox', { name: /PT1/ }) as HTMLInputElement;
  mocks.rpc.mockResolvedValueOnce({ data: { key: expenseKey, checked: true }, error: null });
  fireEvent.click(input);
  await waitFor(() => expect(mocks.error).toHaveBeenCalled());
  expect(input.checked).toBe(false);
});
