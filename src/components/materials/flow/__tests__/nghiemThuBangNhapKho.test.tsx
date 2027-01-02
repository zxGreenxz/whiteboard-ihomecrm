// @vitest-environment jsdom
// Nghiệm thu bảng «Nhập kho»: hook và phần tính thật, chỉ mạng, quyền, AI, thông báo, ảnh là giả.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VoucherReceiptDialog from '@/components/materials/flow/VoucherReceiptDialog';
import { banDocAi, dongAi, duLieu, phieu, quyetDinh, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowReceipt, FlowVoucher } from '@/types/materialFlow';
import { chonDungCho, chonVatTu, daDoc, datAi, datLaiMayChu, dungCho, giuCuaGhi, go, hien, mayChu, soTien } from './mayChuKhoGia';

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

const dong = vi.fn();
const traLoi = vi.fn();
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
const coNut = (khung: HTMLElement, ten: string | RegExp) => within(khung).queryByRole('button', { name: ten }) !== null;
const bang = () => screen.getByRole('dialog', { name: 'Nhập kho' });
const mon = (so: number) => within(bang()).getByRole('group', { name: `Món ${so}` });
const soMon = () => within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).length;
const oSo = (so: number, nhan = 'Số lượng') => (within(mon(so)).getByLabelText(nhan) as HTMLInputElement).value;
const luuVaCho = async (ten: string | RegExp, soLan = 1) => {
  fireEvent.click(nut(bang(), ten));
  await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(soLan));
};
/** Nút X của hộp (hộp của repo không đóng bằng Esc hay bấm nền). */
const bamDong = () => { for (const o of within(bang()).queryAllByRole('button', { name: /^(Close|Đóng)$/ }).slice(0, 1)) fireEvent.click(o); };
const nghi = () => act(async () => { await new Promise(xong => { setTimeout(xong, 20); }); });

const khung = (ids: string[]) => <VoucherReceiptDialog voucherIds={ids} open onOpenChange={dong} onAnswered={traLoi} />;
const mo = async (...cacPhieu: FlowVoucher[]) => {
  mayChu.phieu = cacPhieu;
  const ket = hien(khung(cacPhieu.map(p => p.id)));
  await waitFor(() => expect(soMon()).toBeGreaterThan(0));
  return ket;
};
const coViec = (thay: Partial<FlowVoucher> = {}) => phieu({ jobs: [viecGan()], ...thay });
const haiMon = (thay: Partial<FlowVoucher> = {}) => phieu({ name: 'mua T Cầu + băng keo lụa', ...thay });
const daNhap = (thay: Partial<FlowReceipt> = {}): FlowReceipt => ({
  purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
  created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
  lines: [{
    id: 'd-1', material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, unit_price: 80_000, line_total: 80_000,
    source_text: 'bộ xả bồn rửa chén', used_quantity: 1, used_added: 1, used_job_id: 'cv-1', used_job_title: viecGan().title, used_at_place: false,
  }],
  ...thay,
});

beforeEach(() => { datLaiMayChu(); dong.mockReset(); traLoi.mockReset(); });
afterEach(cleanup);

