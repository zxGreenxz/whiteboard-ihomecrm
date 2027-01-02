// @vitest-environment jsdom
// Nghiệm thu hình trên điện thoại của bảng «Nhập kho», tab «Cần ghi» và khung trang Kho vật tư.
import type { PropsWithChildren } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowInbox from '@/components/materials/flow/MaterialFlowInbox';
import VoucherReceiptDialog from '@/components/materials/flow/VoucherReceiptDialog';
import { banDocAi, dongAi, phieu, quyetDinh, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import MaterialsPage from '@/pages/materials/MaterialsPage';
import type { FlowVoucher } from '@/types/materialFlow';
import { datAi, datLaiMayChu, datLoDoc, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/components/ui/storage-image', () => {
  const StorageImage = ({ value, alt, className }: { value?: string | null; alt?: string; className?: string }) => <img alt={alt ?? ''} src={value ?? ''} className={className} />;
  return { StorageImage, default: StorageImage };
});
const traDanhMuc = (data: unknown) => ({ data, isLoading: false, isPending: false, isSuccess: true, isError: false, error: null, refetch: vi.fn() });
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({ useIncomeExpenseTypes: () => traDanhMuc([{ id: 'loai-nuoc', name: 'Mua đồ điện nước', type: 'expense', organization_id: 'cty-1' }]) }));
vi.mock('@/hooks/useJobTypes', () => ({ useJobTypes: () => traDanhMuc([{ id: 'loai-sua', name: 'sửa', organization_id: 'cty-1' }]) }));
vi.mock('../MaterialJobsToAnswer', () => ({ default: () => null }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/materials/MaterialsListContent', () => ({ default: () => <p>Khung Vật tư</p> }));
vi.mock('@/components/materials/MaterialPurchasesContent', () => ({ default: () => <p>Khung Phiếu nhập</p> }));
vi.mock('@/components/materials/MaterialUsagesContent', () => ({ default: () => <p>Khung Phiếu xuất</p> }));
vi.mock('@/components/materials/MaterialAdjustmentsContent', () => ({ default: () => <p>Khung Kiểm kê</p> }));

const lop = (o: Element | null | undefined) => ` ${o?.getAttribute('class') ?? ''} `;
const coLop = (o: Element | null | undefined, mau: RegExp) => mau.test(lop(o));
const CAO_48 = /\s(min-)?h-(12|14)\s/;
const CAO_44 = /\s(min-)?h-(11|12|14)\s/;
const CAO_40 = /\s((min-)?h-(10|11|12|14|16|20)|size-(10|11|12|14|16)|(min-)?h-\[(4[0-9]|5[0-9]|6[0-9])px\])\s/;
const HET_NGANG = /\sw-full\s/;
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
const bang = () => screen.getByRole('dialog', { name: 'Nhập kho' });
const mon = (so: number) => within(bang()).getByRole('group', { name: `Món ${so}` });
const truoc = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
/** Phần tử nhỏ nhất chứa cả hai. */
const chaChung = (a: Element, b: Element): Element => {
  let cha: Element | null = a.parentElement;
  while (cha && !cha.contains(b)) cha = cha.parentElement;
  if (!cha) throw new Error('không có cha chung');
  return cha;
};
const oThap = (khung: HTMLElement) => {
  const o = [...khung.querySelectorAll('button, input:not([type=hidden]), select')].filter(x => x.getAttribute('aria-hidden') !== 'true' && x.getAttribute('role') !== 'checkbox');
  return o.filter(x => !coLop(x, CAO_40) && !/^(Close|Đóng)$/.test((x.textContent ?? '').trim()))
    .map(x => `${x.tagName.toLowerCase()} «${x.getAttribute('aria-label') ?? x.textContent?.trim() ?? ''}»: ${lop(x).trim().slice(0, 90)}`);
};
const co = (thay: Partial<FlowVoucher> = {}) => phieu({ jobs: [viecGan()], ...thay });
const moBang = async (...cacPhieu: FlowVoucher[]) => {
  mayChu.phieu = cacPhieu;
  hien(<VoucherReceiptDialog voucherIds={cacPhieu.map(p => p.id)} open onOpenChange={() => undefined} />);
  await waitFor(() => expect(within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).length).toBeGreaterThan(0));
};

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('bảng «Nhập kho» trên điện thoại', () => {
  it('cao hết màn; đầu và chân đứng yên, chỉ phần giữa cuộn', async () => {
    await moBang(co());
    expect(coLop(bang(), /\s(max-(md|sm):)?h-(\[100dvh\]|dvh)\s/), lop(bang())).toBe(true);
    const cuon = [...bang().querySelectorAll('*')].filter(o => coLop(o, /\soverflow-y-auto\s/) && o.contains(mon(1)));
    expect(cuon, 'phải có đúng một vùng cuộn bọc các món').toHaveLength(1);
    const chinh = nut(bang(), 'Nhập kho 1 món');
    expect(cuon[0]?.contains(chinh), 'nút chính nằm ngoài vùng cuộn').toBe(false);
    expect(cuon[0]?.contains(within(bang()).getByText('mua bộ xả bồn rửa chén G03-12AB')), 'đầu bảng nằm ngoài vùng cuộn').toBe(false);
    expect(coLop(bang(), /\soverflow-y-auto\s/), 'cả hộp không được cuộn theo').toBe(false);
  });

  it('đầu bảng canh trái, chừa chỗ cho nút X; ảnh nhỏ 56 px chính là nút xem ảnh', async () => {
    await moBang(co());
    const ten = within(bang()).getByText('mua bộ xả bồn rửa chén G03-12AB');
    expect(coLop(ten, /line-clamp-2/), 'tên phiếu tối đa hai dòng').toBe(true);
    const cacCha = (tu: Element) => {
      const cha: Element[] = [];
      for (let o: Element | null = tu; o && o !== bang().parentElement; o = o.parentElement) cha.push(o);
      return cha;
    };
    expect(cacCha(ten).some(o => coLop(o, /\stext-left\s/)), 'canh trái').toBe(true);
    // Nút X ngang hàng với chữ «Nhập kho», nên chỉ hàng đó phải chừa chỗ.
    const tieuDe = within(bang()).getByRole('heading', { name: /^Nhập kho/ });
    expect(cacCha(tieuDe).some(o => coLop(o, /\s(pr-(8|9|10|11|12|14)|mr-(8|9|10|11|12))\s/)), 'chừa chỗ cho nút X').toBe(true);
    const xem = within(bang()).getAllByRole('button', { name: /Xem ảnh chứng từ/ });
    expect(xem).toHaveLength(1);
    expect(xem[0]?.querySelector('img'), 'ảnh nằm trong nút').not.toBeNull();
    expect((xem[0]?.textContent ?? '').trim()).toBe('');
    expect(coLop(xem[0], /\s(size-14|h-14 w-14|w-14 h-14)\s/) || (coLop(xem[0], /\sh-14\s/) && coLop(xem[0], /\sw-14\s/)), lop(xem[0])).toBe(true);
  });

  it('dòng trạng thái là một dòng chữ, không đóng khung', async () => {
    await moBang(co());
    const trangThai = within(bang()).getAllByRole('status').find(o => /Đọc từ tên phiếu/.test(o.textContent ?? ''));
    expect(trangThai).toBeTruthy();
    expect(coLop(trangThai, /\sborder\s|\sbg-/), lop(trangThai)).toBe(false);
  });

  it('mỗi món gọn: «Bỏ món này» là nút biểu tượng cạnh tên; số lượng và thành tiền chung một hàng hai cột', async () => {
    await moBang(phieu({ name: 'mua T Cầu + băng keo lụa' }));
    for (const so of [1, 2]) {
      const bo = nut(mon(so), 'Bỏ món này');
      expect(bo.querySelector('svg'), 'có biểu tượng').not.toBeNull();
      expect((bo.textContent ?? '').trim(), 'không kèm chữ').toBe('');
      const ten = nut(mon(so), so === 1 ? 'T cầu' : 'băng keo lụa');
      expect(ten.querySelector('svg'), 'tên món có biểu tượng cho biết bấm được').not.toBeNull();
      expect(coLop(chaChung(ten, bo), /\sflex\s/)).toBe(true);
      const hang = chaChung(within(mon(so)).getByLabelText('Số lượng'), within(mon(so)).getByLabelText('Thành tiền'));
      expect(coLop(hang, /\sgrid-cols-(2|\[)/), lop(hang)).toBe(true);
    }
  });

  it('chân bảng: nút chính cao 48, hết bề ngang; hai nút phụ kiểu chữ, cùng một hàng ngay dưới', async () => {
    await moBang(co());
    const chinh = nut(bang(), 'Nhập kho 1 món');
    expect(coLop(chinh, CAO_48), lop(chinh)).toBe(true);
    expect(coLop(chinh, HET_NGANG), lop(chinh)).toBe(true);
    const phu = [nut(bang(), 'Hàng chưa về'), nut(bang(), 'Không phải vật tư')];
    const cha = phu[0]?.parentElement;
    expect(phu[1]?.parentElement).toBe(cha);
    expect(cha?.contains(chinh), 'hai nút phụ có hàng riêng').toBe(false);
    expect(coLop(cha, /\sgrid-cols-2\s|\sflex\s/) && !coLop(cha, /\sflex-col\s/), lop(cha)).toBe(true);
    for (const o of phu) {
      expect(coLop(o, CAO_44), lop(o)).toBe(true);
      expect(coLop(o, /\sborder\s/), `kiểu chữ, không viền: ${lop(o)}`).toBe(false);
      expect(truoc(chinh, o)).toBe(true);
    }
  });

  it('vừa mở, món còn mơ hồ: chưa hiện chữ báo lỗi nào; bấm nút chính mới báo', async () => {
    await moBang(phieu({ name: 'mua vòi nước bồn rửa' }));
    expect(within(bang()).queryAllByRole('alert')).toEqual([]);
    expect(bang().textContent).not.toMatch(/Chọn vật tư hoặc/);
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(within(bang()).getAllByRole('alert').length).toBeGreaterThan(0));
    expect(mayChu.goi.nhap).toEqual([]);
  });

  it('mọi nút, ô nhập trong bảng cao từ 40 px, kể cả bộ chọn vật tư', async () => {
    await moBang(phieu({ name: 'mua T Cầu + băng keo lụa', jobs: [viecGan()] }));
    fireEvent.click(nut(mon(1), 'T cầu'));
    await waitFor(() => expect(within(bang()).getByRole('combobox', { name: 'Tìm vật tư' })).toBeTruthy());
    expect(oThap(bang())).toEqual([]);
    for (const o of within(bang()).getAllByRole('option').filter(x => x.tagName !== 'OPTION')) expect(coLop(o, CAO_40), lop(o)).toBe(true);
  });

  it('thông báo sau khi nhập nói đúng việc đã làm: có dùng ngay mới nói dùng cho đâu', async () => {
    await moBang(co());
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.moTa).toMatch(/sửa thay bộ xả/);
    cleanup();
    datLaiMayChu();
    await moBang(phieu({ id: 'pc-kho', name: 'mua bóng đèn', building_is_virtual: true, building_name: 'Kho Chung', room_id: null, room_name: null }));
    fireEvent.click(nut(bang(), 'Nhập kho 1 món'));
    await waitFor(() => expect(mayChu.thongBao).toHaveLength(1));
    expect(mayChu.thongBao[0]?.moTa).not.toMatch(/dùng|công việc/i);
  });

  it('AI đọc hỏng: «Đọc lại» nằm ngay cạnh câu lỗi, không chiếm hàng nút của chân bảng', async () => {
    const p = co();
    datAi(p.id, { status: 'failed', error: 'AI đang bận.' });
    await moBang(p);
    const lai = nut(bang(), 'Đọc lại');
    expect(chaChung(lai, within(bang()).getByText(/AI đang bận/)).contains(nut(bang(), 'Nhập kho 1 món'))).toBe(false);
  });
});

