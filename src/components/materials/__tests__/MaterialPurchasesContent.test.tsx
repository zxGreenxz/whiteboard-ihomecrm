// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { phieu } from '@/lib/materials/__tests__/mauKhoVatTu';
import { datLaiMayChu, giuCuaGhi, hien, mayChu } from '../flow/__tests__/mayChuKhoGia';
import MaterialPurchasesContent from '../MaterialPurchasesContent';

vi.mock('@/lib/materials/flowApi', async () => (await import('../flow/__tests__/mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('../flow/__tests__/mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()),
  useMaterialFlowAccess: (await import('../flow/__tests__/mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('../flow/__tests__/mayChuKhoGia')).thongBaoGia);
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/components/materials/MaterialPurchaseFormDialog', () => ({ default: () => null }));
vi.mock('@/hooks/useMaterialPurchases', () => ({
  useMaterialPurchases: () => ({
    status: 'success', fetchStatus: 'idle', isSuccess: true, dataUpdatedAt: 1, refetch: vi.fn(),
    data: [{
      id: 'pn-1', code: 'PN-1', purchase_date: '2026-12-31', income_expense_id: 'pc-1', total: 15_000.75,
      items: [{ id: 'dong-1', material: { name: 'Dây điện', unit: 'm' }, quantity: 1.5, unit_price: 10_000.5, line_total: 15_000.75 }],
    }],
  }),
  useDeleteMaterialPurchase: () => ({ mutateAsync: vi.fn() }),
}));

beforeEach(() => {
  datLaiMayChu();
  mayChu.phieu = [phieu({ id: 'pc-1' })];
  hien(<MaterialPurchasesContent />);
});
afterEach(cleanup);

async function moHopGo() {
  const menu = screen.getAllByRole('button').find(nut => nut.getAttribute('aria-haspopup') === 'menu');
  if (!menu) throw new Error('Thiếu menu phiếu nhập');
  fireEvent.keyDown(menu, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Gỡ khỏi kho' }));
  return screen.findByRole('alertdialog');
}

it('chi tiết phiếu giữ số lẻ ở cả ba ô', () => {
  const nut = screen.getAllByRole('button').find(o => o.closest('td') && !o.hasAttribute('aria-haspopup'));
  if (!nut) throw new Error('Thiếu nút mở chi tiết');
  fireEvent.click(nut);
  const dong = screen.getByText('Dây điện').closest('tr');
  if (!dong) throw new Error('Thiếu dòng vật tư trong bảng chi tiết');
  expect(within(dong).getAllByRole('cell').slice(1).map(o => o.textContent)).toEqual(['1,5', '10.000,5', '15.000,75']);
});

it('gỡ thất bại báo ngay trong hộp, thử lại khoá nút đến khi gỡ xong', async () => {
  mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
  const hop = await moHopGo();
  const go = within(hop).getByRole('button', { name: 'Gỡ khỏi kho' });
  fireEvent.click(go);
  expect((await screen.findByRole('alert')).closest('[role="alertdialog"]')).toBe(hop);
  expect(within(hop).getByRole('alert').textContent).toBe('Kho đang bận, thử lại sau.');
  const moCua = giuCuaGhi();
  try {
    fireEvent.click(go);
    await waitFor(() => expect(mayChu.goi.go).toHaveLength(2));
    expect(within(hop).queryByRole('alert')).toBeNull();
    expect(go.hasAttribute('disabled')).toBe(true);
    expect(within(hop).getByRole('button', { name: 'Huỷ' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(go);
  } finally {
    moCua();
  }
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(mayChu.goi.go).toEqual(Array(2).fill({ voucherId: 'pc-1', purchaseId: 'pn-1' }));
});

it('huỷ sau lần gỡ thất bại, mở lại không còn lỗi cũ', async () => {
  mayChu.loiGhi = ['Chưa gỡ được.'];
  const hop = await moHopGo();
  fireEvent.click(within(hop).getByRole('button', { name: 'Gỡ khỏi kho' }));
  await screen.findByRole('alert');
  fireEvent.click(within(hop).getByRole('button', { name: 'Huỷ' }));
  await moHopGo();
  expect(screen.queryByRole('alert')).toBeNull();
});
