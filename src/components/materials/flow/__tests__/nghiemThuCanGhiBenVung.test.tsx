// @vitest-environment jsdom
// Nghiệm thu tab «Cần ghi» lúc mạng rớt, lúc nhiều phiếu, lúc người dùng chỉ được xem. Bảng Nhập kho và phần việc là bản thật.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowInbox from '@/components/materials/flow/MaterialFlowInbox';
import MaterialJobsToAnswer from '@/components/materials/flow/MaterialJobsToAnswer';
import { useMaterialFlowInbox, useMaterialMatchData } from '@/hooks/materials/useMaterialFlow';
import { banDocAi, dongAi, phieu, quyetDinh, viec, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import type { FlowReceipt, FlowVoucher } from '@/types/materialFlow';
import { formatVND } from '@/lib/utils';
import { chonVatTu, daDoc, datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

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
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({ useIncomeExpenseTypes: () => ({ data: [{ id: 'loai-nuoc', name: 'Mua đồ điện nước' }] }) }));
vi.mock('@/hooks/useJobTypes', () => ({ useJobTypes: () => ({ data: [{ id: 'loai-sua', name: 'Sửa chữa' }] }) }));

const CHUA_RO = 'Chưa rõ kết quả. Bấm lại để kiểm tra, không bị ghi hai lần.';
const RAC = 'Không tải được dữ liệu kho vật tư.';
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
const cacNut = (khung: HTMLElement) => within(khung).queryAllByRole('button').map(o => (o.textContent || o.getAttribute('aria-label') || '').trim());
const hang = (chu: string): HTMLElement => {
  const thay = screen.getAllByRole('listitem', { hidden: true }).filter(x => x.textContent?.includes(chu));
  if (thay.length !== 1 || !thay[0]) throw new Error(`Có ${thay.length} hàng «${chu}», phải đúng một.`);
  return thay[0];
};
const cacNhom = () => screen.getAllByRole('heading', { level: 3, hidden: true }).map(o => o.textContent?.trim());
const nghi = () => act(async () => { await new Promise(het => { setTimeout(het, 40); }); });
const CHI_XEM = { ready: true, canView: true, canCreate: false, canEdit: false, canDelete: false };
const daNhap = (thay: Partial<FlowReceipt> = {}): FlowReceipt => ({
  purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 70_000,
  created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
  lines: [{
    id: 'd-1', material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, unit_price: 70_000, line_total: 70_000,
    source_text: null, used_quantity: 0, used_added: 0, used_job_id: null, used_job_title: null, used_at_place: false,
  }],
  ...thay,
});
/** Phiếu nhập được một chạm: tên và giá khớp, có số lượng. */
const chac = (so: number, ten: string, tien: number, thay: Partial<FlowVoucher> = {}) =>
  phieu({ id: `pc-${so}`, code: `PC-${so}`, name: `1 cái ${ten}`, total_amount: tien, attachments: [], ...thay });
const NAM_PHIEU = () => [
  chac(1, 'bóng đèn', 28_000), chac(2, 'T cầu', 60_000), chac(3, 'dây sen', 33_000), chac(4, 'ổ cắm điện', 34_000), chac(5, 'ống cấp nước', 24_000),
];
const mo = async (cacPhieu: FlowVoucher[] = [], cacViec: typeof mayChu.viec = []) => {
  mayChu.phieu = cacPhieu;
  mayChu.viec = cacViec;
  const ket = hien(<MaterialFlowInbox />);
  await waitFor(() => expect(cacNhom().length).toBeGreaterThan(0));
  await nghi();
  return ket;
};

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('mạng chập chờn', () => {
  it('nhập kho hỏng rồi tải lại cũng hỏng: bảng đang nhập, những gì vừa gõ và danh sách còn nguyên', async () => {
    await mo([phieu({ name: 'mua vòi nước bồn rửa' }), chac(2, 'bóng đèn', 28_000)]);
    fireEvent.click(nut(hang('mua vòi nước bồn rửa'), 'Kiểm tra'));
    const hop = await screen.findByRole('dialog', { name: 'Nhập kho' });
    fireEvent.click(await within(hop).findByRole('button', { name: 'Chọn món' }));
    chonVatTu(hop, 'vòi nước bồn rửa chén');
    go(hop, 'Số lượng', '2');
    mayChu.loiGhi = [CHUA_RO];
    mayChu.loiDoc = [RAC, RAC];
    fireEvent.click(nut(hop, /^Nhập kho/));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
    await waitFor(() => expect(mayChu.loiDoc).toEqual([]));
    await nghi();
    const conHop = screen.getByRole('dialog', { name: 'Nhập kho' });
    expect((within(conHop).getByLabelText('Số lượng') as HTMLInputElement).value).toBe('2');
    expect(conHop.textContent).toContain('Chưa rõ kết quả');
    hang('1 cái bóng đèn');
    fireEvent.click(nut(conHop, /^Nhập kho/));
    await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(2));
    expect(mayChu.goi.nhap[1]?.request_id).toBe(mayChu.goi.nhap[0]?.request_id);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nhập kho' })).toBeNull());
  });

  it('tải lại hỏng thì giữ danh sách, báo một dải trên đầu; «Thử lại» được thì dải biến mất', async () => {
    const { container, queryClient } = await mo([chac(1, 'bóng đèn', 28_000)]);
    mayChu.loiDoc = [RAC];
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow', 'inbox'] }); });
    await waitFor(() => expect(container.textContent).toContain(RAC));
    const dai = within(container).getByText(RAC);
    expect(dai.compareDocumentPosition(hang('1 cái bóng đèn')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(nut(container, 'Thử lại'));
    await waitFor(() => expect(container.textContent).not.toContain(RAC));
    hang('1 cái bóng đèn');
  });

  it('chưa có dữ liệu gì thì chỉ hiện câu lỗi và «Thử lại»', async () => {
    mayChu.phieu = [chac(1, 'bóng đèn', 28_000)];
    mayChu.loiDoc = [RAC];
    const { container } = hien(<MaterialFlowInbox />);
    await waitFor(() => expect(container.textContent).toContain(RAC));
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    fireEvent.click(nut(container, 'Thử lại'));
    await waitFor(() => hang('1 cái bóng đèn'));
  });
});

describe('tiền không vào kho', () => {
  /** Hoá đơn có 80.000 tiền món và 35.000 tiền ship. */
  const coShip = (thay: Partial<FlowVoucher> = {}) => daDoc(phieu({ total_amount: 115_000, jobs: [viecGan()], ...thay }), banDocAi({
    doc_kind: 'shop_bill', delivery: 'arrived', document_total: 115_000, lines: [
      dongAi({ source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 }),
      dongAi({ text: 'Phí vận chuyển', source: 'image', kind: 'fee', quantity: 1, line_total: 35_000 }),
    ],
  }));

  it('hàng của phiếu nói rõ bao nhiêu tiền không vào kho; phiếu không có thì không nói', async () => {
    await mo([coShip(), chac(2, 'bóng đèn', 28_000)]);
    expect(hang('mua bộ xả bồn rửa chén').textContent).toContain(` · ${formatVND(35_000)} không vào kho`);
    expect(hang('1 cái bóng đèn').textContent).not.toMatch(/không vào kho/);
  });

  it('nhập hàng loạt: hộp hỏi nêu tổng tiền không vào kho; bằng 0 thì không nhắc', async () => {
    const { container } = await mo([coShip(), coShip({ id: 'pc-9', code: 'PC-9' })]);
    fireEvent.click(nut(container, 'Nhập 2 phiếu chắc chắn'));
    const hoi = await screen.findByRole('alertdialog');
    expect(hoi.textContent).toMatch(/không vào kho/);
    expect(hoi.textContent).toContain(formatVND(70_000));
    cleanup();
    datLaiMayChu();
    const lan2 = await mo(NAM_PHIEU());
    fireEvent.click(nut(lan2.container, 'Nhập 5 phiếu chắc chắn'));
    expect((await screen.findByRole('alertdialog')).textContent).not.toMatch(/không vào kho/);
  });
});

describe('nhập hàng loạt', () => {
  const chayLo = async (container: HTMLElement, so: number) => {
    fireEvent.click(nut(container, `Nhập ${so} phiếu chắc chắn`));
    fireEvent.click(nut(await screen.findByRole('alertdialog'), `Nhập ${so} phiếu`));
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    await nghi();
  };

  it('chỉ tải lại một lần khi xong cả lô', async () => {
    const { container } = await mo(NAM_PHIEU());
    const truoc = mayChu.goi.doc.length;
    await chayLo(container, 5);
    expect(mayChu.goi.nhap).toHaveLength(5);
    expect(mayChu.goi.doc.length - truoc).toBe(1);
    expect(mayChu.thongBao.map(t => t.chu)).toEqual(['Đã nhập 5 phiếu']);
    expect(screen.queryAllByRole('listitem')).toEqual([]);
  });

  it('lượt tải lại hỏng: phiếu vừa nhập vẫn biến khỏi danh sách và khỏi số đếm, không ai bấm nhập lại được', async () => {
    const { container } = await mo([...NAM_PHIEU(), phieu({ id: 'pc-6', code: 'PC-6', name: 'mua vòi nước bồn rửa' })]);
    mayChu.loiDoc = [RAC];
    await chayLo(container, 5);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    hang('mua vòi nước bồn rửa');
    expect(cacNhom()).toEqual(['Phiếu chi chưa nhập · 1']);
    expect(cacNut(container).filter(chu => /phiếu chắc chắn/.test(chu))).toEqual([]);
  });

  it('có dữ liệu mới thì tin dữ liệu mới: phiếu vừa bị gỡ ở máy khác hiện lại', async () => {
    const { container, queryClient } = await mo(NAM_PHIEU());
    await chayLo(container, 5);
    const dau = mayChu.phieu[0];
    if (!dau) throw new Error('thiếu phiếu');
    dau.receipt = null;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    await waitFor(() => hang('1 cái bóng đèn'));
    expect(cacNhom()).toEqual(['Phiếu chi chưa nhập · 1']);
  });
});

describe('số trong tiêu đề là số thật trên máy chủ', () => {
  it('nhiều hơn số đang hiện thì nói cả hai số', async () => {
    mayChu.conThem = { voucher_new: 15, voucher_waiting: 7, voucher_issue: 2, jobs: 0 };
    await mo([
      phieu(), chac(2, 'bóng đèn', 28_000), phieu({ id: 'pc-3', code: 'PC-3', name: 'đơn shopee', review: quyetDinh({ state: 'WAITING' }) }),
      phieu({ id: 'pc-4', code: 'PC-4', name: 'mua T cầu', approval_status: 'CANCELLED', issue: 'CANCELLED', receipt: daNhap() }),
    ]);
    expect([...cacNhom()].sort()).toEqual(['Chờ hàng về · 8, đang hiện 1', 'Có vấn đề · 3, đang hiện 1', 'Phiếu chi chưa nhập · 17, đang hiện 2']);
  });

  it('hiện đủ thì chỉ một số', async () => {
    await mo([phieu(), chac(2, 'bóng đèn', 28_000)]);
    expect(cacNhom()).toEqual(['Phiếu chi chưa nhập · 2']);
  });
});

describe('quyền', () => {
  const coVanDe = () => [
    phieu({ id: 'pc-1', name: 'đơn shopee', review: quyetDinh({ state: 'WAITING' }) }),
    phieu({ id: 'pc-2', code: 'PC-2', name: 'mua T cầu', issue: 'AMOUNT_CHANGED', receipt: daNhap() }),
    phieu({ id: 'pc-3', code: 'PC-3', name: 'mua dây sen', approval_status: 'CANCELLED', issue: 'CANCELLED', receipt: daNhap({ purchase_id: 'pn-3' }) }),
  ];

  it('chỉ được xem: thấy đủ phiếu và việc nhưng không có nút ghi nào', async () => {
    mayChu.quyen = CHI_XEM;
    const { container } = await mo([...coVanDe(), phieu({ id: 'pc-4', code: 'PC-4', name: 'mua bóng đèn' })], [viec({ title: 'thay bóng đèn' })]);
    for (const ten of ['đơn shopee', 'mua T cầu', 'mua dây sen', 'mua bóng đèn', 'thay bóng đèn']) hang(ten);
    const nutGhi = /Hàng đã về|Sửa lại|Gỡ khỏi kho|^Nhập|Kiểm tra|Chọn món|^Lưu|Không dùng vật tư|Đánh dấu|bằng AI|Không phải vật tư/;
    expect(cacNut(container).filter(chu => nutGhi.test(chu))).toEqual([]);
  });

  it('đủ quyền thì đủ nút', async () => {
    const { container } = await mo(coVanDe());
    for (const ten of ['Hàng đã về', 'Sửa lại', 'Gỡ khỏi kho']) nut(container, ten);
  });
});

describe('nhóm việc', () => {
  function Khung({ canCreate }: { canCreate?: boolean }) {
    const inbox = useMaterialFlowInbox();
    const match = useMaterialMatchData();
    if (!inbox.data || !match.data) return <p>chờ</p>;
    return <div data-testid="khung"><MaterialJobsToAnswer inbox={inbox.data} matchData={match.data} onOpenVoucher={() => undefined} canCreate={canCreate} /></div>;
  }
  const moViec = async (cacViec: typeof mayChu.viec, cacPhieu: FlowVoucher[] = [], canCreate?: boolean) => {
    mayChu.viec = cacViec;
    mayChu.phieu = cacPhieu;
    const ket = hien(<Khung canCreate={canCreate} />);
    return { ...ket, khung: await screen.findByTestId('khung') };
  };

  it('chỉ được xem: thấy tên việc, nơi, món gợi ý, phiếu cần kiểm; không có nút nào', async () => {
    const { khung } = await moViec([
      viec({ title: 'thay bóng đèn', voucher_ids: ['pc-1'] }), viec({ id: 'cv-2', title: 'thông cống' }), viec({ id: 'cv-3', title: 'dọn rác' }),
    ], [phieu({ name: 'mua vòi nước bồn rửa' })], false);
    expect(hang('thay bóng đèn').textContent).toMatch(/Toà 12AB.*G03/);
    expect(hang('thay bóng đèn').textContent).toMatch(/bóng đèn ×1/);
    expect(cacNut(khung)).toEqual([]);
  });

  it('đánh dấu hàng loạt không gồm việc có phiếu chi mua cho phòng đó, dù phiếu cần kiểm hay đang chờ hàng', async () => {
    const { khung } = await moViec([
      viec({ id: 'cv-1', title: 'thông cống', voucher_ids: ['pc-1'] }), viec({ id: 'cv-2', title: 'dọn rác' }),
      viec({ id: 'cv-3', title: 'lau cửa', voucher_ids: ['pc-3'] }), viec({ id: 'cv-4', title: 'dời tủ' }),
    ], [
      phieu({ name: 'mua vòi nước bồn rửa' }),
      phieu({ id: 'pc-3', code: 'PC-3', name: 'mua bộ xả bồn rửa mặt', review: quyetDinh({ state: 'WAITING' }) }),
    ]);
    await nghi();
    fireEvent.click(nut(khung, 'Đánh dấu 2 việc không có gợi ý là không dùng vật tư'));
    fireEvent.click(nut(await screen.findByRole('alertdialog'), 'Xác nhận'));
    await waitFor(() => expect(mayChu.goi.quyet).toHaveLength(1));
    expect([...(mayChu.goi.quyet[0]?.job_ids ?? [])].sort()).toEqual(['cv-2', 'cv-4']);
  });

  it('tiêu đề nói đủ số việc trên máy chủ; ghi xong một việc thì số giảm ngay dù tải lại hỏng', async () => {
    mayChu.conThem.jobs = 73;
    await moViec([viec({ title: 'thay bóng đèn' }), viec({ id: 'cv-2', title: 'thông cống' })]);
    expect(cacNhom()).toEqual(['Việc đã xong chưa ghi vật tư · 75, đang hiện 2']);
    mayChu.loiDoc = [RAC];
    fireEvent.click(nut(hang('thông cống'), 'Không dùng vật tư'));
    await waitFor(() => expect(cacNhom()).toEqual(['Việc đã xong chưa ghi vật tư · 74, đang hiện 1']));
  });
});
