// @vitest-environment jsdom
// Nghiệm thu tab «Cần ghi»: hook và phần tính thật; bảng Nhập kho và phần việc là bản giả tối thiểu.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowInbox from '@/components/materials/flow/MaterialFlowInbox';
import type { MaterialJobsToAnswerProps } from '@/components/materials/flow/MaterialJobsToAnswer';
import { banDocAi, dongAi, duLieu, phieu, quyetDinh, viec, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowReceipt, FlowVoucher } from '@/types/materialFlow';
import { daDoc, datLaiMayChu, datLoDoc, giuCuaGhi, go, hien, mayChu } from './mayChuKhoGia';

const danhMucLoai = vi.hoisted(() => ({
  chi: [] as Array<{ id: string; name: string; type: string; organization_id: string }>,
  viec: [] as Array<{ id: string; name: string; organization_id: string }>,
}));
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
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({ useIncomeExpenseTypes: () => traDanhMuc(danhMucLoai.chi) }));
vi.mock('@/hooks/useJobTypes', () => ({ useJobTypes: () => traDanhMuc(danhMucLoai.viec) }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));
vi.mock('../MaterialJobsToAnswer', () => ({
  default: ({ inbox, matchData, onOpenVoucher }: MaterialJobsToAnswerProps) => inbox.jobs.length === 0 ? null : (
    <div data-testid="phan-viec">
      <p>{`${inbox.jobs.length} việc, ${matchData ? 'đủ danh mục' : 'thiếu danh mục'}`}</p>
      <button type="button" onClick={() => onOpenVoucher('pc-9')}>Mở phiếu của việc</button>
    </div>
  ),
}));

const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
const coNut = (khung: HTMLElement, ten: string | RegExp) => within(khung).queryByRole('button', { name: ten }) !== null;
const hang = (chu: string): HTMLElement => {
  const thay = screen.getAllByRole('listitem').filter(x => x.textContent?.includes(chu));
  if (thay.length !== 1 || !thay[0]) throw new Error(`Có ${thay.length} hàng «${chu}», phải đúng một.`);
  return thay[0];
};
const bangGia = () => screen.findByRole('dialog', { name: 'Nhập kho' });
const mo = async (...cacPhieu: FlowVoucher[]) => {
  mayChu.phieu = cacPhieu;
  const ket = hien(<MaterialFlowInbox />);
  await waitFor(() => expect(ket.container.textContent).toMatch(/Cần ghi/));
  const dau = cacPhieu[0]?.name;
  if (dau) await waitFor(() => expect(ket.container.textContent).toContain(dau));
  return ket;
};

/** Phiếu đủ chắc để nhập một chạm: trùng tên món, đúng khoảng giá, có việc hợp ở cùng phòng; mua cho kho chung thì tên phiếu phải ghi số lượng. */
const chac = (thay: Partial<FlowVoucher> = {}) => phieu({ jobs: [viecGan()], ...thay });
const chac2 = () => phieu({ id: 'pc-2', code: 'PC-2', name: 'mua 2 bóng đèn', total_amount: 56_000, building_is_virtual: true, building_name: 'Kho Chung', room_id: null, room_name: null });
const chac3 = () => phieu({ id: 'pc-3', code: 'PC-3', name: 'mua 1 T Cầu', total_amount: 60_000, building_is_virtual: true, building_name: 'Kho Chung', room_id: null, room_name: null });
const moHo = (thay: Partial<FlowVoucher> = {}) => phieu({ id: 'pc-4', code: 'PC-4', name: 'mua vòi nước bồn rửa', ...thay });
const daNhap = (thay: Partial<FlowReceipt> = {}): FlowReceipt => ({
  purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
  created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z', lines: [], ...thay,
});

