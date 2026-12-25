// Bộ lọc TRẠNG THÁI của trang Thu chi (25/12/2026): một danh sách lựa chọn cho hàng thẻ trên trang, thanh lọc, ngăn lọc và
// chip. Phiếu chi chỉ còn Chưa chi / Đã chi, nên các lựa chọn cũ (Chờ duyệt, Đã duyệt chưa chi, Đã hoàn tác) gộp về Chưa chi.
// Bộ lọc còn lưu trong trình duyệt và đường dẫn đã gửi đi từ trước vẫn mở đúng nhờ `chuanHoaTrangThai`.

import type { IncomeExpenseFilters } from '@/hooks/income-expenses/types';
import { chuTrangThai, suyTrangThai, trangThaiPhieu, type DongPhieu, type ThuChiNut, type TrangThaiPhieu } from './hopDong';

export const CHON_TRANG_THAI = [
  { value: 'TAT_CA', label: 'Tất cả' },
  { value: 'CHUA_CHI', label: chuTrangThai('CHUA_CHI') },
  { value: 'DA_CHI', label: chuTrangThai('DA_CHI') },
  { value: 'DA_THU', label: chuTrangThai('DA_THU') },
  { value: 'DA_HUY', label: chuTrangThai('DA_HUY') },
  // Bút toán không có tiền ra vào (cấn cọc, hoa hồng trả qua lương…): đứng riêng, không lẫn vào Tất cả.
  { value: 'NOI_BO', label: 'Nội bộ' },
  // Phiếu đã chi mà máy chủ có ghi cảnh báo (vượt mức, hoa hồng do người khác chi…). Xem theo tháng thì chọn thêm khoảng ngày.
  { value: 'CANH_BAO', label: 'Có cảnh báo' },
] as const;
export type ChonTrangThai = (typeof CHON_TRANG_THAI)[number]['value'];

type LocTrangThai = Pick<IncomeExpenseFilters, 'approval_status' | 'layer'>;

/** Hai ô của bộ lọc ứng với một lựa chọn. */
export const locTheoTrangThai = (value: ChonTrangThai): Required<LocTrangThai> => ({
  approval_status: value === 'TAT_CA' || value === 'NOI_BO' ? 'ALL_ACTIVE' : value,
  layer: value === 'NOI_BO' ? 'INTERNAL' : 'CASH',
});

/** Lựa chọn đang bật của một bộ lọc. */
export const trangThaiDangLoc = ({ approval_status: status, layer }: LocTrangThai): ChonTrangThai => {
  if (status && status !== 'ALL_ACTIVE') return status;
  return layer === 'INTERNAL' ? 'NOI_BO' : 'TAT_CA';
};

/** Lựa chọn chỉ có phiếu một chiều. */
const CHI_MOT_CHIEU: Partial<Record<ChonTrangThai, 'INCOME' | 'EXPENSE'>> = { CHUA_CHI: 'EXPENSE', DA_CHI: 'EXPENSE', DA_THU: 'INCOME', CANH_BAO: 'EXPENSE' };

/**
 * Ghi một thay đổi của bộ lọc và gỡ phần ngược nhau: «Chưa chi» đi với «Phiếu thu», hay với một sổ quỹ (phiếu chưa chi chưa
 * có sổ), thì danh sách luôn trống. Thay đổi SAU CÙNG thắng: vừa chọn trạng thái thì bỏ loại phiếu, sổ; vừa chọn loại phiếu
 * hoặc sổ thì trạng thái về Tất cả.
 */
export function suaBoLoc(filters: IncomeExpenseFilters, patch: Partial<IncomeExpenseFilters>): IncomeExpenseFilters {
  const next = { ...filters, ...patch };
  const trangThai = trangThaiDangLoc(next);
  const chieu = CHI_MOT_CHIEU[trangThai];
  const nguocLoai = !!chieu && !!next.type && next.type !== chieu;
  const nguocSo = trangThai === 'CHUA_CHI' && !!next.account_id;
  if (!nguocLoai && !nguocSo) return next;
  if (!('approval_status' in patch)) return { ...next, ...locTheoTrangThai('TAT_CA') };
  return { ...next, type: nguocLoai ? null : next.type, account_id: nguocSo ? null : next.account_id };
}

