// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { CustomerCreditRefund } from '../CustomerCreditRefund';
import { onCreditRefund } from '@/lib/customerCreditRefund';
import type { ContractWithRelations } from '@/types/contract';

const api = vi.hoisted(() => ({
  view: true, edit: true, fail: false, balance: 184000, rpc: vi.fn(), message: vi.fn(), read: vi.fn(), reload: vi.fn(),
}));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/lib/permissionPages', () => ({ canUse: (_: unknown, m: string, a: string, b: string) =>
  b === 'toa' && m === 'excess_amounts' && (a === 'view' ? api.view : api.edit) }));
vi.mock('@/hooks/useInvoices', () => ({ useExcessAmount: (id: string) => {
  api.read(id);
  return { data: api.balance, isSuccess: !api.fail, isError: api.fail, refetch: api.reload };
} }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: api.rpc } }));
vi.mock('sonner', () => ({ toast: { error: api.message } }));

const voucher = '00000000-0000-4000-8000-000000000004';
const building = { id: 'toa', name: 'A', type: 'HOUSE' as const, organization_id: 'org', deleted_at: null };
const room = { id: 'room', name: '101', building_id: 'toa', deleted_at: null, building };
const detail = { id: 'hd', room_id: room.id, organization_id: 'org', deleted_at: null, room };
type Scope = Pick<ContractWithRelations, 'id' | 'room_id' | 'organization_id' | 'deleted_at' | 'room'>;
const open = (status = 'ACTIVE', contractScope?: Scope) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}>
    <CustomerCreditRefund contractId="hd" buildingId="toa" contractStatus={status} contractScope={contractScope} />
  </QueryClientProvider></MemoryRouter>);
  return client;
};

describe('trả tiền dư', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(api, { view: true, edit: true, fail: false, balance: 184000 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('không đọc nếu thiếu quyền xem', () => {
    api.view = false;
    open();
    expect(api.read).not.toHaveBeenCalled();
    expect(screen.queryByText(/Đang giữ/)).toBeNull();
  });
  it('hợp đồng thanh lý còn phòng và toà hợp lệ vẫn được xem tiền dư', () => {
    open('TERMINATED', detail);
    expect(api.read).toHaveBeenCalledWith('hd');
    expect(screen.getByText('184.000đ')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it.each([
    ['hợp đồng đã xoá', { ...detail, deleted_at: '2026-01-01' }],
    ['khác hợp đồng', { ...detail, id: 'khac' }],
    ['thiếu phòng', { ...detail, room: null }],
    ['sai phòng', { ...detail, room_id: 'khac' }],
    ['phòng đã xoá', { ...detail, room: { ...room, deleted_at: '2026-01-01' } }],
    ['thiếu trạng thái phòng', { ...detail, room: { ...room, deleted_at: undefined } }],
    ['thiếu toà', { ...detail, room: { ...room, building: null } }],
    ['khác toà', { ...detail, room: { ...room, building: { ...building, id: 'khac' } } }],
    ['toà đã xoá', { ...detail, room: { ...room, building: { ...building, deleted_at: '2026-01-01' } } }],
    ['thiếu trạng thái toà', { ...detail, room: { ...room, building: { ...building, deleted_at: undefined } } }],
    ['khác tổ chức', { ...detail, organization_id: 'khac' }],
  ] as const)('không đọc hay hoàn tiền khi %s', (_name, scope) => {
    open('TERMINATED', scope);
    expect(api.read).not.toHaveBeenCalled();
    expect(screen.getByText(/Chưa xác định được tiền dư/)).toBeTruthy();
    expect(screen.queryByText(/Đang giữ|0đ/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('không hiện số tiền cũ và cho tải lại khi đọc lỗi', () => {
    api.fail = true;
    open('ACTIVE', detail);
    expect(screen.queryByText(/Đang giữ|0đ/)).toBeNull();
    expect(screen.queryByText('Trả lại khách')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(api.reload).toHaveBeenCalledTimes(1);
    expect(api.rpc).not.toHaveBeenCalled();
  });
  it.each(['lỗi', 'hết dư'])('không hiện số tiền khi %s', (state) => {
    if (state === 'lỗi') api.fail = true;
    else api.balance = 0;
    open();
    expect(screen.queryByText(/Đang giữ|0đ/)).toBeNull();
  });
  it.each(['TERMINATED', 'thiếu quyền sửa'])('chỉ xem khi %s', state => {
    api.edit = state === 'TERMINATED';
    open(state);
    expect(screen.getByText('184.000đ')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('hỏi đúng số tiền, từ chối không gửi, thành công chỉ mở phiếu chưa chi', async () => {
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    api.rpc.mockImplementationOnce(async () => {
      api.balance = 0;
      return { data: { code: 'PC04', amount: 184000, voucher_id: voucher }, error: null };
    });
    const listener = vi.fn();
    const stop = onCreditRefund(listener);
    try {
      const client = open();
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      const button = screen.getByText('Trả lại khách');
      fireEvent.click(button);
      expect(api.rpc).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('184.000đ'));
      expect(await screen.findByText(/Đã lập phiếu chi PC04, chưa chi tiền/)).toBeTruthy();
      expect(screen.getByRole('link').getAttribute('href')).toBe('/income-expense/voucher/' + voucher);
      expect(api.rpc).toHaveBeenCalledWith('refund_customer_credit_v1', {
        p_contract_id: 'hd', p_expected_amount: 184000, p_idempotency_key: expect.any(String),
      });
      expect(listener).toHaveBeenCalledWith('hd');
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['excess-amount', 'hd'] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['income-expenses'] });
    } finally { stop(); }
  });
  it.each([
    ['PT409', 'Số dư đã đổi, tải lại trang.'],
    ['55000', 'Hợp đồng đã thanh lý. Tiền dư xử lý ở phần quyết toán.'],
    ['PT409', 'Phiếu của lần bấm này đã huỷ sau đó. Tải lại trang rồi bấm lại.'],
  ])('từ chối %s giữ câu máy chủ và bỏ mã lệnh cũ: %s', async (code, message) => {
    api.rpc.mockResolvedValue({ error: { code, message }, data: null });
    open();
    const button = screen.getByText('Trả lại khách');
    fireEvent.click(button);
    await waitFor(() => expect(api.message).toHaveBeenCalledWith('Chưa lập được phiếu', { description: message }));
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(api.rpc).toHaveBeenCalledTimes(2));
    expect(api.rpc.mock.calls[1][1].p_idempotency_key).not.toBe(api.rpc.mock.calls[0][1].p_idempotency_key);
  });
  it('mất kết nối thì gửi lại đúng mã lệnh, không báo đã lập khi chưa có biên nhận', async () => {
    api.rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    open();
    const button = screen.getByText('Trả lại khách');
    fireEvent.click(button);
    await waitFor(() => expect(api.message).toHaveBeenCalled());
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(api.rpc).toHaveBeenCalledTimes(2));
    expect(api.rpc.mock.calls[1][1]).toEqual(api.rpc.mock.calls[0][1]);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
