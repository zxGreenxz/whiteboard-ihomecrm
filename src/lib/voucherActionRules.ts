// Luật hiện các nút KHÔNG đụng tiền của một phiếu thu chi: Sửa, Bổ sung, Khôi phục, Bản sao, Đã kiểm, Dừng lặp. Dùng chung cho
// dòng danh sách và hai hộp chi tiết, để một phiếu ở đâu cũng có cùng bộ nút. Chi, Hoàn tác, Huỷ và Sửa phiếu đã vào sổ do
// máy chủ trả lời từng phiếu (`thu_chi_thao_tac_v1`, xem src/lib/thuChi/nutPhieu.ts và suaPhieu.ts), không suy ở đây.
//
// Chỉ là lớp hiển thị, máy chủ luôn là chốt cuối. Phiếu lập theo sổ tổng lợi nhuận chưa vào sổ thì không sửa, đã huỷ thì
// không khôi phục, không tạo bản sao được: muốn đổi thì huỷ rồi lập lại ở trang chia lợi nhuận.
import type { IncomeExpenseWithRelations } from "@/hooks/income-expenses/types";
import { voucherEditAction } from "@/lib/incomeExpenseRevision";
import { canUse, type PermsLike } from "@/lib/permissionCheck";
import { isProfitLedgerVoucher } from "@/lib/profitLedger/vouchers";
import type { ThuChiNut } from "@/lib/thuChi/hopDong";
import { nutSuaDaVaoSo } from "@/lib/thuChi/suaPhieu";
import { canShowAnnotateAction } from "@/lib/voucherAnnotate";

/** Phiếu không gắn toà: chỉ quyền cấp công ty mới tính. */
export const NO_BUILDING = "__no_building__";

export interface VoucherActionViewer {
  perms: PermsLike;
  /** public.is_admin(), hiện là super admin. */
  isAdmin: boolean;
  isSuperAdmin: boolean;
  isCompanyOwner: boolean;
  currentUserId: string | null;
}

export interface VoucherActionAvailability {
  /** `disabled`: nút mờ, `title` là lý do của máy chủ. */
  edit: { show: boolean; title: string; disabled?: boolean };
  annotate: boolean;
  restore: boolean;
  copy: boolean;
  verify: boolean;
  stopRecurring: boolean;
}

type ActionVoucher = Pick<
  IncomeExpenseWithRelations,
  | "type" | "approval_status" | "posting_status" | "system_source" | "building_id" | "user_id"
  | "repeat_cycle" | "repeat_parent_id" | "invoice_id" | "shareholder_id"
  | "cancellation_kind" | "salary_staff_id" | "handover_transfer_id"
> & { deleted_at?: string | null };

/** Phiếu do luồng xử lý cọc giữ chỗ lập: nội dung sửa ở luồng Đặt cọc. */
export const isReservationLeg = (v: Pick<IncomeExpenseWithRelations, "system_source">): boolean =>
  v.system_source?.startsWith("reservation.") ?? false;

/**
 * Chi khi có thể chính mình là người nhận: máy chủ chỉ cho khi người chi có quyền chi lợi nhuận ở cấp CẢ CÔNG TY. Hộp chốt
 * chi lợi nhuận không biết người bấm có phải người nhận, nên chỉ chào nút Chi khi quyền phủ cả công ty.
 */
export function payoutPostAllowedAsPayee(perms: PermsLike, right: "distribute" | "pay_manager"): boolean {
  if (!perms || typeof perms !== "object") return false;
  if ((perms as { __superadmin?: unknown }).__superadmin === true) return true;
  const raw = (perms as Record<string, Record<string, unknown> | undefined>).shareholder_profit?.[right];
  return !!raw && typeof raw === "object" && (raw as { org_wide?: unknown }).org_wide === true;
}

/**
 * Phiếu đã huỷ mà `restore_income_expense` còn nhận. Phiếu đã chi rồi mới huỷ thì tiền đã đảo về sổ, huỷ là dứt; phiếu của
 * bảng lương, phiên bàn giao, kỳ chia lợi nhuận, hoàn cọc giữ chỗ thì lập lại từ trang đó.
 */
const khoiPhucDuoc = (v: ActionVoucher): boolean =>
  v.cancellation_kind !== "CANCELLED_AFTER_POSTING" && !v.salary_staff_id && !v.handover_transfer_id
  && !v.system_source?.startsWith("profit.") && v.system_source !== "reservation.refund"
  && v.system_source !== "customer_credit.recognition" && v.system_source !== "customer_credit.refund"
  && v.system_source !== "termination.forfeit_offset" && v.system_source !== "termination.forfeit_revenue";

export function voucherActionAvailability(v: ActionVoucher, viewer: VoucherActionViewer, nut?: ThuChiNut): VoucherActionAvailability {
  const isCancelled = v.approval_status === "CANCELLED";
  const theoSoTong = isProfitLedgerVoucher(v.system_source);
  const canEdit = canUse(viewer.perms, "income_expenses", "edit", v.building_id ?? NO_BUILDING);
  const chuaVaoSo = theoSoTong || isReservationLeg(v)
    ? { show: false, title: "" }
    : voucherEditAction(v, { isAdmin: viewer.isAdmin, isCompanyOwner: viewer.isCompanyOwner });
  return {
    edit: chuaVaoSo.show ? chuaVaoSo : nutSuaDaVaoSo(nut),
    annotate: canShowAnnotateAction({
      hasHandler: true,
      isUnapproved: v.approval_status === "UNAPPROVED",
      isAdmin: viewer.isAdmin,
      isCreator: !!viewer.currentUserId && v.user_id === viewer.currentUserId,
      canEdit,
    }),
    restore: isCancelled && viewer.isSuperAdmin && khoiPhucDuoc(v),
    // Bản sao chỉ lập lại một phiếu; chuyển tiền thì bấm Chuyển tiền lần nữa.
    copy: isCancelled && !theoSoTong && v.system_source !== "cashbook.transfer",
    verify: !isCancelled,
    stopRecurring: !!v.repeat_cycle && v.repeat_cycle !== "NONE" && !v.repeat_parent_id && !isCancelled && !theoSoTong && canEdit,
  };
}
