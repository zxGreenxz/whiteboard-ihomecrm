// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProfitAlertsMobile, { type ProfitAlertsMobileProps } from '../ProfitAlertsMobile';
import { computeProfitReportChecks, type ProfitCheckRow } from '@/lib/profitReportChecks';

const state = vi.hoisted(() => ({
  query: { isPending: false, isError: false, isFetching: false, fetchStatus: 'idle' as const,
    data: { rows: [], completeVisibility: true, orphans: [], postingReadFailed: false } as unknown, refetch: () => undefined },
}));
vi.mock('@/hooks/useProfitCommissionChecks', () => ({ useProfitCommissionChecks: () => state.query }));
vi.mock('@/components/income-expenses/IncomeExpenseDetailDialog', () => ({ default: () => null }));

afterEach(cleanup);

// Số liệu giả, tròn — không phải dữ liệu thật.
const KEEP_ONLY_RENT = ['dien', 'nuoc', 'internet', 'quan_ly', 've_sinh', 'cong_an', 'rac', 'thang_may'];
const rentRow = (buildingId: string, voucherId: string, expense: number): ProfitCheckRow => ({
  voucherId, voucherName: `Tiền nhà ${voucherId}`, buildingId, buildingName: null, voucherDate: '2026-10-05',
  typeId: 't-rent', typeName: 'Tiền nhà', category: 'Tiền nhà', income: 0, expense,
  countsInBusinessResult: true, approvalStatus: 'APPROVED', countedInProfit: true,
});
const checks = computeProfitReportChecks({
  rows: [rentRow('B', 'b1', 20_000_000)],
  buildings: ['A', 'B'].map((id) => ({ id, name: `Toà ${id}`, hidden_fixed_expenses: KEEP_ONLY_RENT })),
  feeRates: [
    { buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000 },
    { buildingId: 'B', feeCategory: 'tien_nha', defaultAmount: 20_000_000 },
  ],
  expenseTypes: [{ id: 't-rent', fee_category: 'tien_nha' }],
  today: '2026-10-22',
});

const props = (over: Partial<ProfitAlertsMobileProps> = {}): ProfitAlertsMobileProps => ({
  monthLabel: '10/2026', checks,
  roomSummary: { vacantRooms: 2, missingInvoiceRooms: 0, unpaidInvoiceRooms: 0, unpaidInvoiceAmount: 0, overdueInvoiceRooms: 0, endedUnsettled: 0, endedUnsettledRemaining: 0 },
  postLock: { entries: [], count: 0, income: 0, expense: 0, isError: false },
  commissionScope: { organizationId: 'org', buildingIds: ['A', 'B'], month: '2026-10' },
  pending: { count: 0, income: 0, expense: 0 }, verifyIssue: false, onOpenVerify: vi.fn(),
  pageLoading: false, unchecked: [], fmt: (n) => `${n / 1_000_000}tr`, ...over,
});
const show = (p: ProfitAlertsMobileProps) => render(<MemoryRouter><ProfitAlertsMobile {...p} /></MemoryRouter>);

describe('ProfitAlertsMobile', () => {
  it('chỉ một dải ở đầu; chạm mở tấm chia nhóm; mục chỉ để đọc không phải nút', () => {
    show(props());
    const bar = screen.getByTestId('profit-alert-bar');
    expect(bar.textContent).toMatch(/1 làm lệch lợi nhuận/);
    expect(bar.textContent).toMatch(/1 ghi chú/);
    // Chi tiết chưa hiện trên màn trước khi chạm.
    expect(screen.queryByText(/Chi cố định còn thiếu trong tháng/)).toBeNull();

    fireEvent.click(bar);
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('region', { name: 'Làm lệch số lợi nhuận' })).toBeTruthy();
    expect(within(sheet).getByRole('region', { name: 'Để biết' }).textContent).toMatch(/Phòng trống.*2 phòng/);
    // Mục chỉ để đọc không phải nút.
    expect(within(sheet).queryByRole('button', { name: /Phòng trống/ })).toBeNull();
  });

  it('chạm mục mở chi tiết; Lập phiếu chạy sau khi tấm đóng', async () => {
    const onCreateExpense = vi.fn();
    show(props({ onCreateExpense }));
    fireEvent.click(screen.getByTestId('profit-alert-bar'));
    fireEvent.click(screen.getByTestId('profit-alert-missing'));
    expect(screen.getByText('Chi cố định còn thiếu trong tháng')).toBeTruthy();
    // Form chỉ được mở khi tấm đã gỡ khỏi màn — ghi lại lúc được gọi rồi mới so.
    const sheetOpenAtCall: boolean[] = [];
    onCreateExpense.mockImplementation(() => { sheetOpenAtCall.push(screen.queryByRole('dialog') !== null); });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lập phiếu' }));
    await waitFor(() => expect(onCreateExpense).toHaveBeenCalledWith(expect.objectContaining({ buildingId: 'A', status: 'MISSING' })));
    expect(sheetOpenAtCall).toEqual([false]);
  });

  it('mục kiểm chứng lệch đóng tấm và mở thanh kiểm chứng trên trang', async () => {
    const onOpenVerify = vi.fn();
    show(props({ verifyIssue: true, onOpenVerify }));
    fireEvent.click(screen.getByTestId('profit-alert-bar'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Số tổng lệch hoặc chưa kiểm chứng được/ }));
    await waitFor(() => expect(onOpenVerify).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('đóng bằng nút X 44 px không chạy việc nào khác, focus về lại dải', async () => {
    const onOpenVerify = vi.fn();
    show(props({ verifyIssue: true, onOpenVerify }));
    fireEvent.click(screen.getByTestId('profit-alert-bar'));
    expect(screen.getByTestId('profit-alert-bar').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onOpenVerify).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('profit-alert-bar')));
  });

  it('không có gì để báo ⇒ không vẽ gì; đang tải ⇒ báo đang kiểm tra', () => {
    const clean = { ...props(), checks: null, roomSummary: null };
    const { container, unmount } = show(clean);
    expect(container.textContent).toBe('');
    unmount();
    show({ ...clean, pageLoading: true });
    expect(screen.getByRole('status').textContent).toMatch(/Đang kiểm tra cảnh báo/);
  });
});
