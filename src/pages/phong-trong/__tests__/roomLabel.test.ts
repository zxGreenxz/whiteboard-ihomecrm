// Số phòng hiển thị = mã phòng (code || name); `no` chỉ để sắp xếp. Bộ lọc «Khu vực» chỉ theo
// quận của toà — không bao giờ lấy tên cụm quản lý nội bộ (payload.areas) hay phường.
import { describe, expect, it, vi } from 'vitest';
import { mapPayloadToBuildings, parseRoomSalePayload, type RpcPayload } from '../supabaseData';
import { roomLabel, roomSortNo } from '../roomLabel';
import { buildRoomListTable } from '../roomListTable';
import { buildShareText } from '../shareText';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: path } }) }) } } }));

const baseRoom = { code: null, area: 20, rent_price: 4_000_000, max_occupants: 2, amenities: [], images: [], description: null,
  status_public: 'free' as const, avail_date: null, sale_state: 'READY' as const, sale_today: '2026-12-06', expected_ready_on: null };
const tower = { code: null, ward: 'Phường 3', address: null, total_floors: 5 };

describe('roomLabel / roomSortNo', () => {
  it('nhãn là mã phòng nguyên chuỗi, không rút chữ số', () => {
    expect(roomLabel({ code: '503', no: 5 })).toBe('503');
    expect(roomLabel({ code: 'G03', no: 3 })).toBe('G03');
    expect(roomLabel({ code: '  ', no: 7 })).toBe('7');
    expect(roomLabel({ code: null, no: 12 })).toBe('12');
  });
  it('sắp xếp: chữ số của mã trước, rồi của tên, rồi fallback', () => {
    expect(roomSortNo('503', 'PARIS 5', 1)).toBe(503);
    expect(roomSortNo(null, 'G03', 1)).toBe(3);
    expect(roomSortNo(null, 'Penthouse', 901)).toBe(901);
  });
});

describe('ánh xạ payload RPC → phòng và Khu vực', () => {
  const payload: RpcPayload = {
    areas: [{ id: 'cum-joey', name: 'JOEY' }, { id: 'cum-huy', name: 'HUY' }],
    buildings: [
      { ...tower, id: 'nk', name: '950NK', district: 'Quận 12', area_ids: ['cum-joey'] },
      { ...tower, id: 'qt', name: '1392QT', district: null, area_ids: ['cum-joey', 'cum-huy'] },
      { ...tower, id: 'tl', name: '44TL', district: '   ', area_ids: [] },
    ],
    rooms: [
      { ...baseRoom, id: 'r1', building_id: 'nk', floor: 5, name: 'PARIS 5', code: '503' },
      { ...baseRoom, id: 'r2', building_id: 'qt', floor: 0, name: 'G03' },
      { ...baseRoom, id: 'r3', building_id: 'tl', floor: 1, name: '101' },
    ],
  };
  const buildings = mapPayloadToBuildings(parseRoomSalePayload(payload));
  const byName = (name: string) => buildings.find((b) => b.name === name)!;

  it('district trống hoặc chỉ khoảng trắng → «Khác», không bao giờ ra tên cụm hay phường', () => {
    expect(byName('950NK').district).toBe('Quận 12');
    expect(byName('1392QT').district).toBe('Khác');
    expect(byName('44TL').district).toBe('Khác');
    for (const b of buildings) {
      expect(['JOEY', 'HUY', 'Phường 3']).not.toContain(b.district);
      expect(['JOEY', 'HUY', 'Phường 3']).not.toContain(b.rooms[0].buildingArea);
    }
  });

  it('payload không có areas / area_ids (máy chủ bỏ trả) vẫn hợp lệ', () => {
    const lean = { ...payload, areas: undefined, buildings: payload.buildings.map(({ area_ids: _drop, ...b }) => b) };
    expect(() => parseRoomSalePayload(lean)).not.toThrow();
    expect(mapPayloadToBuildings(parseRoomSalePayload(lean)).map((b) => b.district)).toEqual(['Quận 12', 'Khác', 'Khác']);
  });

  it('số phòng hiển thị theo mã: «PARIS 5» mã «503» → «503», sắp theo 503; «G03» → «G03»', () => {
    const paris = byName('950NK').rooms[0];
    expect(roomLabel(paris)).toBe('503');
    expect(paris.no).toBe(503);
    const g03 = byName('1392QT').rooms[0];
    expect(roomLabel(g03)).toBe('G03');
    expect(buildShareText(paris)).toContain('Phòng 503');
    expect(buildShareText(g03)).toContain('Phòng G03');
  });

  it('bảng/ảnh «Danh sách phòng trống» in đúng mã phòng', () => {
    const printed = JSON.stringify(buildRoomListTable([byName('950NK'), byName('1392QT')]));
    expect(printed).toContain('503');
    expect(printed).toContain('G03');
  });
});
