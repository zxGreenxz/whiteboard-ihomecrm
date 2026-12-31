// @vitest-environment jsdom
// Nghiệm thu khung «Vật tư đã dùng» lúc mạng rớt, lúc người khác vừa ghi, lúc mở lại việc đã trả lời và lúc đổi món trùng nhau.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobMaterialsFlow from '@/components/materials/flow/JobMaterialsFlow';
import { MaterialFlowConflictError } from '@/lib/materials/flowError';
import { phieu, quyetDinh, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import { chonVatTu, datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../MaterialSearchPicker', async () => ({ default: (await import('./mayChuKhoGia')).BoChonGia }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const CHUA_RO = 'Chưa rõ kết quả. Bấm lại để kiểm tra, không bị ghi hai lần.';
const xong = vi.fn();
const deSau = vi.fn();
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten });
const khongCo = (khung: HTMLElement, ten: string | RegExp) => expect(within(khung).queryByRole('button', { name: ten })).toBeNull();
const khungVatTu = () => screen.getByRole('region', { name: 'Vật tư đã dùng' });
const soLuong = (ten: string) => (within(khungVatTu()).getByLabelText(`Số lượng ${ten}`) as HTMLInputElement).value;
/** Tên các món đang tích, theo thứ tự trên màn. */
const dangTich = () => within(khungVatTu()).queryAllByRole('checkbox', { checked: true }).map(o => o.getAttribute('aria-label'));
const baoLoi = () => mayChu.thongBao.filter(t => t.loai === 'loi').map(t => t.chu);
const nghi = () => act(async () => { await new Promise(het => { setTimeout(het, 40); }); });

/** Bấm «Đổi món» ở đúng hàng của món đang tích. */
const doiMon = (tu: string, sang: string) => {
  let o: HTMLElement | null = within(khungVatTu()).getByRole('checkbox', { name: tu, checked: true });
  while (o && within(o).queryAllByRole('button', { name: 'Đổi món' }).length === 0) o = o.parentElement;
  if (!o) throw new Error(`hàng «${tu}» không có nút «Đổi món»`);
  fireEvent.click(nut(o, 'Đổi món'));
  chonVatTu(khungVatTu(), sang);
};
const themMon = (ten: string) => { fireEvent.click(nut(khungVatTu(), 'Thêm món')); chonVatTu(khungVatTu(), ten); };

const mo = async () => {
  const ket = hien(
    <JobMaterialsFlow
      id="cv-1" onDone={xong} onLater={deSau} legacy={<p>Cách ghi cũ</p>}
      doneButton={<button type="button" onClick={xong}>Xong</button>}
    />,
  );
  await screen.findByRole('region', { name: 'Vật tư đã dùng' });
  return ket;
};

beforeEach(() => { datLaiMayChu(); xong.mockReset(); deSau.mockReset(); });
afterEach(cleanup);

describe('mạng chập chờn', () => {
  it.each([
    ['danh sách việc', () => { mayChu.loiDoc = ['Không tải được dữ liệu kho vật tư.']; }],
    ['danh mục vật tư', () => { mayChu.loiDanhMuc = ['Không tải được dữ liệu kho vật tư.']; }],
  ])('lưu hỏng rồi tải lại %s cũng hỏng: món đã chọn và số đã gõ còn nguyên, không rơi về cách cũ', async (_ten, hong) => {
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await mo();
    go(khungVatTu(), 'Số lượng bóng đèn', '7');
    themMon('dây điện');
    mayChu.loiGhi = [CHUA_RO];
    hong();
    fireEvent.click(nut(khungVatTu(), 'Lưu 2 món và xong'));
    const dai = await screen.findByText(/Chưa tải lại được dữ liệu kho\./);
    expect(dai.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByText('Cách ghi cũ')).toBeNull();
    expect(khungVatTu().textContent).toContain('Chưa rõ kết quả');
    expect(dangTich()).toEqual(['bóng đèn', 'dây điện']);
    expect(soLuong('bóng đèn')).toBe('7');
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.queryByText(/Chưa tải lại được dữ liệu kho/)).toBeNull());
    expect(soLuong('bóng đèn')).toBe('7');
    fireEvent.click(nut(khungVatTu(), 'Lưu 2 món và xong'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.goi.viec[1]?.lines).toEqual([{ material_id: 'bong-den', quantity: 7 }, { material_id: 'day-dien', quantity: 1 }]);
  });

  it('chưa từng tải được thì dùng cách ghi cũ', async () => {
    mayChu.viec = [viec()];
    mayChu.loiDoc = Array(4).fill('Mất mạng.');
    hien(<JobMaterialsFlow id="cv-1" onLater={deSau} legacy={<p>Cách ghi cũ</p>} />);
    expect(await screen.findByText('Cách ghi cũ')).toBeTruthy();
    expect(screen.queryByText(/Chưa tải lại được/)).toBeNull();
  });
});

describe('người khác vừa ghi trước', () => {
  const VUA_GHI = 'Vật tư của công việc vừa được người khác ghi. Tải lại rồi thử lại.';
  it('báo bằng thông báo nổi, vì khung sẽ đổi sang «Đã ghi vật tư»; không đóng màn, không ghi đè', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await mo();
    const dau = mayChu.viec[0];
    if (!dau) throw new Error('thiếu việc');
    dau.used = [{ material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 1 }];
    mayChu.loiGhi = [new MaterialFlowConflictError(VUA_GHI)];
    fireEvent.click(nut(khungVatTu(), 'Lưu 1 món và xong'));
    await waitFor(() => expect(baoLoi()).toEqual([VUA_GHI]));
    await waitFor(() => expect(khungVatTu().textContent).toMatch(/Đã ghi vật tư.*T cầu × 1/));
    expect(xong).not.toHaveBeenCalled();
    expect(mayChu.goi.viec).toHaveLength(1);
  });

  it('lỗi thường chỉ hiện trong khung, không báo hai lần', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await mo();
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    fireEvent.click(nut(khungVatTu(), 'Lưu 1 món và xong'));
    await waitFor(() => expect(khungVatTu().textContent).toContain('Kho đang bận, thử lại sau.'));
    await nghi();
    expect(mayChu.thongBao).toEqual([]);
  });
});

