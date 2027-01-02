// @vitest-environment jsdom
// Nghiệm thu khối «Kho vật tư» trong chi tiết phiếu chi.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VoucherMaterialBlock from '@/components/materials/flow/VoucherMaterialBlock';
import { phieu, quyetDinh } from '@/lib/materials/__tests__/mauKhoVatTu';
import type { FlowReceipt } from '@/types/materialFlow';
import { datLaiMayChu, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const MA_MAY = '00000000-0000-4000-8000-0000000000cc';
const daNhap = (thay: Partial<FlowReceipt> = {}): FlowReceipt => ({
  purchase_id: MA_MAY, code: 'PN-12', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
  created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
  lines: [
    { id: 'd-1', material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 1, unit_price: 60_000, line_total: 60_000, source_text: null, used_quantity: 1, used_added: 1, used_job_id: 'cv-1', used_job_title: 'sửa T cầu rỉ nước', used_at_place: false },
    { id: 'd-2', material_id: 'bang-keo', material_name: 'băng keo lụa', unit: 'cuộn', quantity: 2, unit_price: 10_000, line_total: 20_000, source_text: null, used_quantity: 0, used_added: 0, used_job_id: null, used_job_title: null, used_at_place: false },
  ],
  ...thay,
});
const nut = (ten: string | RegExp) => screen.getByRole('button', { name: ten }) as HTMLButtonElement;
const coNut = (ten: string | RegExp) => screen.queryByRole('button', { name: ten }) !== null;
const nghi = () => act(async () => { await new Promise(xong => { setTimeout(xong, 40); }); });
const khoi = (typeIds: ReadonlyArray<string | null | undefined> = ['loai-nuoc']) => <VoucherMaterialBlock voucherId="pc-1" typeIds={typeIds} />;
const mo = async () => {
  const ket = hien(khoi());
  await waitFor(() => expect(ket.container.textContent).toMatch(/Kho vật tư/));
  return ket;
};

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('khối «Kho vật tư» trong phiếu chi', () => {
  it.each([[['loai-khac']], [[null, undefined]], [[]]])('loại chi %j không theo dõi: không hiện gì và không hỏi thêm máy chủ về phiếu', async typeIds => {
    mayChu.phieu = [phieu()];
    const { container } = hien(khoi(typeIds));
    await nghi();
    expect(container.childElementCount).toBe(0);
    expect(mayChu.goi.doc.filter(d => d.voucherIds)).toEqual([]);
  });

  it('không có quyền xem kho: không gọi gì', async () => {
    mayChu.phieu = [phieu()];
    mayChu.quyen = { ready: true, canView: false, canCreate: false, canEdit: false, canDelete: false };
    const { container } = hien(khoi());
    await nghi();
    expect(container.childElementCount).toBe(0);
    expect(mayChu.goi.doc).toEqual([]);
  });

  it('chưa nhập: «Nhập kho» mở bảng của đúng phiếu này', async () => {
    mayChu.phieu = [phieu()];
    await mo();
    fireEvent.click(nut('Nhập kho'));
    expect((await screen.findByRole('dialog', { name: 'Nhập kho' })).textContent).toContain('Đang mở pc-1');
  });

  it('chỉ có quyền xem: thấy trạng thái, không bấm được nút ghi', async () => {
    mayChu.phieu = [phieu()];
    mayChu.quyen = { ...mayChu.quyen, canCreate: false, canEdit: false, canDelete: false };
    const { container } = hien(khoi());
    await nghi();
    const o = within(container).queryByRole('button', { name: 'Nhập kho' }) as HTMLButtonElement | null;
    expect(o === null || o.disabled).toBe(true);
  });

  it('đang chờ hàng: «Hàng đã về»', async () => {
    mayChu.phieu = [phieu({ review: quyetDinh({ state: 'WAITING' }) })];
    await mo();
    expect(coNut('Nhập kho')).toBe(false);
    fireEvent.click(nut('Hàng đã về'));
    expect((await screen.findByRole('dialog', { name: 'Nhập kho' })).textContent).toContain('Đang mở pc-1');
  });

  it('đã đánh dấu không phải vật tư: nói rõ, vẫn nhập lại được', async () => {
    mayChu.phieu = [phieu({ review: quyetDinh({ state: 'SKIP' }) })];
    const { container } = await mo();
    expect(container.textContent).toMatch(/Đã đánh dấu không phải vật tư/);
    nut('Nhập kho');
  });

  it('đã nhập: hiện mã phiếu nhập chứ không hiện mã máy, từng món dùng cho đâu, có «Sửa»', async () => {
    mayChu.phieu = [phieu({ receipt: daNhap() })];
    const { container } = await mo();
    const chu = container.textContent ?? '';
    expect(chu).toContain('PN-12');
    expect(chu).not.toContain(MA_MAY);
    expect(chu).toMatch(/T cầu\s*×\s*1.*dùng cho.*sửa T cầu rỉ nước/s);
    expect(chu).toMatch(/băng keo lụa\s*×\s*2/);
    expect(coNut('Nhập kho')).toBe(false);
    expect(coNut('Gỡ khỏi kho')).toBe(false);
    fireEvent.click(nut('Sửa'));
    expect((await screen.findByRole('dialog', { name: 'Nhập kho' })).textContent).toContain('Đang mở pc-1');
  });

  it('phiếu huỷ mà còn trong kho: gỡ sau một lần hỏi lại; lỗi thì hiện câu lỗi', async () => {
    mayChu.phieu = [phieu({ approval_status: 'CANCELLED', issue: 'CANCELLED', receipt: daNhap() })];
    const { container } = await mo();
    const go = async () => {
      fireEvent.click(within(container).getByRole('button', { name: 'Gỡ khỏi kho' }));
      const hop = await screen.findByRole('alertdialog');
      fireEvent.click(within(hop).getByRole('button', { name: 'Gỡ khỏi kho' }));
    };
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    await go();
    await waitFor(() => expect(screen.getAllByRole('alert').some(o => /Kho đang bận/.test(o.textContent ?? ''))).toBe(true));
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); await Promise.resolve(); });
    if (screen.queryByRole('alertdialog')) fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /hu[ỷy]|đóng|để sau/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await go();
    await waitFor(() => expect(mayChu.goi.go).toHaveLength(2));
    expect(mayChu.goi.go[1]).toEqual({ voucherId: 'pc-1', purchaseId: MA_MAY });
  });

  it('không đọc được kho thì chi tiết phiếu chi không bị ảnh hưởng', async () => {
    mayChu.phieu = [phieu()];
    mayChu.loiDoc = Array(6).fill('Mất mạng.');
    const { container } = hien(khoi());
    await nghi();
    expect(container.textContent).not.toMatch(/Mất mạng/);
    expect(mayChu.thongBao).toEqual([]);
  });
});
