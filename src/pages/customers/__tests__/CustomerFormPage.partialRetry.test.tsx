// @vitest-environment jsdom
// Đợt 8: sửa khách mà xe chưa đồng bộ xong (khách ĐÃ cập nhật) thì báo và cho LƯU LẠI: lần lưu sau nhận xe đã lưu theo
// biển số nên không tạo trùng. Tạo khách hỏng xe (đường tạo mới, đợt 4/9) vẫn khoá form như trước: lưu lại sẽ tạo khách thứ hai.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ update: vi.fn(), create: vi.fn(), navigate: vi.fn(), params: { id: 'c1' } as { id?: string } }));
vi.mock('react-router-dom', () => ({ useParams: () => io.params, useNavigate: () => io.navigate, Link: ({ children }: { children: unknown }) => children }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock('@/components/loading/LoadingState', () => ({ LoadingState: () => null }));
vi.mock('@/components/errors/QueryRegion', () => ({ refetchStartedSources: vi.fn() }));
vi.mock('@/components/customers/CustomerForm', () => ({
  default: ({ onSubmit, isSubmitting, locked }: { onSubmit: (data: unknown) => unknown; isSubmitting: boolean; locked: boolean }) => (
    <button type="button" disabled={isSubmitting || locked} onClick={() => {
      // Form thật bắt lỗi lưu để hiện câu báo; ở đây chỉ cần không để lỗi trôi ra ngoài bài thử.
      void Promise.resolve(onSubmit({ full_name: 'An', vehicles: [{ vehicle_type: 'CAR', license_plate: '51F-222.22' }] })).catch(() => {});
    }}>{isSubmitting ? 'Đang lưu...' : 'Lưu'}</button>
  ),
}));
vi.mock('@/hooks/useCustomers', () => ({
  useCustomer: () => ({ data: { id: 'c1', full_name: 'An', customer_type: 'INDIVIDUAL', phone: '0900000001', is_foreign: false }, isLoading: false, isError: false, fetchStatus: 'idle' }),
  useCreateCustomer: () => ({ mutateAsync: io.create, isPending: false }),
  useUpdateCustomer: () => ({ mutateAsync: io.update, isPending: false }),
}));
vi.mock('@/hooks/useVehicles', () => ({ useVehicles: () => ({ data: { data: [] }, isLoading: false, isError: false, fetchStatus: 'idle' }) }));
import CustomerFormPage from '../CustomerFormPage';
import { FinancialWorkflowError, RepeatableWriteUnknownError } from '@/lib/financialWorkflow';

afterEach(() => { cleanup(); vi.resetAllMocks(); io.params = { id: 'c1' }; });
const vehicleError = () => new FinancialWorkflowError('Khách hàng đã cập nhật nhưng phương tiện chưa đồng bộ xong.', 'partial', [{ id: 'c1', label: 'Đã cập nhật khách hàng' }]);

it('sửa khách, xe chưa xong: báo, form không khoá, lưu lại đồng bộ tiếp rồi về danh sách', async () => {
  io.update.mockResolvedValueOnce({ customer: { id: 'c1', full_name: 'An' }, vehicleError: vehicleError() }).mockResolvedValueOnce({ customer: { id: 'c1', full_name: 'An' } });
  render(<CustomerFormPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('c1'));
  expect(io.navigate).not.toHaveBeenCalled();
  const again = screen.getByRole('button', { name: 'Lưu' });
  expect((again as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(again);
  await waitFor(() => expect(io.navigate).toHaveBeenCalledWith('/customers'));
  expect(io.update).toHaveBeenCalledTimes(2);
});

it('chưa rõ đã tạo khách hay chưa: bấm lại trên cùng trang mang cùng một dấu, mở trang lần khác là dấu khác', async () => {
  io.params = {};
  io.create.mockRejectedValue(new RepeatableWriteUnknownError('tạo khách hàng', new TypeError('Load failed'), [{ id: 'c9', label: 'Mã khách hàng' }]));
  const press = async (times: number) => {
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(io.create).toHaveBeenCalledTimes(times));
  };
  const page = render(<CustomerFormPage />);
  await press(1);
  // App thật vẽ lại trang khi lệnh chuyển sang «đang gửi» rồi «hỏng»: dấu phải giữ nguyên qua các lượt vẽ.
  page.rerender(<CustomerFormPage />);
  await press(2);
  page.unmount();
  render(<CustomerFormPage />);
  await press(3);
  const [first, again, other] = io.create.mock.calls.map(([input]) => (input as { entryKey?: unknown }).entryKey);
  expect(first).toMatch(/\S/);
  expect(again).toBe(first);
  expect(other).not.toBe(first);
});

it('tạo khách, xe chưa xong: form vẫn khoá (lưu lại sẽ tạo khách thứ hai)', async () => {
  io.params = {};
  io.create.mockResolvedValueOnce({ customer: { id: 'c9', full_name: 'Bình' }, vehicleError: vehicleError() });
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  render(<CustomerFormPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('c9'));
  expect(scroll.mock.contexts).toEqual([screen.getByRole('alert')]);
  expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
  expect(io.create).toHaveBeenCalledTimes(1);
});
