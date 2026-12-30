// Gom các dấu hiệu thiếu, trùng, lệch của từng nhà cho màn Chốt lợi nhuận. Đổi dấu hiệu thành việc: xem profitCloseTasks.
import type { ProfitIncomeIssue } from './profitIncomeReview';
import type { ProfitExpenseIssue } from './profitExpenseReview';
import type { FixedFeeCell, ProfitCheckRow } from './profitReportChecks';
import type { ProfitReportChecksResult } from '@/lib/profitReportChecks';

/** Trường nào cũng tuỳ chọn: kiểu suy từ zod ở tsconfig.app (không strict) ra toàn trường `?`. */
export interface LandlordOperationLike {
  building_id?: string;
  organization_id?: string | null;
  /** 'YYYY-MM-DD' — tháng bắt đầu vận hành. */
  effective_from?: string;
  is_active?: boolean;
}

/**
 * Toà vận hành cho chủ nhà trong kỳ `period` ('YYYY-MM-01'): đang bật và bắt đầu
 * từ tháng đó trở về trước. `organizationId` rỗng ⇒ không lọc công ty.
 */
export const landlordOperatedBuildingIds = (
  operations: readonly LandlordOperationLike[] | null | undefined,
  period: string,
  organizationId?: string | null,
): Set<string> => {
  const ym = /^(\d{4}-\d{2})/.exec(period)?.[1];
  const out = new Set<string>();
  if (!ym) return out;
  for (const op of operations ?? []) {
    if (op.is_active !== true || !op.building_id) continue;
    if (organizationId && op.organization_id && op.organization_id !== organizationId) continue;
    const from = /^(\d{4}-\d{2})/.exec(op.effective_from ?? '')?.[1];
    if (!from || from > ym) continue;
    out.add(op.building_id);
  }
  return out;
};

/** Chỉ mở chi tiết. Trang đích kiểm lại quyền, nhà và tháng trước khi đọc. */
export const settlementReportLink = (buildingId: string, period: string): string =>
  '/reports/finance/quyet-toan-van-hanh?' + new URLSearchParams({ building: buildingId, month: period.slice(0, 7) });

// Tách công nợ, chỉ số, chi phí và các chênh lệch theo từng nhà. Thông tin cá nhân
// chỉ tới từ các truy vấn có RLS. Chặn ghi dựa vào danh sách của máy chủ.
export interface ProfitReviewIssue {
  kind: ProfitIncomeIssue['kind'] | ProfitExpenseIssue['kind'] | 'fixed' | 'difference' | 'share' | 'stale';
  buildingId: string;
  key: string;
  label: string;
  detail: string;
  roomId?: string;
  roomName?: string;
  invoiceId?: string;
  contractId?: string;
  voucherId?: string;
  amount?: number;
  what?: string;
  /** Số liệu không nằm trong phần chữ, xem ProfitIncomeIssue. */
  basis?: string;
  fee?: FixedFeeCell;
}

type ReviewBuilding = {
  building_id: string;
  revenue: number | null;
  expense: number | null;
  shareholder_percent_total: number;
  house_pool_amount?: number;
  house_pool_percent?: number;
};
const money = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + ' đ';

/** Tên căn cứ và tiền của từng phần trong kỳ. Không suy ra tiền qua sổ từ duyệt phiếu. */
export function feeBasisLabel(fee: FixedFeeCell) {
  switch (fee.basis) {
    case 'PUBLISHED': return 'giá công bố';
    case 'COMMITMENT': return 'cam kết tháng';
    case 'CEILING': return 'trần mỗi phiếu';
    case 'UNVERIFIED': return 'mức chưa xác minh';
    default: return 'gợi ý';
  }
}

export function closeFeeDetails(fee: FixedFeeCell) {
  const expected = fee.basis === 'UNVERIFIED' ? null : fee.expected;
  const rate = expected != null ? `Mức đối chiếu theo ${feeBasisLabel(fee)} ${money(expected)}.` : 'Chưa kiểm đủ giá.';
  const amounts = fee.vouchers.length
    ? `${fee.vouchers.length} phiếu · Đã lập ${money(fee.actual)} · Tính lợi nhuận ${fee.profitAmount == null ? 'chưa xác minh' : money(fee.profitAmount)} · Đã chi ${fee.paidAmount == null ? 'chưa xác minh' : money(fee.paidAmount)}.`
    : 'Chưa thấy phiếu trong kỳ.';
  const difference = expected != null && fee.gap > 0 && (fee.status === 'OVER' || fee.status === 'SHORT')
    ? `${fee.status === 'OVER' ? 'Vượt' : 'Thấp hơn'} ${money(fee.gap)}.` : '';
  return [amounts, rate, difference, fee.note].filter(Boolean).join(' ');
}

export function closeReviewIssues(
  buildings: readonly ReviewBuilding[],
  checks: ProfitReportChecksResult | null,
  rows: readonly ProfitCheckRow[] | undefined,
  extra: readonly ProfitReviewIssue[] = [],
  unreadableIds: readonly string[] = [],
): ProfitReviewIssue[] {
  const ids = new Set(buildings.map(b => b.building_id));
  const issues: ProfitReviewIssue[] = [];
  for (const fee of checks?.fixedFees.issues ?? []) {
    if (!ids.has(fee.buildingId) || unreadableIds.includes(fee.buildingId)) continue;
    const detail = closeFeeDetails(fee);
    issues.push({ kind: 'fixed', buildingId: fee.buildingId, key: 'fixed-' + fee.key, label: fee.label, detail, fee });
  }
  for (const b of buildings) {
    if (b.shareholder_percent_total === 0 && !b.house_pool_percent && !b.house_pool_amount) {
      issues.push({kind:'share', buildingId:b.building_id, key:'share', label:'Chưa có tỷ lệ cổ đông',
        detail:'Toàn bộ phần sau lương sẽ vào Quỹ lợi nhuận. Kiểm tra Cổ đông & tỷ lệ nếu nhà này cần chia.'});
    }
    // [] là kết quả đã kiểm chứng và có thể đối chiếu với 0. Thiếu nguồn thì bỏ qua.
    if (rows === undefined || unreadableIds.includes(b.building_id)) continue;
    for (const side of ['income','expense'] as const) {
      const source = side === 'income' ? b.revenue : b.expense;
      if (source == null) continue;
      const sum = rows.reduce((n,r) => r.buildingId === b.building_id && r.countedInProfit && r.countsInBusinessResult !== false
        ? n + r[side] : n, 0);
      if (Math.abs(source - sum) < 0.01) continue;
      issues.push({kind:'difference', buildingId:b.building_id, key:'diff-' + side,
        label: side === 'income' ? 'Chênh doanh thu' : 'Chênh chi phí',
        detail:'Chi tiết theo kỳ ' + money(sum) + ', số chốt ' + money(source) + '. Đối chiếu quyền xem phiếu, kỳ phân bổ và phát sinh sau chốt.'});
    }
  }
  issues.push(...extra.filter(item => ids.has(item.buildingId)));
  return issues;
}
