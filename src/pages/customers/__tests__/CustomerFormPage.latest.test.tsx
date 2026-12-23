// @vitest-environment jsdom
// Máy giữ màn vừa xem 1 giờ: mở lại form sửa khách phải đợi bản mới nhất rồi mới dựng form. CustomerForm chỉ đọc giá trị ban
// đầu một lần, nên dựng trên bản cũ rồi Lưu là đè số điện thoại người khác vừa sửa và gỡ xe người khác vừa thêm.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ customer: {} as Record<string, unknown>, vehicles: {} as Record<string, unknown> }));
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: 'c1' }), useNavigate: () => vi.fn(), Link: () => null }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock('@/components/loading/LoadingState', () => ({ LoadingState: () => <p>đang chờ</p> }));
vi.mock('@/components/errors/QueryRegion', () => ({ refetchStartedSources: vi.fn() }));
vi.mock('@/components/customers/CustomerForm', () => ({
  default: ({ defaultValues }: { defaultValues: { phone: string; vehicles: { license_plate: string }[] } }) => (
    <><input aria-label="Số điện thoại" defaultValue={defaultValues.phone} /><p>{defaultValues.vehicles.map((v) => v.license_plate).join(',')}</p></>
  ),
}));
vi.mock('@/hooks/useCustomers', () => ({
  useCustomer: () => io.customer,
  useCreateCustomer: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCustomer: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useVehicles', () => ({ useVehicles: () => io.vehicles }));
import CustomerFormPage from '../CustomerFormPage';

const customer = (phone: string, state: object) => ({ data: { id: 'c1', full_name: 'An', phone }, isLoading: false, isError: false, ...state });
const vehicles = (plates: string[], state: object) => ({ data: { data: plates.map((p) => ({ id: p, license_plate: p, vehicle_type: 'MOTORBIKE' })) }, isLoading: false, isError: false, ...state });
const refreshing = { fetchStatus: 'fetching', isFetchedAfterMount: false }, latest = { fetchStatus: 'idle', isFetchedAfterMount: true };
const offline = { fetchStatus: 'paused', isFetchedAfterMount: false }; // mất mạng: lượt làm tươi treo chờ mạng về
const phoneBox = () => screen.queryByLabelText('Số điện thoại') as HTMLInputElement | null;

beforeEach(() => { io.customer = customer('0900000001', refreshing); io.vehicles = vehicles([], latest); });
afterEach(cleanup);

it.each([['khách', refreshing, latest], ['xe', latest, refreshing], ['khách lúc mất mạng', offline, latest]])('bản cũ của %s đang được làm tươi: chưa dựng form; bản mới về thì form mang bản mới', (_name, customerState, vehicleState) => {
  io.customer = customer('0900000001', customerState);
  io.vehicles = vehicles([], vehicleState);
  const { rerender } = render(<CustomerFormPage />);
  expect(phoneBox()).toBeNull();
  io.customer = customer('0999999999', latest);
  io.vehicles = vehicles(['59A1-123.45'], latest);
  rerender(<CustomerFormPage />);
  expect(phoneBox()?.value).toBe('0999999999');
  expect(screen.getByText('59A1-123.45')).toBeTruthy();
});

it('form đã dựng thì lượt làm tươi sau đó không gỡ form, chữ đang gõ còn nguyên', () => {
  const fresh = { fetchStatus: 'idle', isFetchedAfterMount: false }; // vừa xem trang chi tiết: máy chưa cần hỏi lại
  io.customer = customer('0900000001', fresh);
  io.vehicles = vehicles([], fresh);
  const { rerender } = render(<CustomerFormPage />);
  fireEvent.change(phoneBox()!, { target: { value: '0911111111' } });
  io.customer = customer('0900000001', refreshing);
  rerender(<CustomerFormPage />);
  expect(phoneBox()?.value).toBe('0911111111');
  io.customer = customer('0900000001', { ...latest, isError: true }); // lượt làm tươi ở nền hỏng
  rerender(<CustomerFormPage />);
  expect(phoneBox()?.value).toBe('0911111111');
});
