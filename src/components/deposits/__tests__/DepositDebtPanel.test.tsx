// @vitest-environment jsdom
// Bảng nợ Tâm: chạy cả hook thật, chỉ giả lời gọi máy chủ. Mọi tên và số là GIẢ.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { DepositDebtPanel } from '../DepositDebtPanel';

const m = vi.hoisted(() => ({ rpc: vi.fn(), org: 'org-1' as string | null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: m.rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: m.org }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const toa = (id: string, p: object) => ({ buildingId: id, buildingName: id.toUpperCase(), tracked: true, baseline: null, baselineDate: null, note: null, held: 0, debt: null, ...p });
const bang = {
  rows: [
    toa('a1', { baseline: 10_000_000, baselineDate: '2026-06-30', held: 7_000_000, debt: 3_000_000 }),
    toa('a2', { baseline: 1_000_000, baselineDate: '2026-06-30', note: 'ghi chú cũ', held: 5_000_000, debt: -4_000_000 }),
    toa('b1', { tracked: null, held: 2_000_000 }),
    toa('c1', { tracked: false, held: 9_000_000 }),
  ],
  total: { baseline: 11_000_000, held: 12_000_000, debt: -1_000_000 },
};
const chiTiet = {
  items: [
    { kind: 'HOP_DONG', contractId: 'hd-1', voucherId: null, amount: 4_000_000, code: 'HD-1', room: '101', person: 'Khách Một' },
    { kind: 'HOAN_CHUA_CHI', contractId: 'hd-2', voucherId: 'ph-2', amount: 1_000_000, code: 'PC-2', room: '102', person: 'Khách Hai' },
  ],
  history: [{ id: 2, tracked: true, baseline: 1_000_000, baselineDate: '2026-06-30', note: 'ghi chú cũ', by: 'Người Đặt', at: '2026-12-25T03:00:00Z' }],
};
const datGoi = () => m.rpc.mock.calls.filter(([ten]) => ten === 'moc_coc_dat_v1').map(([, args]) => args);
const mo = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><DepositDebtPanel /></MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockImplementation(async (ten: string, args: Record<string, unknown>) => {
    if (ten === 'moc_coc_bang_v1') return { data: bang, error: null };
    if (ten === 'moc_coc_chi_tiet_v1') return { data: chiTiet, error: null };
    return { data: { buildingId: args.p_building_id, tracked: args.p_tracked, baseline: args.p_tracked ? args.p_amount ?? 2_000_000 : null, baselineDate: args.p_tracked ? '2026-12-31' : null }, error: null };
  });
});
afterEach(cleanup);

describe('DepositDebtPanel', () => {
  it('bảng chỉ có toà có mốc, tổng lấy của máy chủ, số âm giữ dấu trừ', async () => {
    mo();
    const bangNo = await screen.findByRole('table');
    const dong = within(bangNo).getAllByRole('row').map(row => row.textContent);
    expect(dong).toHaveLength(4);
    expect(dong[1]).toContain('A110.000.0007.000.0003.000.000');
    expect(dong[2]).toContain('-4.000.000');
    expect(dong[3]).toContain('Tổng11.000.00012.000.000-1.000.000');
    expect(screen.getByText('Không tính:').parentElement?.textContent).toContain('C1');
  });

  it('một lần bấm lấy số đang giữ làm mốc: không gửi số tiền, máy chủ tự tính', async () => {
    mo();
    fireEvent.click(await screen.findByRole('button', { name: 'Lấy số đang giữ hôm nay làm mốc toà B1' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(datGoi()).toEqual([{ p_organization_id: 'org-1', p_building_id: 'b1', p_tracked: true, p_amount: undefined, p_as_of: undefined, p_note: undefined }]);
    expect(screen.getAllByRole('button', { name: /Lấy số đang giữ/ })).toHaveLength(1);
  });

  it('mở toà ra từng khoản đang giữ, có đường tới hợp đồng và phiếu, và lần đặt trước', async () => {
    mo();
    fireEvent.click(await screen.findByRole('button', { name: 'A2' }));
    const hop = await screen.findByRole('dialog');
    expect((await within(hop).findByRole('link', { name: /Khách Một/ })).getAttribute('href')).toBe('/contracts/hd-1');
    expect(within(hop).getByRole('link', { name: /Khách Hai/ }).getAttribute('href')).toBe('/income-expense/voucher/ph-2');
    expect(within(hop).getByRole('region', { name: 'Các lần đặt mốc' }).textContent).toContain('Người Đặt');
  });

  it('sửa mốc gửi số, ngày, ghi chú; tắt «Tính nợ Tâm» thì không gửi số', async () => {
    mo();
    fireEvent.click(await screen.findByRole('button', { name: 'A2' }));
    const hop = await screen.findByRole('dialog');
    fireEvent.change(within(hop).getByLabelText('Mốc'), { target: { value: '6000000' } });
    fireEvent.click(within(hop).getByRole('button', { name: 'Lưu mốc' }));
    await waitFor(() => expect(datGoi()).toHaveLength(1));
    expect(datGoi()[0]).toMatchObject({ p_building_id: 'a2', p_tracked: true, p_amount: 6_000_000, p_as_of: '2026-06-30', p_note: 'ghi chú cũ' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'A2' }));
    const hop2 = await screen.findByRole('dialog');
    fireEvent.click(within(hop2).getByRole('switch', { name: 'Tính nợ Tâm cho toà này' }));
    fireEvent.click(within(hop2).getByRole('button', { name: 'Lưu mốc' }));
    await waitFor(() => expect(datGoi()).toHaveLength(2));
    expect(datGoi()[1]).toMatchObject({ p_tracked: false, p_amount: undefined });
  });

  it('bỏ trống ô mốc thì báo thiếu, không gửi 0; máy chủ từ chối thì hộp còn mở và hiện câu lỗi', async () => {
    mo();
    fireEvent.click(await screen.findByRole('button', { name: 'B1' }));
    const hop = await screen.findByRole('dialog');
    fireEvent.click(within(hop).getByRole('button', { name: 'Lưu mốc' }));
    expect(within(hop).getByRole('alert').textContent).toBe('Nhập số mốc.');
    expect(datGoi()).toHaveLength(0);

    m.rpc.mockImplementationOnce(async () => ({ data: null, error: { code: '22023', message: 'Ngày lấy mốc không được sau hôm nay.' } }));
    fireEvent.change(within(hop).getByLabelText('Mốc'), { target: { value: '5' } });
    fireEvent.click(within(hop).getByRole('button', { name: 'Lưu mốc' }));
    await waitFor(() => expect(within(hop).getByRole('alert').textContent).toBe('Ngày lấy mốc không được sau hôm nay.'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('đọc hỏng thì báo lỗi, không hiện bảng số 0', async () => {
    m.rpc.mockResolvedValue({ data: { rows: [{ buildingId: 'a1' }], total: {} }, error: null });
    mo();
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa tải được nợ Tâm theo toà');
    expect(screen.queryByRole('table')).toBeNull();
  });
});