describe('việc đã trả lời «Không dùng vật tư»', () => {
  beforeEach(() => { mayChu.viec = [viec({ title: 'thay bóng đèn', review: quyetDinh({ state: 'SKIP' }) })]; });

  it('mở lại thì nói đã ghi gì, không bày lại danh sách món như chưa trả lời', async () => {
    await mo();
    expect(khungVatTu().textContent).toContain('Đã ghi: không dùng vật tư');
    expect(within(khungVatTu()).queryAllByRole('checkbox')).toEqual([]);
    khongCo(khungVatTu(), 'Không dùng vật tư');
    khongCo(khungVatTu(), /^Lưu/);
    nut(khungVatTu(), 'Ghi lại');
    fireEvent.click(nut(khungVatTu(), 'Xong'));
    expect(xong).toHaveBeenCalledOnce();
    expect([...mayChu.goi.viec, ...mayChu.goi.quyet]).toEqual([]);
  });

  it('«Ghi lại» mới hiện món gợi ý; lưu chạy như bình thường', async () => {
    await mo();
    fireEvent.click(nut(khungVatTu(), 'Ghi lại'));
    expect(dangTich()).toEqual(['bóng đèn']);
    fireEvent.click(nut(khungVatTu(), 'Lưu 1 món và xong'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.goi.viec[0]?.lines).toEqual([{ material_id: 'bong-den', quantity: 1 }]);
  });
});

describe('đổi món trúng món đang có ở dòng khác', () => {
  const coPhieu = (viecThay: Parameters<typeof viec>[0]) => {
    mayChu.phieu = [phieu()];
    mayChu.viec = [viec({ voucher_ids: ['pc-1'], ...viecThay })];
  };

  it('dòng phiếu chi đổi sang món của dòng gợi ý từ kho: dòng phiếu chi giữ món, dòng kia bỏ tích', async () => {
    coPhieu({ title: 'thay bóng đèn' });
    await mo();
    expect(dangTich()).toEqual(['bộ xả bồn rửa chén', 'bóng đèn']);
    doiMon('bộ xả bồn rửa chén', 'bóng đèn');
    expect(dangTich()).toEqual(['bóng đèn']);
    fireEvent.click(nut(khungVatTu(), 'Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
    expect(mayChu.goi.viec[0]?.receive.map(r => r.voucher_id)).toEqual(['pc-1']);
  });

  it('dòng từ kho đổi sang món mà phiếu chi đang có: tích dòng phiếu chi, bỏ tích dòng kia', async () => {
    coPhieu({ title: 'thay bóng đèn' });
    await mo();
    fireEvent.click(within(khungVatTu()).getByRole('checkbox', { name: 'bộ xả bồn rửa chén' }));
    expect(dangTich()).toEqual(['bóng đèn']);
    doiMon('bóng đèn', 'bộ xả bồn rửa chén');
    expect(dangTich()).toEqual(['bộ xả bồn rửa chén']);
    fireEvent.click(nut(khungVatTu(), 'Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
    expect(mayChu.goi.viec[0]?.lines).toEqual([{ material_id: 'xa-chen', quantity: 1 }]);
    expect(mayChu.goi.viec[0]?.receive).toHaveLength(1);
  });

  it('hai dòng phiếu chi được phép cùng một món', async () => {
    mayChu.phieu = [phieu(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 })];
    mayChu.viec = [viec({ title: 'thông cống nhà tắm', voucher_ids: ['pc-1', 'pc-2'] })];
    await mo();
    doiMon('bóng đèn', 'bộ xả bồn rửa chén');
    expect(dangTich()).toEqual(['bộ xả bồn rửa chén', 'bộ xả bồn rửa chén']);
    nut(khungVatTu(), 'Lưu 2 món và xong');
  });

  it('đổi món gợi ý X sang Y rồi thêm tay món X: còn đủ cả X và Y', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await mo();
    doiMon('bóng đèn', 'đèn bán nguyệt');
    themMon('bóng đèn');
    expect(dangTich()).toEqual(['đèn bán nguyệt', 'bóng đèn']);
    go(khungVatTu(), 'Số lượng bóng đèn', '3');
    expect(soLuong('đèn bán nguyệt')).toBe('1');
    nut(khungVatTu(), 'Lưu 2 món và xong');
  });

  it('danh sách gợi ý tải lại có đúng món vừa thêm tay: một dòng, giữ tích và số lượng', async () => {
    mayChu.viec = [viec({ title: 'thông cống nhà tắm' })];
    const { queryClient } = await mo();
    themMon('bóng đèn');
    go(khungVatTu(), 'Số lượng bóng đèn', '3');
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    await nghi();
    expect(within(khungVatTu()).getAllByRole('checkbox', { name: 'bóng đèn' })).toHaveLength(1);
    expect(dangTich()).toEqual(['bóng đèn']);
    expect(soLuong('bóng đèn')).toBe('3');
    fireEvent.click(nut(khungVatTu(), 'Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
    expect(mayChu.goi.viec[0]?.lines).toEqual([{ material_id: 'bong-den', quantity: 3 }]);
  });
});