beforeEach(() => {
  datLaiMayChu();
  danhMucLoai.chi = [
    { id: 'loai-nuoc', name: 'Mua đồ điện nước', type: 'expense', organization_id: 'cty-1' },
    { id: 'loai-may', name: 'Mua đồ điện máy', type: 'expense', organization_id: 'cty-1' },
    { id: 'loai-la', name: 'Loại của công ty khác', type: 'expense', organization_id: 'cty-2' },
  ];
  danhMucLoai.viec = [
    { id: 'loai-sua', name: 'sửa', organization_id: 'cty-1' },
    { id: 'loai-la', name: 'việc của công ty khác', organization_id: 'cty-2' },
  ];
});
afterEach(cleanup);

describe('phiếu chi chưa nhập', () => {
  it('đầu vào của bài: ba phiếu mẫu là chắc chắn, phiếu mơ hồ thì không', () => {
    for (const p of [chac(), chac2(), chac3()]) expect(buildReceiptDraft(p, duLieu(), null), p.name).toMatchObject({ sure: true, suggested: 'receive' });
    expect(buildReceiptDraft(moHo(), duLieu(), null).sure).toBe(false);
  });

  it('phiếu chắc chắn: đủ thông tin trên một hàng, bấm «Nhập kho» là ghi luôn, hoàn tác được', async () => {
    await mo(chac());
    const o = hang('mua bộ xả bồn rửa chén');
    for (const mong of [/G03 · Toà 12AB · 31\/12/, /80\.000/, /bộ xả bồn rửa chén ×\s?1/, /dùng cho G03/]) expect(o.textContent).toMatch(mong);
    expect(coNut(o, 'Kiểm tra')).toBe(false);
    fireEvent.click(nut(o, 'Nhập kho'));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
    expect(mayChu.goi.nhap[0]).toMatchObject({
      voucher_id: 'pc-1', expected_purchase_id: null, expected_total: 80_000,
      lines: [{ material_id: 'xa-chen', quantity: 1, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 } }],
    });
    expect(screen.queryByRole('dialog', { name: 'Nhập kho' })).toBeNull();
    await waitFor(() => expect(mayChu.thongBao.map(t => t.chu)).toEqual(['Đã nhập kho 1 món từ phiếu PC-1']));
    await waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await waitFor(() => expect(mayChu.goi.go).toEqual([{ voucherId: 'pc-1', purchaseId: 'pn-1' }]));
  });

  it('bấm đúp chỉ ghi một lần; đang ghi thì khoá nút', async () => {
    await mo(chac());
    const tha = giuCuaGhi();
    const o = nut(hang('mua bộ xả'), 'Nhập kho');
    fireEvent.click(o);
    fireEvent.click(o);
    await act(async () => { tha(); await Promise.resolve(); });
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.goi.nhap).toHaveLength(1);
  });

  it('phiếu chưa chắc: nói lý do, chỉ có «Kiểm tra» mở bảng', async () => {
    await mo(moHo());
    const lyDo = buildReceiptDraft(moHo(), duLieu(), null).reasons[0] ?? '';
    const o = hang('mua vòi nước bồn rửa');
    expect(lyDo).not.toBe('');
    expect(o.textContent).toContain(lyDo);
    expect(coNut(o, 'Nhập kho')).toBe(false);
    fireEvent.click(nut(o, 'Kiểm tra'));
    expect((await bangGia()).textContent).toContain('Đang mở pc-4');
    expect(mayChu.goi.nhap).toEqual([]);
  });

  it('dùng bản đọc AI còn đúng, bỏ bản đọc của nội dung cũ', async () => {
    const banDoc = banDocAi({ doc_kind: 'shop_bill', document_total: 405_000, lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 5, line_total: 405_000 })] });
    const goc = chac({ total_amount: 405_000 });
    await mo(daDoc(goc, banDoc), { ...goc, id: 'pc-5', code: 'PC-5', name: 'mua bộ xả bồn rửa chén lần hai', review: quyetDinh({ ai: banDoc, ai_key: 'noi-dung-cu' }) });
    expect(hang('mua bộ xả bồn rửa chén G03-12AB').textContent).toMatch(/×\s?5/);
    expect(hang('lần hai').textContent).toMatch(/×\s?1/);
  });

  it('có ảnh thì xem được ảnh, nhưng danh sách không tự tải ảnh', async () => {
    await mo(chac(), { ...chac2(), attachments: [] });
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    expect(coNut(hang('mua 2 bóng đèn'), 'Xem ảnh')).toBe(false);
    fireEvent.click(nut(hang('mua bộ xả'), 'Xem ảnh'));
    expect(await screen.findByRole('dialog', { name: 'Ảnh đính kèm' })).toBeTruthy();
  });
});

