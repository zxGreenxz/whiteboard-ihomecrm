// @vitest-environment jsdom
// Nghiệm thu một hàng ở khung «Vật tư đã dùng» khi số dùng nhiều hơn số phiếu chi đã mua: nói rõ phần dư từ đâu ra.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobMaterialsFlow from '@/components/materials/flow/JobMaterialsFlow';
import { phieu, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import type { FlowVoucher } from '@/types/materialFlow';
import { chonVatTu, datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../MaterialSearchPicker', async () => ({ default: (await import('./mayChuKhoGia')).BoChonGia }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const khung = () => screen.getByRole('region', { name: 'Vật tư đã dùng' });
const chu = () => (khung().textContent ?? '').replace(/\s+/g, ' ');
const nutLuu = () => within(khung()).getByRole('button', { name: /^Lưu \d+ món và xong$/ }) as HTMLButtonElement;
const tenDangTich = () => within(khung()).getByRole('checkbox', { checked: true }).getAttribute('aria-label') ?? '';
const goSo = (so: string) => go(khung(), `Số lượng ${tenDangTich()}`, so);
const mo = async (thay: Partial<FlowVoucher>) => {
  mayChu.phieu = [phieu(thay)];
  mayChu.viec = [viec({ title: 'sửa cửa toilet kêu', voucher_ids: ['pc-1'] })];
  hien(<JobMaterialsFlow id="cv-1" onDone={vi.fn()} onLater={vi.fn()} legacy={<p>Cách ghi cũ</p>} />);
  await screen.findByRole('region', { name: 'Vật tư đã dùng' });
};
const luu = async () => {
  fireEvent.click(nutLuu());
  await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
  return mayChu.goi.viec[0];
};
const CAU_BAO = /Nhập kho \d|lấy thêm|Kho còn|sẽ âm|Phiếu chỉ mua/;

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('gõ số dùng nhiều hơn số mua', () => {
  it('phiếu không ghi số: nói sẽ nhập kho theo số này, và gửi đúng số đang thấy', async () => {
    await mo({ name: 'mua đệm cao su gắn cửa' });
    expect(chu()).not.toMatch(CAU_BAO);
    goSo('3');
    expect(chu()).toContain('Nhập kho 3 theo số này');
    expect(chu()).not.toMatch(/lấy thêm|sẽ âm/);
    expect((await luu())?.receive[0]?.lines[0]).toMatchObject({ quantity: 3, use: { quantity: 3 }, line_total: 80_000 });
  });

  it('phiếu mua 1 là chắc: nói lấy thêm mấy cái từ kho và kho sẽ âm bao nhiêu', async () => {
    await mo({});
    goSo('3');
    expect(chu()).toContain('Phiếu mua 1, lấy thêm 2 từ kho');
    expect(chu()).toContain('Kho còn 0, sẽ âm 2');
    goSo('1');
    expect(chu()).not.toMatch(CAU_BAO);
    goSo('2,5');
    expect(chu()).toContain('Phiếu mua 1, lấy thêm 1,5 từ kho');
    expect(await luu()).toMatchObject({ lines: [{ material_id: 'xa-chen', quantity: 2.5 }], receive: [{ lines: [{ quantity: 1, use: { quantity: 1 } }] }] });
  });

  it('kho còn đủ phần lấy thêm thì không báo âm', async () => {
    await mo({ name: 'mua bóng đèn', total_amount: 28_000 });
    goSo('3');
    expect(chu()).toContain('Phiếu mua 1, lấy thêm 2 từ kho');
    expect(chu()).toContain('Kho còn 3');
    expect(chu()).not.toContain('sẽ âm');
  });

  it('món mới mà phiếu ghi rõ số mua: báo lỗi tại hàng, chưa cho lưu; hạ về số mua thì lưu được', async () => {
    await mo({ name: 'mua 2 đệm cao su gắn cửa' });
    goSo('3');
    expect(within(khung()).getAllByRole('alert').map(o => o.textContent)).toEqual(['Phiếu chỉ mua 2. Món mới nên kho chưa có để lấy thêm.']);
    expect(nutLuu().disabled).toBe(true);
    goSo('2');
    expect(within(khung()).queryAllByRole('alert')).toEqual([]);
    expect(nutLuu().disabled).toBe(false);
  });

  it('đổi sang món có sẵn hoặc bỏ tích thì câu báo đổi theo', async () => {
    await mo({ name: 'mua 2 đệm cao su gắn cửa' });
    goSo('3');
    fireEvent.click(within(khung()).getByRole('button', { name: 'Đổi món' }));
    chonVatTu(khung(), 'băng keo lụa');
    expect(within(khung()).queryAllByRole('alert')).toEqual([]);
    expect(chu()).toContain('Phiếu mua 2, lấy thêm 1 từ kho');
    fireEvent.click(within(khung()).getByRole('checkbox', { checked: true }));
    expect(chu()).not.toMatch(CAU_BAO);
  });
});
