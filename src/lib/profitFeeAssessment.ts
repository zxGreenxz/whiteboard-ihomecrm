import type {
  FixedFeeBasis, FixedFeeCell, FixedFeeKey, FixedFeeStatus, FixedFeeVoucher,
  ProfitCheckFeeRate, ProfitCheckRow, ProfitReportChecksInput, ProfitReportChecksOptions,
} from './profitReportChecks';
import { monthToEndDate } from './monthPeriod';

export const DEFAULT_SHORT_RATIO = 0.7;
export const DEFAULT_OVER_RATIO = 1.3;
export const PUBLISHED_FEE_TOLERANCE = 1_000;
const utilityFee = (key: FixedFeeKey) => key === 'dien' || key === 'nuoc';
const validDay = (date: string | null | undefined): date is string =>
  !!date && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date) && date <= monthToEndDate(date);

/** Mỗi phiếu xuất hiện một lần trong một khoản. Tiền gốc gộp riêng theo từng kỳ trên phiếu. */
export function groupFeeVouchers(
  key: FixedFeeKey, rows: readonly ProfitCheckRow[], ceilingTypes?: ReadonlySet<string>,
): FixedFeeVoucher[] {
  const vouchers = new Map<string, FixedFeeVoucher>();
  for (const row of rows) {
    let v = vouchers.get(row.voucherId);
    if (!v) {
      const matchingMeter = (key === 'dien' && row.utilityType === 'ELECTRIC') ||
        (key === 'nuoc' && row.utilityType === 'WATER');
      v = {
        voucherId: row.voucherId,
        voucherCode: row.voucherCode ?? null,
        voucherName: row.voucherName,
        voucherDate: row.voucherDate,
        utilityAccountId: matchingMeter ? row.utilityAccountId ?? null : null,
        cashState: row.cashState ?? null,
        pending: row.cashState === 'UNPAID',
        needsReview: !!row.needsReview,
        evidenceVersion: row.evidenceVersion,
        amount: 0,
        profitAmount: 0,
        periods: [],
        duplicate: false,
      };
      vouchers.set(row.voucherId, v);
    }
    v.amount += row.expense;
    if (ceilingTypes && (!row.typeId || !ceilingTypes.has(row.typeId) ||
      !v.utilityAccountId || row.utilityAccountId !== v.utilityAccountId)) v.ceilingUnchecked = true;
    if (row.countedInProfit) v.profitAmount += row.expense;
    const { originalStart: start, originalEnd: end, originalAmount: amount } = row;
    if (!validDay(start) || !validDay(end) || end < start || !amount || !Number.isFinite(amount) || amount < 0) {
      v.missingPeriod = true;
      continue;
    }
    const part = v.periods.find(p => p.start === start && p.end === end);
    if (part) part.amount += amount;
    else v.periods.push({ start, end, amount });
  }
  return [...vouchers.values()].sort((a, b) =>
    (a.voucherDate ?? '').localeCompare(b.voucherDate ?? '') || a.voucherId.localeCompare(b.voucherId));
}

/** So hai phiếu còn hiệu lực. Không suy kỳ gốc từ ngày lập hay số gốc từ số phân bổ. */
function markDuplicates(vouchers: FixedFeeVoucher[], utility: boolean): FixedFeeCell['duplicateReason'] {
  const matches = new Map<string, FixedFeeVoucher>();
  let found = false;
  for (const v of vouchers) {
    if (v.missingPeriod || (utility && !v.utilityAccountId)) continue;
    for (const { start, end, amount } of v.periods) {
      const key = [start, end, utility ? v.utilityAccountId : amount].join('|');
      const prior = matches.get(key);
      if (prior && prior.voucherId !== v.voucherId) {
        v.duplicate = true;
        prior.duplicate = true;
        found = true;
      } else {
        matches.set(key, v);
      }
    }
  }
  if (found) return utility ? 'SAME_METER' : 'SAME_PERIOD_AMOUNT';
}

type CompareOptions = Pick<ProfitReportChecksOptions, 'shortRatio' | 'overRatio'> & {
  basis?: FixedFeeBasis;
  utility?: boolean;
};

/** Chỉ so mức. Không biến chênh lệch với một mốc giá thành tiền nghi trùng. */
export function classifyFixedFee(
  actual: number, expected: number | null, opts: CompareOptions = {},
): Pick<FixedFeeCell, 'status' | 'gap'> {
  const basis = opts.basis ?? 'SUGGESTION';
  const limit = basis === 'COMMITMENT' || basis === 'CEILING';
  const informative = basis === 'UNVERIFIED' || (opts.utility && basis === 'SUGGESTION');
  const price = expected != null && expected > 0 && !informative ? expected : null;
  if (!(actual > 0)) return { status: 'MISSING', gap: limit ? 0 : price ?? 0 };
  if (price == null) return { status: 'OK', gap: 0 };
  const delta = actual - price;
  const published = basis === 'PUBLISHED';
  if (!limit && (published ? delta < -PUBLISHED_FEE_TOLERANCE : actual < price * (opts.shortRatio ?? DEFAULT_SHORT_RATIO))) {
    return { status: 'SHORT', gap: -delta };
  }
  if (limit ? delta > 0 : published ? delta > PUBLISHED_FEE_TOLERANCE : actual > price * (opts.overRatio ?? DEFAULT_OVER_RATIO)) {
    return { status: 'OVER', gap: delta };
  }
  return { status: 'OK', gap: 0 };
}

