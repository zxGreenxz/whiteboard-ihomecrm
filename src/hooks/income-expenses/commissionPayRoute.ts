// Đọc: phiếu hoa hồng đang mở có phải của nhân viên hưởng lương không (để hộp Duyệt hỏi cách trả).
import { useCommissionManagerOptions, useCommissionSupport } from '@/hooks/useCommissionManager';
import { commissionNeedsPayRoute, payrollStaffByName, type CommissionPayVoucher, type PayrollStaff } from '@/lib/commissionPayRoute';

export interface CommissionPayCandidate {
  /** Nhân viên hưởng lương nhận phiếu này; null = phiếu không phải hỏi. */
  staff: PayrollStaff | null;
  /** Chưa biết người nhận là ai ⇒ chưa cho duyệt (đang đọc, hoặc đọc lỗi). */
  blockReason: string | null;
  failed: boolean;
  retry: () => void;
}

export function useCommissionPayCandidate(
  voucher: (CommissionPayVoucher & { id: string; payer_name?: string | null }) | null | undefined,
): CommissionPayCandidate {
  const needed = commissionNeedsPayRoute(voucher);
  const options = useCommissionManagerOptions(needed ? voucher?.organization_id : null);
  const support = useCommissionSupport(voucher?.id ?? '', needed);
  const retry = () => { if (options.isError) void options.refetch(); if (support.isError) void support.refetch(); };
  if (!needed || !voucher) return { staff: null, blockReason: null, failed: false, retry };
  if (options.isError || support.isError) return { staff: null, blockReason: 'Chưa kiểm được người nhận hoa hồng có phải nhân viên hưởng lương không.', failed: true, retry };
  if (!options.data || support.isLoading) return { staff: null, blockReason: 'Đang kiểm tra người nhận hoa hồng.', failed: false, retry };
  // Phiếu có hỗ trợ tiền nhà mang sẵn người hưởng đã xác nhận: theo đúng người đó (bảng lương cũng vậy), không khớp tên.
  const source = support.data;
  const staff = source
    ? options.data.find(s => s.staffId === source.staff_id) ?? null
    : payrollStaffByName(options.data, voucher.payer_name);
  return { staff, blockReason: null, failed: false, retry };
}
