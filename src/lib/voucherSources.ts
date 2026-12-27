// Bảng quyết định DUY NHẤT cho phiếu thu chi máy-sinh (income_expenses.system_source).
// Quy ước "nguồn.hành_động" — backfill & danh sách giá trị: migration 20260704110000.
//
// - label: nhãn hiển thị thay cho việc đọc/parse tên phiếu tự do.
// - group: nhóm dùng cho bộ lọc "Nhóm" trang Thu chi (thay income_expense_types.category
//   vốn đa số NULL).
// - internal: true = bút toán nội bộ THEO BẢN CHẤT (không có tiền thật di chuyển
//   ra/vào hệ thống) — cặp cấn cọc, backfill, điều chỉnh. Trang Thu chi KHÔNG dùng
//   cờ này: phiếu là nội bộ hay không do SỔ ẢO quyết (laPhieuNoiBo, cột phieu_noi_bo).
//   handover.transfer KHÔNG internal: tiền mặt thật di chuyển giữa hai két.

import { suyTrangThai, type DongPhieu } from "./thuChi/hopDong";

export interface VoucherSourceMeta {
  label: string;
  group:
    | "Hợp đồng"
    | "Hoá đơn"
    | "Cọc"
    | "Thanh lý"
    | "Bàn giao"
    | "Chia lợi nhuận"
    | "Lương"
    | "Vận hành"
    | "Điều chỉnh";
  internal?: boolean;
}

export const VOUCHER_SOURCES: Record<string, VoucherSourceMeta> = {
  "invoice.payment": { label: "Thu tiền hoá đơn", group: "Hoá đơn" },
  "invoice.collection.v5": { label: "Thu tiền hoá đơn", group: "Hoá đơn" },
  "invoice.collection.reverse.v5": { label: "Hoàn tác thu tiền hoá đơn", group: "Hoá đơn" },
  "invoice.refund": { label: "Hoàn tiền hoá đơn", group: "Hoá đơn" },
  "customer_credit.refund": { label: "Trả lại tiền dư cho khách", group: "Hoá đơn" },
  "customer_credit.recognition": { label: "Tiền dư trừ vào hoá đơn", group: "Hoá đơn", internal: true },
  "contract.deposit": { label: "Thu cọc hợp đồng", group: "Cọc" },
  "contract.create.v2": { label: "Thu cọc hợp đồng", group: "Cọc" },
  "exit.support_out": { label: "Chuyển cọc đi", group: "Cọc" },
  "exit.support_in": { label: "Nhận chuyển cọc", group: "Cọc" },
  "deposit.reservation": { label: "Cọc giữ chỗ", group: "Cọc" },
  "reservation.forfeit_offset": { label: "Giảm cọc bỏ giữ chỗ (nội bộ)", group: "Cọc", internal: true },
  "reservation.forfeit_revenue": { label: "Doanh thu bỏ cọc giữ chỗ", group: "Cọc", internal: true },
  "reservation.refund": { label: "Hoàn cọc giữ chỗ", group: "Cọc" },
  "contract.commission": { label: "Hoa hồng/thưởng sale", group: "Hợp đồng" },

  "termination.offset": { label: "Cấn cọc thanh lý (nội bộ)", group: "Thanh lý", internal: true },
  "termination.revenue": { label: "Doanh thu thanh lý (cấn cọc)", group: "Thanh lý", internal: true },
  "termination.forfeit_offset": { label: "Cấn cọc bỏ cọc (nội bộ)", group: "Thanh lý", internal: true },
  "termination.forfeit_revenue": { label: "Doanh thu bỏ cọc (cấn cọc)", group: "Thanh lý", internal: true },
  "termination.rent_refund_offset": { label: "Hoàn tiền phòng cấn công nợ (nội bộ)", group: "Thanh lý", internal: true },
  "termination.rent_refund_revenue": { label: "Doanh thu thanh lý (khoản hoàn cấn nợ)", group: "Thanh lý", internal: true },
  "termination.refund": { label: "Hoàn khách thanh lý (tiền thật)", group: "Thanh lý" },
  "termination.extra_receipt": { label: "Khách trả thêm khi thanh lý", group: "Thanh lý" },

  "handover.transfer": { label: "Bàn giao tiền mặt", group: "Bàn giao" },
  // Một lần bấm Chuyển tiền, hai phiếu cùng correlation_id. KHÔNG internal: tiền thật ra vào từng sổ, phiếu phải hiện để còn Huỷ.
  "cashbook.transfer": { label: "Chuyển tiền giữa hai sổ", group: "Bàn giao" },
  "backfill.initial_deposit": { label: "Ghi nhận cọc ban đầu (bút toán)", group: "Cọc", internal: true },

  "profit.distribution": { label: "Chia lợi nhuận cổ đông", group: "Chia lợi nhuận" },
  // Sổ tổng lợi nhuận (Đợt 1, 11/2026): phiếu lập bằng shareholder_profit_advance_v1 (tạm ứng) /
  // shareholder_profit_settle_v1 (phiếu tiền của một lần chốt) / lệnh nhập tay cũ / manager_salary_payout_v1
  // khi sổ tổng chạy thật. Tiền THẬT rời sổ quỹ ⇒ KHÔNG internal; thiếu
  // dòng ở đây thì Thu chi gọi nhầm là "Nhập tay" và lọc nhóm không thấy.
  "profit.ledger_payout": { label: "Chia lợi nhuận cổ đông", group: "Chia lợi nhuận" },
  "profit.house_pool_return": { label: "Hoàn quỹ chung cho người góp", group: "Chia lợi nhuận" },
  "salary.staff": { label: "Lương nhân viên", group: "Lương" },
  "salary.manager": { label: "Lương điều hành", group: "Lương" },
  "profit.manager_salary": { label: "Lương điều hành", group: "Lương" },
  "utility.bill": { label: "Đóng điện/nước NCC", group: "Vận hành" },
  "fixed_fee": { label: "Đóng phí theo kỳ", group: "Vận hành" },

  "adjustment.opening_balance": { label: "Điều chỉnh số dư đầu kỳ", group: "Điều chỉnh", internal: true },
  "adjustment.close_coc": { label: "Khoá sổ CỌC ảo (bút toán)", group: "Điều chỉnh", internal: true },
  // confirm_cashbook_closing_v1 lập phiếu này khi số đếm lệch số sổ. internal từ 25/12/2026: chỉ kéo số dư về số thật chứ
  // không phải khoản thu hay chi, nên ngoài tổng Thu, tổng Chi và lợi nhuận; vẫn hiện trong lịch sử sổ.
  "cashbook.closing.diff": { label: "Chênh lệch kiểm quỹ khi chốt sổ", group: "Điều chỉnh", internal: true },
};

