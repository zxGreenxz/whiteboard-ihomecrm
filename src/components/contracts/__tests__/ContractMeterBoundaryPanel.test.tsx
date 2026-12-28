// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractMeterBoundaryPanel } from '../ContractMeterBoundaryPanel';

const meter = '00000000-0000-4000-8000-000000000005';
const state = vi.hoisted(() => ({ set: null as Record<string, unknown> | null, entered: null as unknown, mutateAsync: vi.fn() }));
vi.mock('@/hooks/useContractMeterBoundaries', () => ({
  useContractMeterBoundaries: () => ({ isPending: false, isError: false, data: state.set }),
  useReviseContractMeterBoundaries: () => ({ isPending: false, mutateAsync: state.mutateAsync }),
}));
// Bộ ô nhập số: bấm một nút là nhập xong `state.entered`.
vi.mock('../ContractMeterBoundaryFields', () => ({ ContractMeterBoundaryFields: ({ onChange }: { onChange: (value: unknown) => void }) =>
  <button type="button" onClick={() => onChange(state.entered)}>Nhập số</button> }));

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
  const firstPress = async (failure: unknown, after: Record<string, unknown> = { state: 'REVIEW', readings: [reading] }) => {
    state.mutateAsync.mockRejectedValueOnce(failure);
    state.set = set({ state: 'REVIEW', revision: 3, readings: [reading] });
    const view = render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Đã đối soát, giữ số này' }));
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 7 kWh' } });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(1));
    // Trang đọc lại hồ sơ: lần gửi trước (hoặc người khác) đã làm tăng phiên bản.
    state.set = set({ revision: 4, ...after });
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
  it('lần thử lại bị từ chối quyền: lần đầu vẫn chưa rõ, nên lần ba vẫn gửi y nguyên yêu cầu đầu', async () => {
    const first = await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    state.mutateAsync.mockRejectedValueOnce({ code: '42501', message: 'permission denied' });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(3));
    expect(state.mutateAsync.mock.calls.map(([input]) => input)).toEqual([first, first, first]);
  });
  it('lần thử lại bị từ chối vì mốc đã đổi: lần đầu chưa ghi, nên lần ba là yêu cầu mới', async () => {
    const first = await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    state.mutateAsync.mockRejectedValueOnce({ code: 'PT409', message: 'Mốc vừa được người khác sửa' });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(3));
    expect(state.mutateAsync.mock.calls[2][0]).toMatchObject({ expectedRevision: 4 });
    expect(state.mutateAsync.mock.calls[2][0].idempotencyKey).not.toBe(first.idempotencyKey);
  });
  it('trong lúc đó người khác sửa số: không gửi, phải xem lại rồi mới đối soát theo số mới', async () => {
    await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' }, { state: 'REVIEW', readings: [{ ...reading, reading: 1900 }] });
    expect(screen.getByRole('alert').textContent).toContain('Chỉ số vừa được sửa trong lúc bạn đang đối soát');
    expect(screen.getByRole('button', { name: 'Xác nhận đã đối soát' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Đối soát theo số mới' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Đã đối soát thế nào')).toHaveProperty('value', 'Đã thu thêm 7 kWh');
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 4, boundary: { readings: [{ reading: 1900 }] } });
  });
  // Codex soát lượt 3 (29/12/2026): số chốt trên hoá đơn cũng là số người dùng đang so.
  it('trong lúc đó số chốt khi quyết toán đổi: không gửi, phải xem lại', async () => {
    await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' }, { state: 'REVIEW', readings: [{ ...reading, settlement_reading: 1950 }] });
    expect(screen.getByRole('button', { name: 'Xác nhận đã đối soát' })).toHaveProperty('disabled', true);
    expect(screen.getByText(/Chỉ số vừa được sửa trong lúc bạn đang đối soát/)).toBeTruthy();
  });
  it('mốc đã sang «Đã kiểm tra»: sửa lý do rồi bấm nữa thì không gửi thêm yêu cầu mới', async () => {
    await firstPress({ message: 'TypeError: Load failed', details: '', hint: '', code: '' }, { state: 'VERIFIED', readings: [reading] });
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 8 kWh' } });
    press();
    expect((await screen.findByRole('alert')).textContent).toContain('không còn chờ đối soát');
    expect(state.mutateAsync).toHaveBeenCalledTimes(1);
  });
  it('máy chủ từ chối rõ vì mốc vừa đổi: bấm lại là yêu cầu mới, không mắc kẹt ở phiên bản cũ', async () => {
    const first = await firstPress({ code: 'PT409', message: 'Mốc vừa được người khác sửa' });
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 4 });
    expect(state.mutateAsync.mock.calls[1][0].idempotencyKey).not.toBe(first.idempotencyKey);
  });
});