describe('tab «Cần ghi» trên điện thoại', () => {
  const mo = async (...cacPhieu: FlowVoucher[]) => {
    mayChu.phieu = cacPhieu;
    const ket = hien(<MaterialFlowInbox />);
    await waitFor(() => expect(ket.container.textContent).toContain(cacPhieu[0]?.name ?? 'Cần ghi'));
    return ket.container;
  };
  const chac = co;
  const huy = () => phieu({
    id: 'pc-7', code: 'PC-7', name: 'mua dây điện', issue: 'CANCELLED', total_amount: 55_000,
    receipt: { purchase_id: 'pn-7', code: 'PN-7', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 55_000, created_by_name: null, created_at: '2026-12-31T05:00:00Z', lines: [] },
  });

  it('không lặp tên tab bằng chữ to; nút chính hết bề ngang; cài đặt là nút biểu tượng', async () => {
    datLoDoc({ running: false });
    const khung = await mo(chac(), phieu({ id: 'pc-4', code: 'PC-4', name: 'mua vòi nước bồn rửa' }));
    const dau = within(khung).getAllByRole('heading').find(o => o.textContent?.trim() === 'Cần ghi');
    if (dau) expect(coLop(dau, /\s(max-(md|sm):)?sr-only\s/), lop(dau)).toBe(true);
    const chinh = nut(khung, 'Nhập 1 phiếu chắc chắn');
    expect(coLop(chinh, HET_NGANG), lop(chinh)).toBe(true);
    const caiDat = nut(khung, 'Cài đặt kho vật tư');
    expect((caiDat.textContent ?? '').trim()).toBe('');
    expect(caiDat.querySelector('svg')).not.toBeNull();
  });

  it('tiêu đề nhóm kèm số; phiếu có vấn đề vẫn có tên, mã và số tiền', async () => {
    const khung = await mo(huy(), chac(), phieu({ id: 'pc-4', code: 'PC-4', name: 'mua vòi nước bồn rửa' }), phieu({ id: 'pc-5', code: 'PC-5', name: 'mua T Cầu', review: quyetDinh({ state: 'WAITING' }) }));
    const dau = within(khung).getAllByRole('heading').map(o => (o.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(dau).toEqual(expect.arrayContaining([expect.stringMatching(/^Phiếu chi chưa nhập · 2$/), expect.stringMatching(/^Chờ hàng về · 1$/)]));
    // Chỉ phiếu huỷ mang tên, mã và số tiền này, nên tìm trong cả tab.
    for (const chu of ['đã huỷ mà vật tư còn trong kho', 'mua dây điện', 'PC-7', '55.000']) expect(khung.textContent).toContain(chu);
  });

  it('tóm tắt món đọc được là người thường hiểu: tên ×số, dùng cho nơi nào hoặc cất kho', async () => {
    const khung = await mo(chac(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000, building_is_virtual: true, building_name: 'Kho Chung', room_id: null, room_name: null }));
    const hang = within(khung).getAllByRole('listitem').map(o => o.textContent ?? '');
    expect(hang[0]).toMatch(/bộ xả bồn rửa chén ×\s?1, dùng cho G03/);
    expect(hang[1]).toMatch(/bóng đèn ×\s?1, cất (vào )?kho/);
  });

  it('mọi nút cao từ 40 px', async () => {
    const khung = await mo(huy(), chac(), phieu({ id: 'pc-4', code: 'PC-4', name: 'mua vòi nước bồn rửa' }), phieu({ id: 'pc-5', code: 'PC-5', name: 'mua T Cầu', review: quyetDinh({ state: 'WAITING' }) }));
    expect(oThap(khung)).toEqual([]);
  });
});

describe('khung trang Kho vật tư trên điện thoại', () => {
  it('năm tab xếp nhiều hàng thì khung tab cao theo nội dung, không đè xuống dưới', async () => {
    mayChu.phieu = [co()];
    hien(<MaterialsPage />, '/materials');
    const ds = await screen.findByRole('tablist');
    expect(coLop(ds, /\s(max-(md|sm):)?h-auto\s/), lop(ds)).toBe(true);
    await waitFor(() => expect(screen.getAllByRole('tab')[0]?.querySelector('span, div')?.textContent?.trim()).toBe('1'));
  });

  it('đọc được bằng AI thì dùng ngay bản đã lưu lúc mở bảng', async () => {
    const goc = co({ total_amount: 405_000 });
    const ban = banDocAi({ doc_kind: 'shop_bill', document_total: 405_000, lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 5, line_total: 405_000 })] });
    datAi(goc.id, { status: 'cached', reading: ban });
    await moBang(goc);
    await act(async () => { await Promise.resolve(); });
    expect((within(mon(1)).getByLabelText('Số lượng') as HTMLInputElement).value).toBe('5');
  });
});
