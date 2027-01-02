// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { hien } from '../flow/__tests__/mayChuKhoGia';
import MaterialUsagesContent from '../MaterialUsagesContent';

const doc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from(table: string) {
      let ids: string[] = [];
      return {
        select() { return this; },
        order() { return this; },
        in(_key: string, values: string[]) {
          ids = values;
          return this;
        },
        range: (from: number) => doc(table, ids, from),
      };
    },
  },
}));
vi.mock('@/contexts/OrganizationContext', async () => (await import('../flow/__tests__/mayChuKhoGia')).congTyGia);
vi.mock('../MaterialUsageFormDialog', () => ({ default: () => null }));

afterEach(cleanup);

const phieu = (id: string) => ({
  id, code: id, usage_date: '2026-12-31', created_at: '2026-12-31T05:00:00Z', items: [], job: null,
  building_id: 'toa-1', room_id: 'phong-1',
});

it('đọc song song tên toà và phòng một lần, hiện nơi dùng và mở đóng chi tiết phiếu xuất', async () => {
  const thuTu: string[] = [];
  const duLieu: Record<string, unknown[]> = {
    material_usages: [
      phieu('PX-1'),
      { ...phieu('PX-2'), room_id: null },
      { ...phieu('PX-3'), building_id: 'toa-khac', job: { id: 'cv-1', code: 'CV-1', title: 'Thay bóng đèn' } },
      { ...phieu('PX-4'), building_id: null, room_id: null },
    ],
    buildings: [{ id: 'toa-1', name: 'Toà 12AB' }],
    rooms: [{ id: 'phong-1', name: '302' }],
  };
  doc.mockImplementation(async (table: string, _ids: string[], from: number) => {
    thuTu.push(table);
    await Promise.resolve();
    thuTu.push(`xong ${table}`);
    const data = duLieu[table]!.slice(from);
    return { data, count: data.length, error: null };
  });
  hien(<MaterialUsagesContent />);
  const hang = await screen.findByRole('row', { name: /PX-1/ });
  expect(within(hang).getByText('Toà 12AB · 302')).toBeTruthy();
  expect(screen.getByText('Toà 12AB')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'CV-1' })).toBeTruthy();
  expect(screen.getByText('(không gắn job)')).toBeTruthy();
  expect(thuTu.indexOf('rooms')).toBeLessThan(thuTu.indexOf('xong buildings'));
  expect(thuTu.indexOf('buildings')).toBeLessThan(thuTu.indexOf('xong rooms'));
  expect(doc).toHaveBeenCalledWith('buildings', ['toa-1'], 0);
  expect(doc).toHaveBeenCalledWith('rooms', ['phong-1'], 0);
  expect(doc).toHaveBeenCalledTimes(3);
  const nut = within(hang).getByRole('button');
  fireEvent.click(nut);
  expect(screen.getByText('Chi tiết phiếu xuất')).toBeTruthy();
  fireEvent.click(nut);
  expect(screen.queryByText('Chi tiết phiếu xuất')).toBeNull();
});
