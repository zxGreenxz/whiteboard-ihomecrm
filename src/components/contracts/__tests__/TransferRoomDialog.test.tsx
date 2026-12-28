// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { transferRoomFeedback } from '@/lib/contract-lifecycle/transferRoomFeedback';
import { TransferRoomDialog } from '../TransferRoomDialog';
import { assetLine, handoverRecord, handoverState, resetHandoverState } from './assetHandoversFixture';

const h = vi.hoisted(() => ({
  history: vi.fn(), meters: vi.fn(), rooms: vi.fn(), quote: vi.fn(), mutate: vi.fn(), refetch: vi.fn(), close: vi.fn(), pending: false,
}));
vi.mock('@/hooks/contracts/useContractDetailData', () => ({ useContractHistory: h.history }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({data: []}) }));
vi.mock('@/hooks/useRoomTransferElectric', () => ({useTransferMeters: h.meters}));
vi.mock('@/hooks/useContractOperations', () => ({
  useTransferRoom: () => ({ mutate: h.mutate, isPending: h.pending }),
}));
vi.mock('@/hooks/useRoomTransferQuote', () => ({ useRoomTransferQuote: h.quote }));
vi.mock('@/hooks/useAssetHandovers', async () => (await import('./assetHandoversFixture')).assetHandoverHooks);
vi.mock('@/hooks/useRooms', () => ({ useRooms: h.rooms }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const contract = {
  id: id(1), updated_at: '2026-10-02T03:00:00Z', status: 'ACTIVE',
  room_id: id(2), room: { id: id(2), building_id: id(3), name: 'Phòng nguồn', building: { id: id(3), name: 'Tòa A' } },
  expected_move_out_date: '2026-10-29', rent_price: 100, total_deposit: 90,
} as ContractWithRelations;
const rooms = [
  { id: id(4), building_id: id(3), name: 'Phòng đích', status: 'AVAILABLE', deposit_amount: 130 },
  { id: id(2), building_id: id(3), name: 'Phòng nguồn', status: 'AVAILABLE' },
  { id: id(5), building_id: id(9), name: 'Phòng khác tòa', status: 'AVAILABLE' },
  { id: id(6), building_id: id(3), name: 'Phòng bảo trì', status: 'MAINTENANCE' },
];
const loadRooms = (data = rooms, state = {}) => h.rooms.mockReturnValue({
  data, isError: false, isLoading: false, refetch: h.refetch, ...state,
});
const dialog = (c = contract, open = true) => <TransferRoomDialog contract={c} open={open} onOpenChange={h.close} />;
const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Chuyển phòng' });
const chooseRoom = () => fireEvent.change(screen.getByRole('combobox', { name: /Phòng mới/ }), { target: { value: id(4) } });
const reason = 'Khách cần thêm diện tích';
const enterReason = () => fireEvent.change(screen.getByLabelText(/Lý do chuyển phòng/), { target: { value: reason } });

const quote = { period_start: '2026-10-01', period_end: '2026-10-31', old_days: 14, new_days: 17,
  required_deposit: 130, held_deposit: 90, deposit_shortfall: 40, deposit_surplus: 0,
  period_rent: 230, billed_rent: 250, rent_delta: -20, invoice_id: id(25), invoice_status: 'APPROVED', quote_key: 'cccccccccccccccccccccccccccccccc' };
beforeEach(() => {
  vi.clearAllMocks(); h.history.mockReturnValue({ data: [] }); h.pending = false; loadRooms(); resetHandoverState();
  h.meters.mockReturnValue({data: []});
  h.quote.mockImplementation(input => ({ data: input ? quote : undefined, isError: false, refetch: h.refetch }));
});
afterEach(cleanup);

it('nêu đúng giá đang tính và kỳ bắt đầu giá gia hạn dù hợp đồng từ danh sách chỉ có giá mới', () => {
  h.history.mockReturnValue({ data: [{ type: 'extension', details: {
    id: id(23), status: 'COMPLETED', created_at: '2026-12-05', old_end_date: '2099-02-28',
    old_rent_price: 4500000, rent_effective_from: '2099-03-01', rent_effective_month: '2099-03',
  } }] });
  render(dialog({ ...contract, rent_price: 4700000 }));
  expect(screen.getByText('Giá 4.700.000đ tính từ hoá đơn tháng 3/2099. Trước đó 4.500.000đ.')).toBeTruthy();
  expect(screen.queryByText('Giá thuê hiện tại:')).toBeNull();
});

it('chỉ đọc khi mở, chỉ cho chọn phòng trống khác trong tòa của hợp đồng', () => {
  const ui = render(dialog(contract, false));
  expect(h.rooms).not.toHaveBeenCalled();
  ui.rerender(dialog());
  expect(h.rooms).toHaveBeenCalledWith(id(3), { enabled: true });
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Chọn phòng', 'Phòng đích']);
  expect(screen.getByText(/thanh lý hợp đồng hiện tại rồi lập hợp đồng mới/i)).toBeTruthy();
  expect(screen.getByText(/Báo dọn ngày 29\/10\/2026/)).toBeTruthy();
  expect(submit().disabled).toBe(true);
});

it.each([
  ['giữ nguyên giá khi xóa số đã nhập', '', undefined],
  ['đổi giá khi nhập số dương', '250', 250],
  ['đặt giá 0 khi nhập rõ số 0', '0', 0],
] as const)('%s và chỉ đóng sau khi nhận kết quả thành công', async (_, raw, expected) => {
  render(dialog());
  chooseRoom();
  enterReason();
  const rent = screen.getByLabelText('Giá thuê mới');
  fireEvent.change(rent, { target: { value: '123' } });
  fireEvent.change(rent, { target: { value: raw } });
  fireEvent.change(screen.getByLabelText(/Ngày chuyển/), { target: { value: '15102026' } });
  fireEvent.click(submit());
  await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
  expect(h.mutate.mock.calls[0][0]).toMatchObject({
    contractId: contract.id, expectedUpdatedAt: contract.updated_at, newRoomId: id(4),
    newRentPrice: expected, newDeposit: 130, quoteKey: 'cccccccccccccccccccccccccccccccc', transferDate: '2026-10-15', notes: reason, noticeReason: reason,
  });
  expect(h.close).not.toHaveBeenCalled();
  h.mutate.mock.calls[0][1].onSuccess();
  expect(h.close).toHaveBeenCalledWith(false);
});

it('chặn ngày trống, ngày sai và lý do quá ngắn', async () => {
  render(dialog());
  chooseRoom();
  const date = screen.getByLabelText(/Ngày chuyển/);
  fireEvent.change(date, { target: { value: '' } });
  fireEvent.click(submit());
  expect(submit().disabled).toBe(true);
  fireEvent.change(date, { target: { value: '31022026' } });
  fireEvent.click(submit());
  expect(screen.getByText(/Nhập ngày hợp lệ/)).toBeTruthy();
  fireEvent.change(date, { target: { value: '20102026' } });
  fireEvent.change(screen.getByLabelText(/Lý do chuyển phòng/), { target: { value: 'ngắn' } });
  fireEvent.click(submit());
  await screen.findByText(/Nhập lý do cụ thể/);
  expect(h.mutate).not.toHaveBeenCalled();
});

it('giữ thông tin đang nhập khi cùng phiên bản và chặn ghi nếu phiên bản đã đổi', () => {
  const ui = render(dialog());
  chooseRoom();
  enterReason();
  ui.rerender(dialog({ ...contract }));
  expect(screen.getByDisplayValue(reason)).toBeTruthy();
  expect(submit().disabled).toBe(false);
  const changed = { ...contract, updated_at: '2026-10-03T04:05:06Z' };
  ui.rerender(dialog(changed));
  expect(screen.getByDisplayValue(reason)).toBeTruthy();
  expect(screen.getByText(/Hợp đồng đã thay đổi/)).toBeTruthy();
  expect(submit().disabled).toBe(true);
  ui.rerender(dialog(changed, false));
  ui.rerender(dialog(changed));
  expect(screen.queryByDisplayValue(reason)).toBeNull();
  chooseRoom();
  expect(submit().disabled).toBe(false);
});

it('phân biệt đang tải, lỗi có nút thử lại, hết phòng và toà nguồn bị thiếu', () => {
  loadRooms([], { isLoading: true });
  const ui = render(dialog());
  expect(screen.getByRole('status').textContent).toMatch(/Đang tải danh sách phòng/);
  loadRooms(rooms, { isError: true });
  ui.rerender(dialog());
  expect(screen.getByRole('alert').textContent).toMatch(/Không tải được danh sách phòng/);
  expect(submit().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(h.refetch).toHaveBeenCalledTimes(1);
  loadRooms([]);
  ui.rerender(dialog());
  expect(screen.getByText(/hiện không có phòng trống/)).toBeTruthy();
  ui.rerender(dialog({ ...contract, room: null }));
  expect(h.rooms).toHaveBeenLastCalledWith(undefined, { enabled: false });
  expect(screen.getByRole('alert').textContent).toMatch(/Chưa xác định được tòa nhà/);
});

it('chặn gửi nếu phòng đã chọn hết trống hoặc yêu cầu đang xử lý', () => {
  const ui = render(dialog());
  chooseRoom();
  enterReason();
  loadRooms([]);
  ui.rerender(dialog());
  expect(screen.getByRole('alert').textContent).toMatch(/Phòng đã chọn không còn trống/);
  expect(submit().disabled).toBe(true);
  loadRooms();
  h.pending = true;
  ui.rerender(dialog());
  expect(submit().disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Hủy' }).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  expect(h.mutate).not.toHaveBeenCalled();
});

it('loại phòng máy chủ báo vừa có hợp đồng dù danh sách vẫn còn phòng đó và giữ bản nhập', async () => {
  const nextRoom = { ...rooms[0], id: id(7), name: 'Phòng còn trống' };
  loadRooms([...rooms, nextRoom]);
  render(dialog());
  chooseRoom();
  enterReason();
  fireEvent.change(screen.getByLabelText('Giá thuê mới'), { target: { value: '250' } });
  fireEvent.change(screen.getByLabelText(/Ngày chuyển/), { target: { value: '15102026' } });
  fireEvent.click(submit());
  await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
  act(() => h.mutate.mock.calls[0][1].onError({ code: 'P0001', message: 'Phòng mới đã có hợp đồng đang hiệu lực' }));
  expect(screen.queryByRole('option', { name: 'Phòng đích' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/không còn trống/);
  expect(submit().disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: nextRoom.id } });
  fireEvent.click(submit());
  await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(2));
  expect(h.mutate.mock.calls[1][0]).toMatchObject({ newRoomId: nextRoom.id, newRentPrice: 250, transferDate: '2026-10-15', notes: reason });
});

it('điền cọc theo từng phòng, dùng cọc HĐ khi phòng không có cấu hình và chấp nhận mức cọc bằng 0', () => {
  const fallback = { ...rooms[0], id: id(8), name: 'Chưa có giá cọc', deposit_amount: undefined };
  const noDeposit = { ...rooms[0], id: id(9), name: 'Miễn cọc', deposit_amount: 0 };
  loadRooms([...rooms, fallback, noDeposit]);
  render(dialog());
  chooseRoom();
  const deposit = screen.getByLabelText<HTMLInputElement>('Tiền cọc yêu cầu ở phòng mới');
  expect(deposit.value).toBe('130');
  fireEvent.change(deposit, { target: { value: '150' } });
  expect(h.quote).toHaveBeenLastCalledWith(expect.objectContaining({ newDeposit: 150 }));
  fireEvent.change(deposit, { target: { value: '' } });
  expect(submit().disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: fallback.id } });
  expect(deposit.value).toBe('90');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: noDeposit.id } });
  expect(deposit.value).toBe('0');
  expect(h.quote).toHaveBeenLastCalledWith(expect.objectContaining({ newDeposit: 0 }));
});

