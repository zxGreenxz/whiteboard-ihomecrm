// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SpecialFeeBatchDialog } from '../SpecialFeeBatchDialog';

const H = vi.hoisted(() => ({ sinh: vi.fn(), preview: { isError: false }, toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('sonner', () => ({ toast: H.toast }));
vi.mock('@/hooks/useSpecialFeeBatch', () => ({
  FEE_LABEL: { wifi: 'Wifi' },
  useSpecialFeePreview: () => ({ data: [{ buildingId: 'b1', buildingName: 'A', feeCategory: 'wifi', amount: 1000, status: 'SẼ_SINH' }], isLoading: false, isError: H.preview.isError, refetch: vi.fn() }),
  useGenerateSpecialFees: () => ({ isPending: false, mutateAsync: H.sinh }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); H.preview.isError = false; });

it('không hỏi sổ quỹ; phiếu sinh ra được báo đang ở Chưa chi', async () => {
  H.sinh.mockResolvedValue({ created: 1, posted: 0, totalAmount: 1000, voucherIds: ['v1'] });
  render(<SpecialFeeBatchDialog open onOpenChange={() => {}} period="2026-12" />);
  expect(screen.queryByText(/sổ quỹ/i)).toBeNull();
  expect(screen.getByText(/Phiếu sinh ra ở Chưa chi/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Sinh 1 phiếu' }));
  await waitFor(() => expect(H.toast.success).toHaveBeenCalledWith('Đã sinh 1 phiếu, tổng 1.000đ. Phiếu nằm ở Chưa chi.'));
  expect(H.sinh).toHaveBeenCalledWith({ period: '2026-12', buildingIds: ['b1'], accountId: null });
});

it('nêu rõ toà bị bỏ qua khi thiếu quyền lập', async () => {
  H.sinh.mockResolvedValue({ created: 0, posted: 0, totalAmount: 0, voucherIds: [], skippedBuildings: ['Toà mẫu'] });
  render(<SpecialFeeBatchDialog open onOpenChange={() => {}} period="2026-12" />);
  fireEvent.click(screen.getByRole('button', { name: 'Sinh 1 phiếu' }));
  await waitFor(() => expect(H.toast.info).toHaveBeenCalledWith('Bỏ qua phí không có quyền lập ở Toà mẫu.'));
});

it('vừa sinh vừa bỏ qua thì vẫn nêu tổng và nơi xem phiếu', async () => {
  H.sinh.mockResolvedValue({ created: 1, posted: 0, totalAmount: 1000, voucherIds: ['v1'], skippedBuildings: ['Toà mẫu'] });
  render(<SpecialFeeBatchDialog open onOpenChange={() => {}} period="2026-12" />);
  fireEvent.click(screen.getByRole('button', { name: 'Sinh 1 phiếu' }));
  await waitFor(() => expect(H.toast.info).toHaveBeenCalledWith(
    'Đã sinh 1 phiếu, tổng 1.000đ. Phiếu nằm ở Chưa chi. Bỏ qua phí không có quyền lập ở Toà mẫu.',
  ));
});

it('chưa đọc được phần xem trước thì khoá nút sinh và cho tải lại', () => {
  H.preview.isError = true;
  render(<SpecialFeeBatchDialog open onOpenChange={() => {}} period="2026-12" />);
  expect(screen.getByRole('button', { name: 'Tải lại' })).toBeTruthy();
  expect((screen.getByRole('button', { name: /^Sinh/ }) as HTMLButtonElement).disabled).toBe(true);
});