describe('một phiếu, một món', () => {
  it('mở ra là đủ để bấm: đầu bảng, món, tiền, việc; một chạm nhập kho rồi đóng', async () => {
    await mo(coViec());
    const chu = bang().textContent ?? '';
    for (const mong of [/mua bộ xả bồn rửa chén G03-12AB/, /G03 · Toà 12AB · 31\/12\/2026 · PC-1/, /80\.000/]) expect(chu).toMatch(mong);
    expect(chu).not.toMatch(/Phiếu 1\/1/);
    expect(coNut(mon(1), 'bộ xả bồn rửa chén')).toBe(true);
    expect(oSo(1)).toBe('1');
    expect(soTien(mon(1), 'Thành tiền')).toBe(80_000);
    expect(dungCho(mon(1))).toMatch(/^Việc: sửa thay bộ xả/);
    expect(within(bang()).queryByRole('combobox', { name: 'Tìm vật tư' })).toBeNull();
    expect(coNut(mon(1), 'Bỏ món này')).toBe(false);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]).toMatchObject({
      voucher_id: 'pc-1', expected_total: 80_000, expected_purchase_id: null, outside_amount: 0, purchase_date: '2026-12-31',
      lines: [{ material_id: 'xa-chen', new_material: null, quantity: 1, line_total: 80_000, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 } }],
    });
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(traLoi).toHaveBeenCalledWith('pc-1');
    expect(mayChu.thongBao.map(t => t.chu)).toEqual(['Đã nhập kho 1 món từ phiếu PC-1']);
  });

  it('chân bảng có đúng một nút chính và hai nút phụ', async () => {
    await mo(coViec());
    for (const ten of ['Nhập kho 1 món', 'Hàng chưa về', 'Không phải vật tư']) expect(coNut(bang(), ten)).toBe(true);
    for (const ten of ['Nhập kho luôn', 'Hàng chưa về, để chờ', 'Lưu thay đổi']) expect(coNut(bang(), ten)).toBe(false);
  });

  it('«Hoàn tác» trong thông báo gỡ đúng phiếu vừa nhập; không có quyền xoá thì không có nút', async () => {
    await mo(coViec());
    await luuVaCho('Nhập kho 1 món');
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.nut?.label).toBe('Hoàn tác');
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(mayChu.goi.go).toEqual([{ voucherId: 'pc-1', purchaseId: 'pn-1' }]));
    cleanup();
    datLaiMayChu();
    mayChu.quyen = { ...mayChu.quyen, canDelete: false };
    await mo(coViec());
    await luuVaCho('Nhập kho 1 món');
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.nut).toBeNull();
  });

  it('tăng số lượng thì số dùng tăng theo, thành tiền giữ nguyên; đặt «Dùng ngay» ít hơn được', async () => {
    await mo(coViec());
    expect(mon(1).textContent).toMatch(/đoán/);
    fireEvent.click(nut(mon(1), 'Thêm 1'));
    fireEvent.click(nut(mon(1), 'Thêm 1'));
    expect(oSo(1)).toBe('3');
    expect(mon(1).textContent).not.toMatch(/đoán/);
    expect(soTien(mon(1), 'Thành tiền')).toBe(80_000);
    expect(oSo(1, 'Dùng ngay')).toBe('3');
    fireEvent.click(nut(mon(1), 'Bớt 1'));
    expect(oSo(1, 'Dùng ngay')).toBe('2');
    go(mon(1), 'Dùng ngay', '1');
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ quantity: 2, line_total: 80_000, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 } });
  });

  it.each([['1,5', 1.5], ['1.5', 1.5], ['0,25', 0.25]])('số lượng gõ «%s» nhận là %d', async (chu, so) => {
    await mo(coViec());
    go(mon(1), 'Số lượng', chu);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ quantity: so, use: { quantity: so } });
  });

  it('chọn cất kho, hoặc dùng tại phòng không kèm việc', async () => {
    await mo(coViec());
    chonDungCho(mon(1), /Cất vào kho/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]?.use).toBeNull();
    cleanup();
    datLaiMayChu();
    await mo(coViec());
    chonDungCho(mon(1), /Tại G03, không kèm việc/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]?.use).toEqual({ target: 'PLACE', quantity: 1 });
  });

  it('phiếu chỉ có toà thì ghi theo tên toà; toà ảo thì chỉ có cất kho', async () => {
    await mo(phieu({ name: 'mua bộ xả bồn rửa chén', room_id: null, room_name: null }));
    chonDungCho(mon(1), /Tại Toà 12AB, không kèm việc/);
    cleanup();
    await mo(phieu({ name: 'mua bộ xả bồn rửa chén', room_id: null, room_name: null, building_name: 'Kho Chung', building_is_virtual: true }));
    expect(dungCho(mon(1))).toMatch(/Cất vào kho/);
    expect(() => chonDungCho(mon(1), /^Tại/)).toThrow(/không có/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]?.use).toBeNull();
  });

  it('việc đã ghi món này rồi thì nói rõ không trừ thêm', async () => {
    await mo(coViec({ jobs: [viecGan({ used: [{ material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, manual_quantity: 1 }] })] }));
    chonDungCho(mon(1), /^Việc: sửa thay bộ xả/);
    expect(mon(1).textContent).toMatch(/Việc này đã ghi 1 cái, không trừ thêm/);
  });
});

