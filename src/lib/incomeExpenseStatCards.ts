/**
 * Toán của 3 thẻ thống kê trang Thu chi (`/income-expense`), chung cho máy tính và điện thoại.
 *
 * Số lớn trên thẻ Thu / Chi / Thu - chi chỉ cộng tiền ĐÃ VÀO SỔ QUỸ. Số trong ngoặc cộng thêm phiếu chưa vào sổ (Chưa chi,
 * Chờ thu), tức là «chi hết các phiếu đang chờ thì con số thành bao nhiêu». Thẻ nào không còn phiếu chờ thì UI thay số bằng ✓.
 *
 * Ba thẻ đều có ngoặc để người xem TỰ KIỂM CHỨNG được bằng mắt: ngoặc Thu − ngoặc Chi = ngoặc Thu-chi.
 *
 * Tách khỏi component vì đây là toán tiền: phải kiểm được bằng test mà không phải dựng DOM.
 */

import type { IncomeExpenseFilters } from '@/hooks/income-expenses/types';
import { trangThaiDangLoc } from '@/lib/thuChi/boLoc';

export interface StatTotals {
  /** Thu đã vào sổ quỹ. */
  totalIncome: number;
  /** Chi đã ra khỏi sổ quỹ. */
  totalExpense: number;
  /** Phiếu thu chưa vào sổ (Chờ thu). */
  pendingIncome: number;
  /** Phiếu chi chưa vào sổ (Chưa chi). */
  pendingExpense: number;
}

export interface StatCardValue {
  /** Con số lớn trên thẻ: chỉ tiền đã vào sổ. */
  value: number;
  /** Con số trong ngoặc: gồm cả phiếu chưa vào sổ. */
  withPending: number;
  /** `false` → không còn tiền chờ ở chiều này, UI hiện dấu ✓ thay cho số. */
  hasPending: boolean;
}

// Lời chú nói về ĐÚNG THẺ ĐANG ĐỨNG: thẻ Thu có thể sạch trong khi vẫn còn phiếu chi chờ. Dấu ✓ nói về TIỀN của thẻ này,
// không phải số phiếu.
export const pendingHint = (label: string) => `"${label}" nếu chi hết các phiếu chưa chi`;
export const clearHint = (label: string) => `Chi hết các phiếu chưa chi cũng không đổi số "${label}" này`;

export interface IncomeExpenseStatCards {
  income: StatCardValue;
  expense: StatCardValue;
  difference: StatCardValue;
}

/** Số tiền hỏng (undefined/null/NaN/Infinity) coi như 0 — thẻ tiền không được ra NaN. */
const money = (n: number | null | undefined): number =>
  typeof n === "number" && Number.isFinite(n) ? n : 0;

export function buildIncomeExpenseStatCards(totals: StatTotals): IncomeExpenseStatCards {
  const cashIncome = money(totals.totalIncome);
  const cashExpense = money(totals.totalExpense);
  const pendingIncome = money(totals.pendingIncome);
  const pendingExpense = money(totals.pendingExpense);

  const incomeWithPending = cashIncome + pendingIncome;
  const expenseWithPending = cashExpense + pendingExpense;

  return {
    income: {
      value: cashIncome,
      withPending: incomeWithPending,
      hasPending: pendingIncome > 0,
    },
    expense: {
      value: cashExpense,
      withPending: expenseWithPending,
      hasPending: pendingExpense > 0,
    },
    difference: {
      value: cashIncome - cashExpense,
      // Cân đối CẢ HAI vế (chủ chốt 13/09): đọc ra "còn lại thật sự bao nhiêu nếu chi hết mọi phiếu đang chờ", và nhờ vậy
      // ngoặc Thu − ngoặc Chi luôn ra đúng con số này.
      withPending: incomeWithPending - expenseWithPending,
      hasPending: pendingIncome > 0 || pendingExpense > 0,
    },
  };
}

/**
 * Ba thẻ theo đúng bộ lọc đang xem. `showPending = false`: bộ lọc này không có phiếu chưa vào sổ nào (đang xem Đã chi, Đã thu,
 * Đã huỷ, Nội bộ, hay một sổ quỹ), hoặc chưa đếm xong, nên thẻ không hiện ngoặc lẫn dấu ✓.
 */
export function statCardsForFilters(
  filters: IncomeExpenseFilters,
  stats: Pick<StatTotals, 'totalIncome' | 'totalExpense'> | undefined,
  unposted: { chuaChi: { total: number }; choThu: { total: number } } | undefined,
): IncomeExpenseStatCards & { showPending: boolean } {
  const chon = trangThaiDangLoc(filters);
  const dem = filters.account_id || (chon !== 'TAT_CA' && chon !== 'CHUA_CHI') ? undefined : unposted;
  return {
    ...buildIncomeExpenseStatCards({
      totalIncome: stats?.totalIncome ?? 0,
      totalExpense: stats?.totalExpense ?? 0,
      pendingIncome: chon === 'TAT_CA' && filters.type !== 'EXPENSE' ? dem?.choThu.total ?? 0 : 0,
      pendingExpense: filters.type !== 'INCOME' ? dem?.chuaChi.total ?? 0 : 0,
    }),
    showPending: dem !== undefined,
  };
}
