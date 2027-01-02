// @vitest-environment jsdom
// Nghiệm thu bảng «Nhập kho» lúc thiếu quyền, lúc tải lại hỏng, lúc mất phản hồi, và nút «Hoàn tác» của phiếu đang chờ hàng.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialReceiptHost from '@/components/materials/flow/MaterialReceiptHost';
import VoucherReceiptDialog from '@/components/materials/flow/VoucherReceiptDialog';
import { banDocAi, duLieu, phieu, quyetDinh, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import { requestMaterialReceipt } from '@/lib/materials/receiptRequest';
import type { FlowReceipt, FlowVoucher } from '@/types/materialFlow';
import { chonDungCho, datAi, datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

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

const CHUA_RO = 'Chưa rõ kết quả. Bấm lại để kiểm tra, không bị ghi hai lần.';
const dong = vi.fn();
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
const coNut = (khung: HTMLElement, ten: string | RegExp) => within(khung).queryByRole('button', { name: ten }) !== null;
const bang = () => screen.getByRole('dialog', { name: 'Nhập kho' });
const coBang = () => screen.queryByRole('dialog', { name: 'Nhập kho' }) !== null;
const mon = (so: number) => within(bang()).getByRole('group', { name: `Món ${so}` });
const soMon = () => (coBang() ? within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).length : 0);
const oSo = (so: number, nhan = 'Số lượng') => (within(mon(so)).getByLabelText(nhan) as HTMLInputElement).value;
const nghi = () => act(async () => { await new Promise(het => { setTimeout(het, 40); }); });
const dongBang = () => { const o = within(bang()).getAllByRole('button', { name: /^(Close|Đóng)$/ })[0]; if (o) fireEvent.click(o); };
const thongBao = () => mayChu.thongBao.map(t => t.chu);

const mo = async (...cacPhieu: FlowVoucher[]) => {
  mayChu.phieu = cacPhieu;
  const ket = hien(<VoucherReceiptDialog voucherIds={cacPhieu.map(p => p.id)} open onOpenChange={dong} />);
  await waitFor(() => expect(soMon()).toBeGreaterThan(0));
  return ket;
};
const coViec = (thay: Partial<FlowVoucher> = {}) => phieu({ jobs: [viecGan()], ...thay });
const daNhap = (): FlowReceipt => ({
  purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
  created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
  lines: [{
    id: 'd-1', material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, unit_price: 80_000, line_total: 80_000,
    source_text: null, used_quantity: 0, used_added: 0, used_job_id: null, used_job_title: null, used_at_place: false,
  }],
});

beforeEach(() => { datLaiMayChu(); dong.mockReset(); });
afterEach(cleanup);

describe('quyền', () => {
  const khoaHet = () => {
    const o = [...bang().querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select, textarea')];
    expect(o.length).toBeGreaterThan(3);
    expect(o.filter(x => !x.disabled).map(x => x.getAttribute('aria-label') ?? x.id)).toEqual([]);
    for (const ten of [/^Nhập kho/, 'Lưu thay đổi', 'Hàng chưa về', 'Không phải vật tư']) expect(coNut(bang(), ten)).toBe(false);
    for (const nutPhu of within(bang()).queryAllByRole('button', { name: /Thêm món|bộ xả bồn rửa chén|Bỏ món này/ })) expect((nutPhu as HTMLButtonElement).disabled).toBe(true);
  };

  it('chưa có quyền nhập kho: xem được, mọi ô khoá, không gọi AI, chân bảng nói rõ', async () => {
    mayChu.quyen = { ...mayChu.quyen, canCreate: false };
    await mo(coViec());
    khoaHet();
    expect(bang().textContent).toContain('Tài khoản này chưa có quyền nhập kho.');
    expect(mayChu.goi.docAi).toEqual([]);
  });

  it('phiếu đã nhập thì xét quyền sửa', async () => {
    mayChu.quyen = { ...mayChu.quyen, canEdit: false };
    await mo(coViec({ receipt: daNhap() }));
    khoaHet();
    expect(bang().textContent).toContain('Tài khoản này chưa có quyền sửa phiếu nhập.');
  });

  it('được sửa mà không được nhập mới: vẫn sửa phiếu đã nhập được', async () => {
    mayChu.quyen = { ...mayChu.quyen, canCreate: false };
    await mo(coViec({ receipt: daNhap() }));
    go(mon(1), 'Số lượng', '2');
    fireEvent.click(nut(bang(), 'Lưu thay đổi'));
    await waitFor(() => expect(mayChu.goi.nhap[0]).toMatchObject({ expected_purchase_id: 'pn-cu', lines: [{ quantity: 2 }] }));
  });
});

describe('danh mục vật tư tải lại hỏng', () => {
  it('phần đang nhập còn nguyên, câu lỗi nằm trên đầu; nhập tiếp được', async () => {
    const { queryClient } = await mo(coViec());
    go(mon(1), 'Số lượng', '3');
    mayChu.loiDanhMuc = ['Không tải được danh mục vật tư.'];
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow', 'match'] }); });
    const loi = await within(bang()).findByText(/Không tải được danh mục vật tư/);
    expect(oSo(1)).toBe('3');
    expect(loi.compareDocumentPosition(mon(1)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(nut(bang(), 'Thử lại'));
    await waitFor(() => expect(bang().textContent).not.toMatch(/Không tải được danh mục/));
    expect(oSo(1)).toBe('3');
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(mayChu.goi.nhap[0]?.lines[0]?.quantity).toBe(3));
  });
});

describe('bảng tự mở sau khi lập phiếu chi', () => {
  const yeuCau = (...voucherIds: string[]) => act(async () => { requestMaterialReceipt({ voucherIds }); await Promise.resolve(); });
  const moKhung = async (cacPhieu: FlowVoucher[], ...ids: string[]) => {
    mayChu.phieu = cacPhieu;
    const ket = hien(<MaterialReceiptHost formClosed />);
    await yeuCau(...ids);
    await waitFor(() => expect(soMon()).toBeGreaterThan(0));
    return ket;
  };

  it('phản hồi bị mất: bảng ở lại, nói chưa rõ kết quả và cho thấy phiếu đã vào kho', async () => {
    await moKhung([coViec()], 'pc-1');
    mayChu.loiSauGhi = [CHUA_RO];
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
    await nghi();
    expect(coBang()).toBe(true);
    expect(bang().textContent).toContain('Chưa rõ kết quả');
    await waitFor(() => expect(bang().textContent).toMatch(/Đã nhập kho 31\/12\/2026, mã PN-1/));
    dongBang();
    await waitFor(() => expect(coBang()).toBe(false));
  });

  it('nhập xong phiếu cuối thì báo một lần rồi đóng', async () => {
    await moKhung([coViec()], 'pc-1');
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(coBang()).toBe(false));
    await nghi();
    expect(thongBao()).toEqual(['Đã nhập kho 1 món từ phiếu PC-1']);
    expect(mayChu.goi.nhap).toHaveLength(1);
  });

  it('hai phiếu: nhập xong phiếu đầu thì sang phiếu sau, vẫn đếm đủ hai phiếu', async () => {
    await moKhung([coViec(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 })], 'pc-1', 'pc-2');
    expect(bang().textContent).toContain('Phiếu 1/2');
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(bang().textContent).toContain('Phiếu 2/2'));
    await nghi();
    expect(bang().textContent).toContain('mua bóng đèn');
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(coBang()).toBe(false));
    expect(mayChu.goi.nhap.map(x => x.voucher_id)).toEqual(['pc-1', 'pc-2']);
  });

  it('lập thêm phiếu trong lúc bảng đang mở: không đụng phần đang gõ, đóng xong mới mở phiếu mới', async () => {
    await moKhung([coViec(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 })], 'pc-1');
    go(mon(1), 'Số lượng', '3');
    await yeuCau('pc-2');
    await nghi();
    expect(bang().textContent).toContain('mua bộ xả bồn rửa chén');
    expect(bang().textContent).not.toMatch(/Phiếu \d\/\d/);
    expect(oSo(1)).toBe('3');
    dongBang();
    await waitFor(() => expect(coBang() && bang().textContent).toContain('mua bóng đèn'));
    dongBang();
    await waitFor(() => expect(coBang()).toBe(false));
    await nghi();
    expect(coBang()).toBe(false);
  });

  it('phiếu trước không phải mua đồ nên không mở; phiếu sau mua đồ thì vẫn mở', async () => {
    mayChu.phieu = [phieu({ id: 'pc-1', eligible: false, name: 'tiền điện tháng 12' }), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 })];
    hien(<MaterialReceiptHost />);
    await yeuCau('pc-1');
    await nghi();
    expect(coBang()).toBe(false);
    await yeuCau('pc-2');
    await waitFor(() => expect(coBang() && bang().textContent).toContain('mua bóng đèn'));
    expect(bang().textContent).not.toMatch(/Phiếu \d\/\d/);
  });

  it('lượt hỏi trước bị lỗi mạng: lập phiếu sau thì cả hai phiếu đều được hỏi lại và mở', async () => {
    mayChu.phieu = [coViec(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 })];
    mayChu.loiDoc = ['Failed to fetch'];
    hien(<MaterialReceiptHost />);
    await yeuCau('pc-1');
    await nghi();
    expect(coBang()).toBe(false);
    mayChu.loiDoc = [];
    await yeuCau('pc-2');
    await waitFor(() => expect(coBang() && bang().textContent).toContain('Phiếu 1/2'));
  });
});

