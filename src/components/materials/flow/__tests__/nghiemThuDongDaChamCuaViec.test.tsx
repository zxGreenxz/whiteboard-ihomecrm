// @vitest-environment jsdom
// Nghiệm thu khung «Vật tư đã dùng»: đổi món hay danh sách tải lại thì thứ người dùng đã chọn không mất, không thành hai.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobMaterialsFlow from '@/components/materials/flow/JobMaterialsFlow';
import { banDocAi, dongAi, phieu, quyetDinh, viec, viecCu } from '@/lib/materials/__tests__/mauKhoVatTu';
import { chonVatTu, daDoc, datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../MaterialSearchPicker', async () => ({ default: (await import('./mayChuKhoGia')).BoChonGia }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const xong = vi.fn();
const khung = () => screen.getByRole('region', { name: 'Vật tư đã dùng' });
const nut = (goc: HTMLElement, ten: string | RegExp) => within(goc).getByRole('button', { name: ten });
/** «tên × số» của các hàng đang tích, đúng như người dùng thấy. */
const thay = () => within(khung()).queryAllByRole('checkbox', { checked: true }).map(o => {
  const ten = o.getAttribute('aria-label') ?? '';
  let hang: HTMLElement | null = o;
  while (hang && within(hang).queryAllByLabelText(`Số lượng ${ten}`).length === 0) hang = hang.parentElement;
  return `${ten} × ${hang ? (within(hang).getByLabelText(`Số lượng ${ten}`) as HTMLInputElement).value : '?'}`;
});
const hangCua = (ten: string) => {
  let o: HTMLElement | null = within(khung()).getByRole('checkbox', { name: ten, checked: true });
  while (o && within(o).queryAllByRole('button', { name: 'Đổi món' }).length === 0) o = o.parentElement;
  return o!;
};
const doiMon = (tu: string, sang: string) => { fireEvent.click(nut(hangCua(tu), 'Đổi món')); chonVatTu(khung(), sang); };
const themMon = (ten: string) => { fireEvent.click(nut(khung(), 'Thêm món')); chonVatTu(khung(), ten); };
const luu = async () => {
  fireEvent.click(nut(khung(), /^Lưu \d+ món và xong$/));
  await waitFor(() => expect(mayChu.goi.viec.length).toBeGreaterThan(0));
  return mayChu.goi.viec.at(-1)!;
};
const mo = async () => {
  const ket = hien(<JobMaterialsFlow id="cv-1" onDone={xong} onLater={vi.fn()} legacy={<p>Cách ghi cũ</p>} />);
  await screen.findByRole('region', { name: 'Vật tư đã dùng' });
  return ket;
};
beforeEach(() => { datLaiMayChu(); xong.mockReset(); });
afterEach(cleanup);

const nghi = () => act(async () => { await new Promise(het => { setTimeout(het, 40); }); });
type Ket = Awaited<ReturnType<typeof mo>>;
const taiLai = async ({ queryClient }: Ket) => {
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
  await nghi();
};
const chuaRo = phieu({ name: 'mua đồ sửa phòng' });
const phieuRa = (material_id: string, quantity = 2) => daDoc(chuaRo, banDocAi({
  doc_kind: 'shop_bill', lines: [dongAi({ text: material_id, source: 'image', material_id, quantity, line_total: 80_000 })],
}));
const moCoPhieuChuaRo = async (title: string) => {
  mayChu.phieu = [chuaRo];
  mayChu.viec = [viec({ title, voucher_ids: ['pc-1'] })];
  return mo();
};

describe('đổi món trùng dòng đang có', () => {
  it('gợi ý bóng đèn đang tích × 5, thêm tay dây điện rồi đổi dây điện thành bóng đèn: vẫn còn bóng đèn đang tích', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await mo();
    go(khung(), 'Số lượng bóng đèn', '5');
    themMon('dây điện');
    doiMon('dây điện', 'bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 5']);
  });
  it('đổi sang món đang có nhưng chưa tích: tích dòng đó và mang theo số đã gõ', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn' })];
    await mo();
    fireEvent.click(within(khung()).getByRole('checkbox', { name: 'bóng đèn' }));
    themMon('dây điện');
    go(khung(), 'Số lượng dây điện', '3');
    doiMon('dây điện', 'bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 3']);
  });
  it('hai món thêm tay, đổi món sau thành món trước: còn một dòng tích, giữ số', async () => {
    mayChu.viec = [viec({ title: 'việc lạ không gợi ý' })];
    await mo();
    themMon('bóng đèn');
    go(khung(), 'Số lượng bóng đèn', '5');
    themMon('dây điện');
    doiMon('dây điện', 'bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 5']);
  });
});

