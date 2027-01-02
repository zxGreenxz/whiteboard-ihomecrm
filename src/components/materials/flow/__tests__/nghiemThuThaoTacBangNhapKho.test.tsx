// @vitest-environment jsdom
// Nghiệm thu thao tác thật ở bảng «Nhập kho» và tab «Cần ghi»: gõ từng phím, bấm bớt tới đáy, hoàn tác hỏng, câu báo đúng sự thật.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowInbox from '@/components/materials/flow/MaterialFlowInbox';
import VoucherReceiptDialog from '@/components/materials/flow/VoucherReceiptDialog';
import { phieu, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import type { FlowReceipt, FlowUsedMaterial, FlowVoucher } from '@/types/materialFlow';
import { chonDungCho, datLaiMayChu, dungCho, hien, mayChu, soTien } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/components/ui/storage-image', () => {
  const StorageImage = ({ value, alt }: { value?: string | null; alt?: string }) => <img alt={alt ?? ''} src={value ?? ''} />;
  return { StorageImage, default: StorageImage };
});
const traDanhMuc = (data: unknown) => ({ data, isLoading: false, isPending: false, isSuccess: true, isError: false, error: null, refetch: vi.fn() });
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({ useIncomeExpenseTypes: () => traDanhMuc([]) }));
vi.mock('@/hooks/useJobTypes', () => ({ useJobTypes: () => traDanhMuc([]) }));
vi.mock('../MaterialJobsToAnswer', () => ({ default: () => null }));

const dong = vi.fn();
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
const bang = () => screen.getByRole('dialog', { name: 'Nhập kho' });
const mon = (so: number) => within(bang()).getByRole('group', { name: `Món ${so}` });
const o = (so: number, nhan = 'Số lượng') => within(mon(so)).getByLabelText(nhan) as HTMLInputElement;
const nghi = () => act(async () => { await new Promise(xong => { setTimeout(xong, 20); }); });
const coViec = (thay: Partial<FlowVoucher> = {}) => phieu({ jobs: [viecGan()], ...thay });
const mo = async (...cacPhieu: FlowVoucher[]) => {
  mayChu.phieu = cacPhieu;
  hien(<VoucherReceiptDialog voucherIds={cacPhieu.map(p => p.id)} open onOpenChange={dong} />);
  await waitFor(() => expect(within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).length).toBeGreaterThan(0));
};
/** Gõ từng phím như bàn phím điện thoại; sau mỗi phím ô phải còn đúng chữ vừa gõ. */
const goTungPhim = (so: number, nhan: string, cacChu: string[]) => {
  fireEvent.focus(o(so, nhan));
  for (const chu of cacChu) {
    fireEvent.change(o(so, nhan), { target: { value: chu } });
    expect(o(so, nhan).value, `đang gõ «${chu}»`).toBe(chu);
  }
  fireEvent.blur(o(so, nhan));
};
const daGhi = (thay: Partial<FlowUsedMaterial> = {}): FlowUsedMaterial => ({
  material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, ...thay,
});
const thongBaoLoi = () => mayChu.thongBao.filter(t => t.loai === 'loi').map(t => `${t.chu} ${t.moTa}`);

beforeEach(() => { datLaiMayChu(); dong.mockReset(); });
afterEach(cleanup);

