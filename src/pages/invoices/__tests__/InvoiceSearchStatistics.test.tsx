// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InvoicesPage from '../InvoicesPage';
import InvoicesMobilePage from '../InvoicesMobilePage';

const h = vi.hoisted(() => ({ rpc: vi.fn(), rooms: vi.fn(), mobile: false }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: h.rpc,
  from: () => ({ select: () => ({ is: () => ({ ilike: h.rooms }) }) }),
} }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'user' }) }));
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => false, useIsMobile: () => h.mobile }));
vi.mock('@/hooks/useMyContext', () => ({ useMyContext: () => ({ data: { isStaff: false } }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [] }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: [] }) }));
vi.mock('@/hooks/useInvoiceRefundable', () => ({ useInvoiceRefundable: () => ({ data: {} }) }));
vi.mock('@/hooks/useInvoiceLosses', () => ({ useInvoiceLosses: () => ({}) }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/invoices/InvoiceListFilters', () => ({ default: () => null }));
vi.mock('@/components/invoices/InvoiceListTable', () => ({ default: () => null }));
vi.mock('@/components/invoices/InvoiceLoss', () => ({ InvoiceLossReportButton: () => null }));
vi.mock('@/components/invoices/InvoiceRoundingReportButton', () => ({ default: () => null }));
vi.mock('@/components/invoices/GenerateInvoiceDialog', () => ({ default: () => null }));
vi.mock('@/components/invoices/DepositBreakdownDialog', () => ({ default: () => null }));
vi.mock('@/components/invoices/ChangeBreakdownDialog', () => ({ default: () => null }));

const stat = 'invoice_statistics_v3';
const list = 'invoice_list_v1';
const both = ['phong-a', 'phong-b'];
const found = { data: both.map(id => ({ id })), error: null };
const values = {
  total_count: 1, total_amount: 320000, total_paid: 170000, total_remaining: 150000, total_refunded: 10000,
  rent_amount: 200000, electric_amount: 50000, water_amount: 50000, pdv_amount: 20000, total_collected: 180000,
  payment_tm: 60000, payment_tk: 60000, payment_tt: 40000, payment_ct: 20000, change_amount: 10000, deposit_collected: 10000,
};
const calls = (name: string) => h.rpc.mock.calls.filter(([rpc]) => rpc === name).map(([, args]) => args);
let qc: QueryClient;
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  h.rooms.mockReset();
  h.rpc.mockReset().mockImplementation(async (rpc: string) => {
    if (rpc === stat) return { data: [values], error: null };
    if (rpc === list) return { data: { total_count: 0, rows: [] }, error: null };
    throw new Error('Lệnh ngoài bài thử ' + rpc);
  });
});
afterEach(() => {
  cleanup();
  qc.clear();
  sessionStorage.clear();
});

describe.each([false, true])('Tìm hoá đơn, điện thoại %s', mobile => {
  async function mount() {
    h.mobile = mobile;
    render(<QueryClientProvider client={qc}><MemoryRouter>
      {mobile ? <InvoicesMobilePage /> : <InvoicesPage />}
    </MemoryRouter></QueryClientProvider>);
    if (mobile) fireEvent.click(screen.getByRole('button', { name: 'Hoá đơn' }));
    await waitFor(() => expect(calls(stat)).toHaveLength(1));
    h.rpc.mockClear();
  }

  const type = (value: string) => fireEvent.change(screen.getByPlaceholderText(/Tìm mã phòng/), { target: { value } });

  it('đợi tra 101 trước khi gọi thống kê, rồi dùng đúng danh sách phòng của bảng', async () => {
    let done!: (result: typeof found) => void;
    h.rooms.mockImplementation(() => new Promise(resolve => { done = resolve; }));
    await mount();
    type('101');
    await waitFor(() => expect(h.rooms).toHaveBeenCalledWith('name', '101'));
    expect(screen.getByText(/danh sách phòng theo mã/)).toBeTruthy();
    expect(screen.queryAllByText('0K')).toHaveLength(0);
    expect(calls(stat)).toEqual([]);
    done(found);
    await waitFor(() => expect(calls(stat)).toHaveLength(1));
    expect(calls(stat)[0].p_room_ids).toEqual(both);
    expect(calls(list).at(-1).p_room_ids).toEqual(calls(stat)[0].p_room_ids);
  });

  it('tra phòng lỗi thì hiện tải lại, không gọi thống kê cho mã giữ chỗ', async () => {
    h.rooms.mockResolvedValueOnce({ data: null, error: new Error('Failed to fetch') }).mockResolvedValueOnce(found);
    await mount();
    type('101');
    const retry = await screen.findByRole('button', { name: 'Tải lại' });
    expect(screen.queryAllByText('0K')).toHaveLength(0);
    expect(calls(stat)).toEqual([]);
    fireEvent.click(retry);
    await waitFor(() => expect(calls(stat)).toHaveLength(1));
    expect(calls(stat)[0].p_room_ids).toEqual(both);
  });

  it('đã có số theo phòng 101 thì giữ ô tổng khi tra lại phòng bị lỗi', async () => {
    h.rooms.mockResolvedValueOnce(found).mockResolvedValueOnce({ data: null, error: new Error('Failed to fetch') });
    await mount();
    type('101');
    await waitFor(() => expect(calls(stat)[0]?.p_room_ids).toEqual(both));
    expect(await screen.findByText('320K')).toBeTruthy();
    const queryKey = ['room-ids-by-code', '101', null];
    await act(async () => {
      await qc.refetchQueries({ queryKey });
      // Chờ lượt báo thay đổi của bộ nhớ đệm tới cả hai màn.
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(qc.getQueryState(queryKey)).toMatchObject({ status: 'error', data: both });
    expect(screen.getByText('320K')).toBeTruthy();
    expect(calls(stat)).toHaveLength(1);
  });

  it('gõ 200000 thì chỉ bảng lọc theo tiền, ô tổng có lời nhắc', async () => {
    await mount();
    type('200000');
    expect(await screen.findByText('Các ô tổng chưa tính theo ô tìm kiếm.')).toBeTruthy();
    expect(calls(list).at(-1).p_amount_target).toBe(200000);
    expect(h.rooms).not.toHaveBeenCalled();
  });
});
