// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as chunks from '@/lib/chunkReload';
import { phieu, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import JobMaterialsFlow from '../JobMaterialsFlow';
import { datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()),
  useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('mất mạng khi mở Nhập kho, bấm Kiểm tra lần nữa vẫn mở đúng phiếu và giữ số lượng', async () => {
  datLaiMayChu();
  mayChu.phieu = [phieu({ name: 'mua vòi nước bồn rửa' })];
  mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh', voucher_ids: ['pc-1'] })];
  const tai = vi.spyOn(chunks, 'importInBackground').mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'));
  const deSau = vi.fn();
  hien(<JobMaterialsFlow id="cv-1" onLater={deSau} legacy={<p>Ghi tay</p>} />);
  const vung = await screen.findByRole('region', { name: 'Vật tư đã dùng' });
  go(vung, 'Số lượng bóng đèn', '2');
  expect(tai).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra' }));
  await waitFor(() => expect(mayChu.thongBao.at(-1)?.chu).toMatch(/Chưa mở được bảng Nhập kho/));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(tai).toHaveBeenCalled();
  tai.mockRestore();
  expect(screen.getByRole('region', { name: 'Vật tư đã dùng' })).toBe(vung);
  expect(screen.getByLabelText('Số lượng bóng đèn')).toHaveProperty('value', '2');
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra' }));
  expect((await screen.findByRole('dialog', { name: 'Nhập kho' })).textContent).toContain('Đang mở pc-1');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(deSau).not.toHaveBeenCalled();
  expect(mayChu.goi.viec).toHaveLength(0);
});
