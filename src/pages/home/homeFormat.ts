// Định dạng dùng chung của trang chủ di động (thẻ hero và bảng kết quả tìm).

/** Rút gọn tiền: 18.4tr · 84.5tr · 1.2 tỷ (đồng bộ style Space Mono của Thu tiền). Số < 1.000 để nguyên. */
export const fmtShort = (n: number): string => {
  const x = Number(n) || 0;
  const v = Math.abs(x);
  if (v >= 1_000_000_000) return (x / 1_000_000_000).toFixed(1).replace(/\.0$/, "") + " tỷ";
  if (v >= 1_000_000) return (x / 1_000_000).toFixed(1).replace(/\.0$/, "") + "tr";
  if (v >= 1_000) return Math.round(x / 1_000) + "k";
  return String(x);
};

/** «2026-11» ⇒ «11/2026»; chuỗi lạ trả nguyên, rỗng trả null. */
export const fmtBillingMonth = (month: string | null | undefined): string | null => {
  if (!month) return null;
  const [year, mo] = month.split("-");
  if (!year || !mo) return month;
  const monthNumber = Number.parseInt(mo, 10);
  return Number.isFinite(monthNumber) ? `${monthNumber}/${year}` : month;
};

/** Nhãn chỗ ở «toà - phòng» như trang Hoá đơn («44TL - 101»); thiếu một vế thì chỉ hiện vế còn lại. */
export const placeLabel = (building: string | null | undefined, room: string | null | undefined): string => {
  const b = building?.trim() ?? "";
  const r = room?.trim() ?? "";
  if (b !== "" && r !== "") return `${b} - ${r}`;
  return r !== "" ? r : b;
};