describe('gõ và bấm số lượng', () => {
  it.each([[['', '1', '1,', '1,5'], 1.5], [['0', '0,', '0,2', '0,25'], 0.25], [['', '1', '12'], 12]])('gõ từng phím %j được giữ nguyên trên ô', async (cacChu, so) => {
    await mo(coViec());
    goTungPhim(1, 'Số lượng', cacChu);
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ quantity: so, use: { quantity: so } });
  });

  it('ô «Dùng ngay» cũng gõ được số lẻ từng phím', async () => {
    await mo(coViec());
    fireEvent.click(nut(mon(1), 'Thêm 1'));
    goTungPhim(1, 'Dùng ngay', ['', '0', '0,', '0,5']);
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ quantity: 2, use: { quantity: 0.5 } });
  });

  it('«Bớt 1» không bao giờ đưa số lượng xuống dưới 1', async () => {
    await mo(coViec());
    const bot = nut(mon(1), 'Bớt 1');
    if (!bot.disabled) fireEvent.click(bot);
    expect(o(1).value).toBe('1');
    fireEvent.click(nut(mon(1), 'Thêm 1'));
    expect(o(1).value).toBe('2');
    fireEvent.click(nut(mon(1), 'Bớt 1'));
    expect(o(1).value).toBe('1');
  });

  it('xoá trống số lượng: ô để trống, bấm nút chính thì báo ngay tại món đó và con trỏ về đúng ô; gõ lại thì hết báo', async () => {
    await mo(phieu({ name: 'mua T Cầu + băng keo lụa' }));
    goTungPhim(2, 'Số lượng', ['']);
    fireEvent.click(nut(bang(), 'Nhập kho 2 món'));
    await waitFor(() => expect(within(mon(2)).getAllByRole('alert').length).toBeGreaterThan(0));
    expect(within(mon(1)).queryAllByRole('alert')).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(o(2)));
    expect(mayChu.goi.nhap).toEqual([]);
    goTungPhim(2, 'Số lượng', ['1']);
    expect(within(mon(2)).queryAllByRole('alert')).toEqual([]);
    fireEvent.click(nut(bang(), 'Nhập kho 2 món'));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
  });

  it('món chưa rõ mà bấm nút chính: con trỏ về đúng món đó', async () => {
    await mo(phieu({ name: 'mua vòi nước bồn rửa' }));
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(within(mon(1)).getAllByRole('alert').length).toBeGreaterThan(0));
    await waitFor(() => expect(mon(1).contains(document.activeElement)).toBe(true));
  });
});

describe('câu báo về việc đã ghi món này', () => {
  const xem = async (used: FlowUsedMaterial[], them = 0) => {
    await mo(coViec({ jobs: [viecGan({ used })] }));
    chonDungCho(mon(1), /^Việc: sửa thay bộ xả/);
    for (let lan = 0; lan < them; lan += 1) fireEvent.click(nut(mon(1), 'Thêm 1'));
    return (mon(1).textContent ?? '').replace(/\s+/g, ' ');
  };

  it('ghi tay đủ rồi thì không trừ thêm; mua nhiều hơn thì nói rõ chỉ trừ thêm phần thiếu', async () => {
    expect(await xem([daGhi({ manual_quantity: 1 })])).toMatch(/Việc này đã ghi 1 cái, không trừ thêm/);
    cleanup();
    expect(await xem([daGhi({ manual_quantity: 1 })], 2)).toMatch(/Việc này đã ghi 1 cái, chỉ trừ thêm 2 cái/);
  });

  it('số đã ghi là từ phiếu chi khác thì vẫn trừ đủ, nên không được nói «không trừ thêm»', async () => {
    expect(await xem([daGhi({ manual_quantity: 0 })])).not.toMatch(/không trừ thêm|chỉ trừ thêm/);
  });

  it('đang sửa chính phiếu nhập đã ghi cho việc đó thì không báo như việc đã ghi tay', async () => {
    const receipt: FlowReceipt = {
      purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
      created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
      lines: [{
        id: 'd-1', material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, unit_price: 80_000, line_total: 80_000,
        source_text: 'bộ xả bồn rửa chén', used_quantity: 1, used_added: 1, used_job_id: 'cv-1', used_job_title: viecGan().title, used_at_place: false,
      }],
    };
    await mo(coViec({ receipt, jobs: [viecGan({ used: [daGhi({ manual_quantity: 0 })] })] }));
    expect(dungCho(mon(1))).toMatch(/^Việc: sửa thay bộ xả/);
    expect(mon(1).textContent).not.toMatch(/không trừ thêm|chỉ trừ thêm/);
  });
});