it('chỉ gửi sau khi có báo giá mới, cho tải lại khi lỗi và hiển thị số âm theo chiều giảm', () => {
  h.quote.mockReturnValue({ isError: false });
  const ui = render(dialog());
  chooseRoom();
  expect(screen.getByText(/Đang tính cọc/)).toBeTruthy();
  expect(submit().disabled).toBe(true);
  h.quote.mockReturnValue({ isError: true, error: new Error('offline'), refetch: h.refetch });
  ui.rerender(dialog());
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại số liệu' }));
  expect(h.refetch).toHaveBeenCalled();
  expect(submit().disabled).toBe(true);
  h.quote.mockReturnValue({ data: { ...quote, deposit_shortfall: 0, deposit_surplus: 10 } });
  ui.rerender(dialog());
  expect(screen.getByText('Cọc dư tiếp tục giữ')).toBeTruthy();
  expect(screen.getByText('Điều chỉnh giảm')).toBeTruthy();
  expect(screen.getByText('20 đ')).toBeTruthy();
  expect(submit().disabled).toBe(false);
});

it('nhắc từng hoá đơn tương lai theo giá cũ và vẫn cho chuyển', () => {
  h.quote.mockReturnValue({ data: { ...quote, future_invoices: [
    { billing_month: '2026-11', rent_amount: 3000000 }, { billing_month: '2027-01', rent_amount: 3200000 },
  ] } });
  render(dialog());
  chooseRoom();
  enterReason();
  expect(screen.getByText(/Hoá đơn T11\/2026 đang ghi tiền phòng 3\.000\.000đ, chưa theo giá phòng mới/)).toBeTruthy();
  expect(screen.getByText(/Hoá đơn T1\/2027 đang ghi tiền phòng 3\.200\.000đ, chưa theo giá phòng mới/)).toBeTruthy();
  expect(submit().disabled).toBe(false);
});