describe('dòng thêm tay đã gộp vào dòng phiếu chi', () => {
  const daGop = async () => {
    const ket = await moCoPhieuChuaRo('sửa phòng');
    themMon('bóng đèn');
    go(khung(), 'Số lượng bóng đèn', '3');
    mayChu.phieu = [phieuRa('bong-den')];
    await taiLai(ket);
    expect(thay()).toEqual(['bóng đèn × 3']);
    return ket;
  };
  it('đổi món ở dòng đã gộp: một dòng, món mới, giữ số; gửi đúng', async () => {
    await daGop();
    doiMon('bóng đèn', 'dây điện');
    expect(thay()).toEqual(['dây điện × 3']);
    const gui = await luu();
    expect(gui.lines).toEqual([{ material_id: 'day-dien', quantity: 3 }]);
    expect(gui.receive[0]?.lines).toMatchObject([{ material_id: 'day-dien', quantity: 2, use: { quantity: 2 } }]);
  });
  it('phiếu chi biến mất rồi hiện lại: món và số luôn còn, không đôi', async () => {
    const ket = await daGop();
    mayChu.phieu = [chuaRo];
    await taiLai(ket);
    expect(thay()).toEqual(['bóng đèn × 3']);
    mayChu.phieu = [phieuRa('bong-den')];
    await taiLai(ket);
    expect(thay()).toEqual(['bóng đèn × 3']);
  });
  it('đã gộp, gõ lại số 4, rồi phiếu chi biến mất: món thêm tay vẫn còn × 4', async () => {
    const ket = await daGop();
    go(khung(), 'Số lượng bóng đèn', '4');
    mayChu.phieu = [chuaRo];
    await taiLai(ket);
    expect(thay()).toEqual(['bóng đèn × 4']);
  });
  it('đã gộp, gõ lại số 4, rồi có người bấm «Hàng chưa về»: ghi 4 lấy từ kho, không nhập phiếu', async () => {
    const ket = await daGop();
    go(khung(), 'Số lượng bóng đèn', '4');
    const phieuCho = phieuRa('bong-den');
    mayChu.phieu = [{ ...phieuCho, review: { ...phieuCho.review!, state: 'WAITING' } }];
    await taiLai(ket);
    expect(thay()).toEqual(['bóng đèn × 4']);
    const { lines, receive } = await luu();
    expect({ lines, receive }).toEqual({ lines: [{ material_id: 'bong-den', quantity: 4 }], receive: [] });
  });
  it('bấm Lưu hai lần liền: một lượt gửi', async () => {
    await daGop();
    const o = nut(khung(), /^Lưu 1 món và xong$/);
    act(() => { o.click(); o.click(); });
    await nghi();
    expect(mayChu.goi.viec).toHaveLength(1);
  });
});

describe('dòng gợi ý từ kho người dùng đã sửa, rồi phiếu chi hiện ra', () => {
  it('gợi ý bóng đèn đã gõ 5, phiếu chi ra đúng bóng đèn: giữ số 5', async () => {
    const ket = await moCoPhieuChuaRo('thay bóng đèn');
    go(khung(), 'Số lượng bóng đèn', '5');
    mayChu.phieu = [phieuRa('bong-den')];
    await taiLai(ket);
    expect(thay()).toEqual(['bóng đèn × 5']);
  });
  it('gợi ý bóng đèn đã đổi sang dây điện, phiếu chi ra dây điện: không thành hai dòng tích', async () => {
    const ket = await moCoPhieuChuaRo('thay bóng đèn');
    doiMon('bóng đèn', 'dây điện');
    mayChu.phieu = [phieuRa('day-dien')];
    await taiLai(ket);
    expect(thay()).toHaveLength(1);
  });
  it('gợi ý bóng đèn đã đổi sang dây điện × 4, phiếu chi ra bóng đèn: dây điện vẫn còn', async () => {
    const ket = await moCoPhieuChuaRo('thay bóng đèn');
    doiMon('bóng đèn', 'dây điện');
    go(khung(), 'Số lượng dây điện', '4');
    mayChu.phieu = [phieuRa('bong-den')];
    await taiLai(ket);
    expect(thay()).toContain('dây điện × 4');
  });
  it('người dùng tự tích một gợi ý chưa tích, danh sách việc cũ đổi: vẫn còn', async () => {
    mayChu.viec = [viec({ title: 'sửa máy bơm sân thượng' })];
    mayChu.danhMuc = { ...mayChu.danhMuc, job_history: [viecCu('sửa máy bơm sân thượng', ['day-dien'])] };
    const ket = await mo();
    fireEvent.click(within(khung()).getByRole('checkbox', { name: 'dây điện' }));
    go(khung(), 'Số lượng dây điện', '6');
    mayChu.danhMuc = { ...mayChu.danhMuc, job_history: [] };
    await taiLai(ket);
    expect(thay()).toEqual(['dây điện × 6']);
  });
});

