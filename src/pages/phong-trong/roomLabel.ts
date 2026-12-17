/* Nhãn và số thứ tự phòng trên trang Phòng trống.
 *
 * Trước 06/12/2026 mọi chỗ hiển thị dùng `no` = chữ số trong `name ?? code`, nên toà
 * 950NK (name «PARIS 5», code «503») hiện «5», toà 1392QT «G03» hiện «3». Nay chữ hiển
 * thị luôn là chuỗi `code || name`; `no` chỉ còn để SẮP XẾP. */

/** Chữ hiển thị của phòng: mã phòng (đã là `code || name` khi ánh xạ), thiếu thì số. */
export function roomLabel(r: { code?: string | null; no: number }): string {
  return r.code?.trim() || String(r.no);
}

const digitsOf = (value: string | null | undefined) => String(value ?? "").replace(/\D/g, "");

/** Số để sắp xếp: ưu tiên chữ số của mã phòng, rồi của tên; không có chữ số thì dùng fallback. */
export function roomSortNo(code: string | null | undefined, name: string | null | undefined, fallback: number): number {
  const digits = digitsOf(code) || digitsOf(name);
  return digits ? Number(digits) : fallback;
}
