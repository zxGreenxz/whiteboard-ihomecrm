// Đọc: phiếu hoa hồng sắp chi có phải của nhân viên hưởng lương không. Có thì người chi phải chọn trả qua lương hay chi từ
// sổ quỹ (hộp Chi hỏi khi chi một phiếu; chi nhiều phiếu thì tách phiếu đó ra chi riêng).
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useCommissionManagerOptions, useCommissionSupport } from '@/hooks/useCommissionManager';
import { COMMISSION_SUPPORT_PAYROLL_ONLY, commissionNeedsPayRoute, payrollStaffByName, type CommissionPayVoucher, type PayrollStaff } from '@/lib/commissionPayRoute';
import { readSalarySourceParts, type SalarySourceMeta } from '@/lib/rentSupportSalary';

type CandidateVoucher = CommissionPayVoucher & { id: string; payer_name?: string | null };

const CHECKING = 'Đang kiểm tra người nhận hoa hồng.';
const CHECK_FAILED = 'Chưa kiểm được người nhận hoa hồng có phải nhân viên hưởng lương không.';

/** Phiếu có hỗ trợ tiền nhà mang sẵn người hưởng đã xác nhận: theo đúng người đó (bảng lương cũng vậy), không khớp tên. */
const recipientOf = (voucher: CandidateVoucher, options: readonly PayrollStaff[], source: SalarySourceMeta | null | undefined): PayrollStaff | null =>
  (source ? options.find(s => s.staffId === source.staff_id) ?? null : payrollStaffByName(options, voucher.payer_name));

export interface CommissionPayCandidate {
  /** Nhân viên hưởng lương nhận phiếu này; null = phiếu không phải hỏi. */
  staff: PayrollStaff | null;
  /** Khác null = không cho chọn "Chi từ sổ quỹ" (lý do hiện dưới lựa chọn đó). */
  cashbookBlocked: string | null;
  /** Chưa biết người nhận là ai ⇒ chưa cho bấm (đang đọc, hoặc đọc lỗi). */
  blockReason: string | null;
  failed: boolean;
  retry: () => void;
}

export function useCommissionPayCandidate(voucher: CandidateVoucher | null | undefined): CommissionPayCandidate {
  const needed = commissionNeedsPayRoute(voucher);
  const options = useCommissionManagerOptions(needed ? voucher?.organization_id : null);
  const support = useCommissionSupport(voucher?.id ?? '', needed);
  const retry = () => { if (options.isError) void options.refetch(); if (support.isError) void support.refetch(); };
  if (!needed || !voucher) return { staff: null, cashbookBlocked: null, blockReason: null, failed: false, retry };
  if (options.isError || support.isError) return { staff: null, cashbookBlocked: null, blockReason: CHECK_FAILED, failed: true, retry };
  if (!options.data || support.isLoading) return { staff: null, cashbookBlocked: null, blockReason: CHECKING, failed: false, retry };
  const source = support.data;
  return { staff: recipientOf(voucher, options.data, source), cashbookBlocked: source ? COMMISSION_SUPPORT_PAYROLL_ONLY : null, blockReason: null, failed: false, retry };
}

export interface PayrollCommissions extends Pick<CommissionPayCandidate, 'blockReason' | 'failed' | 'retry'> {
  /** Phiếu hoa hồng của nhân viên hưởng lương trong lượt ⇒ tên nhân viên. */
  staffNames: ReadonlyMap<string, string>;
}

/** Cùng câu hỏi cho một lượt nhiều phiếu cùng công ty, đọc một lần cho cả lượt. */
export function usePayrollCommissions(vouchers: readonly CandidateVoucher[]): PayrollCommissions {
  const needed = useMemo(() => vouchers.filter(commissionNeedsPayRoute), [vouchers]);
  const ids = useMemo(() => needed.map(v => v.id).sort(), [needed]);
  const options = useCommissionManagerOptions(needed[0]?.organization_id);
  const support = useQuery({
    queryKey: ['commission-support', 'nhieu', ids.join(',')],
    enabled: ids.length > 0,
    queryFn: () => readSalarySourceParts(ids),
  });
  const staffNames = useMemo(() => {
    const names = new Map<string, string>();
    if (!options.data || !support.data) return names;
    for (const voucher of needed) {
      const staff = recipientOf(voucher, options.data, support.data.get(voucher.id));
      if (staff) names.set(voucher.id, staff.displayName);
    }
    return names;
  }, [needed, options.data, support.data]);
  const failed = options.isError || support.isError;
  return {
    staffNames,
    blockReason: needed.length === 0 ? null : failed ? CHECK_FAILED : options.data && support.data ? null : CHECKING,
    failed,
    retry: () => { if (options.isError) void options.refetch(); if (support.isError) void support.refetch(); },
  };
}
