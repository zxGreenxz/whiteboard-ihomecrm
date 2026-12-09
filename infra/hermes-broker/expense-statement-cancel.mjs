// Bảng kê Zalo, Đợt 3b (09/12/2026): biên nhận của expense.statement_cancel (huỷ CẢ ĐỢT bảng kê, SQL 20261209144613
// app_private.hermes_statement_cancel_v1). Kiểm khuôn đóng rồi dựng tin kết quả TẤT ĐỊNH (mô hình gửi nguyên văn, không markdown), như
// tinKetQua của expense.statement_create. Chạy cho lượt huỷ thật và cho crm_action_status (cùng biên nhận ⇒ cùng tin).
const BATCH_CODE = /^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$/;
const RESULT_KEYS = Object.freeze(['batchCode', 'expenseVouchers', 'expenseTotal', 'incomeVouchers', 'incomeTotal', 'reversed', 'vouchers']);
const VOUCHER_KEYS = Object.freeze(['code', 'kind', 'amount', 'reversed']);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 30;
const money = value => Number.isSafeInteger(value) && value >= 0;
const thousands = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export const STATEMENT_CANCEL_GUIDANCE = 'ĐÃ huỷ. Gửi người dùng ĐÚNG MỘT tin: result.tinKetQua chép NGUYÊN VĂN (không thêm, bớt hay sửa chữ, số).';

export function statementCancelText(receipt) {
  const lines = [`Đã huỷ cả đợt bảng kê ${receipt.batchCode}: ${receipt.expenseVouchers} phiếu chi, tổng ${thousands(receipt.expenseTotal)} đ`
    + (receipt.incomeVouchers ? `; ${receipt.incomeVouchers} phiếu thu, tổng ${thousands(receipt.incomeTotal)} đ.` : '.')];
  lines.push(`Phiếu đã huỷ: ${receipt.vouchers.map(v => v.code).join(', ')}.`);
  if (receipt.reversed) lines.push(`${receipt.reversed} phiếu đã vào sổ nên CRM ghi bút toán đảo vào sổ.`);
  lines.push('Muốn lập lại thì gửi lại bảng kê (là đợt mới).');
  return lines.join('\n');
}

export function statementCancelReceipt(result) {
  const invalid = () => { throw new TypeError('invalid_expense_statement_cancel_receipt'); };
  if (!exact(result, RESULT_KEYS) || typeof result.batchCode !== 'string' || !BATCH_CODE.test(result.batchCode) ||
      !count(result.expenseVouchers) || !count(result.incomeVouchers) || !money(result.expenseTotal) || !money(result.incomeTotal) ||
      !count(result.reversed) || !Array.isArray(result.vouchers) || result.vouchers.length < 1 ||
      result.vouchers.length !== result.expenseVouchers + result.incomeVouchers || result.expenseVouchers < 1) invalid();
  const vouchers = result.vouchers.map(row => {
    if (!exact(row, VOUCHER_KEYS) || typeof row.code !== 'string' || !row.code.trim() || row.code.length > 120 || /[\x00-\x1f\x7f]/.test(row.code) ||
        !['expense', 'income'].includes(row.kind) || !Number.isSafeInteger(row.amount) || row.amount <= 0 || typeof row.reversed !== 'boolean') invalid();
    return { code: row.code, kind: row.kind, amount: row.amount, reversed: row.reversed };
  });
  const sum = kind => vouchers.filter(v => v.kind === kind).reduce((total, v) => total + BigInt(v.amount), 0n);
  if (vouchers.filter(v => v.kind === 'expense').length !== result.expenseVouchers || BigInt(result.expenseTotal) !== sum('expense') ||
      BigInt(result.incomeTotal) !== sum('income') || vouchers.filter(v => v.reversed).length !== result.reversed) invalid();
  const receipt = { batchCode: result.batchCode, expenseVouchers: result.expenseVouchers, expenseTotal: result.expenseTotal,
    incomeVouchers: result.incomeVouchers, incomeTotal: result.incomeTotal, reversed: result.reversed, vouchers };
  return { ...receipt, tinKetQua: statementCancelText(receipt) };
}
