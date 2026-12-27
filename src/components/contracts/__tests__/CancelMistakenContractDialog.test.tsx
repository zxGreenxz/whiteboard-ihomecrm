// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ContractWithRelations } from '@/types/contract';
import { CancelMistakenContractDialog } from '../CancelMistakenContractDialog';

const api = vi.hoisted(() => ({ rpc: vi.fn(), close: vi.fn(), back: vi.fn(), success: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: api.rpc } }));
vi.mock('sonner', () => ({ toast: { success: api.success } }));
const contract = { id: '00000000-0000-4000-8000-000000000003', updated_at: '2026-12-26T02:30:00Z',
  room: { name: 'P101' }, status: 'ACTIVE' } as ContractWithRelations;
const preview = {
  contract_id: contract.id, cancelled: false, signed_draft: true, issues: [], invoices: ['HD-101'],
  actions: [
    { code: 'PT-1', amount: 1800000, book: 'Sổ A', kind: 'CANCEL' },
    { code: 'PT-2', amount: 1000000, book: 'Sổ B', kind: 'KEEP' },
  ],
};
const receipt = { data: { ...preview, cancelled: true, reserved: true }, error: null };
function open(client = new QueryClient()) {
  const view = (updated_at = contract.updated_at) => <QueryClientProvider client={client}>
    <CancelMistakenContractDialog open contract={{ ...contract, updated_at }} onOpenChange={api.close} onCancelled={api.back} />
  </QueryClientProvider>;
  const root = render(view());
  return { reload: () => root.rerender(view('2026-12-26T03:00:00Z')) };
}
const confirm = () => screen.getByRole('button', { name: 'Xác nhận huỷ' }) as HTMLButtonElement;
const explain = async () => fireEvent.change(await screen.findByRole('textbox'), { target: { value: '  Chọn nhầm phòng  ' } });
beforeEach(() => {
  vi.clearAllMocks();
  api.rpc.mockReset().mockResolvedValue({ data: preview, error: null });
});
afterEach(cleanup);

it('chỉ xem trước cho đến khi có lý do, hiển thị rõ hai sổ và không gửi hai lần', async () => {
  api.rpc.mockResolvedValueOnce({ data: preview, error: null }).mockResolvedValueOnce(receipt);
  open();
  await screen.findByText('Huỷ phiếu cọc lúc ký PT-1');
  expect(screen.getByText('Sổ A · Trừ 1.800.000đ')).toBeTruthy();
  expect(screen.getByText('Giữ phiếu giữ chỗ PT-2')).toBeTruthy();
  expect(screen.getByText('Sổ B · Giữ nguyên 1.000.000đ')).toBeTruthy();
  expect(screen.getByText('Huỷ hoá đơn HD-101.')).toBeTruthy();
  expect(screen.getByText(/Nếu khách đã đưa tiền thật/)).toBeTruthy();
  expect(screen.getByText(/lập nháp mới/)).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
  expect(confirm().disabled).toBe(true);
  expect(screen.getByLabelText('Lý do huỷ (ít nhất 8 ký tự)')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '   nhầm   ' } });
  expect(confirm().disabled).toBe(true);
  expect(api.rpc).toHaveBeenCalledTimes(1);
  expect(api.rpc).toHaveBeenCalledWith('cancel_mistaken_contract_v1', expect.objectContaining({
    p_contract_id: contract.id, p_check_only: true, p_expected_updated_at: contract.updated_at,
  }));
  await explain();
  const button = confirm();
  act(() => { button.click(); button.click(); });
  await waitFor(() => expect(api.close).toHaveBeenCalledWith(false));
  expect(api.back).toHaveBeenCalledOnce();
  expect(api.rpc).toHaveBeenCalledTimes(2);
  expect(api.rpc.mock.calls[1][1]).toEqual({ ...api.rpc.mock.calls[0][1], p_check_only: false, p_reason: 'Chọn nhầm phòng' });
});

it('không gửi khi có doanh thu hoặc vướng bàn giao', async () => {
  api.rpc.mockResolvedValue({ data: { ...preview, issues: ['Hoá đơn HD-101 đã thu ngoài cọc.', 'Phiếu PT-1 thuộc phiên bàn giao BG-2.'] } });
  open();
  expect(await screen.findByText(/thu ngoài cọc/)).toBeTruthy();
  expect(screen.getByText(/BG-2/)).toBeTruthy();
  expect(confirm().disabled).toBe(true);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(api.rpc).toHaveBeenCalledOnce();
});

