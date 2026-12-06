import { domainId } from './domain-contract.mjs';
import { expenseStatementTotalsMatch } from './expense-statement-input.mjs';

// Đợt 3: bản xem trước của lệnh bảng kê chờ xác nhận. Khuôn đóng, khớp đúng kế hoạch vừa gửi (số dòng, số tiền, tổng);
// dòng nghi trùng nêu số dòng, kèm mã phiếu cũ và ngày lập chỉ khi người gửi được xem phiếu đó (không tên người lập, không số dư).
// line: dòng xác nhận do máy chủ dựng, khớp đúng số phiếu, tổng chi, ngày lập, kỳ, số dòng nghi trùng, kèm mã của ảnh chụp. Lệch ⇒ ném lỗi.
// Đợt 4 (05/12/2026): kế hoạch có dòng thu hồi (incomes) ⇒ bản xem trước có thêm incomes (từng dòng: toà, phòng, tiền, nội dung, hạng mục THU,
// sổ), incomeTotal (= −totals.offset) và incomeMode: 'create' (lập phiếu thu) hoặc 'skipped' (người gửi chưa có quyền lập phiếu thu ở sổ /
// toà đó ⇒ «ok» chỉ lập phiếu chi, khoản thu hồi lập trên web; dòng không có hạng mục). Dòng xác nhận nêu thêm số phiếu thu, tổng thu và số
// thực trả (hoặc số khoản thu hồi lập trên web).
const keysExactly = (value, keys, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => keys.includes(key) || optional.includes(key));
const shortText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const isoDate = value => typeof value === 'string' && /^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(value);
const thousands = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dmy = iso => iso.split('-').reverse().join('/');
const INCOME_MODES = Object.freeze(['create', 'skipped']);
const sumOf = rows => rows.reduce((sum, row) => sum + BigInt(row.amount), 0n);
export const STATEMENT_INCOME_SKIPPED_NOTE = n => `${n} khoản thu hồi không lập được phiếu thu vì chưa có quyền lập phiếu thu ở sổ này; `
  + 'trả lời ok thì chỉ lập phiếu chi, khoản thu hồi cần lập trên web.';
export const STATEMENT_INCOME_SKIPPED_RECEIPT = n => `${n} khoản thu hồi chưa lập phiếu thu vì người gửi chưa có quyền lập phiếu thu ở sổ này; `
  + 'khoản thu hồi cần lập trên web.';

export function statementConfirmLine({ voucherCount, totals, voucherDate, duplicates, incomes, incomeTotal, incomeMode }, period, code) {
  const [y, m, d] = voucherDate.split('-');
  const income = Array.isArray(incomes) && incomeMode === 'create'
    ? ` và ${incomes.length} phiếu thu, tổng ${thousands(incomeTotal)} đ, thực trả ${thousands(totals.paid)} đ` : '';
  return `Trả lời "ok" vào tin này để lập ${voucherCount} phiếu chi, tổng ${thousands(totals.expense)} đ${income}, ngày lập ${d}/${m}/${y}` +
    (period ? `, kỳ ${period.slice(5)}/${period.slice(0, 4)}` : '') + (duplicates.length ? `, kể cả ${duplicates.length} dòng nghi trùng` : '') +
    (Array.isArray(incomes) && incomeMode === 'skipped' ? `, ${incomes.length} khoản thu hồi lập trên web` : '') + ` · mã ${code}`;
}

