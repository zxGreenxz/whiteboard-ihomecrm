/* Bộ lọc Khu vực / Toà nhà / Khoảng giá của trang Phòng trống — phần THUẦN. */
import type { Building } from "./sampleData";

/** Giá trị đặc biệt cho chip "Tổng hợp" trong hàng chọn tòa nhà (xem tất cả tòa). */
export const OVERVIEW = "__overview__";

/**
 * Đổi Khu vực: toà đang xem vẫn thuộc khu mới (hoặc chọn "Tất cả") thì GIỮ; không thuộc thì
 * về "Tổng hợp" của khu đó. Đang ở "Tổng hợp" thì giữ "Tổng hợp".
 * (Bản cũ nhảy về toà đầu tiên — đang xem 403PVB bấm «Tất cả» thành 102LVT.)
 */
export function nextPropIdForDistrict(district: string, propId: string, buildings: Pick<Building, "id" | "district">[]): string {
  if (propId === OVERVIEW) return OVERVIEW;
  const current = buildings.find((b) => b.id === propId);
  if (current && (district === "all" || current.district === district)) return propId;
  return OVERVIEW;
}

/**
 * scrollLeft để chip nằm giữa thanh cuộn ngang, kẹp trong [0, scrollWidth - viewWidth].
 * `chipLeft` tính trong hệ toạ độ NỘI DUNG của thanh (đã cộng scrollLeft hiện tại).
 */
export function centerScrollLeft(m: { chipLeft: number; chipWidth: number; viewWidth: number; scrollWidth: number }): number {
  const max = Math.max(0, m.scrollWidth - m.viewWidth);
  const target = m.chipLeft + m.chipWidth / 2 - m.viewWidth / 2;
  return Math.round(Math.min(max, Math.max(0, target)));
}