/** Nhãn nguồn phiếu; null/không rõ → "Nhập tay". */
export const voucherSourceLabel = (src?: string | null): string =>
  (src && VOUCHER_SOURCES[src]?.label) || "Nhập tay";

/** Nhóm lọc của phiếu; null → "Nhập tay". */
export const voucherSourceGroup = (src?: string | null): string =>
  (src && VOUCHER_SOURCES[src]?.group) || "Nhập tay";

/** Danh sách nhóm cho dropdown lọc "Nhóm" (theo thứ tự nghiệp vụ). */
export const VOUCHER_GROUPS: string[] = [
  "Hoá đơn",
  "Cọc",
  "Hợp đồng",
  "Thanh lý",
  "Bàn giao",
  "Lương",
  "Chia lợi nhuận",
  "Vận hành",
  "Điều chỉnh",
  "Nhập tay",
];

/** Bút toán nội bộ theo bản chất nguồn (fallback khi chưa suy được từ sổ). */
export const isInternalSource = (src?: string | null): boolean =>
  !!(src && VOUCHER_SOURCES[src]?.internal);

/** Phiếu kéo số dư sổ về số đếm thật khi chốt sổ: nằm trên sổ thật, hiện trong danh sách, nhưng ngoài mọi tổng thu chi. */
export const NGUON_CHENH_LECH_CHOT_SO = "cashbook.closing.diff";

/** Tiền chuyển từ sổ này sang sổ kia: gộp mọi sổ thì không phải thu hay chi; xem riêng một sổ thì là tiền ra vào của sổ đó. */
export const NGUON_CHUYEN_SO = "cashbook.transfer";

/** Nguồn không cộng vào tổng Thu, Chi khi gộp mọi sổ. */
export const NGUON_NGOAI_TONG: string[] = [
  ...Object.entries(VOUCHER_SOURCES).filter(([, m]) => m.internal).map(([k]) => k),
  NGUON_CHUYEN_SO,
];

/** Phiếu không nằm trong tổng Thu, Chi: hiện màu trung tính, không dấu cộng trừ. */
export const laPhieuNoiBo = (v: DongPhieu & { system_source?: string | null }): boolean =>
  suyTrangThai(v) === "GHI_NHAN" || v.account_is_virtual === true || v.system_source === NGUON_CHENH_LECH_CHOT_SO;
