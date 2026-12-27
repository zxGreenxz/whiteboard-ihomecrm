import type { SpendCommitmentRow, SpendSwitchRow, SpendFeeKey } from '@/hooks/useSpendEngine';

interface ExpenseRuleInput {
  fee: SpendFeeKey;
  month: string;
  buildingId: string;
  route?: string;
  mode?: string;
  switches: SpendSwitchRow[];
  commitment?: SpendCommitmentRow;
  price: number | null;
  disabled: boolean;
}

export interface ExpensePolicy {
  label: string;
  amount?: number;
  limitDescription?: string;
  remaining?: number;
  note?: string;
}

// Describes a single fee in one month, not a particular voucher. Từ 25/12/2026 không mức nào chặn chi:
// vượt cam kết, vượt trần hay từ mức cảnh báo của công ty đều vẫn vào sổ, chỉ kèm cảnh báo.
// A standalone TUNG_PHIEU line cannot activate ie_spend_gate_v1 (all_switched).
export function describeExpensePolicy(input: ExpenseRuleInput): ExpensePolicy {
  const { buildingId, month, fee, mode, route, commitment, price } = input;
  const utility = fee === 'dien' || fee === 'nuoc';
  if (input.disabled && !utility) return { label: 'Ẩn trên lưới đóng phí' };
  if (!route || !['CANONICAL', 'LEGACY', 'FROZEN', 'SHADOW'].includes(route)) {
    return { label: 'Chưa xác định quy tắc' };
  }
  const enabled = route === 'CANONICAL' && input.switches.some(s =>
    s.fee_category === fee && (s.building_id === null || s.building_id === buildingId) &&
    s.period_from.slice(0, 7) <= month && (!s.period_to || s.period_to.slice(0, 7) >= month));
  if (enabled && mode === 'CAM_KET') {
    return {
      label: 'Cảnh báo khi vượt cam kết tháng',
      amount: commitment?.amount,
      remaining: commitment?.remaining,
      note: commitment ? undefined : 'Chưa ký cam kết · khoản chi sẽ kèm cảnh báo',
    };
  }
  if (enabled && utility && mode === 'TRAN') {
    return { label: 'Cảnh báo khi vượt trần điện nước', limitDescription: 'Trần điện nước của kỳ', note: 'Chưa khai trần cũng kèm cảnh báo' };
  }
  if (utility) return { label: 'Theo mức cảnh báo của công ty' };
  if (price !== null) return { label: 'Theo giá đã công bố', amount: price, note: 'Đóng khác giá vẫn chi được' };
  return { label: 'Chưa công bố giá', note: 'Nhập số tiền khi đóng' };
}
