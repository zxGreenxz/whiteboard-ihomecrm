// Cách trả một phiếu hoa hồng của NHÂN VIÊN HƯỞNG LƯƠNG: qua lương (phiếu sang sổ ảo "Hoa hồng QL chờ trả
// lương") hoặc chi từ sổ quỹ. Trước 22/12/2026 app không hỏi: duyệt xong bảng lương tự coi là đã chi từ sổ, dù
// sổ quỹ chưa ghi đồng nào. Nay lập / duyệt phiếu phải chọn rõ một trong hai (chủ chốt 22/12/2026).
import { isCommissionVoucher, type CommissionVoucherLike } from '@/lib/commissionIntervention';
import { isNonCashVoucher } from '@/lib/financeV2VoucherState';
import { salaryNameIndex } from '@/lib/managerSalary';
import type { SettlementRow } from '@/lib/contractSettlement';

export type CommissionPayRoute = 'PAYROLL' | 'CASHBOOK';

export interface PayrollStaff {
  staffId: string;
  displayName: string;
  alias: string | null;
}

/** Lý do tự gửi khi người dùng chọn "Trả qua lương" — máy chủ đòi lý do cho mọi lượt gán quản lý. */
export const COMMISSION_PAYROLL_REASON = 'Chọn trả hoa hồng qua lương khi duyệt phiếu.';
export const COMMISSION_PAY_ROUTE_REQUIRED = 'Chọn trả qua lương hay chi từ sổ quỹ.';
/** Bảng lương chưa đọc được phiếu có hỗ trợ tiền nhà đã chi từ sổ quỹ (chặn cả tháng) ⇒ chỉ cho trả qua lương. */
export const COMMISSION_SUPPORT_PAYROLL_ONLY = 'Hoa hồng có hỗ trợ tiền nhà của nhân viên hưởng lương chỉ trả qua lương.';

export interface CommissionPayVoucher extends CommissionVoucherLike {
  organization_id?: string | null;
  approval_status: string;
  posting_status?: string | null;
  posting_mode?: string | null;
}

/**
 * Người nhận trên phiếu là nhân viên hưởng lương nào. Cùng luật khớp tên với bảng lương (biệt danh / tên gọi), thêm
 * họ tên đầy đủ — lệch luật thì bảng lương tính vào thu nhập mà lúc duyệt app không hỏi.
 */
export function payrollStaffByName(
  staff: readonly PayrollStaff[] | null | undefined,
  ...names: (string | null | undefined)[]
): PayrollStaff | null {
  if (!staff?.length) return null;
  const index = salaryNameIndex(staff.map(s => ({ staffId: s.staffId, alias: s.alias, fullName: s.displayName })));
  for (const s of staff) {
    const full = s.displayName.trim().toLowerCase();
    if (full && !index.has(full)) index.set(full, s.staffId);
  }
  for (const name of names) {
    const id = index.get((name ?? '').trim().toLowerCase());
    if (id) return staff.find(s => s.staffId === id) ?? null;
  }
  return null;
}

/**
 * Phiếu còn chuyển được sang trả qua lương (cùng điều kiện assign_commission_manager_v1): phiếu tay hoặc phiếu hoa
 * hồng hợp đồng; đang chờ duyệt, hoặc đã duyệt mà sổ quỹ chưa ghi chi / đã hoàn tác lần chi.
 */
export function canMoveCommissionToPayroll(v: CommissionPayVoucher | null | undefined): boolean {
  if (!v || !isCommissionVoucher(v) || !v.organization_id) return false;
  if (v.system_source != null && v.system_source !== 'contract.commission') return false;
  if (v.approval_status === 'UNAPPROVED') return v.posting_status == null || v.posting_status === 'UNPOSTED' || v.posting_status === 'NOT_APPLICABLE';
  return v.approval_status === 'APPROVED' && v.posting_mode === 'CASHBOOK' && (v.posting_status === 'UNPOSTED' || v.posting_status === 'REVERSED');
}

/** Dòng ở "Hợp đồng & quyết toán" ⇒ hình phiếu mà các luật trên cần (dòng đó không mang hạng mục, chỉ mang loại đã xác định). */
export function settlementCommissionVoucher(row: SettlementRow): CommissionPayVoucher & { id: string; payer_name: string | null } {
  return {
    id: row.voucherId, payer_name: row.recipientName, type: 'EXPENSE', organization_id: row.organizationId,
    system_source: row.systemSource, commission_kind: row.commissionKind,
    items: row.kind === 'commission' || row.kind === 'bonus' ? [{ category: 'HOA HỒNG' }] : null,
    approval_status: row.approvalStatus ?? '', posting_status: row.postingStatus, posting_mode: row.postingMode,
  };
}

/** Phiếu chờ duyệt còn ở sổ thật ⇒ phải hỏi cách trả nếu người nhận là nhân viên hưởng lương. */
export function commissionNeedsPayRoute(v: CommissionPayVoucher | null | undefined): boolean {
  return canMoveCommissionToPayroll(v) && v?.approval_status === 'UNAPPROVED' && !isNonCashVoucher(v as Parameters<typeof isNonCashVoucher>[0]);
}