describe('chọn món', () => {
  it('bấm tên món để đổi: bộ chọn mở ngay dưới, chọn xong tự đóng, giữ số lượng và tiền', async () => {
    await mo(coViec());
    go(mon(1), 'Số lượng', '2');
    fireEvent.click(nut(mon(1), 'bộ xả bồn rửa chén'));
    chonVatTu(mon(1), 'Vòi bếp ngắn', 'voi bep');
    expect(within(mon(1)).queryByRole('combobox', { name: 'Tìm vật tư' })).toBeNull();
    expect(coNut(mon(1), 'Vòi bếp ngắn')).toBe(true);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ material_id: 'voi-bep', quantity: 2, line_total: 80_000 });
  });

  it('chưa rõ món: có nút chọn nhanh các món gần giống; chưa chọn thì không gửi được', async () => {
    await mo(phieu({ name: 'mua vòi nước bồn rửa' }));
    expect(mon(1).textContent).toMatch(/Chưa rõ món “vòi nước bồn rửa”/i);
    expect(coNut(mon(1), 'Chọn món')).toBe(true);
    fireEvent.click(nut(bang(), /^Nhập kho/));
    await nghi();
    expect(mayChu.goi.nhap).toEqual([]);
    expect(within(mon(1)).getAllByRole('alert').length).toBeGreaterThan(0);
    fireEvent.click(nut(mon(1), 'vòi nước bồn rửa mặt'));
    expect(mon(1).textContent).not.toMatch(/Chưa rõ món/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ material_id: 'rua-mat', new_material: null });
  });

  it('món chưa có trong danh mục: báo sẽ tạo mới, sửa được đơn vị', async () => {
    await mo(phieu({ name: 'mua đệm cao su gắn cửa' }));
    expect(mon(1).textContent).toMatch(/Món mới, sẽ tạo trong kho/);
    expect(coNut(mon(1), /đệm cao su gắn cửa/i)).toBe(true);
    go(mon(1), 'Đơn vị', 'miếng');
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]).toMatchObject({ material_id: null, new_material: { unit: 'miếng' } });
    expect(mayChu.goi.nhap[0]?.lines[0]?.new_material?.name.toLowerCase()).toBe('đệm cao su gắn cửa');
  });

  it('tạo món mới ngay trong bộ chọn', async () => {
    await mo(phieu({ name: 'mua vòi nước bồn rửa' }));
    fireEvent.click(nut(mon(1), 'Chọn món'));
    chonVatTu(mon(1), 'Tạo món mới', 'vòi lùn hai chế độ');
    expect(mon(1).textContent).toMatch(/Món mới, sẽ tạo trong kho/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]?.new_material?.name).toBe('vòi lùn hai chế độ');
  });
});

