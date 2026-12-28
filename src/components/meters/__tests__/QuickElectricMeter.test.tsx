// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { QuickElectricMeter } from '../MeterForm';

const io = vi.hoisted(() => ({
  create: vi.fn(), check: vi.fn(), created: vi.fn(), invoice: vi.fn(),
  lookup: vi.fn(), permissions: vi.fn(),
}));
vi.mock('@/hooks/useMeters', () => ({
  useMeters: io.lookup,
  useCreateMeter: () => ({ mutateAsync: io.create, isPending: false }),
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: io.permissions }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: vi.fn() }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: vi.fn() }));

const request = {
  building_id: 'b1', room_id: 'r1', meter_type: 'ELECTRICITY',
  code: 'CTD-Tòa-A-101', initial_reading: 0,
};
const receipt = { ...request, id: 'm1', organization_id: 'org1' };
beforeEach(() => {
  io.permissions.mockReturnValue({ data: { meters: { create: { building_ids: ['b1'], org_wide: false } } } });
  io.lookup.mockReturnValue({ data: [], refetch: io.check });
  io.check.mockResolvedValue({ data: [] });
  io.create.mockResolvedValue(receipt);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function renderCell(buildingId = 'b1', org = 'org1', onOpenChange = vi.fn()) {
  return render(<form onSubmit={io.invoice}>
    <QuickElectricMeter buildingOrganizationId={org} onOpenChange={onOpenChange} buildingId={buildingId} buildingName="Tòa A" roomId="r1" roomName="101" onCreated={io.created} />
  </form>);
}
function openCell() {
  renderCell();
  expect(io.lookup).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Tạo công tơ điện phòng 101' }));
  expect(io.lookup).toHaveBeenCalledWith('r1', 'ELECTRICITY');
  return screen.getByLabelText('Chỉ số đầu (kWh)') as HTMLInputElement;
}
function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Tạo công tơ' }));
}

describe('Tạo nhanh công tơ từ hóa đơn', () => {
  it('ẩn nút khi không có quyền tạo ở tòa đã chọn', () => {
    renderCell('b2');
    expect(screen.queryByRole('button')).toBeNull();
    expect(io.lookup).not.toHaveBeenCalled();
  });

  it('không cho tạo nếu tòa thuộc công ty khác, kể cả với quyền toàn công ty', () => {
    io.permissions.mockReturnValue({ data: { meters: { create: { org_wide: true } } } });
    renderCell('b1', 'org2');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('rời màn hình khi đang kiểm tra phòng thì không ghi và không khóa hóa đơn', async () => {
    const onOpenChange = vi.fn();
    const view = renderCell('b1', 'org1', onOpenChange);
    let finish!: () => void;
    io.check.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ data: [] }); }));
    fireEvent.click(screen.getByRole('button', { name: 'Tạo công tơ điện phòng 101' }));
    fireEvent.change(screen.getByLabelText('Chỉ số đầu (kWh)'), { target: { value: '0' } });
    save();
    await waitFor(() => expect(io.check).toHaveBeenCalled());
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    view.unmount();
    await act(async () => { finish(); });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(io.create).not.toHaveBeenCalled();
  });

  it('hủy khi đang nhập không lưu công tơ hay gửi hóa đơn', () => {
    openCell();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(io.create).not.toHaveBeenCalled();
    expect(io.invoice).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('yêu cầu nhập số đầu và chấp nhận số 0 rõ ràng', async () => {
    const input = openCell();
    expect(input.value).toBe('');
    save();
    await screen.findByText(/Vui lòng nhập chỉ số đầu/);
    expect(io.create).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '0' } });
    save();
    await waitFor(() => expect(io.created).toHaveBeenCalledWith({ id: 'm1', initial_reading: 0 }));
    expect(io.create).toHaveBeenCalledWith(request);
    expect(io.invoice).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['-3', '1.234', '100000000', 'abc'])('không làm tròn hoặc tự thay số sai %s', async value => {
    fireEvent.change(openCell(), { target: { value } });
    save();
    await screen.findByText(/Nhập số từ 0/);
    expect(io.create).not.toHaveBeenCalled();
  });

  it('giữ số lẻ khi sửa mã trùng, bấm lưu hai lần chỉ gửi một lần', async () => {
    io.create.mockRejectedValueOnce({ code: '23505', message: 'meters_user_id_code_key' })
      .mockResolvedValueOnce({ ...receipt, code: 'CT-02', initial_reading: 123.45 });
    const input = openCell();
    fireEvent.change(input, { target: { value: '123,45' } });
    save();
    await screen.findByText(/Mã công tơ đã tồn tại/);
    expect(input.value).toBe('123,45');
    fireEvent.change(screen.getByLabelText('Mã công tơ'), { target: { value: ' CT-02 ' } });
    const submit = screen.getByRole('button', { name: 'Tạo công tơ' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(io.created).toHaveBeenCalledWith({ id: 'm1', initial_reading: 123.45 }));
    expect(io.create).toHaveBeenLastCalledWith({ ...request, code: 'CT-02', initial_reading: 123.45 });
    expect(io.create).toHaveBeenCalledTimes(2);
    expect(io.invoice).not.toHaveBeenCalled();
  });

  it.each([
    [{ data: [receipt] }, /Phòng đã có công tơ điện/],
    [{ isError: true, data: [] }, /Chưa kiểm tra được công tơ/],
  ] as const)('kiểm tra lại ngay trước khi tạo %j', async (result, message) => {
    io.check.mockResolvedValueOnce(result);
    fireEvent.change(openCell(), { target: { value: '0' } });
    save();
    await screen.findByText(message);
    expect(io.create).not.toHaveBeenCalled();
    expect(io.created).not.toHaveBeenCalled();
  });

  it.each([{ room_id: 'r2' }, { organization_id: 'org2' }])('không gắn công tơ sai phạm vi %j hoặc tự gửi lại', async mismatch => {
    io.create.mockResolvedValueOnce({ ...receipt, ...mismatch });
    fireEvent.change(openCell(), { target: { value: '0' } });
    save();
    await screen.findByText(/Chưa xác nhận được công tơ/);
    save();
    expect(io.created).not.toHaveBeenCalled();
    expect(io.create).toHaveBeenCalledTimes(1);
  });

  it('giữ thông tin đối chiếu khi không chắc kết quả ghi', async () => {
    io.create.mockRejectedValueOnce(new FinancialWorkflowError('Cần đối chiếu.', 'unknown', [{ id: 'm2', label: 'Mã' }]));
    const input = openCell();
    fireEvent.change(input, { target: { value: '59' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('m2');
    expect(input.value).toBe('59');
    save();
    expect(io.create).toHaveBeenCalledTimes(1);
    expect(io.created).not.toHaveBeenCalled();
  });
});