describe('chờ hàng về và phiếu có vấn đề', () => {
  it('phiếu chờ hàng chỉ nằm một nơi, có ngày dự kiến, «Hàng đã về» mở bảng', async () => {
    await mo(chac({ review: quyetDinh({ state: 'WAITING', expected_on: '2027-01-03' }) }));
    const o = hang('mua bộ xả');
    expect(o.textContent).toMatch(/dự kiến 03\/01/);
    for (const ten of ['Nhập kho', 'Kiểm tra']) expect(coNut(o, ten)).toBe(false);
    fireEvent.click(nut(o, 'Hàng đã về'));
    expect((await bangGia()).textContent).toContain('Đang mở pc-1');
  });

  it('phiếu huỷ mà còn trong kho: đứng đầu, gỡ được sau một lần hỏi lại', async () => {
    const { container } = await mo(chac(), chac({ id: 'pc-7', code: 'PC-7', name: 'mua đồ đã huỷ', approval_status: 'CANCELLED', issue: 'CANCELLED', receipt: daNhap() }));
    const chu = container.textContent ?? '';
    expect(chu).toMatch(/Phiếu chi đã huỷ mà vật tư còn trong kho/);
    expect(chu.indexOf('mua đồ đã huỷ')).toBeLessThan(chu.indexOf('mua bộ xả bồn rửa chén G03'));
    fireEvent.click(nut(container, 'Gỡ khỏi kho'));
    const hop = await screen.findByRole('alertdialog');
    expect(mayChu.goi.go).toEqual([]);
    fireEvent.click(nut(hop, 'Gỡ khỏi kho'));
    await waitFor(() => expect(mayChu.goi.go).toEqual([{ voucherId: 'pc-7', purchaseId: 'pn-cu' }]));
    await waitFor(() => expect(container.textContent).not.toMatch(/mua đồ đã huỷ/));
  });

  it('gỡ không được thì báo lỗi ở đúng phiếu, không im lặng', async () => {
    const { container } = await mo(chac({ issue: 'CANCELLED', approval_status: 'CANCELLED', receipt: daNhap() }));
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    fireEvent.click(nut(container, 'Gỡ khỏi kho'));
    fireEvent.click(nut(await screen.findByRole('alertdialog'), 'Gỡ khỏi kho'));
    await waitFor(() => expect(screen.getAllByRole('alert').some(o => /Kho đang bận/.test(o.textContent ?? ''))).toBe(true));
    expect(container.textContent).toMatch(/mua bộ xả/);
  });

  it('phiếu chi đổi tiền sau khi nhập: nói rõ từ bao nhiêu thành bao nhiêu, «Sửa lại» mở bảng', async () => {
    const { container } = await mo(chac({ total_amount: 90_000, issue: 'AMOUNT_CHANGED', receipt: daNhap() }));
    expect(container.textContent).toMatch(/Phiếu chi đổi từ 80\.000 đ thành 90\.000 đ/);
    fireEvent.click(nut(container, 'Sửa lại'));
    expect((await bangGia()).textContent).toContain('Đang mở pc-1');
  });
});

