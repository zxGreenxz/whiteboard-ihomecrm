/** Phòng và toà dựng sẵn cho test của trang link cho sale. Tên, giá và số điện thoại đều là số bịa. */
import type { Building, Room } from '../../sampleData';

export const makeRoom = (patch: Partial<Room> = {}): Room => ({
  id: 'room-101', no: 101, code: '101', buildingId: 'a', buildingName: 'Toà A', buildingArea: 'Phường Mẫu', buildingAddr: '12/3 Đường Mẫu, Phường Mẫu',
  floor: 1, type: 'Cửa sổ', price: 3.25, area: 20, status: 'free', amenities: ['Máy lạnh, giường'], availDate: null,
  imgCount: 0, phClass: '', x: 0, y: 0, w: 1, h: 1, images: [], ...patch,
});

/** Tầng và số phòng tính từ `rooms`, như dữ liệu máy chủ trả. */
export function makeBuilding(patch: Partial<Building> = {}): Building {
  const rooms = patch.rooms ?? [makeRoom()];
  const floors = [...new Set(rooms.map((room) => room.floor))].sort((a, b) => b - a);
  return {
    id: 'a', code: 'A', name: 'Toà A', area: 'Phường Mẫu', district: 'Quận Mẫu', address: '12/3 Đường Mẫu', manager: 'Quản lý A', phone: '0900000001',
    hotline: '0900000009', lift: false, policy: '', rooms,
    floors: floors.map((floor) => ({
      floor, rooms: rooms.filter((room) => room.floor === floor), fixtures: [], corridor: { x: 0, y: 0, w: 0, h: 0 }, canvasW: 0, canvasH: 0,
    })),
    freeCount: rooms.filter((room) => ['free', 'soon', 'pass'].includes(room.status)).length, total: rooms.length, ...patch,
  };
}

/** Hoa hồng ba mức như bảng hoa hồng của toà. */
export const TERMS = {
  elevator: true, water: 90_000, service: 110_000,
  tiers: [{ min_months: 3, max_months: 5, rate_percent: 30 }, { min_months: 6, max_months: 12, rate_percent: 40 }],
};
export const photosOf = (count: number): string[] => Array.from({ length: count }, (_, index) => `https://anh.test/p${index + 1}.jpg`);
