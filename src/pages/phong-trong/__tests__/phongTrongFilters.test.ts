// Bộ lọc Khu vực / Toà nhà / Khoảng giá (phongTrongFilters.ts): đổi khu không nhảy toà, số trống theo dải giá,
// scrollLeft đưa chip đang chọn vào giữa thanh cuộn ngang.
import { describe, expect, it } from 'vitest';
import type { Room } from '../sampleData';
import { OVERVIEW, centerScrollLeft, nextPropIdForDistrict, offerableInBand, overviewCounts } from '../phongTrongFilters';

const room = (status: Room['status'], price: number) => ({ status, price }) as Room;
const towers = [
  { id: '403PVB', district: 'Quận Gò Vấp' },
  { id: '102LVT', district: 'Quận Gò Vấp' },
  { id: '950NK', district: 'Quận 12' },
];

describe('đổi Khu vực (pickDistrict)', () => {
  it('toà đang xem vẫn thuộc khu mới → giữ toà', () => {
    expect(nextPropIdForDistrict('Quận Gò Vấp', '403PVB', towers)).toBe('403PVB');
  });
  it('chọn «Tất cả» → giữ toà đang xem (bản cũ nhảy về toà đầu tiên)', () => {
    expect(nextPropIdForDistrict('all', '403PVB', towers)).toBe('403PVB');
    expect(nextPropIdForDistrict('all', '950NK', towers)).toBe('950NK');
  });
  it('toà không thuộc khu mới → về «Tổng hợp», không nhảy sang toà khác', () => {
    expect(nextPropIdForDistrict('Quận 12', '403PVB', towers)).toBe(OVERVIEW);
  });
  it('đang ở «Tổng hợp» thì giữ «Tổng hợp»; toà đã biến mất → «Tổng hợp»', () => {
    expect(nextPropIdForDistrict('Quận 12', OVERVIEW, towers)).toBe(OVERVIEW);
    expect(nextPropIdForDistrict('all', 'TOA-DA-XOA', towers)).toBe(OVERVIEW);
  });
});

describe('số phòng trống theo dải giá đang chọn', () => {
  const under5 = (p: number) => p < 5_000_000;
  const all = () => true;
  const a = { rooms: [room('free', 4_000_000), room('soon', 6_000_000), room('pass', 3_500_000), room('rented', 3_000_000), room('locked', 4_000_000)] };
  const b = { rooms: [room('free', 7_000_000), room('soon', 8_000_000)] };

  it('chỉ đếm phòng chào được (trống, sắp trống, khách pass) nằm trong dải giá', () => {
    expect(offerableInBand(a, all)).toBe(3);
    expect(offerableInBand(a, under5)).toBe(2);
    expect(offerableInBand(b, under5)).toBe(0);
  });
  it('chip «Tổng hợp»: số toà còn phòng hợp dải giá và tổng số phòng hợp dải giá', () => {
    expect(overviewCounts([a, b], all)).toEqual({ towers: 2, rooms: 5 });
    expect(overviewCounts([a, b], under5)).toEqual({ towers: 1, rooms: 2 });
    expect(overviewCounts([], all)).toEqual({ towers: 0, rooms: 0 });
  });
});

describe('scrollLeft đưa chip đang chọn vào giữa thanh', () => {
  it('chip giữa nội dung → căn giữa', () => {
    expect(centerScrollLeft({ chipLeft: 600, chipWidth: 100, viewWidth: 300, scrollWidth: 1500 })).toBe(500);
  });
  it('kẹp ở mép trái và mép phải', () => {
    expect(centerScrollLeft({ chipLeft: 20, chipWidth: 80, viewWidth: 300, scrollWidth: 1500 })).toBe(0);
    expect(centerScrollLeft({ chipLeft: 1450, chipWidth: 50, viewWidth: 300, scrollWidth: 1500 })).toBe(1200);
  });
  it('thanh không tràn → 0; làm tròn số lẻ', () => {
    expect(centerScrollLeft({ chipLeft: 120, chipWidth: 60, viewWidth: 360, scrollWidth: 300 })).toBe(0);
    expect(centerScrollLeft({ chipLeft: 401, chipWidth: 75, viewWidth: 360, scrollWidth: 1000 })).toBe(259);
  });
});