it('đổi phiên bản trong lúc xem thì khoá và buộc đọc lại', async () => {
  const { reload } = open();
  await explain();
  reload();
  expect(confirm().disabled).toBe(true);
  expect(api.rpc).toHaveBeenCalledOnce();
});

it('người lập hết 24 giờ không thể bấm xác nhận', async () => {
  api.rpc.mockResolvedValue({ error: { code: '42501', message: 'Quá 24 giờ, nhờ chủ huỷ.' } });
  open();
  expect(await screen.findByText('Quá 24 giờ, nhờ chủ huỷ.')).toBeTruthy();
  expect(screen.queryByText('Xác nhận huỷ')).toBeNull();
});

it('máy chủ kiểm lại sau khi có lần thu, không báo huỷ thành công', async () => {
  api.rpc.mockResolvedValueOnce({ data: preview }).mockResolvedValueOnce({ error: { code: '55000', message: 'Hoá đơn HD-101 đã thu ngoài cọc.' } });
  open();
  await explain();
  fireEvent.click(confirm());
  expect(await screen.findByText(/đã thu ngoài cọc/)).toBeTruthy();
  expect(api.success).not.toHaveBeenCalled();
  expect(api.close).not.toHaveBeenCalled();
});

it('chỉ làm mới danh sách phòng, sơ đồ và chi tiết sau khi máy chủ xác nhận huỷ', async () => {
  const client = new QueryClient();
  const keys = [
    ['rooms-with-contracts', 'all'], ['rooms-with-contracts', 'toa'],
    ['room-active-contract', 'phong'], ['room-detail-contracts', 'phong'], ['room-detail-tenants', 'phong'],
    ['building-detail-contracts', 'toa', 'cong-ty', 1, true],
  ];
  for (const key of keys) client.setQueryData(key, 'đã xem');
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  api.rpc.mockResolvedValueOnce({ data: preview })
    .mockResolvedValueOnce({ error: { code: '55000', message: 'Hoá đơn HD-101 đã thu ngoài cọc.' } })
    .mockResolvedValueOnce({ data: preview }).mockResolvedValueOnce(receipt);
  open(client);
  await explain();
  fireEvent.click(confirm());
  fireEvent.click(await screen.findByRole('button', { name: 'Tải lại' }));
  await explain();
  expect(invalidate).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  await waitFor(() => expect(api.back).toHaveBeenCalledOnce());
  expect(keys.filter(key => !client.getQueryState(key)?.isInvalidated)).toEqual([]);
});

it('mất phản hồi và trả sai mã không đổi khoá hoặc báo thành công', async () => {
  api.rpc.mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ data: { ...receipt.data, contract_id: '00000000-0000-4000-8000-000000000091' } })
    .mockResolvedValueOnce(receipt);
  open();
  await explain();
  fireEvent.click(confirm());
  const retry = await screen.findByRole('button', { name: 'Kiểm tra lại kết quả' });
  expect(screen.getByRole('textbox')).toHaveProperty('disabled', true);
  fireEvent.click(retry);
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(api.close).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
  expect(api.rpc.mock.calls[3][1]).toEqual(api.rpc.mock.calls[1][1]);
});

it.each(['Tháng 01/2027 đã chốt lợi nhuận.', 'Không xác định được sổ nhận cọc.'])('hiện lý do chặn %s', async message => {
  api.rpc.mockResolvedValueOnce({ data: preview }).mockResolvedValueOnce({ error: { code: '55000', message } });
  open();
  await explain();
  fireEvent.click(confirm());
  expect(await screen.findByText(message)).toBeTruthy();
  expect(api.close).not.toHaveBeenCalled();
});

it('hồ sơ khách cũ sẽ tự nối khi ký lại và phiếu chi thường giữ nguyên',async()=>{
  api.rpc.mockResolvedValueOnce({data:{...preview,will_relink:true,
    actions:[{code:'PC-DON',amount:150000,book:'Sổ chi',kind:'KEEP_EXPENSE'}]}, error:null});
  open();
  expect(await screen.findByText('Giữ nguyên phiếu chi PC-DON')).toBeTruthy();
  expect(screen.getByText('Sổ chi · Giữ nguyên 150.000đ')).toBeTruthy();
  expect(screen.getByText('Lập lại hợp đồng đúng trong 3 ngày thì hồ sơ khách cũ tự nối lại.')).toBeTruthy();
});
