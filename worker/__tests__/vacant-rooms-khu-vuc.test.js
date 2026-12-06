// Worker Zalo đổ payload phòng trống giống web Đợt 1 (06/12/2026): Khu vực chỉ lấy quận của
// toà (trống → «Khác», không lùi tên cụm quản lý hay phường); phòng sắp theo chữ số của MÃ.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/ctx.js', () => ({ sb: null, log: () => {}, SUPABASE_URL: 'https://test.invalid' }));
const { mapPayloadSangToa } = await import('../lib/vacant-rooms.js');
const { buildRoomListTable } = await import('../lib/room-list-table.js');

const payload = {
  areas: [{ id: 'a-joey', name: 'JOEY' }, { id: 'a-huy', name: 'HUY' }],
  buildings: [
    { id: 'b1', name: '65NTG', district: null, ward: 'Phường 7', area_ids: ['a-joey'] },
    { id: 'b2', name: '102LVT', district: '  Quận Gò Vấp ', ward: 'Phường 5', area_ids: ['a-huy'] },
    { id: 'b3', name: '950NK', district: '', ward: 'Phường 1', area_ids: [] },
  ],
  rooms: [
    { id: 'r1', building_id: 'b3', code: '503', name: 'PARIS 5', floor: 5, status_public: 'free', rent_price: 4_000_000 },
    { id: 'r2', building_id: 'b3', code: '502', name: 'PARIS 9', floor: 5, status_public: 'free', rent_price: 4_000_000 },
    { id: 'r3', building_id: 'b3', code: null, name: 'G03', floor: 1, status_public: 'free', rent_price: 3_500_000 },
  ],
};

describe('mapPayloadSangToa — Khu vực và số phòng', () => {
  const buildings = mapPayloadSangToa(payload);

  it('không bao giờ lấy tên cụm quản lý hay phường làm quận', () => {
    expect(buildings.map((b) => b.district)).toEqual(['Khác', 'Quận Gò Vấp', 'Khác']);
    expect(buildings.map((b) => b.area)).toEqual(['Khác', 'Quận Gò Vấp', 'Khác']);
    const shown = JSON.stringify(buildings);
    expect(shown).not.toContain('JOEY');
    expect(shown).not.toContain('Phường 7');
  });

  it('số sắp xếp lấy chữ số của mã phòng trước, tên chỉ khi thiếu mã', () => {
    const rooms = buildings[2].rooms;
    expect(rooms.map((r) => [r.code, r.no])).toEqual([['503', 503], ['502', 502], ['G03', 3]]);
  });

  it('bảng ảnh xếp phòng trong tầng theo mã (502 trước 503), không theo tên PARIS 5/9', () => {
    const table = buildRoomListTable([buildings[2]]);
    // Bản cũ lấy chữ số của tên: PARIS 5 (503) đứng trước PARIS 9 (502).
    expect(table.groups[0].rows.map((r) => r.code)).toEqual(['502', '503', 'G03']);
  });
});
