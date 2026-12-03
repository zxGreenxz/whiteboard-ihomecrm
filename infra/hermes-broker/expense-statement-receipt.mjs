import { domainId } from './domain-contract.mjs';
import { expenseStatementTotalsMatch } from './expense-statement-input.mjs';

// A run and a later status read must report the same vouchers. Storage upload IDs are internal.
export function statementReceipt(result, expected) {
  const { vouchers, voucherCount, photoCount, totals } = result;
  const invalid = () => { throw new TypeError('invalid_expense_statement_receipt'); };
  if (!Array.isArray(vouchers) || photoCount !== 2 || voucherCount !== vouchers.length ||
      !expenseStatementTotalsMatch({ items: vouchers, totals })) invalid();
  if (expected && Object.keys(expected.totals).some(key => expected.totals[key] !== totals[key])) invalid();
  const ids = new Set();
  const verified = vouchers.map((row, i) => {
    if (!domainId(row.voucherId) || ids.has(row.voucherId) || row.photoCount !== 2 ||
        ![row.code, row.approvalStatus, row.postingStatus].every(v => typeof v === 'string' && v.length > 0 && v.length <= 120) ||
        expected && (row.sourceRow !== expected.items[i].sourceRow || row.amount !== expected.items[i].amount)) invalid();
    ids.add(row.voucherId);
    const { sourceRow, voucherId, code, amount, approvalStatus, postingStatus } = row;
    return { sourceRow, voucherId, code, amount, approvalStatus, postingStatus, photoCount: 2 };
  });
  return { totals: { count: totals.count, expense: totals.expense, offset: totals.offset, paid: totals.paid },
    voucherCount, photoCount, vouchers: verified };
}
