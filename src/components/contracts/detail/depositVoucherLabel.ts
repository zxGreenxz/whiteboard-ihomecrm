import { chuTrangThai, suyTrangThai } from '@/lib/thuChi/hopDong';
import type { ContractDepositVoucher } from './types';

export function depositVoucherLabel(voucher: ContractDepositVoucher) {
  // Chiều tiền nằm ở dấu của phần cọc: phiếu chi cho số âm. Phiếu không vào sổ quỹ thì chữ nguồn đã nói đủ.
  const state = suyTrangThai({ ...voucher, type: voucher.deposit_amount < 0 ? 'EXPENSE' : 'INCOME' });
  const status = state === 'GHI_NHAN' ? null : chuTrangThai(state);
  const source = voucher.system_source === 'exit.support_out' ? 'Chuyển cọc đi'
    : voucher.system_source === 'exit.support_in' ? 'Nhận chuyển cọc'
    : voucher.system_source === 'termination.refund' ? 'Hoàn cọc'
    : voucher.system_source === 'termination.offset' ? 'Cấn cọc'
    : voucher.system_source === 'termination.forfeit_offset' ? 'Cấn cọc khi bỏ cọc'
    : voucher.posting_status === 'NOT_APPLICABLE' ? 'cọc đầu kỳ (không vào sổ quỹ)' : null;
  return [source, status].filter(Boolean).join(' · ');
}

// deposit_remaining tăng trở lại khi phiếu cấn, hoàn hoặc chuyển cọc đã chi
// làm giảm deposit_paid. Đó không phải phần khách cũ còn phải nộp.
export function unpaidDeposit(contract: { status: string; deposit_remaining?: number | null }, vouchers: ContractDepositVoucher[]) {
  const released = contract.status === 'TERMINATED' ? vouchers.reduce((sum, voucher) =>
    voucher.approval_status === 'APPROVED' && voucher.deposit_amount < 0 &&
      ['termination.refund', 'termination.offset', 'termination.forfeit_offset', 'exit.support_out'].includes(voucher.system_source ?? '')
      ? sum - voucher.deposit_amount : sum, 0) : 0;
  return Math.max((contract.deposit_remaining ?? 0) - released, 0);
}