type FeeContext = Pick<ProfitReportChecksInput, 'period' | 'closing' | 'options'> & { today?: string };

const positive = (n: number | null | undefined) => n != null && n > 0 && Number.isFinite(n) ? n : null;
const money = (n: number) => Math.round(n).toLocaleString('vi-VN') + ' đ';

// Như ie_spend_facts_v1: trần tính trên tiền gốc của một phiếu, một loại phí và tháng bắt đầu,
// không trên phần phân bổ, không áp trần đang xem cho dòng có kỳ gốc ở tháng khác.
function checkVoucherCeilings(vouchers: FixedFeeVoucher[], limit: number | null, period?: string) {
  let excess = 0;
  for (const v of vouchers) {
    if (!period || !limit || v.ceilingUnchecked || v.missingPeriod || !v.utilityAccountId) {
      v.ceilingUnchecked = true;
      continue;
    }
    const parts = v.periods.filter(p => p.start.slice(0, 7) === period.slice(0, 7));
    if (parts.length !== v.periods.length || !parts.length) v.ceilingUnchecked = true;
    if (parts.length) {
      const amount = parts.reduce((sum, p) => sum + p.amount, 0);
      v.ceilingCheck = { amount, excess: Math.max(0, Math.round(amount) - Math.round(limit)) };
      excess += v.ceilingCheck.excess;
    }
  }
  return { status: !vouchers.length ? 'MISSING' : excess > 0 ? 'OVER' : 'OK', gap: excess } as const;
}

/** Hai mốc cùng hiệu lực. Mỗi khoản chỉ góp một lần vào tổng chênh lệch. */
function compareFee(actual: number, utility: boolean, vouchers: FixedFeeVoucher[],
  rate: ProfitCheckFeeRate | undefined, context: FeeContext, notes: string[]) {
  const hidden = rate?.basis === 'UNVERIFIED' || (rate?.canReadLimits === false &&
    (rate.basis === 'CEILING' || rate.basis === 'COMMITMENT'));
  const rule = hidden ? 'UNVERIFIED' : rate?.basis ?? 'SUGGESTION';
  const commitment = rule === 'COMMITMENT' ? positive(rate?.amount) : null;
  const published = positive(rate?.publishedAmount) ?? (rule === 'PUBLISHED' ? positive(rate?.amount) : null);
  const price = published ?? positive(rate?.defaultAmount);
  const priceBasis = published ? 'PUBLISHED' : 'SUGGESTION';
  const byPrice = classifyFixedFee(actual, price, {
    ...context.options, basis: priceBasis, utility,
    overRatio: (hidden || commitment != null) ? Infinity : context.options?.overRatio,
  });
  let basis: FixedFeeBasis = priceBasis;
  let expected = price;
  let comparison = byPrice;
  if (hidden) {
    notes.push(rate?.canReadLimits
      ? 'Chưa có trần của kỳ hoặc chưa xác định được luật chi áp dụng.'
      : 'Chưa xác minh được giới hạn chi theo quyền xem.');
    if (!price || utility) {
      basis = 'UNVERIFIED';
      expected = null;
      comparison = classifyFixedFee(actual, null);
    }
  } else if (rule === 'CEILING') {
    basis = 'CEILING';
    expected = positive(rate?.amount ?? rate?.ceilingAmount);
    comparison = checkVoucherCeilings(vouchers, expected, context.period);
    if (vouchers.some(v => v.ceilingUnchecked)) {
      notes.push('Chưa kiểm đủ trần từng phiếu. Cần đúng công tơ, hạng mục và tháng bắt đầu kỳ gốc.');
    }
  } else if (commitment != null) {
    const byLimit = classifyFixedFee(actual, commitment, { basis: 'COMMITMENT' });
    if (byLimit.status === 'OVER' || price == null) {
      basis = 'COMMITMENT';
      expected = commitment;
      comparison = byLimit;
      if (price != null) {
        const diff = byPrice.status === 'OVER' ? ' · Vượt ' + money(byPrice.gap)
          : byPrice.status === 'SHORT' ? ' · Thấp hơn ' + money(byPrice.gap) : '';
        notes.push((published ? 'Giá công bố ' : 'Gợi ý ') + money(price) + diff + '.');
      }
    } else {
      notes.push('Cam kết tháng ' + money(commitment) + '.');
    }
  }
  const exceedsCommitment = commitment != null && price != null && price > commitment;
  if (exceedsCommitment) notes.push('Mức tham chiếu cao hơn cam kết. Kiểm tra trước khi lập phiếu.');
  return { basis, expected, comparison, hidden, exceedsCommitment };
}