describe('nhiều món và tiền', () => {
  it('chia tiền ước tính đủ tổng; bỏ một món thì tự dồn tiền, không bắt bấm chia', async () => {
    await mo(haiMon());
    expect(soMon()).toBe(2);
    expect(soTien(mon(1), 'Thành tiền') + soTien(mon(2), 'Thành tiền')).toBe(80_000);
    expect(mon(1).textContent).toMatch(/ước tính/);
    fireEvent.click(nut(mon(2), 'Bỏ món này'));
    expect(soMon()).toBe(1);
    expect(soTien(mon(1), 'Thành tiền')).toBe(80_000);
    expect(bang().textContent).not.toMatch(/Còn thiếu|Đang dư/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines).toHaveLength(1);
  });

  it('thêm món: hàng trống mở sẵn bộ chọn; tiền khớp thì gửi được cả hai', async () => {
    await mo(coViec());
    fireEvent.click(nut(bang(), 'Thêm món'));
    chonVatTu(mon(2), 'dây điện', 'day dien');
    go(mon(2), 'Số lượng', '10');
    go(mon(2), 'Thành tiền', '30000');
    go(mon(1), 'Thành tiền', '50000');
    expect(mon(1).textContent).not.toMatch(/ước tính/);
    expect(bang().textContent).not.toMatch(/Còn thiếu|Đang dư/);
    await luuVaCho('Nhập kho 2 món');
    expect(mayChu.goi.nhap[0]?.lines.map(l => [l.material_id, l.quantity, l.line_total])).toEqual([['xa-chen', 1, 50_000], ['day-dien', 10, 30_000]]);
  });

  it('còn thiếu tiền: chặn gửi, chia lại vào món hoặc đưa ra phần không vào kho', async () => {
    await mo(coViec());
    go(mon(1), 'Thành tiền', '70000');
    expect(bang().textContent).toMatch(/Còn thiếu 10\.000 đ/);
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await nghi();
    expect(mayChu.goi.nhap).toEqual([]);
    fireEvent.click(nut(bang(), 'Đưa vào phần không vào kho'));
    expect(soTien(bang(), /Không vào kho/)).toBe(10_000);
    expect(bang().textContent).not.toMatch(/Còn thiếu|Đang dư/);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]).toMatchObject({ outside_amount: 10_000, lines: [{ line_total: 70_000 }] });
  });

  it('đang dư tiền: không có nút đưa ra ngoài kho; «Chia vào các món» đưa về đúng tổng', async () => {
    await mo(haiMon());
    go(mon(1), 'Thành tiền', '100000');
    go(mon(2), 'Thành tiền', '20000');
    expect(bang().textContent).toMatch(/Đang dư 40\.000 đ/);
    expect(coNut(bang(), 'Đưa vào phần không vào kho')).toBe(false);
    fireEvent.click(nut(bang(), 'Chia vào các món'));
    expect(soTien(mon(1), 'Thành tiền') + soTien(mon(2), 'Thành tiền')).toBe(80_000);
    expect(soTien(mon(1), 'Thành tiền')).toBeGreaterThan(soTien(mon(2), 'Thành tiền'));
    await luuVaCho('Nhập kho 2 món');
  });

  it('gõ phí ship: các món phải bớt đúng bằng đó', async () => {
    await mo(coViec());
    go(bang(), /Không vào kho/, '15000');
    expect(bang().textContent).toMatch(/Đang dư 15\.000 đ/);
    fireEvent.click(nut(bang(), 'Chia vào các món'));
    expect(soTien(mon(1), 'Thành tiền')).toBe(65_000);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]).toMatchObject({ outside_amount: 15_000, lines: [{ line_total: 65_000 }] });
  });

  it.each(['', '0', 'abc'])('số lượng «%s»: báo ngay ở món đó, đưa con trỏ tới ô sai, không gửi', async chu => {
    await mo(coViec());
    go(mon(1), 'Số lượng', chu);
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(within(mon(1)).getAllByRole('alert').some(o => /số lượng/i.test(o.textContent ?? ''))).toBe(true));
    expect(mayChu.goi.nhap).toEqual([]);
    expect(document.activeElement).toBe(within(mon(1)).getByLabelText('Số lượng'));
  });
});