export function statementPreview(preview, expected) {
  const invalid = () => { throw new TypeError('invalid_expense_statement_preview'); };
  const hasIncomes = expected.incomes !== undefined;
  const incomeKeys = ['incomes', 'incomeTotal', 'incomeMode'];
  if (!keysExactly(preview, ['voucherCount', 'totals', 'voucherDate', 'rows', 'duplicates', 'line', ...(hasIncomes ? incomeKeys : [])]) ||
      !Array.isArray(preview.rows) ||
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
  let income = {};
  if (hasIncomes) {
    const mode = preview.incomeMode;
    if (!INCOME_MODES.includes(mode) || !Array.isArray(preview.incomes) || preview.incomes.length !== expected.incomes.length ||
        !Number.isSafeInteger(preview.incomeTotal) || BigInt(preview.incomeTotal) !== sumOf(expected.incomes) ||
        BigInt(preview.incomeTotal) !== -BigInt(expected.totals.offset)) invalid();
    const incomes = preview.incomes.map((row, i) => {
      const required = ['sourceRow', 'building', 'amount', 'content', 'cashbook', ...(mode === 'create' ? ['category'] : [])];
      if (!keysExactly(row, required, ['room']) || row.sourceRow !== expected.incomes[i].sourceRow || row.amount !== expected.incomes[i].amount ||
          !required.filter(key => !['sourceRow', 'amount'].includes(key)).every(key => shortText(row[key], 200)) ||
          !(row.room === undefined || shortText(row.room, 200))) invalid();
      const { sourceRow, building, room, amount, content, category, cashbook } = row;
      return { sourceRow, building, ...(room === undefined ? {} : { room }), amount, content, ...(mode === 'create' ? { category } : {}), cashbook };
    });
    income = { incomes, incomeTotal: preview.incomeTotal, incomeMode: mode };
  }
  // Dòng nghi trùng: dòng chi, hoặc dòng thu hồi sẽ thành phiếu thu (nghi trùng phiếu THU đang hiệu lực).
  const dupRows = [...expected.items, ...(income.incomeMode === 'create' ? expected.incomes : [])];
  const seen = new Set();
  const duplicates = preview.duplicates.map(row => {
    const hidden = keysExactly(row, ['sourceRow']);
    if (!(hidden || keysExactly(row, ['sourceRow', 'code', 'voucherDate']) && shortText(row.code, 120) && isoDate(row.voucherDate)) ||
        seen.has(row.sourceRow) || !dupRows.some(item => item.sourceRow === row.sourceRow)) invalid();
    seen.add(row.sourceRow);
    return hidden ? { sourceRow: row.sourceRow } : { sourceRow: row.sourceRow, code: row.code, voucherDate: row.voucherDate };
  });
  const { count, expense, offset, paid } = preview.totals;
  const shown = { voucherCount: rows.length, totals: { count, expense, offset, paid }, voucherDate: preview.voucherDate, rows, duplicates, ...income };
  const code = typeof preview.line === 'string' && /^.{1,300} · mã (XT-[ACDEFHJKMNPQRTUVWXY34679]{6})$/u.exec(preview.line)?.[1];
  if (!code || preview.line !== statementConfirmLine(shown, expected.period, code)) invalid();
  return { ...shown, line: preview.line };
}

// Đợt 4: tin xem trước dựng TẤT ĐỊNH từ bản xem trước đã kiểm khuôn (như tin learning.digest 21:00) cho kế hoạch có dòng thu hồi: phiếu chi
// và phiếu thu tách riêng (số phiếu, tổng), thực trả, ngày lập, sổ và hạng mục từng dòng, dòng nghi trùng; dòng xác nhận đứng CUỐI. Mô hình
// gửi NGUYÊN VĂN.
export function statementPreviewText(preview, period) {
  const place = row => row.room === undefined ? row.building : `${row.building} / phòng ${row.room}`;
  const line = row => `- Dòng ${row.sourceRow}: ${row.content} · ${thousands(row.amount)} đ · ${place(row)}` +
    (row.category === undefined ? '' : ` · hạng mục ${row.category}`) + ` · sổ ${row.cashbook}`;
  const create = preview.incomeMode === 'create';
  const parts = ['Xem trước bảng kê — CHƯA lập phiếu nào.',
    `Phiếu chi: ${preview.voucherCount} phiếu, tổng ${thousands(preview.totals.expense)} đ.`, ...preview.rows.map(line),
    create ? `Phiếu thu cho khoản thu hồi: ${preview.incomes.length} phiếu, tổng ${thousands(preview.incomeTotal)} đ.`
      : `Khoản thu hồi: ${preview.incomes.length} khoản, tổng ${thousands(preview.incomeTotal)} đ (không lập phiếu thu).`,
    ...preview.incomes.map(line),
    `Thực trả: ${thousands(preview.totals.paid)} đ. Ngày lập: ${dmy(preview.voucherDate)}` +
      (period ? `, kỳ ${period.slice(5)}/${period.slice(0, 4)}` : '') + '.'];
  if (preview.duplicates.length) {
    parts.push('Nghi trùng phiếu đã có: ' + preview.duplicates.map(row => row.code === undefined ? `dòng ${row.sourceRow}`
      : `dòng ${row.sourceRow} (phiếu ${row.code} lập ${dmy(row.voucherDate)})`).join(', ') + ' — trả lời ok là vẫn lập cả các dòng này.');
  }
  if (!create) parts.push(STATEMENT_INCOME_SKIPPED_NOTE(preview.incomes.length));
  parts.push(preview.line);
  return parts.join('\n');
}

const voucherRow = (row, ids, expectedRow) => {
  if (!domainId(row.voucherId) || ids.has(row.voucherId) || row.photoCount !== 2 ||
      ![row.code, row.approvalStatus, row.postingStatus].every(v => typeof v === 'string' && v.length > 0 && v.length <= 120) ||
      !Number.isSafeInteger(row.sourceRow) || !Number.isSafeInteger(row.amount) || row.amount <= 0 ||
      expectedRow && (row.sourceRow !== expectedRow.sourceRow || row.amount !== expectedRow.amount)) return null;
  ids.add(row.voucherId);
  const { sourceRow, voucherId, code, amount, approvalStatus, postingStatus } = row;
  return { sourceRow, voucherId, code, amount, approvalStatus, postingStatus, photoCount: 2 };
};

// A run and a later status read must report the same vouchers. Storage upload IDs are internal.
// Đợt 4: phiếu thu của dòng thu hồi tách riêng (incomeVouchers, cùng khuôn từng phiếu); incomeMode 'skipped' ⇒ không phiếu thu nào, kèm số
// khoản thu hồi và câu nhắc lập trên web. Kế hoạch không có dòng thu hồi ⇒ kết quả như Đợt 3.
export function statementReceipt(result, expected) {
  const { vouchers, voucherCount, photoCount, totals } = result;
  const invalid = () => { throw new TypeError('invalid_expense_statement_receipt'); };
  const income = ['incomeMode', 'incomeVouchers', 'incomesSkipped'].some(key => Object.hasOwn(result, key));
  if (!Array.isArray(vouchers) || photoCount !== 2 || voucherCount !== vouchers.length ||
      !expenseStatementTotalsMatch({ items: vouchers, totals })) invalid();
  if (expected && Object.keys(expected.totals).some(key => expected.totals[key] !== totals[key])) invalid();
  if (expected && (expected.incomes !== undefined) !== income) invalid();
  const ids = new Set();
  const verified = vouchers.map((row, i) => voucherRow(row, ids, expected?.items[i]) ?? invalid());
  const out = { totals: { count: totals.count, expense: totals.expense, offset: totals.offset, paid: totals.paid },
    voucherCount, photoCount, vouchers: verified };
  if (!income) return out;
  if (result.incomeMode === 'create') {
    const rows = result.incomeVouchers;
    if (Object.hasOwn(result, 'incomesSkipped') || !Array.isArray(rows) || rows.length < 1 || rows.length + vouchers.length > 30 ||
        expected && rows.length !== expected.incomes.length) invalid();
    let last = 0;
    const incomeVouchers = rows.map((row, i) => {
      const shown = voucherRow(row, ids, expected?.incomes[i]);
      if (shown === null || shown.sourceRow <= last || vouchers.some(v => v.sourceRow === shown.sourceRow)) invalid();
      last = shown.sourceRow;
      return shown;
    });
    if (sumOf(incomeVouchers) !== -BigInt(totals.offset)) invalid();
    return { ...out, incomeMode: 'create', incomeVouchers };
  }
  if (result.incomeMode !== 'skipped' || Object.hasOwn(result, 'incomeVouchers') || !Number.isSafeInteger(result.incomesSkipped) ||
      result.incomesSkipped < 1 || result.incomesSkipped + vouchers.length > 30 ||
      expected && result.incomesSkipped !== expected.incomes.length) invalid();
  return { ...out, incomeMode: 'skipped', incomesSkipped: result.incomesSkipped, ghiChu: STATEMENT_INCOME_SKIPPED_RECEIPT(result.incomesSkipped) };
}
