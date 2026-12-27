// Bộ lọc Khu vực / Toà nhà (phongTrongFilters.ts): đổi khu không nhảy toà,
// scrollLeft đưa chip đang chọn vào giữa thanh cuộn ngang.
import { describe, expect, it } from 'vitest';
import { OVERVIEW, centerScrollLeft, nextPropIdForDistrict } from '../phongTrongFilters';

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
