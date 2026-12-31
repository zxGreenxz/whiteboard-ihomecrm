// @vitest-environment jsdom
// Nghiệm thu tab «Phiếu nhập» (phiếu lấy từ phiếu chi) và khung trang Kho vật tư có tab «Cần ghi».
import type { PropsWithChildren } from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialPurchasesContent from '@/components/materials/MaterialPurchasesContent';
import { phieu, quyetDinh, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import MaterialsPage from '@/pages/materials/MaterialsPage';
import { datLaiMayChu, hien, mayChu } from './mayChuKhoGia';

const cu = vi.hoisted(() => ({ xoa: vi.fn(), phieuNhap: [] as unknown[] }));
vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useMaterialPurchases', () => ({
  useMaterialPurchases: () => ({
    data: cu.phieuNhap, status: 'success', fetchStatus: 'idle', isLoading: false, isPending: false, isError: false, isSuccess: true, error: null, dataUpdatedAt: 1, refetch: vi.fn(),
  }),
  useDeleteMaterialPurchase: () => ({ mutateAsync: cu.xoa, isPending: false }),
}));
vi.mock('@/components/materials/MaterialPurchaseFormDialog', () => ({
  default: ({ open, editing }: { open: boolean; editing: { code: string } | null }) => open ? <p>{`Form cũ ${editing?.code ?? 'mới'}`}</p> : null,
}));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));
vi.mock('../MaterialFlowInbox', () => ({ default: () => <p>Khung Cần ghi</p> }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/materials/MaterialsListContent', () => ({ default: () => <p>Khung Vật tư</p> }));
vi.mock('@/components/materials/MaterialUsagesContent', () => ({ default: () => <p>Khung Phiếu xuất</p> }));
vi.mock('@/components/materials/MaterialAdjustmentsContent', () => ({ default: () => <p>Khung Kiểm kê</p> }));

const phieuNhap = (thay: Record<string, unknown>) => ({
  id: 'pn-1', user_id: 'u-1', code: 'PN-1', purchase_date: '2026-12-31', supplier_id: null, supplier: null, total: 80_000, notes: null,
  created_at: '2026-12-31T05:00:00Z', updated_at: '2026-12-31T05:00:00Z', items: [], income_expense_id: null, vendor_name: null, ...thay,
});
const hang = (ma: string): HTMLElement => {
  const thay = screen.getAllByRole('row').find(x => x.textContent?.includes(ma));
  if (!thay) throw new Error(`không có hàng ${ma}`);
  return thay;
};
const moMenu = async (ma: string) => {
  const nutMenu = within(hang(ma)).getAllByRole('button').find(x => x.getAttribute('aria-haspopup') === 'menu');
  if (!nutMenu) throw new Error(`hàng ${ma} không có menu`);
  fireEvent.keyDown(nutMenu, { key: 'Enter' });
  return screen.findByRole('menu');
};

beforeEach(() => {
  datLaiMayChu();
  cu.xoa.mockReset().mockResolvedValue(undefined);
  cu.phieuNhap = [
    phieuNhap({ id: 'pn-9', code: 'PN-9', income_expense_id: 'pc-1', vendor_name: 'Cửa Hàng Một', total: 79_999.6 }),
    phieuNhap({ id: 'pn-tay', code: 'PN-TAY', supplier: { id: 'ncc-1', name: 'Nhà cung cấp Hai' }, total: 50_000 }),
  ];
  mayChu.phieu = [phieu({ receipt: {
    purchase_id: 'pn-9', code: 'PN-9', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
    created_by_name: null, created_at: '2026-12-31T05:00:00Z', lines: [],
  } })];
});
afterEach(cleanup);

describe('tab «Phiếu nhập»', () => {
  it('phiếu lấy từ phiếu chi: có nhãn dẫn về phiếu chi, tên người bán, tiền tròn đồng; không hỏi thêm máy chủ', () => {
    hien(<MaterialPurchasesContent />);
    const o = hang('PN-9');
    expect(within(o).getByRole('link', { name: 'Từ phiếu chi' }).getAttribute('href')).toBe('/income-expense/voucher/pc-1');
    expect(o.textContent).toMatch(/Cửa Hàng Một/);
    expect(o.textContent).toMatch(/80\.000 đ/);
    const tay = hang('PN-TAY');
    expect(within(tay).queryByRole('link')).toBeNull();
    expect(tay.textContent).toMatch(/Nhà cung cấp Hai/);
    expect(mayChu.goi.doc).toEqual([]);
  });

  it('«Sửa» mở bảng Nhập kho của phiếu chi, không mở form cũ', async () => {
    hien(<MaterialPurchasesContent />);
    fireEvent.click(within(await moMenu('PN-9')).getByRole('menuitem', { name: /Sửa/ }));
    expect((await screen.findByRole('dialog', { name: 'Nhập kho' })).textContent).toContain('Đang mở pc-1');
    expect(screen.queryByText(/Form cũ/)).toBeNull();
  });

  it('«Gỡ khỏi kho» thay cho «Xoá», hỏi lại rồi gỡ đúng phiếu; lỗi thì nói rõ', async () => {
    hien(<MaterialPurchasesContent />);
    const go = async () => {
      const menu = await moMenu('PN-9');
      expect(within(menu).queryByRole('menuitem', { name: /Xoá/ })).toBeNull();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /Gỡ khỏi kho/ }));
      const hop = await screen.findByRole('alertdialog');
      fireEvent.click(within(hop).getByRole('button', { name: 'Gỡ khỏi kho' }));
    };
    await go();
    await waitFor(() => expect(mayChu.goi.go).toEqual([{ voucherId: 'pc-1', purchaseId: 'pn-9' }]));
    expect(cu.xoa).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    await go();
    await waitFor(() => {
      const coCau = screen.queryAllByRole('alert').some(o => /Kho đang bận/.test(o.textContent ?? ''));
      expect(coCau || mayChu.thongBao.some(t => t.loai === 'loi' && /Kho đang bận/.test(`${t.chu} ${t.moTa}`))).toBe(true);
    });
  });

  it('phiếu nhập tay giữ nguyên cách cũ', async () => {
    hien(<MaterialPurchasesContent />);
    fireEvent.click(within(await moMenu('PN-TAY')).getByRole('menuitem', { name: /Sửa/ }));
    expect(await screen.findByText('Form cũ PN-TAY')).toBeTruthy();
    cleanup();
    hien(<MaterialPurchasesContent />);
    fireEvent.click(within(await moMenu('PN-TAY')).getByRole('menuitem', { name: /Xoá/ }));
    const hop = await screen.findByRole('alertdialog');
    fireEvent.click(within(hop).getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(cu.xoa).toHaveBeenCalledWith('pn-tay'));
    expect(mayChu.goi.go).toEqual([]);
  });

  it('không có quyền thì không mời sửa hay gỡ phiếu lấy từ phiếu chi', async () => {
    mayChu.quyen = { ready: true, canView: true, canCreate: false, canEdit: false, canDelete: false };
    hien(<MaterialPurchasesContent />);
    const nutMenu = within(hang('PN-9')).queryAllByRole('button').find(x => x.getAttribute('aria-haspopup') === 'menu');
    if (!nutMenu) return;
    fireEvent.keyDown(nutMenu, { key: 'Enter' });
    const menu = screen.queryByRole('menu');
    for (const muc of menu ? within(menu).queryAllByRole('menuitem') : []) expect(muc.getAttribute('aria-disabled'), muc.textContent ?? '').toBe('true');
  });
});

