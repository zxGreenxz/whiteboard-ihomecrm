// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ goi: [] as unknown[][], traLoi: vi.fn(), giu: [] as { id: string; name: string }[], bao: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => { h.goi.push(a); return Promise.resolve(h.traLoi(a[1])); } } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'cty' }) }));
vi.mock('@/hooks/thu-chi/useSoMinhGiu', () => ({ useSoMinhGiu: () => ({ so: h.giu, truyVan: [{ isLoading: false, isError: false, refetch: vi.fn() }] }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [
  { id: 'a', name: 'Sổ A', organization_id: 'cty', is_virtual: false }, { id: 'b', name: 'Sổ B', organization_id: 'cty', is_virtual: false },
  { id: 'ao', name: 'Sổ ảo', organization_id: 'cty', is_virtual: true }, { id: 'khac', name: 'Sổ công ty khác', organization_id: 'cty-2', is_virtual: false },
] }) }));
// Ô chọn thật mở bằng popover; ở đây chỉ cần giá trị và danh sách.
vi.mock('@/components/ui/searchable-select', () => ({ SearchableSelect: ({ value, onValueChange, options, disabled, 'aria-label': ten }: { value: string; onValueChange: (v: string) => void; options: { value: string; label: string }[]; disabled?: boolean; 'aria-label': string }) => (
  <select aria-label={ten} value={value} disabled={disabled} onChange={(e) => onValueChange(e.target.value)}><option value="" />{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
) }));
vi.mock('sonner', () => ({ toast: h.bao }));

import ChuyenTienDialog from '../ChuyenTienDialog';
import { todayISO } from '@/lib/collect';

const dong = vi.fn();
const hien = () => render(<QueryClientProvider client={new QueryClient()}><ChuyenTienDialog open onOpenChange={dong} /></QueryClientProvider>);
const o = (ten: string) => screen.getByLabelText<HTMLSelectElement & HTMLInputElement>(ten);
const go = (ten: string, value: string) => fireEvent.change(o(ten), { target: { value } });
const bam = () => fireEvent.click(screen.getByRole('button', { name: 'Chuyển' }));
const nhap = (tien = '250000') => { go('Tới sổ', 'b'); go('Số tiền', tien); };
const daGui = () => h.goi.map(([ten, a]) => { expect(ten).toBe('thu_chi_chuyen_so_v1'); return (a as { input: Record<string, unknown> }).input; });
const xong = ({ input }: { input: { amount: number } }) => ({ data: { transferId: 't1', amount: input.amount, fromVoucherId: 'p1', toVoucherId: 'p2' }, error: null });

beforeEach(() => { h.goi = []; h.giu = [{ id: 'a', name: 'Sổ A' }]; h.traLoi.mockReset().mockImplementation(xong); dong.mockReset(); Object.values(h.bao).forEach((f) => f.mockReset()); localStorage.clear(); });
afterEach(cleanup);

describe('hộp Chuyển tiền', () => {
  it('giữ một sổ thì chọn sẵn; sổ nhận không có sổ đi, sổ ảo, sổ công ty khác', () => {
    hien();
    expect(o('Từ sổ').value).toBe('a');
    expect([...o('Tới sổ').options].map((x) => x.text).filter(Boolean)).toEqual(['Sổ B']);
    nhap();
    expect(screen.queryByRole('button', { name: 'Đổi chiều' })).toBeNull();
  });

  it('đổi chiều khi giữ cả hai sổ chỉ đảo sổ đi và sổ nhận, đến khi bấm Chuyển mới ghi', async () => {
    h.giu = [{ id: 'a', name: 'Sổ A' }, { id: 'b', name: 'Sổ B' }];
    hien();
    expect(screen.getByRole('dialog', { name: 'Chuyển tiền nội bộ' })).toBeTruthy();
    go('Từ sổ', 'a'); nhap(); go('Ghi chú', 'Nộp tiền');
    go('Ngày', '01');
    fireEvent.click(screen.getByRole('button', { name: 'Đổi chiều' }));
    expect(o('Từ sổ').value).toBe('b');
    expect(o('Tới sổ').value).toBe('a');
    expect(h.goi).toEqual([]);
    bam();
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(daGui()).toEqual([expect.objectContaining({
      fromCashbookId: 'b', toCashbookId: 'a', amount: 250000, movedOn: todayISO().slice(0, 8) + '01', note: 'Nộp tiền',
    })]);
  });

  it('chưa giữ sổ thì giải thích ngay và chặn chuyển', () => {
    h.giu = [];
    hien();
    expect(screen.getByRole('status').textContent).toContain('Chỉ người giữ sổ');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Chuyển' }).disabled).toBe(true);
    nhap(); bam();
    expect(h.goi).toEqual([]);
  });

  it('thiếu ô thì báo tại ô, không gửi', async () => {
    h.giu = [{ id: 'a', name: 'Sổ A' }, { id: 'b', name: 'Sổ B' }];
    hien(); bam();
    for (const cau of ['Chọn sổ chuyển đi.', 'Chọn sổ nhận tiền.', 'Nhập số tiền.']) expect(await screen.findByText(cau)).toBeTruthy();
    expect(h.goi).toEqual([]);
  });

  it('số tiền vượt mức máy chủ nhận: báo đúng lý do tại ô, không gửi; đúng mức thì gửi', async () => {
    hien(); nhap('1000000000000'); bam();
    expect(await screen.findByText('Số tiền quá lớn. Kiểm tra lại số tiền.')).toBeTruthy();
    expect(o('Số tiền').getAttribute('aria-invalid')).toBe('true');
    expect(h.goi).toEqual([]);
    go('Số tiền', '999999999999'); bam();
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(daGui()[0]).toMatchObject({ amount: 999999999999 });
  });

  it('bấm một lần gửi đúng một yêu cầu, báo xong rồi đóng', async () => {
    hien(); nhap(); go('Ghi chú', '  nộp tiền mặt  ');
    const nut = screen.getByRole('button', { name: 'Chuyển' });
    fireEvent.click(nut); fireEvent.click(nut);
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(daGui()).toEqual([{ fromCashbookId: 'a', toCashbookId: 'b', amount: 250000, movedOn: todayISO(), note: 'nộp tiền mặt', idempotencyKey: expect.any(String) }]);
    expect(h.bao.success).toHaveBeenCalledExactlyOnceWith('Đã chuyển 250.000 đ từ Sổ A sang Sổ B.');
  });

  it('máy chủ từ chối: hiện nguyên câu, hộp còn mở', async () => {
    h.traLoi.mockReturnValue({ data: null, error: { code: '55000', message: 'Sổ «Sổ B» đã chốt tới ngày 31/12/2026. Chọn ngày chuyển sau ngày đó.' } });
    hien(); nhap(); bam();
    expect(await screen.findByText(/đã chốt tới ngày 31\/12\/2026/)).toBeTruthy();
    expect(dong).not.toHaveBeenCalled();
  });

  it('mất phản hồi: bấm lại gửi đúng mã cũ; đổi số tiền thì dừng, nhắc lại lần trước', async () => {
    h.traLoi.mockImplementationOnce(() => { throw new TypeError('Failed to fetch'); });
    hien(); nhap(); bam();
    await waitFor(() => expect(h.bao.error).toHaveBeenCalledTimes(1));
    go('Số tiền', '300000'); bam();
    expect(await screen.findByText(/250\.000 đ sang sổ Sổ B/)).toBeTruthy();
    expect(h.goi).toHaveLength(1);
    go('Số tiền', '250000'); bam();
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    const [dau, sau] = daGui();
    expect(sau).toEqual(dau);
  });
});