describe('hai phiếu chi cùng món, hoặc phiếu còn chờ hàng', () => {
  const phieuDen = (id: string, quantity: number, choHang = false) => daDoc(
    phieu({ id, code: id.toUpperCase(), name: 'mua đồ sửa phòng', review: choHang ? quyetDinh({ state: 'WAITING' }) : null }),
    banDocAi({ doc_kind: 'shop_bill', lines: [dongAi({ text: 'bong-den', source: 'image', material_id: 'bong-den', quantity, line_total: 80_000 })] }),
  );
  const moVoi = async (...ds: ReturnType<typeof phieuDen>[]) => {
    mayChu.phieu = ds;
    mayChu.viec = [viec({ title: 'sửa phòng', voucher_ids: ds.map(p => p.id) })];
    return mo();
  };
  const gui = async () => {
    const { lines, receive } = await luu();
    return { lines, nhap: receive.map(r => r.voucher_id) };
  };
  it('đổi món thêm tay thành món đang tích ở phiếu 1: phiếu 2 chờ hàng vẫn không tích, không nhập kho', async () => {
    await moVoi(phieuDen('pc-1', 1), phieuDen('pc-2', 2, true));
    themMon('dây điện');
    doiMon('dây điện', 'bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 1']);
    expect(await gui()).toEqual({ lines: [{ material_id: 'bong-den', quantity: 1 }], nhap: ['pc-1'] });
  });
  it('thêm món đang tích ở phiếu 2: phiếu 1 chờ hàng đứng trên vẫn không tích', async () => {
    await moVoi(phieuDen('pc-1', 2, true), phieuDen('pc-2', 1));
    themMon('bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 1']);
  });
  it('hai phiếu cùng món đều bỏ tích, đổi dây điện × 3 thành bóng đèn: ghi 3, không thành 6', async () => {
    await moVoi(phieuDen('pc-1', 1), phieuDen('pc-2', 2));
    for (const o of within(khung()).getAllByRole('checkbox', { name: 'bóng đèn' })) fireEvent.click(o);
    themMon('dây điện');
    go(khung(), 'Số lượng dây điện', '3');
    doiMon('dây điện', 'bóng đèn');
    expect((await gui()).lines).toEqual([{ material_id: 'bong-den', quantity: 3 }]);
  });
  it('phiếu còn chờ hàng, thợ lấy bóng đèn có sẵn trong kho: thêm món thì ghi lấy từ kho, không nhập phiếu', async () => {
    await moVoi(phieuDen('pc-1', 2, true));
    expect(thay()).toEqual([]);
    themMon('bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 1']);
    expect(await gui()).toEqual({ lines: [{ material_id: 'bong-den', quantity: 1 }], nhap: [] });
  });
  it('lấy 1 từ kho rồi tích thêm phiếu chờ hàng × 2 đã về: ghi 3, nhập phiếu đó', async () => {
    await moVoi(phieuDen('pc-1', 2, true));
    themMon('bóng đèn');
    fireEvent.click(within(khung()).getByRole('checkbox', { name: 'bóng đèn', checked: false }));
    expect(thay()).toEqual(['bóng đèn × 2', 'bóng đèn × 1']);
    expect(await gui()).toEqual({ lines: [{ material_id: 'bong-den', quantity: 3 }], nhap: ['pc-1'] });
  });
  it('chọn lại đúng món đang có ở một dòng thì không đổi gì', async () => {
    await moVoi(phieuDen('pc-1', 2, true));
    themMon('bóng đèn');
    go(khung(), 'Số lượng bóng đèn', '4');
    fireEvent.click(within(khung()).getByRole('checkbox', { name: 'bóng đèn', checked: false }));
    fireEvent.click(within(khung()).getAllByRole('button', { name: 'Đổi món' })[1]!);
    chonVatTu(khung(), 'bóng đèn');
    expect(thay()).toEqual(['bóng đèn × 2', 'bóng đèn × 4']);
  });
});
