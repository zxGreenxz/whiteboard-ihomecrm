// @vitest-environment jsdom
// Nghiệm thu bảng «Nhập kho» tự mở đúng phiếu và đúng lúc: phiếu trước ngày bắt đầu thì thôi, rớt mạng thì không bật lên giữa chừng.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialReceiptHost from '@/components/materials/flow/MaterialReceiptHost';
import { phieu } from '@/lib/materials/__tests__/mauKhoVatTu';
import { requestMaterialReceipt } from '@/lib/materials/receiptRequest';
import { datLaiMayChu, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const dangMo = () => screen.queryByRole('dialog', { name: 'Nhập kho' })?.textContent?.match(/Đang mở (.*?)Xong/)?.[1] ?? null;
const nghi = () => act(async () => { await new Promise(het => { setTimeout(het, 120); }); });
const yeuCau = (...voucherIds: string[]) => act(async () => { requestMaterialReceipt({ voucherIds }); await Promise.resolve(); });
const ngay = (id: string, voucher_date: string) => phieu({ id, code: id.toUpperCase(), voucher_date });

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('ngày bắt đầu ghi kho', () => {
  it('phiếu lùi ngày trước ngày bắt đầu thì không tự mở; đúng ngày bắt đầu thì mở', async () => {
    mayChu.phieu = [ngay('pc-1', '2026-12-30'), ngay('pc-2', '2026-12-31')];
    hien(<MaterialReceiptHost />);
    await yeuCau('pc-1');
    await nghi();
    expect(dangMo()).toBeNull();
    await yeuCau('pc-2');
    await waitFor(() => expect(dangMo()).toBe('pc-2'));
  });

  it('lập một lượt phiếu cũ lẫn mới: chỉ mở phiếu mới, theo ngày bắt đầu trong Cài đặt', async () => {
    mayChu.caiDat = { ...mayChu.caiDat, start_date: '2027-01-02' };
    mayChu.phieu = [ngay('pc-1', '2027-01-01'), ngay('pc-2', '2027-01-02'), ngay('pc-3', '2027-01-03')];
    hien(<MaterialReceiptHost />);
    await yeuCau('pc-1', 'pc-2', 'pc-3');
    await waitFor(() => expect(dangMo()).toBe('pc-2, pc-3'));
  });
});

describe('rớt mạng lúc hỏi phiếu', () => {
  const hong = async () => {
    mayChu.phieu = [ngay('pc-1', '2026-12-31'), ngay('pc-2', '2026-12-31')];
    mayChu.loiDoc = ['Failed to fetch'];
    const ket = hien(<MaterialReceiptHost />);
    await yeuCau('pc-1');
    await nghi();
    expect(dangMo()).toBeNull();
    return ket;
  };

  it('lát sau có việc khác làm mới dữ liệu kho: không bật bảng lên giữa chừng', async () => {
    const { queryClient } = await hong();
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    await nghi();
    expect(dangMo()).toBeNull();
  });

  it('lập phiếu kế tiếp thì hỏi lại cả hai và mở; đóng rồi thì thôi', async () => {
    await hong();
    await yeuCau('pc-2');
    await waitFor(() => expect(dangMo()).toBe('pc-1, pc-2'));
    fireEvent.click(screen.getByRole('button', { name: 'Đóng bảng giả' }));
    await nghi();
    expect(dangMo()).toBeNull();
  });

  it('hỏng hai lần liền vẫn không mất phiếu nào', async () => {
    await hong();
    mayChu.loiDoc = ['Failed to fetch'];
    await yeuCau('pc-2');
    await nghi();
    expect(dangMo()).toBeNull();
    await yeuCau('pc-1');
    await waitFor(() => expect(dangMo()).toBe('pc-1, pc-2'));
  });
});