it('khoá xác nhận khi xem trước báo đã trừ dư dù còn bản tính lần trước', () => {
  const message = 'Hoá đơn tháng 10/2026 đã trừ 180.000đ tiền dư. Huỷ hoá đơn này, chuyển phòng, rồi lập lại.';
  h.quote.mockReturnValue({ data: quote, isError: true, error: { code: '55000', message }, refetch: h.refetch });
  render(dialog());
  chooseRoom();
  enterReason();
  expect(screen.getByText(message)).toBeTruthy();
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(h.mutate).not.toHaveBeenCalled();
});

it('kỳ chưa lập hóa đơn chỉ báo tiền thuê sẽ dùng khi lập hóa đơn', () => {
  h.quote.mockReturnValue({ data: { ...quote, invoice_id: null, invoice_status: null, billed_rent: 0, rent_delta: 230 } });
  render(dialog());
  chooseRoom();
  expect(screen.getByText(/Kỳ này chưa có hóa đơn/)).toBeTruthy();
  expect(screen.queryByText('Điều chỉnh tăng')).toBeNull();
});

it('giải thích phần điều chỉnh đã có trên hóa đơn trong tổng tiền thuê cả kỳ', () => {
  h.quote.mockReturnValue({ data: { ...quote, scheduled_rent: 260, rent_override: -30 } });
  render(dialog());
  chooseRoom();
  expect(screen.getByText('Tiền thuê theo số ngày ở từng phòng').nextElementSibling?.textContent).toBe('260 đ');
  expect(screen.getByText('Điều chỉnh đã có trên hóa đơn').nextElementSibling?.textContent).toBe('−30 đ');
  expect(screen.getByText('Tiền thuê cả kỳ').nextElementSibling?.textContent).toBe('230 đ');
});

