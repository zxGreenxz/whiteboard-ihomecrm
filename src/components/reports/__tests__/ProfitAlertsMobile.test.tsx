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
  pending: { count: 0, income: 0, expense: 0 }, verifyState: 'OK', onOpenVerify: vi.fn(),
  pageLoading: false, unchecked: [], fmt: (n) => `${n / 1_000_000}tr`, ...over,
});
const show = (p: ProfitAlertsMobileProps) => render(<MemoryRouter><ProfitAlertsMobile {...p} /></MemoryRouter>);

describe('ProfitAlertsMobile', () => {
  it('theo ngày phiếu vẫn tính nhóm phòng vào một dải, không lấy lại số phòng cũ', () => {
    const group = {
      key: 'room-missing' as const, title: 'Thiếu hoá đơn · 1 phòng', hint: 'Đã qua ngày lập',
      tone: 'warn' as const, render: () => <p>Phòng 101 chưa lập hoá đơn</p>,
    };
    const roomReview = { loading: false, groups: [group, {
      ...group, key: 'room-vacant' as const, tone: 'info' as const, title: 'Vận hành · Trống cuối kỳ · 1 phòng',
    }] };
    show(props({ checks: null, roomReview }));
    const bar = screen.getByTestId('profit-alert-bar');
    expect(bar.textContent).toContain('1 mục nên đối chiếu');
    expect(bar.textContent).toContain('1 ghi chú');
    expect(screen.queryByText(group.title)).toBeNull();
    fireEvent.click(bar);
    expect(screen.getByText('Vận hành · Trống cuối kỳ · 1 phòng')).toBeTruthy();
    expect(screen.queryByText('2 phòng')).toBeNull();
    fireEvent.click(screen.getByText(group.title));
    expect(screen.getByText('Phòng 101 chưa lập hoá đơn')).toBeTruthy();
  });

  it('đợi rà phòng ở lần đầu, không hiện kết luận sạch sớm', () => {
    show(props({ checks: null, roomReview: { loading: true, groups: [] } }));
    expect(screen.getByTestId('profit-alert-bar').textContent).toContain('Đang kiểm tra');
  });

  it('chỉ một dải ở đầu; chạm mở tấm chia nhóm; mục chỉ để đọc không phải nút', () => {
    show(props());
    const bar = screen.getByTestId('profit-alert-bar');
    expect(bar.textContent).toMatch(/1 mục nên đối chiếu/);
    expect(bar.textContent).toMatch(/2 ghi chú/);
    // Chi tiết chưa hiện trên màn trước khi chạm.
    expect(screen.queryByText(/Chi cố định còn thiếu trong tháng/)).toBeNull();

    fireEvent.click(bar);
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).queryByRole('region', { name: 'Cần kiểm chứng' })).toBeNull();
    expect(within(sheet).getByRole('region', { name: 'Nên đối chiếu' }).textContent).toContain('Thiếu chi cố định');
    expect(within(sheet).getByRole('region', { name: 'Để biết' }).textContent).toContain('Chưa kiểm đủ · 1 khoản');
    expect(within(sheet).getByRole('region', { name: 'Để biết' }).textContent).toMatch(/Phòng trống.*2 phòng/);
    // Mục chỉ để đọc không phải nút.
    expect(within(sheet).queryByRole('button', { name: /Phòng trống/ })).toBeNull();
  });

  it('lịch dài nằm dưới tên mục, được xuống dòng và không chiếm cột số tiền', () => {
    const buildings = Array.from({ length: 44 }, (_, i) => ({
      id: String(i), name: 'Toà ' + i, hidden_fixed_expenses: KEEP_ONLY_RENT,
    }));
    const result = computeProfitReportChecks({
      buildings, rows: [rentRow('0', 'b1', 20_000_000)], period: '2026-10-01', today: '2026-10-06',
      feeRates: ['1', '2', '3'].map(buildingId => ({
        buildingId, feeCategory: 'tien_nha', defaultAmount: 20_000_000, dueDay: 15,
      })),
    });
    show(props({ checks: result, roomSummary: null }));
    fireEvent.click(screen.getByTestId('profit-alert-bar'));
    const row = screen.getByTestId('profit-alert-review');
    const title = within(row).getByText('Chưa kiểm đủ · 1 khoản');
    const sub = within(row).getByText(/Chưa ghi nhận · 40 khoản · Chưa đến lịch · 3 khoản/);
    expect(sub.parentElement).toBe(title.parentElement);
    expect(sub.className).toContain('whitespace-normal');
    expect(sub.className).not.toMatch(/truncate|nowrap|line-clamp/);
    expect(row.querySelector('.font-mono')).toBeNull();
  });

  it('chỉ thiếu mức phí hoặc bằng chứng ghi sổ là ghi chú, không báo đỏ', () => {
    const result = computeProfitReportChecks({
      buildings: [{ id: 'B', name: 'Toà B', hidden_fixed_expenses: KEEP_ONLY_RENT }],
      rows: [rentRow('B', 'b1', 20_000_000)], today: '2026-10-22',
    });
    show(props({ checks: result, roomSummary: null }));
    const bar = screen.getByTestId('profit-alert-bar');
    expect(bar.textContent).toContain('1 ghi chú về số liệu');
    fireEvent.click(bar);
    expect(screen.getByRole('region', { name: 'Để biết' }).textContent).toContain('Chưa kiểm đủ · 1 khoản');
    expect(screen.queryByRole('region', { name: 'Cần kiểm chứng' })).toBeNull();
  });

  it('chạm mục mở chi tiết; Lập phiếu chạy sau khi tấm đóng', async () => {
    const onCreateExpense = vi.fn();
    show(props({ actionsFor: () => ({ onCreateExpense }) }));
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

  it('điện thoại tách thấp và thiếu, mở đúng phiếu khi tấm chi tiết đã đóng', async () => {
    const onVoucher = vi.fn();
    const result = computeProfitReportChecks({
      today: '2026-11-01', period: '2026-10-01',
      buildings: ['A', 'B'].map(id => ({ id, name: 'Toà ' + id, hidden_fixed_expenses: KEEP_ONLY_RENT })),
      feeRates: ['A', 'B'].map(buildingId => ({ buildingId, feeCategory: 'tien_nha', defaultAmount: 1_000_000 })),
      rows: [{ ...rentRow('B', 'pc', 600_000), voucherCode: 'PC-1', cashState: 'PAID' }],
    });
    show(props({ checks: result, actionsFor: id => id === 'B' ? { onVoucher } : {} }));
    fireEvent.click(screen.getByTestId('profit-alert-bar'));
    expect(screen.getByTestId('profit-alert-missing').textContent).toContain('≈1tr');
    const short = screen.getByTestId('profit-alert-short');
    expect(short.textContent).toContain('Thấp hơn gợi ý');
    expect(short.textContent).toContain('≈0.4tr');
    fireEvent.click(short);
    expect(screen.queryByText('Toà A')).toBeNull();
    const open = screen.getByText('Xem phiếu PC-1');
    expect(screen.queryByText(/Lập phiếu phần/)).toBeNull();
    fireEvent.click(open);
    await waitFor(() => expect(onVoucher).toHaveBeenCalledWith('pc'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['ERROR', false, 'Số tổng đang lệch', 'Cần kiểm chứng'],
    ['UNAVAILABLE', false, 'Chưa kiểm chứng được số tổng', 'Nên đối chiếu'],
    ['UNAVAILABLE', true, 'Chưa tải được khoản phát sinh sau chốt', 'Nên đối chiếu'],
  ] as const)('mục %s (lỗi sau chốt %s) đóng tấm và mở được thanh kiểm chứng', async (verifyState, isError, label, group) => {
    const onOpenVerify = vi.fn();
    show(props({ checks: null, roomSummary: null, verifyState, onOpenVerify, postLock: { ...props().postLock, isError } }));
    fireEvent.click(screen.getByTestId('profit-alert-bar'));
    expect(screen.getAllByRole('region')).toHaveLength(1);
    const section = screen.getByRole('region', { name: group });
    expect(within(section).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(section).getByRole('button', { name: new RegExp(label) }));
    await waitFor(() => expect(onOpenVerify).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('đóng bằng nút X 44 px không chạy việc nào khác, focus về lại dải', async () => {
    const onOpenVerify = vi.fn();
    show(props({ verifyState: 'ERROR', onOpenVerify }));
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
