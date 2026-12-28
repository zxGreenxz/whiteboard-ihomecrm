// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractMeterBoundaryPanel } from '../ContractMeterBoundaryPanel';

const meter = '00000000-0000-4000-8000-000000000005';
const state = vi.hoisted(() => ({ set: null as Record<string, unknown> | null, mutateAsync: vi.fn() }));
vi.mock('@/hooks/useContractMeterBoundaries', () => ({
  useContractMeterBoundaries: () => ({ isPending: false, isError: false, data: state.set }),
  useReviseContractMeterBoundaries: () => ({ isPending: false, mutateAsync: state.mutateAsync }),
}));
vi.mock('../ContractMeterBoundaryFields', () => ({ ContractMeterBoundaryFields: () => null }));

const set = (overrides: Record<string, unknown>) => ({
  id: '00000000-0000-4000-8000-000000000009', revision: 3, state: 'MISSING', history: [], effective_on: '2026-09-28',
  readings: [{ id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY', reading: null, measured_at: null, evidence: null }],
  ...overrides,
});
const show = (exit?: { state: 'PENDING' | 'FINALIZED'; current_kind: 'NATURAL_EXPIRY' | 'EARLY_RETURN' | 'FORFEIT' }) =>
  render(<ContractMeterBoundaryPanel contractId="contract" roomId="room" canEdit exit={exit} />);

beforeEach(() => { state.set = null; state.mutateAsync.mockReset().mockResolvedValue({}); });
afterEach(cleanup);

describe('chỉ số lúc trả phòng trong hồ sơ', () => {
  it('bỏ cọc chưa có số chốt: nói rõ không cần, số đầu khách sau do quản lý nhập', () => {
    state.set = set({});
    show({ state: 'FINALIZED', current_kind: 'FORFEIT' });
    expect(screen.getByRole('heading', { name: 'Chỉ số lúc trả phòng · Không cần số chốt' })).toBeTruthy();
    expect(screen.getByText(/Số đầu của khách sau do quản lý nhập khi làm hợp đồng mới/)).toBeTruthy();
  });
  it('còn chờ quyết toán: chỉ đường nhập số ở bước quyết toán', () => {
    state.set = set({});
    show({ state: 'PENDING', current_kind: 'EARLY_RETURN' });
    expect(screen.getByRole('heading', { name: 'Chỉ số lúc trả phòng · Chờ bổ sung' })).toBeTruthy();
    expect(screen.getByText(/Số điện cuối nhập ở bước quyết toán/)).toBeTruthy();
    // Số cuối chỉ nhập một lần ở bước quyết toán: không cho sửa mốc tay khi còn chờ.
    expect(screen.queryByRole('button', { name: 'Bổ sung / sửa chỉ số' })).toBeNull();
  });
  it('đã quyết toán mà chưa có số chốt: yêu cầu bổ sung', () => {
    state.set = set({});
    show({ state: 'FINALIZED', current_kind: 'NATURAL_EXPIRY' });
    expect(screen.getByText(/Đã quyết toán nhưng chưa có chỉ số chốt/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đã đối soát, giữ số này' })).toBeNull();
  });
  it('số lấy từ chỉ số chốt hiện ngày trả phòng, không hiện giờ đo (giờ thật không biết, không theo múi giờ máy)', () => {
    // 23:59:59 giờ VN = 00:59:59 hôm sau ở UTC+8: hiện theo múi giờ máy sẽ lệch sang 29/09.
    state.set = set({ state: 'VERIFIED', readings: [{ id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY',
      reading: 1890, measured_at: '2026-09-28T16:59:59+00:00', evidence: 'Chỉ số chốt khi quyết toán TLY-1' }] });
    show({ state: 'FINALIZED', current_kind: 'EARLY_RETURN' });
    expect(screen.getByRole('heading', { name: 'Chỉ số lúc trả phòng · Đã kiểm tra' })).toBeTruthy();
    expect(screen.getByText(/chốt khi quyết toán, ngày 28\/09\/2026/)).toBeTruthy();
    expect(screen.queryByText(/đo \d/)).toBeNull();
  });
  it('REVIEW: nói rõ chưa khớp số đã tính tiền và chỉ đường đối soát', () => {
    state.set = set({ state: 'REVIEW', readings: [{ id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY',
      reading: 1890, measured_at: '2026-10-01T03:00:00+00:00', evidence: null }] });
    show({ state: 'FINALIZED', current_kind: 'EARLY_RETURN' });
    expect(screen.getByRole('heading', { name: 'Chỉ số lúc trả phòng · Cần đối soát' })).toBeTruthy();
    expect(screen.getByText(/chưa khớp số đã tính tiền khi quyết toán/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đã đối soát, giữ số này' })).toBeTruthy();
  });
  it('phân biệt số đã nhập và số chốt, không tự sửa số cũ', () => {
    state.set = set({ state: 'REVIEW', readings: [{ id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY',
      reading: 250, settlement_reading: 1450, measured_at: '2026-10-01T03:00:00+00:00', evidence: null }] });
    show({ state: 'FINALIZED', current_kind: 'NATURAL_EXPIRY' });
    expect(screen.getByText('250')).toBeTruthy();
    expect(screen.getByText('Số chốt khi quyết toán ngày 28/09/2026 · 1.450')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đã đối soát, giữ số này' }));
    expect(screen.getByRole('alert').textContent).toContain('khác số chốt');
    expect(state.mutateAsync).not.toHaveBeenCalled();
  });
  it('REVIEW: "Đã đối soát" gửi lại đúng số đang ghi kèm lý do', async () => {
    state.set = set({ state: 'REVIEW', readings: [{ id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY',
      reading: 1890, measured_at: '2026-09-28T16:59:59+00:00', evidence: 'Chỉ số chốt khi quyết toán TLY-1' }] });
    show({ state: 'FINALIZED', current_kind: 'EARLY_RETURN' });
    fireEvent.click(screen.getByRole('button', { name: 'Đã đối soát, giữ số này' }));
    const confirm = screen.getByRole('button', { name: 'Xác nhận đã đối soát' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 7 kWh' } });
    fireEvent.click(confirm);
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(1));
    expect(state.mutateAsync.mock.calls[0][0]).toMatchObject({
      setId: '00000000-0000-4000-8000-000000000009', expectedRevision: 3, reason: 'Đã thu thêm 7 kWh',
      boundary: { state: 'VERIFIED', readings: [{ meterId: meter, reading: 1890, measuredAt: '2026-09-28T16:59:59.000Z', evidence: 'Chỉ số chốt khi quyết toán TLY-1' }] },
    });
  });
});

// 28/12/2026: mạng trở lại là hồ sơ được đọc lại với phiên bản mới. Gửi lại cùng số theo phiên bản MỚI thì máy chủ hiểu là «đã đối
// soát» và gỡ cảnh báo, trong khi người dùng chỉ bấm lại vì lần trước không thấy trả lời.
describe('bấm lại sau khi mất phản hồi', () => {
  const reading = { id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY', reading: 1890, measured_at: '2026-09-28T16:59:59+00:00', evidence: 'Chỉ số chốt' };
  const press = () => fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã đối soát' }));
  const panel = () => <ContractMeterBoundaryPanel contractId="contract" roomId="room" canEdit exit={{ state: 'FINALIZED', current_kind: 'EARLY_RETURN' }} />;
  const firstPress = async (failure: unknown) => {
    state.mutateAsync.mockRejectedValueOnce(failure);
    state.set = set({ state: 'REVIEW', revision: 3, readings: [reading] });
    const view = render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Đã đối soát, giữ số này' }));
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 7 kWh' } });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(1));
    // Trang đọc lại hồ sơ: lần gửi trước (hoặc người khác) đã làm tăng phiên bản.
    state.set = set({ state: 'REVIEW', revision: 4, readings: [reading] });
    view.rerender(panel());
    return state.mutateAsync.mock.calls[0][0];
  };
  it('gửi y nguyên yêu cầu cũ, kể cả phiên bản lúc gửi, để máy chủ trả kết quả cũ', async () => {
    const first = await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(first).toMatchObject({ expectedRevision: 3 });
    expect(state.mutateAsync.mock.calls[1][0]).toEqual(first);
  });
  it('sửa nội dung rồi mới bấm lại: là yêu cầu mới theo phiên bản đang xem', async () => {
    const first = await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 8 kWh' } });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 4, reason: 'Đã thu thêm 8 kWh' });
    expect(state.mutateAsync.mock.calls[1][0].idempotencyKey).not.toBe(first.idempotencyKey);
  });
  it('máy chủ từ chối rõ vì mốc vừa đổi: bấm lại là yêu cầu mới, không mắc kẹt ở phiên bản cũ', async () => {
    const first = await firstPress({ code: 'PT409', message: 'Mốc vừa được người khác sửa' });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 4 });
    expect(state.mutateAsync.mock.calls[1][0].idempotencyKey).not.toBe(first.idempotencyKey);
  });
});