describe('nhập hàng loạt', () => {
  it('chỉ gồm phiếu chắc chắn, hỏi lại một lần, ghi lần lượt; phiếu hỏng báo ngay ở hàng và bấm lại giữ mã', async () => {
    const { container } = await mo(chac(), chac2(), chac3(), moHo());
    fireEvent.click(nut(container, 'Nhập 3 phiếu chắc chắn'));
    const hop = await screen.findByRole('alertdialog');
    expect(mayChu.goi.nhap).toEqual([]);
    mayChu.loiGhi = ['', 'Kho đang bận, thử lại sau.', ''];
    fireEvent.click(nut(hop, 'Nhập 3 phiếu'));
    await waitFor(() => expect(mayChu.goi.nhap.map(n => n.voucher_id)).toEqual(['pc-1', 'pc-2', 'pc-3']));
    await waitFor(() => expect(mayChu.thongBao.map(t => t.chu)).toEqual(['Đã nhập 2 phiếu, 1 phiếu chưa được']));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(hang('mua 2 bóng đèn').textContent).toContain('Kho đang bận, thử lại sau.');
    fireEvent.click(nut(hang('mua 2 bóng đèn'), 'Nhập kho'));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(4));
    expect(mayChu.goi.nhap[3]?.request_id).toBe(mayChu.goi.nhap[1]?.request_id);
    expect(new Set(mayChu.goi.nhap.map(n => n.request_id)).size).toBe(3);
  });

  it('không có phiếu chắc chắn thì ẩn nút', async () => {
    const { container } = await mo(moHo());
    expect(coNut(container, /phiếu chắc chắn/)).toBe(false);
  });
});

describe('đọc bằng AI', () => {
  it('chỉ đếm phiếu có gì để đọc mà chưa có bản đọc còn đúng', async () => {
    const start = vi.fn();
    datLoDoc({ start });
    const { container } = await mo(
      chac(), daDoc(chac({ id: 'pc-6', code: 'PC-6', name: 'mua đầu vòi xịt toilet' }), banDocAi()), { ...chac2(), attachments: [] }, moHo({ attachments: [] }),
    );
    fireEvent.click(nut(container, 'Đọc 2 phiếu bằng AI'));
    expect(start).toHaveBeenCalledOnce();
    expect((start.mock.calls[0]?.[0] as FlowVoucher[]).map(p => p.id)).toEqual(['pc-1', 'pc-4']);
  });

  it('đang đọc: hiện tiến độ và dừng được', async () => {
    const stop = vi.fn();
    const { container } = await mo(chac());
    act(() => datLoDoc({ running: true, done: 2, total: 5, stop }));
    expect(container.textContent).toMatch(/Đang đọc 2\/5/);
    fireEvent.click(nut(container, 'Dừng'));
    expect(stop).toHaveBeenCalledOnce();
  });

  it('không có gì để đọc thì không mời đọc', async () => {
    const { container } = await mo({ ...chac(), attachments: [] });
    expect(coNut(container, /^Đọc \d+ phiếu/)).toBe(false);
  });
});

describe('việc đã xong, kho âm, trạng thái trang', () => {
  it('gắn phần việc với đủ dữ liệu, mở được phiếu từ đó', async () => {
    mayChu.viec = [viec({ title: 'thông cống nhà tắm' })];
    await mo();
    const phan = await screen.findByTestId('phan-viec');
    await waitFor(() => expect(phan.textContent).toMatch(/1 việc, đủ danh mục/));
    fireEvent.click(nut(phan, 'Mở phiếu của việc'));
    expect((await bangGia()).textContent).toContain('Đang mở pc-9');
  });

  it('báo số món đang âm kho và dẫn sang kiểm kê', async () => {
    await mo(chac());
    const lienKet = await screen.findByRole('link', { name: /3 món đang âm kho, kiểm kê để sửa/ });
    expect(lienKet.getAttribute('href')).toBe('/materials/adjustments');
    cleanup();
    datLaiMayChu();
    mayChu.danhMuc = duLieu({ materials: duLieu().materials.map(m => ({ ...m, on_hand: Math.max(0, m.on_hand) })) });
    await mo(chac());
    expect(screen.queryByRole('link', { name: /âm kho/ })).toBeNull();
  });

  it('hết việc thì nói đã xong', async () => {
    const { container } = await mo();
    await waitFor(() => expect(container.textContent).toMatch(/Không còn phiếu hay việc nào cần ghi\./));
  });

  it('tải lỗi: câu rõ và «Thử lại»', async () => {
    mayChu.phieu = [chac()];
    mayChu.loiDoc = ['Mất mạng.'];
    const { container } = hien(<MaterialFlowInbox />);
    fireEvent.click(await within(container).findByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(container.textContent).toMatch(/mua bộ xả/));
  });

  it('chỉ có quyền xem: thấy danh sách, không có nút ghi', async () => {
    mayChu.quyen = { ready: true, canView: true, canCreate: false, canEdit: false, canDelete: false };
    const { container } = await mo(chac(), moHo());
    for (const ten of ['Nhập kho', 'Kiểm tra', /phiếu chắc chắn/, /phiếu bằng AI/, 'Cài đặt kho vật tư']) expect(coNut(container, ten), String(ten)).toBe(false);
  });
});

