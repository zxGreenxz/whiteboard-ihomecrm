// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssetHandoverRecord } from '@/lib/assetHandover';
import { AssetHandoverHistoryDialog, RecentAssetHandovers, RoomAssetHandovers } from '../AssetHandoverHistory';

const h = vi.hoisted(() => ({ query: {} as Record<string, unknown>, asked: vi.fn(), refetch: vi.fn() }));
vi.mock('@/hooks/useAssetHandovers', () => ({
  HANDOVER_HISTORY_LIMIT: 3,
  useAssetHandoverHistory: (id: string) => { h.asked('món', id); return h.query; },
  useRoomAssetHandovers: (id: string) => { h.asked('phòng', id); return h.query; },
  useRecentAssetHandovers: (id: string | null) => { h.asked('toà', id); return h.query; },
  useVoidAssetHandover: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/components/ui/attachment-lightbox', () => ({ AttachmentLightbox: () => null }));

const record = (index: number): AssetHandoverRecord => ({
  id: `bb${index}`, contract_id: 'hd', room_id: 'p1', type: 'CHECK_IN', handover_date: '2026-12-01', created_at: '2026-12-01T00:00:00Z',
  room_name: '101', building_name: 'Toà A', customer_name: `Khách ${index}`, actor_name: null, notes: null, lines: [], photos: [], voided_at: null, void_reason: null, exit_case_id: null,
});
const loaded = (count: number) => { h.query = { data: Array.from({ length: count }, (_, i) => record(i)), status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: h.refetch }; };

beforeEach(() => { vi.clearAllMocks(); loaded(2); });
afterEach(cleanup);

it('lịch sử của một món: hỏi đúng món, ghi rõ phòng và khách, đóng được, không cho huỷ biên bản', () => {
  const close = vi.fn();
  render(<AssetHandoverHistoryDialog asset={{ id: 'ts-1', name: 'Máy lạnh' }} onClose={close} />);
  expect(h.asked).toHaveBeenLastCalledWith('món', 'ts-1');
  const dialog = screen.getByRole('dialog', { name: 'Lịch sử bàn giao: Máy lạnh' });
  expect(within(dialog).getAllByText('Nhận phòng')).toHaveLength(2);
  expect(dialog.textContent).toContain('101, Toà A');
  expect(dialog.textContent).toContain('Khách 1');
  expect(within(dialog).queryByRole('button', { name: 'Huỷ biên bản' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
  expect(close).toHaveBeenCalledTimes(1);
});

it('món chưa có trong biên bản nào thì nói rõ', () => {
  loaded(0);
  render(<AssetHandoverHistoryDialog asset={{ id: 'ts-1', name: 'Máy lạnh' }} onClose={vi.fn()} />);
  expect(screen.getByText('Món này chưa có trong biên bản nào.')).toBeTruthy();
});

it('biên bản mới nhất: lọc theo toà và chỉ chỗ lập biên bản', () => {
  render(<RecentAssetHandovers buildingId="toa-a" />);
  expect(h.asked).toHaveBeenLastCalledWith('toà', 'toa-a');
  expect(screen.getByText(/mở hợp đồng của khách/)).toBeTruthy();
  expect(screen.queryByText(/biên bản gần nhất/)).toBeNull();
});

it.each([[null, 'Chọn toà nhà để xem thêm'], ['toa-a', 'xem ở trang phòng']])('danh sách bị cắt (toà %s) thì nói rõ và chỉ cách xem bản cũ hơn', (buildingId, hint) => {
  loaded(3);
  render(<RecentAssetHandovers buildingId={buildingId} />);
  expect(screen.getByText(/Chỉ hiện 3 biên bản gần nhất/).textContent).toContain(hint);
});

it('chưa đọc được thì báo lỗi kèm Tải lại, không báo là trống', async () => {
  h.query = { data: undefined, status: 'error', fetchStatus: 'idle', isLoading: false, isError: true, error: new Error('mất mạng'), refetch: h.refetch };
  render(<RoomAssetHandovers roomId="p1" />);
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được lịch sử bàn giao của phòng.');
  expect(screen.queryByText(/chưa có biên bản/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  await waitFor(() => expect(h.refetch).toHaveBeenCalled());
});

it('lịch sử của phòng ghi tên khách', () => {
  render(<RoomAssetHandovers roomId="p1" />);
  expect(h.asked).toHaveBeenLastCalledWith('phòng', 'p1');
  expect(screen.getByText(/Khách 0/)).toBeTruthy();
});