describe('trang Kho vật tư', () => {
  const tab = () => screen.getAllByRole('tab');

  it('«Cần ghi» là tab đầu, có số phiếu mới, phiếu có vấn đề và việc; phiếu chờ hàng không tính', async () => {
    mayChu.phieu = [phieu(), phieu({ id: 'pc-2', review: quyetDinh({ state: 'WAITING' }) }), phieu({ id: 'pc-3', issue: 'AMOUNT_CHANGED' })];
    mayChu.viec = [viec()];
    hien(<MaterialsPage />, '/materials');
    await waitFor(() => expect(tab()[0]?.textContent).toMatch(/Cần ghi\s*3/));
    expect(tab().map(t => (t.textContent ?? '').replace(/\d+/g, '').trim())).toEqual(['Cần ghi', 'Vật tư', 'Phiếu nhập', 'Phiếu xuất', 'Kiểm kê']);
    expect(screen.getByText('Khung Vật tư')).toBeTruthy();
    expect(mayChu.goi.doc).toEqual([{ limit: 0 }]);
    fireEvent.mouseDown(tab()[0] as HTMLElement, { button: 0 });
    expect(await screen.findByText('Khung Cần ghi')).toBeTruthy();
  });

  it('không có gì cần ghi thì không hiện số 0; vào thẳng đường dẫn mở đúng tab', async () => {
    mayChu.phieu = [];
    hien(<MaterialsPage />, '/materials/inbox');
    expect(await screen.findByText('Khung Cần ghi')).toBeTruthy();
    await waitFor(() => expect(mayChu.goi.doc).toEqual([{ limit: 0 }]));
    expect(tab()[0]?.textContent?.trim()).toBe('Cần ghi');
  });
});
