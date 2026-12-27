// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RoomsPage from './RoomsPage';

const ready = (data: unknown[] = []) => ({ data, status: 'success', fetchStatus: 'idle' });
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: { rooms: { edit: true } } }) }));
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => false }));
vi.mock('@/hooks/useAreas', () => ({ useAreas: () => ready() }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ready() }));
vi.mock('@/hooks/useFloors', () => ({ useFloors: () => ready() }));
vi.mock('@/hooks/useRoomsWithContracts', () => ({ useRoomsWithActiveContracts: () => ready() }));
vi.mock('@/hooks/useRooms', () => ({
  useUpdateRoomStatus: () => ({}),
  useRooms: () => ready([{ id: 'r', name: 'Demo', floor: 1, building_id: 'b', status: 'AVAILABLE' }]),
}));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/rooms/RoomTurnoverQueue', () => ({ RoomTurnoverQueue: () => null }));
vi.mock('@/components/rooms/RoomListTable', () => ({ default: () => <span>Phòng phù hợp</span> }));
vi.mock('@/components/rooms/RoomFormDialog', () => ({ default: () => null }));
vi.mock('@/components/rooms/DeleteRoomDialog', () => ({ DeleteRoomDialog: () => null }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

function openRooms(previous: string, path = '/apartments?building_id=b') {
  sessionStorage.setItem('flt:rooms:buildingIds', JSON.stringify([previous]));
  sessionStorage.setItem('flt:rooms:floor', '"5"');
  sessionStorage.setItem('flt:rooms:search', '"Dem"');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}><RoomsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

it('chuyển tòa qua liên kết thì bỏ tầng cũ và giữ từ khóa', () => {
  openRooms('a');
  expect(screen.getByText('Phòng phù hợp')).toBeTruthy();
  expect(screen.getByDisplayValue('Dem')).toBeTruthy();
});

it.each(['/apartments?building_id=b', '/apartments'])('giữ tầng khi tải lại %s', (path) => {
  openRooms('b', path);
  expect(screen.getByText('Không tìm thấy căn hộ nào')).toBeTruthy();
  expect(sessionStorage.getItem('flt:rooms:floor')).toBe('"5"');
});

it('nút tìm kiếm đưa tiêu điểm về ô lọc phòng', () => {
  openRooms('b');
  fireEvent.click(screen.getByTitle('Tìm kiếm'));
  expect(document.activeElement).toBe(screen.getByDisplayValue('Dem'));
});