describe('hàng chưa về, không phải vật tư', () => {
  const shopee = (thay: Parameters<typeof banDocAi>[0] = {}) => banDocAi({
    doc_kind: 'shopee_order', delivery: 'not_arrived', expected_on: '2027-01-03', document_total: 80_000,
    lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 })], ...thay,
  });

  it('«Hàng chưa về» giữ lại nội dung đang có trên màn; hoàn tác đưa về «Cần ghi»', async () => {
    await mo(coViec());
    go(mon(1), 'Số lượng', '4');
    fireEvent.click(nut(bang(), 'Hàng chưa về'));
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(mayChu.goi.quyet).toEqual([expect.objectContaining({ voucher_ids: ['pc-1'], state: 'WAITING' })]);
    expect(mayChu.goi.quyet[0]?.expected_on ?? null).toBeNull();
    expect(mayChu.goi.quyet[0]?.draft?.lines[0]).toMatchObject({ material_id: 'xa-chen', quantity: 4 });
    expect(mayChu.goi.nhap).toEqual([]);
    expect(mayChu.thongBao[0]?.nut?.label).toBe('Hoàn tác');
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(mayChu.goi.quyet[1]).toMatchObject({ voucher_ids: ['pc-1'], state: null }));
  });

  it('đơn Shopee chưa giao: nút chính là để chờ, ghi ngày dự kiến; vẫn nhập luôn được', async () => {
    datAi('pc-1', { status: 'done', reading: shopee() });
    await mo(coViec());
    expect(bang().textContent).toMatch(/Đọc từ ảnh Shopee/);
    expect(coNut(bang(), 'Nhập kho luôn')).toBe(true);
    expect(coNut(bang(), 'Không phải vật tư')).toBe(true);
    expect(coNut(bang(), 'Hàng chưa về')).toBe(false);
    fireEvent.click(nut(bang(), 'Hàng chưa về, để chờ'));
    await waitFor(() => expect(mayChu.goi.quyet).toHaveLength(1));
    expect(mayChu.goi.quyet[0]).toMatchObject({ state: 'WAITING', expected_on: '2027-01-03' });
    cleanup();
    datLaiMayChu();
    datAi('pc-1', { status: 'done', reading: shopee() });
    await mo(coViec());
    await luuVaCho('Nhập kho luôn');
    expect(mayChu.goi.quyet).toEqual([]);
  });

  it('«Không phải vật tư» đánh dấu bỏ qua, hoàn tác được', async () => {
    await mo(coViec());
    fireEvent.click(nut(bang(), 'Không phải vật tư'));
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(mayChu.goi.quyet).toEqual([expect.objectContaining({ voucher_ids: ['pc-1'], state: 'SKIP' })]);
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(mayChu.goi.quyet[1]).toMatchObject({ state: null }));
  });

  it('toàn tài sản: nút chính là «Không phải vật tư», vẫn nhập kho luôn được', async () => {
    datAi('pc-1', { status: 'done', reading: banDocAi({ lines: [dongAi({ text: 'máy giặt', kind: 'asset', new_name: 'Máy giặt' })] }) });
    await mo(phieu({ name: 'mua máy giặt G03-12AB', total_amount: 5_000_000 }));
    for (const ten of ['Không phải vật tư', 'Nhập kho luôn']) expect(coNut(bang(), ten)).toBe(true);
    for (const ten of [/^Nhập kho \d/, /^Hàng chưa về/]) expect(coNut(bang(), ten)).toBe(false);
  });

  it('mở lại phiếu đang chờ: dùng bản nháp đã lưu, và nút chính là nhập kho vì hàng đã về', async () => {
    const goc = coViec();
    const nhap = buildReceiptDraft(goc, duLieu(), shopee());
    const daLuu = { ...nhap, suggested: 'waiting' as const, lines: nhap.lines.map(l => ({ ...l, quantity: 7 })) };
    await mo({ ...goc, review: quyetDinh({ state: 'WAITING', expected_on: '2027-01-03', draft: daLuu }) });
    expect(oSo(1)).toBe('7');
    for (const ten of ['Hàng chưa về', 'Không phải vật tư']) expect(coNut(bang(), ten)).toBe(true);
    expect(coNut(bang(), 'Hàng chưa về, để chờ')).toBe(false);
    await luuVaCho('Nhập kho 1 món');
    expect(mayChu.goi.nhap[0]?.lines[0]?.quantity).toBe(7);
  });

  it('bản nháp đã lưu mà phiếu chi đổi tiền thì dựng lại, không dùng số cũ', async () => {
    const goc = coViec();
    const nhap = buildReceiptDraft(goc, duLieu(), null);
    await mo({ ...goc, total_amount: 90_000, review: quyetDinh({ state: 'WAITING', draft: { ...nhap, lines: nhap.lines.map(l => ({ ...l, quantity: 7 })) } }) });
    expect(soTien(mon(1), 'Thành tiền')).toBe(90_000);
    expect(oSo(1)).toBe('1');
  });
});

describe('phiếu đã nhập kho', () => {
  it('sửa rồi lưu: một nút «Lưu thay đổi», gửi đúng mã phiếu nhập đang có, không có «Hoàn tác»', async () => {
    await mo(coViec({ receipt: daNhap() }));
    expect(bang().textContent).toMatch(/Đã nhập kho 31\/12.*PN-CU/);
    for (const ten of [/^Nhập kho/, /^Hàng chưa về/, 'Không phải vật tư']) expect(coNut(bang(), ten)).toBe(false);
    expect(dungCho(mon(1))).toMatch(/^Việc: sửa thay bộ xả/);
    go(mon(1), 'Số lượng', '2');
    await luuVaCho('Lưu thay đổi');
    expect(mayChu.goi.nhap[0]).toMatchObject({ expected_purchase_id: 'pn-cu', lines: [{ quantity: 2 }] });
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.nut).toBeNull();
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
  });
});

