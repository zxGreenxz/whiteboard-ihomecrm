import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  buildIncomeExpenseStatCards,
  statCardsForFilters,
  type StatTotals,
} from '../incomeExpenseStatCards';

/**
 * 3 thẻ thống kê trang Thu chi hiện thêm TRONG NGOẶC tổng đã gồm phiếu chưa vào sổ (Chưa chi, Chờ thu).
 * Toán tách khỏi UI để kiểm được bằng test.
 *
 * Tiền ở đây luôn KHÔNG ÂM: `income_expenses.total_amount` có CHECK `total_amount >= 0`
 * (20250120000001_create_income_expenses_table.sql:41) và mọi số vào đây đều là SUM của cột đó.
 */
const amount = () =>
  fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true });

const totalsArb: fc.Arbitrary<StatTotals> = fc.record({
  totalIncome: amount(),
  totalExpense: amount(),
  pendingIncome: amount(),
  pendingExpense: amount(),
});

describe('buildIncomeExpenseStatCards', () => {
  it('số trong ngoặc TỰ KIỂM CHỨNG: ngoặc Thu − ngoặc Chi = ngoặc Thu-chi', () => {
    fc.assert(
      fc.property(totalsArb, (t) => {
        const c = buildIncomeExpenseStatCards(t);
        expect(c.difference.withPending).toBeCloseTo(
          c.income.withPending - c.expense.withPending,
          5,
        );
      }),
      { numRuns: 200 },
    );
  });

  it('số lớn giữ nguyên nghĩa cũ: Thu − Chi = Thu-chi', () => {
    fc.assert(
      fc.property(totalsArb, (t) => {
        const c = buildIncomeExpenseStatCards(t);
        expect(c.income.value).toBeCloseTo(t.totalIncome, 5);
        expect(c.expense.value).toBeCloseTo(t.totalExpense, 5);
        expect(c.difference.value).toBeCloseTo(t.totalIncome - t.totalExpense, 5);
      }),
      { numRuns: 200 },
    );
  });

  it('không còn phiếu chờ ⇒ cả 3 thẻ hiện dấu ✓ và ngoặc bằng số lớn', () => {
    fc.assert(
      fc.property(amount(), amount(), (totalIncome, totalExpense) => {
        const c = buildIncomeExpenseStatCards({
          totalIncome,
          totalExpense,
          pendingIncome: 0,
          pendingExpense: 0,
        });
        for (const card of [c.income, c.expense, c.difference]) {
          expect(card.hasPending).toBe(false);
          expect(card.withPending).toBeCloseTo(card.value, 5);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('thẻ Thu-chi chỉ ✓ khi CẢ HAI vế hết phiếu chờ', () => {
    fc.assert(
      fc.property(totalsArb, (t) => {
        const c = buildIncomeExpenseStatCards(t);
        expect(c.income.hasPending).toBe(t.pendingIncome > 0);
        expect(c.expense.hasPending).toBe(t.pendingExpense > 0);
        expect(c.difference.hasPending).toBe(
          c.income.hasPending || c.expense.hasPending,
        );
      }),
      { numRuns: 200 },
    );
  });

  it('tiền không âm ⇒ ngoặc Thu/Chi không bao giờ nhỏ hơn số lớn', () => {
    fc.assert(
      fc.property(totalsArb, (t) => {
        const c = buildIncomeExpenseStatCards(t);
        expect(c.income.withPending).toBeGreaterThanOrEqual(c.income.value);
        expect(c.expense.withPending).toBeGreaterThanOrEqual(c.expense.value);
      }),
      { numRuns: 200 },
    );
  });

  it('phần chênh giữa ngoặc và số lớn của Thu + Chi = tổng tiền chưa vào sổ', () => {
    fc.assert(
      fc.property(totalsArb, (t) => {
        const c = buildIncomeExpenseStatCards(t);
        const pendingTotal = t.pendingIncome + t.pendingExpense;
        expect(
          c.income.withPending -
            c.income.value +
            (c.expense.withPending - c.expense.value),
        ).toBeCloseTo(pendingTotal, 5);
      }),
      { numRuns: 200 },
    );
  });

  it('ca cụ thể theo ảnh chụp màn hình của chủ', () => {
    const c = buildIncomeExpenseStatCards({
      totalIncome: 742_437_000,
      totalExpense: 117_055_000,
      pendingIncome: 0,
      pendingExpense: 383_984_934,
    });
    expect(c.income.value).toBe(742_437_000);
    expect(c.income.hasPending).toBe(false);
    expect(c.expense.value).toBe(117_055_000);
    expect(c.expense.withPending).toBe(501_039_934);
    expect(c.difference.value).toBe(625_382_000);
    expect(c.difference.withPending).toBe(241_397_066);
    expect(c.difference.hasPending).toBe(true);
  });

  it('✓ nói về TIỀN, không phải SỐ PHIẾU — phiếu chờ 0đ vẫn ra ✓', () => {
    // `total_amount` được phép bằng 0 (CHECK chỉ chặn số âm), nên có thể tồn tại phiếu chưa chi trị giá 0đ: thẻ
    // «Chưa chi» đếm nó, còn thẻ tiền vẫn ✓. Đó là CHỦ Ý — ✓ nghĩa là "chi hết cũng không đổi số này", và với phiếu
    // 0đ thì đúng thế. Lời chú trên UI phải nói theo nghĩa đó, không được nói "không còn phiếu chưa chi".
    const c = buildIncomeExpenseStatCards({
      totalIncome: 1_000_000,
      totalExpense: 400_000,
      pendingIncome: 0,
      pendingExpense: 0,
    });
    expect(c.income.hasPending).toBe(false);
    expect(c.expense.hasPending).toBe(false);
    expect(c.difference.hasPending).toBe(false);
    expect(c.difference.withPending).toBe(c.difference.value);
  });

  it('giá trị thiếu/không hợp lệ coi như 0, không đẻ ra NaN', () => {
    const c = buildIncomeExpenseStatCards({
      totalIncome: 1000,
      totalExpense: Number.NaN,
      pendingIncome: undefined as unknown as number,
      pendingExpense: 500,
    });
    expect(c.expense.value).toBe(0);
    expect(c.expense.withPending).toBe(500);
    expect(c.income.withPending).toBe(1000);
    expect(c.difference.withPending).toBe(500);
  });
});

describe('statCardsForFilters — ngoặc chỉ hiện khi bộ lọc có thể có phiếu chưa vào sổ', () => {
  const stats = { totalIncome: 1000, totalExpense: 400 };
  const unposted = { chuaChi: { total: 50 }, choThu: { total: 7 } };
  const the = (filters: Parameters<typeof statCardsForFilters>[0]) => {
    const c = statCardsForFilters(filters, stats, unposted);
    return c.showPending ? [c.income.withPending, c.expense.withPending, c.difference.withPending] : null;
  };

  it('Tất cả: cộng cả Chưa chi lẫn Chờ thu, và đi theo loại phiếu đang lọc', () => {
    expect(the({ approval_status: 'ALL_ACTIVE', layer: 'CASH' })).toEqual([1007, 450, 557]);
    expect(the({ approval_status: 'ALL_ACTIVE', layer: 'CASH', type: 'EXPENSE' })).toEqual([1000, 450, 550]);
    expect(the({ approval_status: 'ALL_ACTIVE', layer: 'CASH', type: 'INCOME' })).toEqual([1007, 400, 607]);
  });

  it('Chưa chi: chỉ cộng phiếu chi', () => {
    expect(the({ approval_status: 'CHUA_CHI', layer: 'CASH' })).toEqual([1000, 450, 550]);
  });

  it.each([
    { approval_status: 'DA_CHI' }, { approval_status: 'DA_THU' }, { approval_status: 'DA_HUY' },
    { approval_status: 'ALL_ACTIVE', layer: 'INTERNAL' }, { approval_status: 'ALL_ACTIVE', layer: 'CASH', account_id: 'so-1' },
  ] as const)('không hiện ngoặc khi đang xem %o', (filters) => {
    expect(the(filters)).toBeNull();
  });

  it('chưa đếm xong thì thẻ vẫn hiện số đã vào sổ, không hiện ngoặc', () => {
    const c = statCardsForFilters({}, stats, undefined);
    expect([c.income.value, c.expense.value, c.showPending]).toEqual([1000, 400, false]);
    expect(statCardsForFilters({}, undefined, unposted).difference.value).toBe(0);
  });
});
