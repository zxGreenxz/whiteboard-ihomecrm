// Ngày hiện trên một dòng của trang Thu chi. Danh sách, ô tổng và báo cáo Dòng tiền đều theo NGÀY TIỀN VÀO SỔ (cột tính sẵn
// `ngay_tien` của máy chủ); phiếu chưa vào sổ thì là ngày ghi trên phiếu.

export interface NgayPhieu { ngay_tien?: string | null; voucher_date: string | null }

const ngayGon = (iso: string): string => iso.slice(0, 10).split('-').reverse().join('/');

/** `chinh`: ngày để hiện. `ghi`: ngày ghi trên phiếu, chỉ có khi khác ngày tiền. */
export function ngayHienPhieu({ ngay_tien: tien, voucher_date: phieu }: NgayPhieu): { chinh: string; ghi: string | null } {
  const ngay = tien ?? phieu;
  if (!ngay) return { chinh: '—', ghi: null };
  return { chinh: ngayGon(ngay), ghi: tien && phieu && tien.slice(0, 10) !== phieu.slice(0, 10) ? ngayGon(phieu) : null };
}

/** Bản một dòng cho thẻ điện thoại: `20/12/2026 (ghi 05/11/2026)`. */
export const ngayMotDong = (phieu: NgayPhieu): string => {
  const { chinh, ghi } = ngayHienPhieu(phieu);
  return ghi ? `${chinh} (ghi ${ghi})` : chinh;
};