describe('AI đọc ảnh', () => {
  const doc = () => banDocAi({
    doc_kind: 'shopee_order', delivery: 'arrived', document_total: 80_000,
    lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 2, line_total: 80_000 })],
  });

  it('đang đọc vẫn sửa và nhập được; chưa sửa gì thì bản AI tự vào', async () => {
    datAi('pc-1', { status: 'reading' });
    await mo(coViec());
    expect(bang().textContent).toMatch(/Đang đọc ảnh…/);
    expect(nut(bang(), 'Nhập kho 1 món').disabled).toBe(false);
    act(() => datAi('pc-1', { status: 'done', reading: doc() }));
    await waitFor(() => expect(oSo(1)).toBe('2'));
    expect(bang().textContent).toMatch(/Đọc từ ảnh Shopee/);
    expect(coNut(bang(), 'Dùng bản AI')).toBe(false);
  });

  it('đã sửa thì giữ nguyên, mời «Dùng bản AI»', async () => {
    datAi('pc-1', { status: 'reading' });
    await mo(coViec());
    go(mon(1), 'Số lượng', '5');
    act(() => datAi('pc-1', { status: 'done', reading: doc() }));
    await waitFor(() => expect(bang().textContent).toMatch(/AI đọc xong/));
    expect(oSo(1)).toBe('5');
    fireEvent.click(nut(bang(), 'Dùng bản AI'));
    expect(oSo(1)).toBe('2');
    expect(coNut(bang(), 'Dùng bản AI')).toBe(false);
  });

  it('bản đọc đã lưu còn đúng thì dùng luôn; bản đọc của nội dung cũ thì bỏ', async () => {
    await mo(daDoc(coViec(), doc()));
    expect(oSo(1)).toBe('2');
    expect(bang().textContent).toMatch(/Đọc từ ảnh Shopee/);
    cleanup();
    datLaiMayChu();
    await mo(coViec({ review: quyetDinh({ ai: doc(), ai_key: 'noi-dung-cu' }) }));
    expect(oSo(1)).toBe('1');
    expect(bang().textContent).not.toMatch(/Đọc từ ảnh Shopee/);
  });

  it('AI hỏng: nói rõ, có «Đọc lại», không chặn nhập tay', async () => {
    const lai = vi.fn();
    datAi('pc-1', { status: 'failed', error: 'AI chưa đọc được ảnh này.', retry: lai });
    await mo(coViec());
    expect(bang().textContent).toMatch(/AI chưa đọc được ảnh này\./);
    fireEvent.click(nut(bang(), 'Đọc lại'));
    expect(lai).toHaveBeenCalledOnce();
    await luuVaCho('Nhập kho 1 món');
  });

  it('dữ liệu nền tải lại không đặt lại nội dung đang sửa', async () => {
    const { queryClient } = await mo(coViec());
    go(mon(1), 'Số lượng', '6');
    chonDungCho(mon(1), /Cất vào kho/);
    mayChu.danhMuc = duLieu({ aliases: [{ alias_norm: 'bo xa bon rua chen', material_id: 'xa-mat', hits: 3 }] });
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    await nghi();
    expect(oSo(1)).toBe('6');
    expect(dungCho(mon(1))).toMatch(/Cất vào kho/);
    expect(coNut(mon(1), 'bộ xả bồn rửa chén')).toBe(true);
  });
});

describe('nhiều phiếu liên tiếp', () => {
  const ba = () => [
    coViec(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 }),
    phieu({ id: 'pc-3', code: 'PC-3', name: 'mua T Cầu', total_amount: 60_000 }),
  ];

  it('đi lần lượt, không nhảy cóc kể cả khi khung ngoài rút ngắn danh sách; xong phiếu cuối mới đóng', async () => {
    const { doi } = await mo(...ba());
    expect(bang().textContent).toMatch(/Phiếu 1\/3/);
    await luuVaCho('Nhập kho 1 món');
    doi(khung(['pc-2', 'pc-3']));
    await waitFor(() => expect(bang().textContent).toMatch(/mua bóng đèn/));
    expect(bang().textContent).toMatch(/Phiếu 2\/3/);
    expect(soTien(mon(1), 'Thành tiền')).toBe(28_000);
    await luuVaCho('Nhập kho 1 món', 2);
    doi(khung(['pc-3']));
    await waitFor(() => expect(bang().textContent).toMatch(/mua T Cầu/));
    expect(dong).not.toHaveBeenCalled();
    fireEvent.click(nut(bang(), 'Không phải vật tư'));
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(mayChu.goi.nhap.map(n => n.voucher_id)).toEqual(['pc-1', 'pc-2']);
    expect(mayChu.goi.quyet).toEqual([expect.objectContaining({ voucher_ids: ['pc-3'], state: 'SKIP' })]);
    expect(traLoi.mock.calls.map(c => c[0])).toEqual(['pc-1', 'pc-2', 'pc-3']);
  });

  it('phiếu không đọc được thì sang phiếu kế', async () => {
    mayChu.phieu = [coViec()];
    hien(khung(['khong-co', 'pc-1']));
    await waitFor(() => expect(bang().textContent).toMatch(/mua bộ xả bồn rửa chén/));
    await luuVaCho('Nhập kho 1 món');
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
  });
});