describe('tài sản khi chuyển phòng', () => {
  const lamp = assetLine('Đèn bàn', { asset_id: id(41) });
  const loadAssets = () => {
    handoverState.records = [handoverRecord({ contract_id: contract.id, room_id: id(2), lines: [assetLine('Tủ lạnh'), assetLine('Ghế', { quantity: 4 })] })];
    handoverState.stock = { [id(4)]: { lines: [lamp], notes: [] } };
  };
  const fill = (day = '15102026') => {
    chooseRoom(); enterReason();
    fireEvent.change(screen.getByLabelText(/Ngày chuyển/), { target: { value: day } });
  };
  const toggleAssets = () => fireEvent.click(screen.getByRole('button', { name: /^Tài sản/ }));
  const succeed = async () => {
    fireEvent.click(submit());
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
    await act(async () => { h.mutate.mock.calls[0][1].onSuccess(); });
  };

  it('chuyển xong mới ghi trả phòng cũ rồi nhận phòng mới, đúng danh sách và ngày chuyển', async () => {
    loadAssets();
    render(dialog());
    fill();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Kết quả kiểm Tủ lạnh' })).getByRole('radio', { name: 'Mất' }));
    fireEvent.click(submit());
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
    expect(Object.keys(h.mutate.mock.calls[0][0]).filter(key => /asset|photo|handover/i.test(key))).toEqual([]);
    expect(handoverState.record).not.toHaveBeenCalled();
    await act(async () => { h.mutate.mock.calls[0][1].onSuccess(); });
    await waitFor(() => expect(h.close).toHaveBeenCalledWith(false));
    expect(handoverState.record.mock.calls.map(([input]) => input)).toEqual([
      expect.objectContaining({ contractId: contract.id, type: 'CHECK_OUT', roomId: id(2), date: '2026-10-15', requestId: expect.any(String), lines: [
        expect.objectContaining({ name: 'Tủ lạnh', result: 'MISSING', affected_quantity: 1 }), expect.objectContaining({ name: 'Ghế', result: 'OK' })] }),
      expect.objectContaining({ contractId: contract.id, type: 'CHECK_IN', roomId: id(4), date: '2026-10-15', requestId: expect.any(String), lines: [lamp] }),
    ]);
  });

  it('ghi biên bản hỏng không thành chuyển phòng hỏng; bấm lại chỉ gửi phần chưa xong với đúng mã cũ', async () => {
    loadAssets();
    handoverState.record.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({});
    render(dialog());
    fill();
    await succeed();
    expect((await screen.findByRole('alert')).textContent).toContain('Đã chuyển phòng. Chưa lưu được biên bản tài sản');
    expect(h.close).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Chuyển phòng' })).toBeNull();
    expect(screen.getByDisplayValue('Tủ lạnh')).toBeTruthy();
    expect(screen.queryByDisplayValue('Đèn bàn')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu lại biên bản' }));
    await waitFor(() => expect(h.close).toHaveBeenCalledWith(false));
    const calls = handoverState.record.mock.calls.map(([input]) => input);
    expect(calls.map(input => input.type)).toEqual(['CHECK_OUT', 'CHECK_IN', 'CHECK_OUT']);
    expect(calls[2]).toEqual(calls[0]);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it('sửa danh sách rồi mới lưu lại thì dùng mã mới, đóng hộp thì thôi', async () => {
    loadAssets();
    handoverState.record.mockRejectedValue(new TypeError('Failed to fetch'));
    render(dialog());
    fill();
    await succeed();
    await screen.findByRole('button', { name: 'Lưu lại biên bản' });
    fireEvent.change(screen.getByDisplayValue('Tủ lạnh'), { target: { value: 'Tủ lạnh nhỏ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu lại biên bản' }));
    await waitFor(() => expect(handoverState.record).toHaveBeenCalledTimes(4));
    const calls = handoverState.record.mock.calls.map(([input]) => input);
    expect(calls[2].requestId).not.toBe(calls[0].requestId);
    expect(calls[2].lines[0].name).toBe('Tủ lạnh nhỏ');
    expect(calls[3].requestId).toBe(calls[1].requestId);
    fireEvent.click(await screen.findByRole('button', { name: 'Đóng' }));
    expect(h.close).toHaveBeenCalledWith(false);
  });

  it('không có món nào hoặc chưa tải được danh sách thì vẫn chuyển và không gọi ghi biên bản', async () => {
    handoverState.failed = true;
    render(dialog());
    fill();
    expect(screen.getAllByText('Chưa tải được tài sản của phòng.')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Tải lại' })[0]);
    expect(handoverState.refetch).toHaveBeenCalledOnce();
    await succeed();
    expect(h.close).toHaveBeenCalledWith(false);
    expect(handoverState.record).not.toHaveBeenCalled();
  });

  it('ngày chuyển ở tương lai: máy chủ luôn từ chối nên khoá nút và nói cách sửa', () => {
    loadAssets();
    render(dialog());
    fill('15102099');
    expect(screen.getByText('Ngày chuyển chưa tới. Chọn ngày khách thực tế chuyển phòng, từ hôm nay trở về trước.')).toBeTruthy();
    expect((submit() as HTMLButtonElement).disabled).toBe(true);
  });

  it('dòng sai thì mở khối báo lỗi tại chỗ và chưa chuyển; sửa xong chuyển được', async () => {
    loadAssets();
    render(dialog());
    fill();
    fireEvent.change(screen.getByDisplayValue('Đèn bàn'), { target: { value: '' } });
    toggleAssets();
    fireEvent.click(submit());
    expect((await within(screen.getByRole('region', { name: 'Tài sản' })).findByRole('alert')).textContent).toBe('Phòng Phòng đích. Tài sản dòng 1: chưa có tên.');
    const name = await waitFor(() => screen.getAllByPlaceholderText('Ví dụ: Tủ lạnh').find(input => !(input as HTMLInputElement).value)!);
    expect(h.mutate).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: 'Đèn đứng' } });
    fireEvent.click(submit());
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
  });
});

it('dừng ở ô thiếu số, chặn số giảm, hiện tiền theo phòng cũ và gửi chỉ số, đơn giá', async () => {
  h.meters.mockReturnValue({data: [{meter_id:id(6),meter_name:'Đồng hồ A',previous_reading:1263,reading_id:id(7),unit_price:3500,qr:false}]});
  render(dialog()); chooseRoom(); enterReason();
  const input=screen.getByLabelText('Số cuối ngày chuyển');
  fireEvent.click(submit());
  await waitFor(()=>expect(document.activeElement).toBe(input));
  fireEvent.change(input,{target:{value:'1200'}});
  fireEvent.click(submit());
  await screen.findByText(/Số cuối phải từ/);
  expect(h.mutate).not.toHaveBeenCalled();
  fireEvent.change(input,{target:{value:'1399'}});
  expect(screen.getByText(/Tạm tính 476.000/)).toBeTruthy();
  fireEvent.click(submit());
  await waitFor(()=>expect(h.mutate).toHaveBeenCalledTimes(1));
  expect(h.mutate.mock.calls[0][0].electric).toEqual([{meter_id:id(6),reading_id:id(7),previous_reading:1263,current_reading:1399,unit_price:3500}]);
});

it('đồng hồ QR chỉ dẫn sang Ghi chỉ số và chặn số gõ tay', async () => {
  h.meters.mockReturnValue({data: [{meter_id:id(6),meter_name:'QR',previous_reading:1263,reading_id:id(7),unit_price:3500,qr:true}]});
  render(dialog()); chooseRoom(); enterReason();
  expect(screen.getByText(/chốt bằng ảnh ở Ghi chỉ số/)).toBeTruthy();
  await act(async()=>fireEvent.click(submit()));
  expect(h.mutate).not.toHaveBeenCalled();
});

it('bản cũ thiếu chỉ số được hướng dẫn tải lại và mở Chuyển phòng', () => {
  const message = 'Tải lại trang web, rồi vào Hợp đồng bấm Chuyển phòng để nhập số điện phòng cũ';
  expect(transferRoomFeedback({ code: '22023', hint: 'job_rule:transfer_requires_web', message }).description).toContain(message);
});

it('máy chủ cũ không có truy vấn đồng hồ, chuyển theo v2', async () => {
  h.meters.mockReturnValue({data: null});
  render(dialog()); chooseRoom(); enterReason();
  expect(screen.queryByRole('region', { name: 'Điện phòng cũ' })).toBeNull();
  fireEvent.click(submit());
  await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
  expect(h.mutate.mock.calls[0][0].electric).toBeUndefined();
});

it('dùng giá riêng từ máy chủ kể cả khi mở hợp đồng rút gọn', async () => {
  h.meters.mockReturnValue({ data: [{meter_id:id(6),meter_name:'Điện',previous_reading:1200,reading_id:id(7),unit_price:3900,qr:false}] });
  render(dialog()); chooseRoom(); enterReason();
  fireEvent.change(screen.getByLabelText('Số cuối ngày chuyển'), {target:{value:'1300'}});
  expect(screen.getByText(/Tạm tính 390.000/)).toBeTruthy();
  fireEvent.click(submit());
  await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
  expect(h.mutate.mock.calls[0][0].electric[0].unit_price).toBe(3900);
});
