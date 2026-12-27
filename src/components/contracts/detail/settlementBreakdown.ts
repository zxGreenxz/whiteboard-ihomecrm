import type { ContractTerminationInfo } from '@/hooks/contracts/useContractDetailData';
import type { ContractExitCase } from '@/lib/contractExitCases';

// Kết quả writer đã trừ phần hoàn cấn nợ. Không cộng thẳng rent_refund_amount
// vào tiền cọc phải hoàn hoặc suy diễn khoản trả dư khi thiếu quyền xem kết quả.
export function withExitSettlement(
  info: ContractTerminationInfo | null | undefined, exit?: ContractExitCase,
): ContractTerminationInfo | null | undefined {
  if (!info || exit?.state === 'PENDING') return null;
  const result = exit?.settlement_result;
  const settlement = result && typeof result === 'object' && !Array.isArray(result) ? result.termination : null;
  if (settlement && typeof settlement === 'object' && !Array.isArray(settlement)
    && typeof settlement.refund_customer === 'number' && typeof settlement.refund_excess === 'number') {
    return { ...info, expected_other_refund: settlement.refund_customer + settlement.refund_excess };
  }
  return info;
}
