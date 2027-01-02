// @vitest-environment jsdom
// Nghiệm thu khung hình của bảng «Nhập kho» theo bản mẫu đã đo ở 390 px và 1280 px: đầu bảng, từng món, chân bảng.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VoucherReceiptDialog from '@/components/materials/flow/VoucherReceiptDialog';
import { phieu, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import type { FlowVoucher } from '@/types/materialFlow';
import { cacCha, chaChung, chu, coLop, hangNgang, lop, nut, oThap, rongCoDinh, soLan } from './doHinhKho';
import { datAi, datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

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

const TEN = 'mua bộ xả bồn rửa chén G03-12AB';
const bang = () => screen.getByRole('dialog', { name: 'Nhập kho' });
const mon = (so: number) => within(bang()).getByRole('group', { name: `Món ${so}` });
const co = (thay: Partial<FlowVoucher> = {}) => phieu({ jobs: [viecGan()], ...thay });
const moBang = async (...cacPhieu: FlowVoucher[]) => {
  mayChu.phieu = cacPhieu;
  hien(<VoucherReceiptDialog voucherIds={cacPhieu.map(p => p.id)} open onOpenChange={() => undefined} />);
  await waitFor(() => expect(within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).length).toBeGreaterThan(0));
};
const vungCuon = () => {
  const cuon = [...bang().querySelectorAll('*')].filter(o => coLop(o, /\soverflow-y-auto\s/) && o.contains(mon(1)));
  if (cuon.length !== 1 || !cuon[0]) throw new Error(`cần đúng một vùng cuộn, đang có ${cuon.length}`);
  return cuon[0];
};

beforeEach(() => {
  datLaiMayChu();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe('đầu bảng', () => {
  it('chữ «Nhập kho» nhỏ, cùng hàng với «Phiếu 1/2» và chừa chỗ cho nút X; tên phiếu ở hàng dưới', async () => {
    await moBang(co(), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn' }));
    const tieuDe = within(bang()).getByRole('heading', { name: /^Nhập kho/ });
    const hang = chaChung(tieuDe, within(bang()).getByText('Phiếu 1/2'));
    expect(coLop(tieuDe, /\stext-base\s/), lop(tieuDe)).toBe(true);
    expect(hangNgang(hang), lop(hang)).toBe(true);
    expect(coLop(hang, /\spr-(8|9|10|11|12|14)\s/), lop(hang)).toBe(true);
    expect(hang.contains(within(bang()).getByText(TEN))).toBe(false);
  });

  it('tên phiếu đậm, tối đa hai dòng; nơi, ngày, mã một dòng; số tiền một dòng riêng', async () => {
    await moBang(co());
    const ten = within(bang()).getByText(TEN);
    for (const mau of [/\sline-clamp-2\s/, /\sfont-(medium|semibold)\s/, /\stext-foreground\s/]) expect(coLop(ten, mau), `${mau}: ${lop(ten)}`).toBe(true);
    const noi = within(bang()).getByText('G03 · Toà 12AB · 31/12/2026 · PC-1');
    const tien = within(bang()).getByText('80.000 đ');
    expect(chu(tien.closest('p, div')), 'dòng tiền chỉ có số tiền').toBe('80.000 đ');
    expect(noi.contains(tien)).toBe(false);
  });

  it('ảnh chứng từ nằm góc phải của đầu bảng, cùng hàng với tên, không nằm trong phần cuộn', async () => {
    await moBang(co());
    const anh = nut(bang(), /Xem ảnh chứng từ/);
    const hang = chaChung(within(bang()).getByText(TEN), anh);
    expect(hangNgang(hang), lop(hang)).toBe(true);
    expect(hang.contains(within(bang()).getByRole('heading', { name: /^Nhập kho/ })), 'không đè lên nút X').toBe(false);
    expect(coLop(anh, /\sshrink-0\s/), lop(anh)).toBe(true);
    expect(vungCuon().contains(anh)).toBe(false);
  });

  it('vừa mở: con trỏ ở chính bảng, không nút nào bị viền sáng, không bật bàn phím', async () => {
    await moBang(co());
    await waitFor(() => expect(document.activeElement).toBe(bang()));
  });

  it('dòng trạng thái có biểu tượng; «Đọc lại» cao từ 40 px', async () => {
    datAi('pc-1', { status: 'failed', error: 'AI đang bận.' });
    await moBang(co());
    const trangThai = within(bang()).getAllByRole('status').find(o => /AI đang bận/.test(chu(o)));
    expect(trangThai?.querySelector('svg')).not.toBeNull();
    expect(oThap(bang())).toEqual([]);
  });
});

describe('một món', () => {
  it('nút bớt, ô số, nút thêm giữ nguyên cỡ; cột tiền lấy phần còn lại', async () => {
    await moBang(co());
    const so = within(mon(1)).getByLabelText('Số lượng');
    for (const o of [nut(mon(1), 'Bớt 1'), nut(mon(1), 'Thêm 1'), so]) expect(coLop(o, /\sshrink-0\s/), lop(o)).toBe(true);
    expect(coLop(so, /\sw-(12|14|16)\s/), lop(so)).toBe(true);
    const hang = chaChung(so, within(mon(1)).getByLabelText('Thành tiền'));
    expect(coLop(hang, /\sgrid-cols-\[auto_minmax\(0,1fr\)\]\s/), lop(hang)).toBe(true);
  });

  it('ô «Dùng cho»: một mũi tên của mình, chữ dài thì cắt, không chạm mũi tên', async () => {
    await moBang(co());
    const chon = within(mon(1)).getByLabelText('Dùng cho');
    for (const mau of [/\sappearance-none\s/, /\spr-(8|9|10)\s/, /\struncate\s/, /\sh-1[01]\s/]) expect(coLop(chon, mau), `${mau}: ${lop(chon)}`).toBe(true);
    expect(chon.parentElement?.querySelector(':scope > svg'), 'mũi tên cạnh ô').not.toBeNull();
    expect(coLop(chon.parentElement, /\srelative\s/)).toBe(true);
  });

  it('«Dùng ngay» nằm một hàng với câu nói phần cất kho', async () => {
    await moBang(co());
    go(mon(1), 'Số lượng', '5');
    const dung = within(mon(1)).getByLabelText('Dùng ngay');
    expect(coLop(dung, /\sw-(12|14|16)\s/), lop(dung)).toBe(true);
    const hang = chaChung(dung, within(mon(1)).getByText(/^trong 5 cái/));
    expect(hangNgang(hang), lop(hang)).toBe(true);
    expect(chu(hang)).not.toMatch(/cất kho/);
    go(mon(1), 'Dùng ngay', '2');
    expect(chu(mon(1))).toMatch(/trong 5 cái, cất kho 3/);
    go(mon(1), 'Dùng ngay', '4,5');
    expect(chu(mon(1))).toMatch(/trong 5 cái, cất kho 0,5/);
  });

  it('món chưa rõ: tên màu cảnh báo, đúng một nút «Chọn món», nút chọn nhanh cao từ 40 px', async () => {
    await moBang(phieu({ name: 'mua vòi nước bồn rửa' }));
    const ten = within(mon(1)).getByText(/^Chưa rõ món “vòi nước bồn rửa”$/i);
    expect(cacCha(ten, mon(1)).concat(ten).some(o => coLop(o, /\stext-amber-[67]00\s/)), lop(ten)).toBe(true);
    expect(within(mon(1)).getAllByRole('button', { name: 'Chọn món' })).toHaveLength(1);
    expect(within(mon(1)).getByRole('button', { name: 'vòi nước bồn rửa chén' })).toBeTruthy();
    expect(oThap(bang())).toEqual([]);
  });

  it('dòng vừa thêm mà chưa chọn: ghi «Chưa chọn món», không ghi ngoặc rỗng', async () => {
    await moBang(co());
    fireEvent.click(nut(bang(), 'Thêm món'));
    fireEvent.keyDown(within(mon(2)).getByRole('combobox', { name: 'Tìm vật tư' }), { key: 'Escape' });
    await waitFor(() => expect(within(mon(2)).queryByRole('combobox', { name: 'Tìm vật tư' })).toBeNull());
    expect(chu(mon(2))).toMatch(/Chưa chọn món/);
    expect(chu(mon(2))).not.toMatch(/“”/);
    expect(within(mon(2)).getAllByRole('button', { name: 'Chọn món' })).toHaveLength(1);
  });
});

describe('dưới các món', () => {
  it('«Thêm món» hết bề ngang, có dấu cộng; ô «Không vào kho» rộng cố định ở bên phải', async () => {
    await moBang(co());
    const them = nut(bang(), 'Thêm món');
    for (const mau of [/\sw-full\s/, /\sh-11\s/, /\sborder-dashed\s/]) expect(coLop(them, mau), `${mau}: ${lop(them)}`).toBe(true);
    expect(them.querySelector('svg')).not.toBeNull();
    const ngoai = within(bang()).getByLabelText(/Không vào kho/);
    expect(rongCoDinh(ngoai, bang())).toBe(true);
  });

  it('lệch tiền: khung màu cảnh báo, hai nút cao từ 40 px, chưa bấm nút chính thì chưa là lỗi', async () => {
    await moBang(co());
    go(mon(1), 'Thành tiền', '70000');
    const cau = within(bang()).getByText(/Còn thiếu 10\.000 đ/);
    expect(cacCha(cau, bang()).concat(cau).some(o => coLop(o, /\sbg-amber-50\s/))).toBe(true);
    expect(within(bang()).queryAllByRole('alert')).toEqual([]);
    expect(oThap(bang())).toEqual([]);
  });
});

describe('chân bảng', () => {
  it('nút chính ở trên, không bị đảo xuống đáy; từ 768 px xếp một hàng, nút chính bên phải và không kéo dài', async () => {
    await moBang(co());
    const chinh = nut(bang(), 'Nhập kho 1 món');
    for (const cha of cacCha(chinh, bang())) expect(coLop(cha, /col-reverse/), lop(cha)).toBe(false);
    const chan = chaChung(chinh, nut(bang(), 'Hàng chưa về'));
    for (const mau of [/\sborder-t\s/, /\sshrink-0\s/, /\smd:flex-row-reverse\s/, /\smd:justify-between\s/]) expect(coLop(chan, mau), `${mau}: ${lop(chan)}`).toBe(true);
    expect(coLop(chinh, /\smd:w-auto\s/), lop(chinh)).toBe(true);
  });

  it('phiếu đã nhập: chân bảng chỉ có một nút; «đã nhập» nói một lần', async () => {
    await moBang(co({ receipt: {
      purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
      created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
      lines: [{
        id: 'd-1', material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, unit_price: 80_000, line_total: 80_000,
        source_text: 'bộ xả bồn rửa chén', used_quantity: 1, used_added: 1, used_job_id: 'cv-1', used_job_title: viecGan().title, used_at_place: false,
      }],
    } }));
    expect(nut(bang(), 'Lưu thay đổi')).toBeTruthy();
    expect(soLan(bang(), /PN-CU/)).toBe(1);
    expect(mayChu.goi.docAi, 'phiếu đã nhập thì không đọc ảnh nữa').toEqual([]);
  });

  it('bản AI tới sau khi đã sửa: «Dùng bản AI» cao từ 40 px, cùng hàng với «AI đọc xong»', async () => {
    datAi('pc-1', { status: 'reading' });
    await moBang(co());
    go(mon(1), 'Số lượng', '5');
    act(() => datAi('pc-1', { status: 'done', reading: { version: 1, doc_kind: 'other', delivery: 'unknown', expected_on: null, vendor_name: null, document_total: null, lines: [], note: null } }));
    await waitFor(() => expect(nut(bang(), 'Dùng bản AI')).toBeTruthy());
    expect(hangNgang(chaChung(nut(bang(), 'Dùng bản AI'), within(bang()).getByText(/AI đọc xong/)))).toBe(true);
    expect(oThap(bang())).toEqual([]);
  });
});