function timing(day: number | null | undefined, { period, closing, today }: FeeContext) {
  const last = monthToEndDate(period);
  const hasDay = day != null && Number.isInteger(day) && day >= 1 && day <= 31;
  const dueDate = last && hasDay
    ? last.slice(0, 8) + String(Math.min(day, Number(last.slice(8)))).padStart(2, '0')
    : null;
  return {
    dueDate,
    early: !closing && !!last && !!today && today <= (dueDate ?? last),
  };
}

export function assessFee(
  key: FixedFeeKey, vouchers: FixedFeeVoucher[], rate: ProfitCheckFeeRate | undefined, disabled: boolean, context: FeeContext,
): Omit<FixedFeeCell, 'buildingId' | 'buildingName' | 'key' | 'label'> {
  const actual = vouchers.reduce((n, v) => n + v.amount, 0);
  const profitAmount = vouchers.reduce((n, v) => n + v.profitAmount, 0);
  const pendingAmount = vouchers.reduce((n, v) => n + (v.pending ? v.amount : 0), 0);
  const paidAmount = vouchers.some(v => v.cashState === null)
    ? null
    : vouchers.reduce((n, v) => n + (v.cashState === 'PAID' ? v.amount : 0), 0);
  const utility = utilityFee(key);
  const notes: string[] = [];
  const { basis, expected, comparison, hidden, exceedsCommitment } =
    compareFee(actual, utility, vouchers, rate, context, notes);
  const { dueDate, early } = timing(rate?.dueDay, context);
  const deferred = !disabled && early && (comparison.status === 'MISSING' || comparison.status === 'SHORT');
  const canCompare = utility || (!hidden && (expected == null || actual > expected));
  const duplicateReason = canCompare ? markDuplicates(vouchers, utility) : undefined;
  const missingEvidence = utility && vouchers.some(v => !v.utilityAccountId);
  const missingPeriod = vouchers.length > 1 && vouchers.some(v => v.missingPeriod);
  const incomplete = hidden || vouchers.some(v => v.ceilingUnchecked) || expected == null || paidAmount == null ||
    missingEvidence || missingPeriod || !!rate?.ceilingRatioPending;
  const excluded = vouchers.some(v => v.profitAmount !== v.amount || v.needsReview);
  if (disabled) notes.push('Khoản đã tắt vẫn có phiếu. Kiểm tra cấu hình và chứng từ.');
  if (deferred) notes.push(dueDate ? 'Chưa đến hạn nhắc.' : 'Chưa ghi nhận đủ. Chưa đặt lịch nhắc.');
  if (excluded) notes.push('Mở phiếu chưa tính lợi nhuận để rà trước khi lập thêm.');
  if (!hidden && expected == null) notes.push('Chưa có mức đối chiếu cho kỳ này.');
  if (rate?.ceilingRatioPending) notes.push('Chưa đủ số liệu để kiểm tra trần theo tỷ lệ.');
  if (paidAmount == null) notes.push('Chưa xác minh được ghi sổ.');
  if (missingEvidence) notes.push('Chưa xác định đủ công tơ.');
  if (missingPeriod) notes.push('Thiếu kỳ hoặc số tiền gốc để so các phiếu.');
  if (duplicateReason) notes.push(duplicateReason === 'SAME_METER'
    ? 'Nhiều phiếu cùng công tơ và kỳ gốc.'
    : 'Nhiều phiếu cùng kỳ và số tiền gốc.');
  else if (utility && vouchers.length > 1 && !missingEvidence && !missingPeriod) {
    notes.push('Các phiếu khác công tơ hoặc khác kỳ gốc.');
  }
  if (utility && basis === 'SUGGESTION' && expected != null && actual > 0) {
    notes.push('Gợi ý điện nước chỉ để tham khảo. Đối chiếu hóa đơn theo công tơ.');
  }
  let status: FixedFeeStatus = comparison.status;
  if (disabled || (excluded && (status === 'SHORT' || status === 'OK'))) status = 'REVIEW';
  if (status === 'OK' && incomplete) status = 'REVIEW';
  if (duplicateReason && status !== 'OVER') status = 'POSSIBLE_DUPLICATE';
  const suggestion = positive(rate?.defaultAmount);
  const entrySuggestion = basis === 'SUGGESTION' || basis === 'PUBLISHED' ? expected :
    utility && basis === 'CEILING' && !rate?.ceilingRatioPending && expected != null &&
      suggestion != null && suggestion <= expected ? suggestion : null;
  return {
    status, actual, profitAmount, pendingAmount, paidAmount, expected, vouchers,
    reviewReason: status !== 'REVIEW' ? undefined : disabled ? 'DISABLED' : comparison.status === 'SHORT' ? 'SHORT' : undefined,
    entrySuggestion: status === 'MISSING' && !hidden && !exceedsCommitment ? entrySuggestion ?? 0 : undefined,
    basis, dueDate, deferred: deferred && !excluded && !duplicateReason, incomplete,
    note: notes.join(' '), ruleVersion: rate?.ruleVersion,
    gap: status === 'REVIEW' || status === 'POSSIBLE_DUPLICATE' || deferred ? 0 : comparison.gap,
    ratio: expected == null || basis === 'CEILING' ? null : actual / expected,
    duplicateReason, exceedsCommitment,
  };
}
