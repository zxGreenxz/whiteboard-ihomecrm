/* Bộ lọc Khu vực / Toà nhà / Khoảng giá của trang Phòng trống — phần THUẦN. */
import type { Building, Room } from "./sampleData";

/** Giá trị đặc biệt cho chip "Tổng hợp" trong hàng chọn tòa nhà (xem tất cả tòa). */
export const OVERVIEW = "__overview__";

/** Phòng chào khách được: trống sẵn, sắp trống, khách pass (đúng định nghĩa freeCount). */
export const isOfferable = (r: Pick<Room, "status">) => r.status === "free" || r.status === "soon" || r.status === "pass";

/** Số phòng chào được của toà nằm trong dải giá đang chọn. */
export function offerableInBand(b: Pick<Building, "rooms">, bandTest: (price: number) => boolean): number {
  return b.rooms.filter((r) => isOfferable(r) && bandTest(r.price)).length;
}

/** Chip "Tổng hợp": số toà còn phòng phù hợp dải giá và tổng số phòng phù hợp. */
export function overviewCounts(buildings: Pick<Building, "rooms">[], bandTest: (price: number) => boolean) {
  let towers = 0;
  let rooms = 0;
  for (const b of buildings) {
    const n = offerableInBand(b, bandTest);
    if (n > 0) towers++;
    rooms += n;
  }
  return { towers, rooms };
}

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
