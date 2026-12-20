import type { ContractDepositVoucher } from './types';

export function depositVoucherLabel(voucher: ContractDepositVoucher) {
  const status = voucher.approval_status === 'APPROVED' ? 'Đã duyệt'
    : voucher.approval_status === 'CANCELLED' ? 'Đã huỷ'
    : voucher.approval_status === 'UNAPPROVED' ? 'Chờ duyệt' : voucher.approval_status;
  const source = voucher.system_source === 'exit.support_out' ? 'Chuyển cọc đi'
    : voucher.system_source === 'exit.support_in' ? 'Nhận chuyển cọc'
    : voucher.system_source === 'termination.refund' ? 'Hoàn cọc'
    : voucher.system_source === 'termination.offset' ? 'Cấn cọc'
    : voucher.posting_status === 'NOT_APPLICABLE' ? 'cọc đầu kỳ (không vào sổ quỹ)' : null;
  return [source, status].filter(Boolean).join(' · ');
}

// deposit_remaining tăng trở lại khi phiếu cấn, hoàn hoặc chuyển cọc đã duyệt
// làm giảm deposit_paid. Đó không phải phần khách cũ còn phải nộp.
export function unpaidDeposit(contract: { status: string; deposit_remaining?: number | null }, vouchers: ContractDepositVoucher[]) {
  const released = contract.status === 'TERMINATED' ? vouchers.reduce((sum, voucher) =>
    voucher.approval_status === 'APPROVED' && voucher.deposit_amount < 0 &&
      ['termination.refund', 'termination.offset', 'exit.support_out'].includes(voucher.system_source ?? '')
      ? sum - voucher.deposit_amount : sum, 0) : 0;
  return Math.max((contract.deposit_remaining ?? 0) - released, 0);
}