describe('phiếu đang chờ hàng về', () => {
  const nhap = () => ({ ...buildReceiptDraft(phieu({ name: 'mua 3 bóng đèn' }), duLieu(), null), suggested: 'waiting' as const });
  const cho = () => phieu({ name: 'đơn đồ điện', review: quyetDinh({ state: 'WAITING', expected_on: '2027-01-08', draft: nhap() }) });
  const hoanTac = async () => {
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.nut?.label).toBe('Hoàn tác');
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(mayChu.goi.quyet).toHaveLength(2));
  };

  it('lỡ bấm «Không phải vật tư» rồi hoàn tác: về lại «Chờ hàng về», đủ ngày dự kiến và bản nháp', async () => {
    await mo(cho());
    fireEvent.click(nut(bang(), 'Không phải vật tư'));
    await hoanTac();
    expect(mayChu.goi.quyet[1]).toMatchObject({ voucher_ids: ['pc-1'], state: 'WAITING', expected_on: '2027-01-08' });
    expect(mayChu.goi.quyet[1]?.draft).toEqual(nhap());
    expect(mayChu.phieu[0]?.review).toMatchObject({ state: 'WAITING', expected_on: '2027-01-08' });
  });

  it('phiếu chưa trả lời gì thì hoàn tác về chưa trả lời', async () => {
    await mo(phieu({ name: 'mua bóng đèn' }));
    fireEvent.click(nut(bang(), 'Không phải vật tư'));
    await hoanTac();
    expect(mayChu.goi.quyet[1]?.state).toBeNull();
    expect(mayChu.goi.quyet[1]?.expected_on ?? null).toBeNull();
    expect(mayChu.goi.quyet[1]?.draft ?? null).toBeNull();
  });

  it('bấm «Hàng chưa về» lần nữa thì giữ ngày dự kiến đang có; AI đọc ra ngày mới thì dùng ngày mới', async () => {
    await mo(cho());
    fireEvent.click(nut(bang(), 'Hàng chưa về'));
    await waitFor(() => expect(mayChu.goi.quyet[0]).toMatchObject({ state: 'WAITING', expected_on: '2027-01-08' }));
    cleanup();
    datLaiMayChu();
    await mo(cho());
    act(() => datAi('pc-1', { status: 'done', reading: banDocAi({ doc_kind: 'shopee_order', delivery: 'not_arrived', expected_on: '2027-01-15' }) }));
    fireEvent.click(nut(bang(), 'Hàng chưa về'));
    await waitFor(() => expect(mayChu.goi.quyet[0]?.expected_on).toBe('2027-01-15'));
  });
});