/** Giá trị trạng thái của bản web trước 25/12/2026, còn nằm trong trình duyệt và trong đường dẫn của thông báo cũ. */
const CU_CHUA_CHI = new Set<unknown>(['UNAPPROVED', 'APPROVED_UNPOSTED', 'REVERSED']);

/** Đưa hai ô trạng thái về giá trị đang dùng. Giá trị lạ coi như Tất cả. */
export function chuanHoaTrangThai(status: unknown, layer: unknown): Required<LocTrangThai> {
  if (status === 'CANCELLED') return locTheoTrangThai('DA_HUY');
  const dangDung = CHON_TRANG_THAI.find(item => item.value === status)?.value;
  if (dangDung) return locTheoTrangThai(dangDung);
  if (CU_CHUA_CHI.has(status) || layer === 'PENDING') return locTheoTrangThai('CHUA_CHI');
  return locTheoTrangThai(layer === 'INTERNAL' ? 'NOI_BO' : 'TAT_CA');
}

export const chuanHoaBoLoc = (filters: IncomeExpenseFilters): IncomeExpenseFilters =>
  ({ ...filters, ...chuanHoaTrangThai(filters.approval_status, filters.layer) });

export interface ChuTrong { tieuDe: string; moTa: string }

/** Chữ của danh sách trống khi đang tìm hoặc đang lọc. Trả null khi không lọc gì: lúc đó mới đúng là chưa có phiếu. */
export function chuKhongKhop(filters: IncomeExpenseFilters, tim: string): ChuTrong | null {
  const { approval_status: _status, layer: _layer, ...khac } = filters;
  const trangThai = trangThaiDangLoc(filters);
  const dangLoc = trangThai !== 'TAT_CA' || Object.values(khac).some(o => (Array.isArray(o) ? o.length > 0 : !!o));
  if (!tim.trim() && !dangLoc) return null;
  return {
    tieuDe: 'Không thấy phiếu khớp',
    moTa: trangThai === 'DA_HUY' || trangThai === 'NOI_BO' || trangThai === 'CANH_BAO'
      ? 'Thử đổi chữ tìm hoặc bỏ bớt bộ lọc.'
      : 'Phiếu đã huỷ và phiếu nội bộ nằm ở tab riêng: Đã huỷ, Nội bộ.',
  };
}

/** Trạng thái của phiếu tổng theo các phiếu con: còn phiếu chưa chi thì cả phiếu tổng là Chưa chi. */
export function trangThaiPhieuTong(con: readonly (DongPhieu & { id?: string })[], nut?: Record<string, ThuChiNut>): TrangThaiPhieu {
  const co = new Set(con.map(row => trangThaiPhieu(row, nut?.[row.id ?? ''])));
  return (['CHUA_CHI', 'CHO_THU', 'DA_CHI', 'DA_THU', 'GHI_NHAN'] as const).find(state => co.has(state)) ?? 'DA_HUY';
}

/**
 * Phiếu tổng có mặt ở lựa chọn đang lọc: có phiếu con ở đúng trạng thái đó; Đã huỷ là mọi phiếu con đã huỷ. `co_canh_bao` chỉ
 * được đọc về khi đang lọc Có cảnh báo.
 */
export function phieuTongKhop(con: readonly (DongPhieu & { co_canh_bao?: boolean })[], filters: LocTrangThai): boolean {
  const chon = trangThaiDangLoc(filters);
  if (chon === 'CANH_BAO') return con.some(row => row.co_canh_bao);
  const state = trangThaiPhieuTong(con);
  if (chon === 'DA_HUY') return state === 'DA_HUY';
  if (chon === 'TAT_CA') return filters.approval_status == null || state !== 'DA_HUY';
  const can: TrangThaiPhieu = chon === 'NOI_BO' ? 'GHI_NHAN' : chon;
  return con.some(row => suyTrangThai(row) === can);
}