describe('hoàn tác hỏng thì phải nói', () => {
  it.each([['Nhập kho 1 món'], ['Hàng chưa về'], ['Không phải vật tư']])('sau «%s»', async ten => {
    await mo(coViec());
    fireEvent.click(nut(bang(), ten));
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.nut?.label).toBe('Hoàn tác');
    mayChu.loiGhi = ['Mất mạng, chưa hoàn tác được.'];
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(thongBaoLoi().join(' ')).toMatch(/Mất mạng, chưa hoàn tác được/));
  });

  it('nút «Nhập kho» bấm thẳng ở tab «Cần ghi» cũng vậy', async () => {
    mayChu.phieu = [coViec()];
    const { container } = hien(<MaterialFlowInbox />);
    await waitFor(() => expect(container.textContent).toContain('mua bộ xả bồn rửa chén G03-12AB'));
    fireEvent.click(nut(container, 'Nhập kho'));
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    mayChu.loiGhi = ['Mất mạng, chưa hoàn tác được.'];
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(thongBaoLoi().join(' ')).toMatch(/Mất mạng, chưa hoàn tác được/));
  });
});

describe('tiền và món', () => {
  it('bỏ một món rồi bỏ tiếp: tiền dồn đúng từng đồng, thêm lại món thì tính tiếp từ số trên màn', async () => {
    await mo(phieu({ name: 'mua T Cầu + băng keo lụa + bóng đèn', total_amount: 100_001 }));
    const tong = () => within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).reduce((cong, khung) => cong + soTien(khung, 'Thành tiền'), 0);
    expect(tong()).toBe(100_001);
    fireEvent.click(nut(mon(2), 'Bỏ món này'));
    expect(tong()).toBe(100_001);
    fireEvent.click(nut(mon(1), 'Bỏ món này'));
    expect(within(bang()).queryAllByRole('group', { name: /^Món \d+$/ })).toHaveLength(1);
    expect(soTien(mon(1), 'Thành tiền')).toBe(100_001);
    expect(nut(mon(1), 'bóng đèn')).toBeTruthy();
  });

  it('đang mở bộ chọn mà bấm Esc: chỉ đóng bộ chọn, bảng và nội dung còn nguyên', async () => {
    await mo(coViec());
    fireEvent.click(nut(mon(1), 'bộ xả bồn rửa chén'));
    const tim = await within(bang()).findByRole('combobox', { name: 'Tìm vật tư' });
    fireEvent.keyDown(tim, { key: 'Escape' });
    await waitFor(() => expect(within(bang()).queryByRole('combobox', { name: 'Tìm vật tư' })).toBeNull());
    expect(nut(mon(1), 'bộ xả bồn rửa chén')).toBeTruthy();
    await nghi();
    expect(dong).not.toHaveBeenCalled();
  });

  it('đóng rồi mở lại phiếu khác: không dính nội dung, lỗi, bộ chọn của lần trước', async () => {
    mayChu.phieu = [coViec(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn G03-12AB', total_amount: 28_000 })];
    const khung = (ids: string[], open: boolean) => <VoucherReceiptDialog voucherIds={ids} open={open} onOpenChange={dong} />;
    const ket = hien(khung(['pc-1'], true));
    await waitFor(() => expect(within(bang()).getByRole('group', { name: 'Món 1' })).toBeTruthy());
    goTungPhim(1, 'Số lượng', ['']);
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(within(mon(1)).getAllByRole('alert').length).toBeGreaterThan(0));
    ket.doi(khung(['pc-1'], false));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nhập kho' })).toBeNull());
    ket.doi(khung(['pc-2'], true));
    await waitFor(() => expect(nut(mon(1), 'bóng đèn')).toBeTruthy());
    expect(o(1).value).toBe('1');
    expect(within(bang()).queryAllByRole('alert')).toEqual([]);
    ket.doi(khung(['pc-1'], false));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nhập kho' })).toBeNull());
    ket.doi(khung(['pc-1'], true));
    await waitFor(() => expect(nut(mon(1), 'bộ xả bồn rửa chén')).toBeTruthy());
    expect(o(1).value).toBe('1');
  });
});