describe('gõ lại số lượng mua', () => {
  const muoi = () => coViec({ name: 'mua 10 bóng đèn', total_amount: 280_000 });
  it('phần «Dùng ngay» đã chọn không nhảy theo từng chữ số', async () => {
    await mo(muoi());
    go(mon(1), 'Dùng ngay', '3');
    for (const chu of ['', '1', '12']) fireEvent.change(within(mon(1)).getByLabelText('Số lượng'), { target: { value: chu } });
    expect([oSo(1), oSo(1, 'Dùng ngay')]).toEqual(['12', '3']);
    go(mon(1), 'Dùng ngay', '12');
    go(mon(1), 'Số lượng', '15');
    expect(oSo(1, 'Dùng ngay')).toBe('15');
  });

  it('đổi giữa việc và «Tại phòng» thì giữ số; cất kho rồi chọn lại nơi dùng thì là dùng hết', async () => {
    await mo(muoi());
    go(mon(1), 'Dùng ngay', '3');
    chonDungCho(mon(1), /^Tại G03/);
    expect(oSo(1, 'Dùng ngay')).toBe('3');
    chonDungCho(mon(1), /^Cất vào kho/);
    chonDungCho(mon(1), /^Việc:/);
    expect(oSo(1, 'Dùng ngay')).toBe('10');
  });
});