// Nhập số mới khác số đã tính tiền: máy chủ ghi và để «Cần đối soát». Mất phản hồi rồi gửi lại ĐÚNG các số đó bằng yêu cầu mới thì
// máy chủ coi là đã đối soát, dù người dùng chỉ sửa lý do hay giờ đo.
describe('nhập số mới mà mất phản hồi', () => {
  const row = (reading: number) => ({ id: 'r1', meter_id: meter, meter_code: 'E1', meter_type: 'ELECTRICITY', reading, measured_at: '2026-09-28T03:00:00+00:00', evidence: null });
  const typed = (reading: number, measuredAt = '2026-09-28T03:00:00.000Z') => ({ state: 'VERIFIED', readings: [{ meterId: meter, reading, measuredAt, evidence: null }] });
  const panel = () => <ContractMeterBoundaryPanel contractId="contract" roomId="room" canEdit exit={{ state: 'FINALIZED', current_kind: 'EARLY_RETURN' }} />;
  const enter = (value: unknown) => { state.entered = value; fireEvent.click(screen.getByRole('button', { name: 'Nhập số' })); };
  const explain = (text: string) => fireEvent.change(screen.getByLabelText('Lý do bổ sung / sửa'), { target: { value: text } });
  const press = () => fireEvent.click(screen.getByRole('button', { name: 'Lưu chỉ số đã kiểm tra' }));
  /** Mốc đang ghi 1.800; nhập 1.890, máy chủ ghi thành phiên bản 4 «Cần đối soát» nhưng trả lời không về tới máy. */
  const loseReply = async () => {
    state.mutateAsync.mockRejectedValueOnce({ message: 'TypeError: Load failed', details: '', hint: '', code: '' });
    state.set = set({ state: 'VERIFIED', readings: [row(1800)] });
    const view = render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Bổ sung / sửa chỉ số' }));
    enter(typed(1890)); explain('Đọc lại đồng hồ'); press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(1));
    state.set = set({ state: 'REVIEW', revision: 4, readings: [row(1890)] });
    view.rerender(panel());
    return view;
  };
  it.each([
    ['lý do', () => explain('Đọc lại đồng hồ lúc 10 giờ')],
    ['giờ đo', () => enter(typed(1890, '2026-09-28T04:00:00.000Z'))],
  ])('chỉ sửa %s rồi bấm nữa: không gửi, người dùng phải tự bấm «Đã đối soát»', async (_name, edit) => {
    await loseReply();
    edit(); press();
    expect((await screen.findByRole('alert')).textContent).toContain('đang chờ đối soát');
    expect(state.mutateAsync).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Đã đối soát, giữ số này' }));
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 90 kWh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã đối soát' }));
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 4, reason: 'Đã thu thêm 90 kWh' });
  });
  // Codex soát lượt 3 (29/12/2026).
  it('đang thấy nút «Đã đối soát, giữ số này» mà người khác sửa số: nút cũ biến mất, không xác nhận nhầm số của họ', async () => {
    const view = await loseReply();
    explain('Đọc lại đồng hồ lúc 10 giờ'); press();
    await screen.findByRole('button', { name: 'Đã đối soát, giữ số này' });
    state.set = set({ state: 'REVIEW', revision: 5, readings: [row(1700)] });
    view.rerender(panel());
    expect(screen.queryByRole('button', { name: 'Đã đối soát, giữ số này' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Mốc này vừa thay đổi, có thể do người khác sửa');
    expect(state.mutateAsync).toHaveBeenCalledTimes(1);
    press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 5, boundary: { readings: [{ reading: 1890 }] } });
  });
  it.each([
    ['khác giờ đang ghi: ghi giờ vừa nhập, bỏ bằng chứng của giờ cũ', '2026-09-28T04:00:00.000Z', null],
    ['trùng giờ đang ghi: giữ nguyên bằng chứng', '2026-09-28T03:00:00.000Z', 'Ảnh đồng hồ'],
  ])('đối soát sau khi nhập lại cùng số, giờ đo %s', async (_name, measuredAt, evidence) => {
    const view = await loseReply();
    state.set = set({ state: 'REVIEW', revision: 4, readings: [{ ...row(1890), evidence: 'Ảnh đồng hồ' }] });
    view.rerender(panel());
    explain('Đọc lại đồng hồ lúc 10 giờ'); enter(typed(1890, measuredAt)); press();
    fireEvent.click(await screen.findByRole('button', { name: 'Đã đối soát, giữ số này' }));
    expect(!!screen.queryByText(/^Giờ đo sẽ đổi theo lần nhập vừa rồi/)).toBe(evidence === null);
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'), { target: { value: 'Đã thu thêm 90 kWh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã đối soát' }));
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0].boundary.readings).toEqual([{ meterId: meter, reading: 1890, measuredAt, evidence }]);
  });
  it('sửa sang số khác thì là yêu cầu mới, gửi bình thường', async () => {
    await loseReply();
    enter(typed(1895)); press();
    await vi.waitFor(() => expect(state.mutateAsync).toHaveBeenCalledTimes(2));
    expect(state.mutateAsync.mock.calls[1][0]).toMatchObject({ expectedRevision: 4, boundary: { readings: [{ reading: 1895 }] } });
  });
});