describe('gửi và lỗi', () => {
  it('bấm đúp chỉ gửi một lần; đang lưu thì khoá nút và không đóng được bảng', async () => {
    await mo(coViec());
    const tha = giuCuaGhi();
    const chinh = nut(bang(), 'Nhập kho 1 món');
    fireEvent.click(chinh);
    fireEvent.click(chinh);
    await waitFor(() => expect(nut(bang(), 'Đang lưu…').disabled).toBe(true));
    expect(mayChu.goi.nhap).toHaveLength(1);
    bamDong();
    expect(dong).not.toHaveBeenCalled();
    await act(async () => { tha(); await Promise.resolve(); });
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(mayChu.goi.nhap).toHaveLength(1);
  });

  it('lỗi máy chủ: hiện câu lỗi, giữ nội dung; bấm lại cùng nội dung giữ mã, đổi nội dung thì mã mới', async () => {
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.', 'Kho đang bận, thử lại sau.'];
    await mo(coViec());
    go(mon(1), 'Số lượng', '3');
    await luuVaCho('Nhập kho 1 món');
    await waitFor(() => expect(within(bang()).getAllByRole('alert').some(o => /Kho đang bận/.test(o.textContent ?? ''))).toBe(true));
    expect(oSo(1)).toBe('3');
    expect(dong).not.toHaveBeenCalled();
    await luuVaCho('Nhập kho 1 món', 2);
    await waitFor(() => expect(coNut(bang(), 'Nhập kho 1 món')).toBe(true));
    go(mon(1), 'Số lượng', '2');
    await luuVaCho('Nhập kho 1 món', 3);
    const ma = mayChu.goi.nhap.map(n => n.request_id);
    expect(ma[0]).toBeTruthy();
    expect(ma[1]).toBe(ma[0]);
    expect(ma[2]).not.toBe(ma[0]);
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
  });

  it('không tải được phiếu: có câu rõ, «Thử lại», đóng được', async () => {
    mayChu.phieu = [coViec()];
    mayChu.loiDoc = ['Mất mạng.'];
    hien(khung(['pc-1']));
    await waitFor(() => expect(within(bang()).getByRole('alert').textContent).toMatch(/Mất mạng|Không tải được|Chưa tải được/));
    fireEvent.click(nut(bang(), 'Thử lại'));
    await waitFor(() => expect(soMon()).toBe(1));
  });

  it('không còn phiếu nào: có câu rõ và đóng được', async () => {
    hien(khung(['khong-co']));
    await waitFor(() => expect(bang().textContent).toMatch(/không còn phiếu|không có phiếu|không tìm thấy phiếu/i));
    bamDong();
    expect(dong).toHaveBeenCalledWith(false);
  });
});

describe('ảnh chứng từ', () => {
  it('mở ảnh lớn; Esc hay bấm nền chỉ đóng ảnh, không đóng bảng', async () => {
    await mo(coViec());
    const moAnh = async () => {
      fireEvent.click(nut(bang(), 'Xem ảnh chứng từ'));
      return screen.findByRole('dialog', { name: 'Ảnh đính kèm' });
    };
    await moAnh();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ảnh đính kèm' })).toBeNull());
    expect(dong).not.toHaveBeenCalled();
    const lan2 = await moAnh();
    fireEvent.pointerDown(lan2);
    fireEvent.mouseDown(lan2);
    fireEvent.click(lan2);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ảnh đính kèm' })).toBeNull());
    expect(dong).not.toHaveBeenCalled();
    expect(soMon()).toBe(1);
  });

  it('phiếu không có ảnh thì không có nút xem ảnh', async () => {
    await mo(coViec({ attachments: [] }));
    expect(coNut(bang(), 'Xem ảnh chứng từ')).toBe(false);
  });
});
