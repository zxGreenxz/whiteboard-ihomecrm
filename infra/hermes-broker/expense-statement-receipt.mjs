import { domainId } from './domain-contract.mjs';
import { expenseStatementTotalsMatch } from './expense-statement-input.mjs';

// Đợt 3: bản xem trước của lệnh bảng kê chờ xác nhận. Khuôn đóng, khớp đúng kế hoạch vừa gửi (số dòng, số tiền, tổng);
// dòng nghi trùng chỉ nêu số dòng, mã phiếu cũ và ngày lập (không tên người lập, không số dư). Lệch ⇒ ném lỗi.
const keysExactly = (value, keys, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => keys.includes(key) || optional.includes(key));
const shortText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const isoDate = value => typeof value === 'string' && /^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(value);
export function statementPreview(preview, expected) {
  const invalid = () => { throw new TypeError('invalid_expense_statement_preview'); };
  if (!keysExactly(preview, ['voucherCount', 'totals', 'voucherDate', 'rows', 'duplicates']) || !Array.isArray(preview.rows) ||
      !Array.isArray(preview.duplicates) || !isoDate(preview.voucherDate) || preview.voucherCount !== preview.rows.length ||
      preview.rows.length !== expected.items.length || !keysExactly(preview.totals, ['count', 'expense', 'offset', 'paid']) ||
      Object.keys(expected.totals).some(key => preview.totals[key] !== expected.totals[key])) invalid();
  const rows = preview.rows.map((row, i) => {
    if (!keysExactly(row, ['sourceRow', 'building', 'amount', 'content', 'category', 'cashbook'], ['room']) ||
        row.sourceRow !== expected.items[i].sourceRow || row.amount !== expected.items[i].amount ||
        !['building', 'content', 'category', 'cashbook'].every(key => shortText(row[key], 200)) ||
        !(row.room === undefined || shortText(row.room, 200))) invalid();
    const { sourceRow, building, room, amount, content, category, cashbook } = row;
    return { sourceRow, building, ...(room === undefined ? {} : { room }), amount, content, category, cashbook };
  });
  const seen = new Set();
  const duplicates = preview.duplicates.map(row => {
    if (!keysExactly(row, ['sourceRow', 'code', 'voucherDate']) || seen.has(row.sourceRow) ||
        !expected.items.some(item => item.sourceRow === row.sourceRow) || !shortText(row.code, 120) || !isoDate(row.voucherDate)) invalid();
    seen.add(row.sourceRow);
    return { sourceRow: row.sourceRow, code: row.code, voucherDate: row.voucherDate };
  });
  const { count, expense, offset, paid } = preview.totals;
  return { voucherCount: rows.length, totals: { count, expense, offset, paid }, voucherDate: preview.voucherDate, rows, duplicates };
}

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