describe('cài đặt kho vật tư', () => {
  it('đổi ngày và loại theo dõi, chỉ loại của công ty đang chọn', async () => {
    const { container } = await mo(chac());
    fireEvent.click(await within(container).findByRole('button', { name: 'Cài đặt kho vật tư' }));
    const hop = await screen.findByRole('dialog', { name: 'Cài đặt kho vật tư' });
    await waitFor(() => expect(within(hop).getByRole('checkbox', { name: 'Mua đồ điện nước' }).getAttribute('aria-checked')).toBe('true'));
    expect(within(hop).queryByRole('checkbox', { name: /công ty khác/ })).toBeNull();
    const nhomChi = within(hop).getByRole('group', { name: 'Loại chi' });
    const nhomViec = within(hop).getByRole('group', { name: 'Loại việc' });
    expect(within(nhomChi).getAllByRole('checkbox')).toHaveLength(2);
    expect(within(nhomViec).getAllByRole('checkbox')).toHaveLength(1);
    expect(hop.textContent).not.toMatch(/sẽ hiện vào danh sách/);
    fireEvent.click(within(nhomChi).getByRole('checkbox', { name: 'Mua đồ điện máy' }));
    go(hop, 'Theo dõi từ ngày', '01/12/2026');
    expect(hop.textContent).toMatch(/Phiếu cũ từ ngày này sẽ hiện vào danh sách/);
    fireEvent.click(nut(hop, 'Lưu'));
    await waitFor(() => expect(mayChu.goi.caiDat).toHaveLength(1));
    const gui = mayChu.goi.caiDat[0];
    expect(gui).toMatchObject({ organization_id: 'cty-1', start_date: '2026-12-01', job_type_ids: ['loai-sua'] });
    expect([...(gui?.voucher_type_ids ?? [])].sort()).toEqual(['loai-may', 'loai-nuoc']);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Cài đặt kho vật tư' })).toBeNull());
  });

  it('lưu không được thì giữ hộp và báo lỗi', async () => {
    const { container } = await mo(chac());
    fireEvent.click(await within(container).findByRole('button', { name: 'Cài đặt kho vật tư' }));
    const hop = await screen.findByRole('dialog', { name: 'Cài đặt kho vật tư' });
    await waitFor(() => expect(nut(hop, 'Lưu').disabled).toBe(false));
    mayChu.loiGhi = ['Tài khoản chưa đổi được cài đặt này.'];
    fireEvent.click(nut(hop, 'Lưu'));
    expect((await within(hop).findByRole('alert')).textContent).toContain('Tài khoản chưa đổi được cài đặt này.');
  });

  it.each(['không có quyền sửa', 'không xem được loại chi', 'không xem được loại việc'])('%s thì không có nút cài đặt', async truongHop => {
    if (truongHop.includes('quyền sửa')) mayChu.quyen = { ...mayChu.quyen, canEdit: false };
    if (truongHop.includes('loại chi')) danhMucLoai.chi = [];
    if (truongHop.includes('loại việc')) danhMucLoai.viec = [];
    const { container } = await mo(chac());
    expect(coNut(container, 'Cài đặt kho vật tư')).toBe(false);
  });
});
