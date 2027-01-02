// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowSettingsDialog from '../MaterialFlowSettingsDialog';
import { datLaiMayChu, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async original => ({
  ...(await original<typeof import('@/hooks/materials/useMaterialFlow')>()),
  useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({
  useIncomeExpenseTypes: () => ({
    data: [
      { id: 'loai-may', name: 'Mua máy' },
      { id: 'loai-nuoc', name: 'Mua đồ nước' },
      { id: 'loai-den', name: 'Mua đèn' },
    ],
  }),
}));
vi.mock('@/hooks/useJobTypes', () => ({
  useJobTypes: () => ({ data: [{ id: 'loai-sua', name: 'Sửa chữa' }] }),
}));

beforeEach(datLaiMayChu);
afterEach(cleanup);

const openSettings = () => hien(<MaterialFlowSettingsDialog open onOpenChange={vi.fn()} />);
const check = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }));

describe('MaterialFlowSettingsDialog', () => {
  it('tải lỗi có thể thử lại và lấy đúng cài đặt', async () => {
    mayChu.loiDoc = ['Mất mạng.'];
    openSettings();
    expect((await screen.findByRole('alert')).textContent).toContain('Mất mạng.');
    expect(screen.queryByText('Đang tải cài đặt…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lưu' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    const selected = await screen.findByRole('checkbox', { name: 'Mua đồ nước' });
    expect(selected.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mayChu.goi.doc).toEqual([{ limit: 0 }, { limit: 0 }]);
  });

  it('loại chi đang theo dõi đứng đầu và giữ nguyên thứ tự khi đổi lựa chọn', async () => {
    openSettings();
    const group = await screen.findByRole('group', { name: 'Loại chi' });
    const names = () => within(group).getAllByRole('checkbox').map(box => box.closest('label')?.textContent);
    const order = ['Mua đồ nước', 'Mua máy', 'Mua đèn'];
    expect(names()).toEqual(order);
    check('Mua đồ nước');
    check('Mua đèn');
    expect(names()).toEqual(order);
  });

  it('chỉ danh sách cuộn, hai nút luôn nằm ngoài vùng cuộn', async () => {
    openSettings();
    const group = await screen.findByRole('group', { name: 'Loại chi' });
    const list = group.closest('.overflow-y-auto');
    expect(list).toBeTruthy();
    expect(list?.contains(screen.getByRole('group', { name: 'Loại việc' }))).toBe(true);
    expect(list?.contains(screen.getByRole('heading'))).toBe(false);
    expect(list?.contains(screen.getByLabelText('Theo dõi từ ngày'))).toBe(false);
    for (const name of ['Lưu', 'Huỷ']) {
      const button = screen.getByRole('button', { name });
      expect(button.closest('.overflow-y-auto')).toBeNull();
      expect(button.className).toMatch(/\b(?:min-)?h-1[12]\b/);
    }
  });

  it('nhắc riêng khi bỏ hết loại chi hoặc loại việc và vẫn cho lưu hai danh sách rỗng', async () => {
    openSettings();
    await screen.findByRole('button', { name: 'Lưu' });
    const noExpenses = /Sẽ không theo dõi phiếu chi nào/;
    const noJobs = /Sẽ không theo dõi việc nào/;
    expect(screen.queryByText(noExpenses)).toBeNull();
    check('Mua đồ nước');
    expect(screen.getByText(noExpenses)).toBeTruthy();
    expect(screen.queryByText(noJobs)).toBeNull();
    check('Sửa chữa');
    expect(screen.getByText(noJobs)).toBeTruthy();
    check('Mua máy');
    expect(screen.queryByText(noExpenses)).toBeNull();
    check('Mua máy');
    expect(mayChu.goi.caiDat).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mayChu.goi.caiDat).toHaveLength(1));
    expect(mayChu.goi.caiDat[0]).toMatchObject({ voucher_type_ids: [], job_type_ids: [] });
  });

  it('chỉ nhắc phiếu cũ khi chọn ngày sớm hơn ngày đang dùng', async () => {
    openSettings();
    await screen.findByLabelText('Theo dõi từ ngày');
    const dialog = screen.getByRole('dialog');
    const warning = 'Phiếu cũ từ ngày này sẽ hiện vào danh sách.';
    expect(screen.queryByText(warning)).toBeNull();
    go(dialog, 'Theo dõi từ ngày', '30/12/2026');
    expect(screen.getByText(warning)).toBeTruthy();
    go(dialog, 'Theo dõi từ ngày', '31/12/2026');
    expect(screen.queryByText(warning)).toBeNull();
    go(dialog, 'Theo dõi từ ngày', '01/01/2027');
    expect(screen.queryByText(warning)).toBeNull();
    expect(mayChu.goi.caiDat).toHaveLength(0);
  });
});
