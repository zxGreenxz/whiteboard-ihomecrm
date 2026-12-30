// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ProfitRoomReview from '../ProfitRoomReview';

const mocked = vi.hoisted(() => ({ review: vi.fn(), refresh: vi.fn() }));
vi.mock('@/hooks/useProfitIncomeReview', () => ({ useProfitIncomeReview: mocked.review }));
const actions = { closeActions: vi.fn(), openPayments: vi.fn() };
const props = {
  period: '2024-02-01', organizationId: 'o', buildings: [{ id: 'a', name: 'Nhà A' }], actions,
  schedule: { data: [], isLoading: false, isError: false },
};
const where = { buildingId: 'a', roomId: 'r', roomName: '101' };
const roomSources = {
  rooms: [{ id: 'r', name: '101', building_id: 'a', contracts: [] }],
  notes: new Map([['r', { ...where, kind: 'vacant', reason: 'Thanh lý HĐ', vacantSince: '2024-02-20' }]]),
  invoices: [{ id: 'i', invoice_number: 'HD01', status: 'PARTIAL_PAID', paid_amount: 3000000, due_date: '2024-02-08', is_overdue: true }],
  debtComplete: true,
};
const issues = [
  { ...where, key: 'debt', kind: 'debt', amount: 2000000, invoiceId: 'i' },
  { ...where, key: 'edit', kind: 'adjustment', label: 'Điều chỉnh hoá đơn chờ rà', invoiceId: 'i' },
  { ...where, key: 'exit', kind: 'return', label: 'Trả phòng chờ quyết toán' },
];
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('mở đúng hoá đơn và các lần thu, tách chờ quyết toán và trống cuối kỳ khỏi số nợ', () => {
  const onInvoice = vi.fn();
  actions.closeActions.mockReturnValue({ onInvoice, onRoom: vi.fn() });
  mocked.review.mockReturnValue({ roomSources, issues, errors: [] });
  render(<ProfitRoomReview {...props} />);
  expect(mocked.review).toHaveBeenCalledWith({ organizationId: 'o', period: '2024-02-01', buildingIds: ['a'], enabled: true, preview: true });
  const title = screen.getByText(/Còn phải thu · 1 hoá đơn · 1 phòng/);
  expect(title.textContent).toContain('2.000.000');
  expect(title.textContent).toContain('1 quá hạn');
  fireEvent.click(title);
  expect(screen.getByText('Thu một phần')).toBeTruthy();
  expect(screen.getByText(/Hạn thanh toán 08\/02\/2024/)).toBeTruthy();
  const balance = within(title.closest('details')!);
  fireEvent.click(balance.getByRole('button', { name: 'Xem hoá đơn' }));
  fireEvent.click(balance.getByRole('button', { name: 'Các lần thu' }));
  expect(onInvoice).toHaveBeenCalledWith('i');
  expect(actions.openPayments).toHaveBeenCalledWith('i', 'a');
  expect(screen.getByText(/Điều chỉnh chờ rà · 1 hoá đơn/)).toBeTruthy();
  expect(screen.getByText(/Trả phòng cần rà · 1 hợp đồng/)).toBeTruthy();
  expect(screen.getByText('Vận hành · Trống cuối kỳ · 1 phòng')).toBeTruthy();
  expect(screen.getByText(/Trống 9 ngày từ 20\/02/)).toBeTruthy();
});

it('giữ nhóm đang mở khi làm mới và thêm nhóm nháp, không để số cũ khi mất quyền', () => {
  actions.closeActions.mockReturnValue({ onInvoice: vi.fn() });
  mocked.review.mockReturnValue({ roomSources, issues, errors: [] });
  const { rerender } = render(<ProfitRoomReview {...props} />);
  const debt = screen.getByText(/Còn phải thu · 1 hoá đơn/).closest('details')!;
  fireEvent.click(debt.querySelector('summary')!);
  expect(debt.open).toBe(true);
  const draft = { id: 'd', status: 'DRAFT', room_id: 'r', building_id: 'a', invoice_number: 'HD-2' };
  mocked.review.mockReturnValue({ roomSources: { ...roomSources, invoices: [draft, ...roomSources.invoices] }, issues, errors: [] });
  rerender(<ProfitRoomReview {...props} />);
  expect(screen.getByText(/Còn phải thu · 1 hoá đơn/).closest('details')?.open).toBe(true);
  const drafts = screen.getByText(/Nháp hoặc chờ duyệt/).closest('details')!;
  fireEvent.click(drafts.querySelector('summary')!);
  expect(within(drafts).getByText('Hoá đơn nháp')).toBeTruthy();
  expect(within(drafts).queryByText('Các lần thu')).toBeNull();
  mocked.review.mockReturnValue({ issues: [], errors: ['Mất quyền'] });
  rerender(<ProfitRoomReview {...props} />);
  expect(screen.queryByText(/HD01/)).toBeNull();
});

it('ghi rõ phạm vi nợ còn thiếu, không tạo lối mở thiếu quyền, cho tải lại nguồn bị lỗi', () => {
  actions.closeActions.mockReturnValue({});
  mocked.review.mockReturnValue({ roomSources: { ...roomSources, debtComplete: false }, issues,
    errors: ['Thiếu quyền xem hoá đơn ở một số toà.'], refresh: mocked.refresh });
  const retry = vi.fn();
  render(<ProfitRoomReview {...props} schedule={{ ...props.schedule, isError: true, refetch: retry }} />);
  fireEvent.click(screen.getByText(/Còn phải thu trong phần đã kiểm/));
  expect(screen.queryByText('Xem hoá đơn')).toBeNull();
  expect(screen.queryByText('Các lần thu')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('Thiếu quyền');
  fireEvent.click(screen.getByText('Tải lại dữ liệu'));
  expect(mocked.refresh).toHaveBeenCalledOnce();
  expect(retry).toHaveBeenCalledOnce();
});
