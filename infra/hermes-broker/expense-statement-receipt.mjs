import { domainId } from './domain-contract.mjs';
import { expenseStatementTotalsGaps } from './expense-statement-input.mjs';

// Đợt 3: bản xem trước của lệnh bảng kê chờ xác nhận. Khuôn đóng, khớp đúng kế hoạch vừa gửi (số dòng, số tiền, tổng);
// dòng nghi trùng nêu số dòng, kèm mã phiếu cũ và ngày lập chỉ khi người gửi được xem phiếu đó (không tên người lập, không số dư).
// line: dòng xác nhận do máy chủ dựng, khớp đúng số phiếu, tổng chi, ngày lập, kỳ, số dòng nghi trùng, kèm mã của ảnh chụp. Lệch ⇒ ném lỗi.
// Đợt 4 (05/12/2026): kế hoạch có dòng thu hồi (incomes) ⇒ bản xem trước có thêm incomes (từng dòng: toà, phòng, tiền, nội dung, hạng mục THU,
// sổ), incomeTotal (= tổng các dòng thu hồi) và incomeMode: 'create' (lập phiếu thu) hoặc 'skipped' (người gửi chưa có quyền lập phiếu thu ở sổ /
// toà đó ⇒ «ok» chỉ lập phiếu chi, khoản thu hồi lập trên web; dòng không có hạng mục). Dòng xác nhận nêu thêm số phiếu thu, tổng thu và số
// thực trả (hoặc số khoản thu hồi lập trên web).
// Đợt 3a (09/12/2026, phương án A): bot tự ghi khi khớp nên bản xem trước chỉ còn khi số đọc trên ảnh lệch / thiếu, có dòng nghi trùng hoặc
// người gửi chưa có quyền lập phiếu thu. totals là số ĐỌC (count bắt buộc; expense / offset / paid vắng = đọc không được); tổng trong dòng xác
// nhận và trong tin là tổng của CÁC DÒNG (SQL 20261209083407), chỗ lệch nêu riêng. Tin xem trước luôn dựng tất định (mô hình gửi nguyên văn).
const keysExactly = (value, keys, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => keys.includes(key) || optional.includes(key));
const shortText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const isoDate = value => typeof value === 'string' && /^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(value);
const thousands = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dmy = iso => iso.split('-').reverse().join('/');
const INCOME_MODES = Object.freeze(['create', 'skipped']);
// Đợt 3b: phần của dòng thu hồi chia theo toà (1..6; dòng không chia không có part) và số ảnh mỗi phiếu (1..6, bằng số ảnh của lệnh).
const partOk = value => value === undefined || (Number.isSafeInteger(value) && value >= 1 && value <= 6);
const photoCountOk = value => Number.isSafeInteger(value) && value >= 1 && value <= 6;
const rowKey = row => row.part === undefined ? String(row.sourceRow) : row.sourceRow + ':' + row.part;
// Mã đợt (SQL 20261209144613) ⇒ dòng CUỐI tin kết quả chỉ cách huỷ cả đợt; worker đọc đúng dòng này (worker/lib/hermes-native-statement.js
// statementBatchLine) để tin Trả lời "huỷ đợt" mang đúng mã. Không markdown.
const BATCH_CODE = /^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$/;
export const STATEMENT_CANCEL_LINE = code => `Muốn huỷ cả đợt này thì trả lời "huỷ đợt" vào tin này · mã ${code}`;
const TOTAL_KEYS = Object.freeze(['count', 'expense', 'offset', 'paid']);
const sumOf = rows => rows.reduce((sum, row) => sum + BigInt(row.amount), 0n);
// Số đọc trên ảnh: count bắt buộc (số nguyên ≥ 1); expense / offset / paid tuỳ chọn (vắng = đọc không được).
const readTotals = totals => keysExactly(totals, ['count'], ['expense', 'offset', 'paid']) &&
  Object.values(totals).every(Number.isSafeInteger) && totals.count >= 1 ? Object.fromEntries(TOTAL_KEYS.filter(key => Object.hasOwn(totals, key))
    .map(key => [key, totals[key]])) : null;
export const STATEMENT_INCOME_SKIPPED_NOTE = n => `${n} khoản thu hồi không lập được phiếu thu vì chưa có quyền lập phiếu thu ở sổ này; `
  + 'trả lời ok thì chỉ lập phiếu chi, khoản thu hồi cần lập trên web.';
export const STATEMENT_INCOME_SKIPPED_RECEIPT = n => `${n} khoản thu hồi chưa lập phiếu thu vì người gửi chưa có quyền lập phiếu thu ở sổ này; `
  + 'khoản thu hồi cần lập trên web.';
const GAP_LABELS = Object.freeze({ count: ['số dòng', ''], expense: ['tổng chi', ' đ'], offset: ['khoản thu hồi', ' đ'], paid: ['thực trả', ' đ'] });
const gapValue = (key, value) => thousands(key === 'offset' ? -value : value) + GAP_LABELS[key][1];
const gapList = gaps => gaps.map(({ key, read, rows }) =>
  `${GAP_LABELS[key][0]} ${read === null ? 'chưa đọc được trên ảnh' : `trên ảnh ${gapValue(key, read)}`}, theo các dòng ${gapValue(key, rows)}`).join('; ');
/** Câu nêu chỗ lệch giữa số đọc trên ảnh và các dòng (rỗng khi khớp). */
export const statementGapText = gaps => gaps.length === 0 ? '' : 'Số trên bảng kê chưa khớp với các dòng: ' + gapList(gaps)
  + '. Kiểm lại ảnh; trả lời ok là lập theo đúng các dòng trên.';
/** Review #609 N2: câu hỏi tên / hạng mục / sổ mà số cũng chưa khớp (SQL kèm gaps và bật dấu dính) ⇒ hỏi luôn chỗ lệch số trong cùng tin
 * và báo trước vòng sau là bản xem trước cần «ok» (ca gộp: hai vòng, chấp nhận). */
export const statementGapAsk = gaps => 'Số in trên bảng kê cũng chưa khớp với các dòng: ' + gapList(gaps) + '. Hỏi luôn trong CÙNG tin: '
  + 'nhờ người gửi kiểm lại các số này (đọc sai số nào thì nói số đúng). Nói trước với người gửi: trả lời xong, CRM sẽ gửi bản xem trước; '
  + 'chỉ lập phiếu khi người gửi trả lời «ok» vào bản xem trước đó.';

export function statementConfirmLine({ voucherCount, rows, voucherDate, duplicates, incomes, incomeTotal, incomeMode }, period, code) {
  const [y, m, d] = voucherDate.split('-');
  const spent = sumOf(rows);
  const income = Array.isArray(incomes) && incomeMode === 'create'
    ? ` và ${incomes.length} phiếu thu, tổng ${thousands(incomeTotal)} đ, thực trả ${thousands(spent - BigInt(incomeTotal))} đ` : '';
  return `Trả lời "ok" vào tin này để lập ${voucherCount} phiếu chi, tổng ${thousands(spent)} đ${income}, ngày lập ${d}/${m}/${y}` +
    (period ? `, kỳ ${period.slice(5)}/${period.slice(0, 4)}` : '') + (duplicates.length ? `, kể cả ${duplicates.length} dòng nghi trùng` : '') +
    (Array.isArray(incomes) && incomeMode === 'skipped' ? `, ${incomes.length} khoản thu hồi lập trên web` : '') + ` · mã ${code}`;
}

export function statementPreview(preview, expected) {
  const invalid = () => { throw new TypeError('invalid_expense_statement_preview'); };
  const hasIncomes = expected.incomes !== undefined;
  const incomeKeys = ['incomes', 'incomeTotal', 'incomeMode'];
  const totals = keysExactly(preview, ['voucherCount', 'totals', 'voucherDate', 'rows', 'duplicates', 'line', ...(hasIncomes ? incomeKeys : [])])
    ? readTotals(preview.totals) : null;
  if (totals === null || !Array.isArray(preview.rows) ||
      !Array.isArray(preview.duplicates) || !isoDate(preview.voucherDate) || preview.voucherCount !== preview.rows.length ||
      preview.rows.length !== expected.items.length ||
      TOTAL_KEYS.some(key => (totals[key] ?? null) !== (expected.totals[key] ?? null))) invalid();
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
        !Number.isSafeInteger(preview.incomeTotal) || BigInt(preview.incomeTotal) !== sumOf(expected.incomes)) invalid();
    const incomes = preview.incomes.map((row, i) => {
      const required = ['sourceRow', 'building', 'amount', 'content', 'cashbook', ...(mode === 'create' ? ['category'] : [])];
      if (!keysExactly(row, required, ['room', 'part']) || row.sourceRow !== expected.incomes[i].sourceRow || row.amount !== expected.incomes[i].amount ||
          row.part !== expected.incomes[i].part ||
          !required.filter(key => !['sourceRow', 'amount'].includes(key)).every(key => shortText(row[key], 200)) ||
          !(row.room === undefined || shortText(row.room, 200))) invalid();
      const { sourceRow, part, building, room, amount, content, category, cashbook } = row;
      return { sourceRow, ...(part === undefined ? {} : { part }), building, ...(room === undefined ? {} : { room }), amount, content,
        ...(mode === 'create' ? { category } : {}), cashbook };
    });
    income = { incomes, incomeTotal: preview.incomeTotal, incomeMode: mode };
  }
  // Dòng nghi trùng: dòng chi, hoặc dòng thu hồi sẽ thành phiếu thu (nghi trùng phiếu THU đang hiệu lực).
  const dupRows = [...expected.items, ...(income.incomeMode === 'create' ? expected.incomes : [])];
  const seen = new Set();
  // Đợt 3b: phần của dòng thu hồi chia theo toà là một phiếu riêng ⇒ khoá nghi trùng là (sourceRow, part).
  const duplicates = preview.duplicates.map(row => {
    const hidden = keysExactly(row, ['sourceRow'], ['part']);
    if (!(hidden || keysExactly(row, ['sourceRow', 'code', 'voucherDate'], ['part']) && shortText(row.code, 120) && isoDate(row.voucherDate)) ||
        !partOk(row.part) || seen.has(rowKey(row)) || !dupRows.some(item => item.sourceRow === row.sourceRow && item.part === row.part)) invalid();
    seen.add(rowKey(row));
    const part = row.part === undefined ? {} : { part: row.part };
    return hidden ? { sourceRow: row.sourceRow, ...part } : { sourceRow: row.sourceRow, ...part, code: row.code, voucherDate: row.voucherDate };
  });
  const shown = { voucherCount: rows.length, totals, voucherDate: preview.voucherDate, rows, duplicates, ...income };
  const code = typeof preview.line === 'string' && /^.{1,300} · mã (XT-[ACDEFHJKMNPQRTUVWXY34679]{6})$/u.exec(preview.line)?.[1];
  if (!code || preview.line !== statementConfirmLine(shown, expected.period, code)) invalid();
  return { ...shown, line: preview.line };
}

// Tin xem trước dựng TẤT ĐỊNH từ bản xem trước đã kiểm khuôn (như tin learning.digest 21:00): phiếu chi và phiếu thu tách riêng (số phiếu,
// tổng theo các dòng), thực trả, ngày lập, sổ và hạng mục từng dòng, chỗ số đọc trên ảnh lệch (Đợt 3a), dòng nghi trùng; dòng xác nhận đứng
// CUỐI. Mô hình gửi NGUYÊN VĂN.
export function statementPreviewText(preview, period) {
  const place = row => row.room === undefined ? row.building : `${row.building} / phòng ${row.room}`;
  // Đợt 3b: phần k của dòng thu hồi chia cho n toà ⇒ "Dòng 24 (phần 1/2)".
  const partsOf = sourceRow => (preview.incomes ?? []).filter(row => row.sourceRow === sourceRow).length;
  const label = row => `dòng ${row.sourceRow}` + (row.part === undefined ? '' : ` (phần ${row.part}/${partsOf(row.sourceRow)})`);
  const line = row => `- D${label(row).slice(1)}: ${row.content} · ${thousands(row.amount)} đ · ${place(row)}` +
    (row.category === undefined ? '' : ` · hạng mục ${row.category}`) + ` · sổ ${row.cashbook}`;
  const incomes = Array.isArray(preview.incomes) ? preview.incomes : null;
  const create = preview.incomeMode === 'create';
  const spent = sumOf(preview.rows), recovered = incomes === null ? 0n : sumOf(incomes);
  const parts = ['Xem trước bảng kê — CHƯA lập phiếu nào.',
    `Phiếu chi: ${preview.voucherCount} phiếu, tổng ${thousands(spent)} đ.`, ...preview.rows.map(line)];
  if (incomes !== null) {
    parts.push(create ? `Phiếu thu cho khoản thu hồi: ${incomes.length} phiếu, tổng ${thousands(preview.incomeTotal)} đ.`
      : `Khoản thu hồi: ${incomes.length} khoản, tổng ${thousands(preview.incomeTotal)} đ (không lập phiếu thu).`, ...incomes.map(line));
  }
  parts.push(`Thực trả: ${thousands(spent - recovered)} đ. Ngày lập: ${dmy(preview.voucherDate)}` +
    (period ? `, kỳ ${period.slice(5)}/${period.slice(0, 4)}` : '') + '.');
  const gaps = statementGapText(expenseStatementTotalsGaps({ items: preview.rows, totals: preview.totals, ...(incomes === null ? {} : { incomes }) }));
  if (gaps) parts.push(gaps);
  if (preview.duplicates.length) {
    parts.push('Nghi trùng phiếu đã có: ' + preview.duplicates.map(row => row.code === undefined ? label(row)
      : `${label(row)} (phiếu ${row.code} lập ${dmy(row.voucherDate)})`).join(', ') + ' — trả lời ok là vẫn lập cả các dòng này.');
  }
  if (incomes !== null && !create) parts.push(STATEMENT_INCOME_SKIPPED_NOTE(incomes.length));
  parts.push(preview.line);
  return parts.join('\n');
}

const voucherRow = (row, ids, expectedRow, photoCount) => {
  if (!domainId(row.voucherId) || ids.has(row.voucherId) || row.photoCount !== photoCount || !partOk(row.part) ||
      ![row.code, row.approvalStatus, row.postingStatus].every(v => typeof v === 'string' && v.length > 0 && v.length <= 120) ||
      !Number.isSafeInteger(row.sourceRow) || !Number.isSafeInteger(row.amount) || row.amount <= 0 ||
      expectedRow && (row.sourceRow !== expectedRow.sourceRow || row.amount !== expectedRow.amount || row.part !== expectedRow.part)) return null;
  ids.add(row.voucherId);
  const { sourceRow, part, voucherId, code, amount, approvalStatus, postingStatus } = row;
  return { sourceRow, ...(part === undefined ? {} : { part }), voucherId, code, amount, approvalStatus, postingStatus, photoCount };
};

// Đợt 3a: tin kết quả do máy chủ dựng TẤT ĐỊNH từ biên nhận đã kiểm (mô hình chép NGUYÊN VĂN): số phiếu chi + tổng, số phiếu thu + tổng thu
// hồi, thực trả, số phiếu đã chi / chưa chi (phiếu thu: đã vào sổ / chờ duyệt), sổ quỹ, số ảnh mỗi phiếu, các dòng vừa hỏi thêm, cảnh báo vượt
// mức. Đợt 3b: biên nhận có mã đợt (SQL 20261209144613) ⇒ DÒNG CUỐI chỉ cách huỷ cả đợt (STATEMENT_CANCEL_LINE); biên nhận cũ (đợt ghi trước migration) không có dòng này. Review #612 Q1: kết nối
// không có khoá huỷ phiếu (income_expenses.cancel ⇒ expense.statement_cancel không dùng được) ⇒ không in dòng này (cancelable false).
// Một đường thu chi (25/12/2026): dòng chi nào cũng có ảnh nên ra Đã chi; «chưa chi, chờ duyệt» chỉ còn khi công ty còn bước duyệt.
export function statementResultText(receipt, { cancelable = true } = {}) {
  const spent = sumOf(receipt.vouchers), recovered = sumOf(receipt.incomeVouchers ?? []);
  const states = rows => {
    const posted = rows.filter(v => v.postingStatus === 'POSTED').length;
    const waiting = rows.filter(v => v.postingStatus !== 'POSTED' && v.approvalStatus !== 'APPROVED').length;
    return { posted, waiting, approved: rows.length - posted - waiting };
  };
  const paid = states(receipt.vouchers);
  const lines = [`Đã lập ${receipt.vouchers.length} phiếu chi, tổng ${thousands(spent)} đ` + (receipt.incomeMode === 'create'
    ? `; ${receipt.incomeVouchers.length} phiếu thu cho khoản thu hồi, tổng ${thousands(recovered)} đ; thực trả ${thousands(spent - recovered)} đ.` : '.'),
  `Đã chi: ${paid.posted} phiếu${paid.waiting ? `; chưa chi, chờ duyệt: ${paid.waiting} phiếu` : ''}${
    paid.approved ? `; chưa chi, đã duyệt: ${paid.approved} phiếu` : ''}.`];
  if (receipt.incomeMode === 'create') {
    const got = states(receipt.incomeVouchers);
    lines.push(`Phiếu thu đã vào sổ: ${got.posted} phiếu${got.waiting ? `; chờ duyệt: ${got.waiting} phiếu` : ''}${
      got.approved ? `; đã duyệt, chưa vào sổ: ${got.approved} phiếu` : ''}.`);
  }
  if (receipt.cashbooks?.length) lines.push(`Sổ quỹ: ${receipt.cashbooks.join(', ')}.`);
  lines.push(`Mỗi phiếu gắn ${receipt.photoCount} ảnh bảng kê.`);
  if (receipt.askedRows?.length) lines.push(`Dòng vừa hỏi thêm: ${receipt.askedRows.map(row => `dòng ${row}`).join(', ')}.`);
  if (receipt.incomeMode === 'skipped') lines.push(STATEMENT_INCOME_SKIPPED_RECEIPT(receipt.incomesSkipped));
  for (const { text, codes } of receipt.warnings ?? []) lines.push(`Lưu ý: ${text} Phiếu: ${codes.join(', ')}.`);
  if (receipt.batchCode !== undefined && cancelable === true) lines.push(STATEMENT_CANCEL_LINE(receipt.batchCode));
  return lines.join('\n');
}

// Một đường thu chi: cảnh báo vượt mức của các phiếu vừa chi, gom theo câu ({text, codes}); máy chủ bản cũ không có khoá này. Tiền đã ghi xong nên
// mục sai khuôn chỉ bị bỏ (không biến lần ghi thành "chưa rõ"); ký tự điều khiển bị bỏ để không chen được dòng lạ vào tin kết quả.
const statementWarnings = (warnings, vouchers) => {
  const codes = new Set(vouchers.map(row => row.code));
  return (Array.isArray(warnings) ? warnings : []).filter(row => keysExactly(row, ['text', 'codes']) && shortText(row.text, 200) &&
    Array.isArray(row.codes) && row.codes.length >= 1 && row.codes.length <= 30 && row.codes.every(code => codes.has(code)))
    .slice(0, 5).map(({ text, codes: list }) => ({ text: text.trim(), codes: [...list] }));
};

// A run and a later status read must report the same vouchers. Storage upload IDs are internal.
// Đợt 4: phiếu thu của dòng thu hồi tách riêng (incomeVouchers, cùng khuôn từng phiếu); incomeMode 'skipped' ⇒ không phiếu thu nào, kèm số
// khoản thu hồi và câu nhắc lập trên web. Kế hoạch không có dòng thu hồi ⇒ kết quả như Đợt 3.
// Đợt 3a: totals là số ĐỌC (có thể thiếu / lệch khi người gửi đã «ok» bản xem trước nêu chỗ lệch); thêm cashbooks, askedRows (biên nhận cũ
// không có) và tinKetQua.
export function statementReceipt(result, expected, { cancelable = true } = {}) {
  const { vouchers, voucherCount, photoCount } = result;
  const invalid = () => { throw new TypeError('invalid_expense_statement_receipt'); };
  const income = ['incomeMode', 'incomeVouchers', 'incomesSkipped'].some(key => Object.hasOwn(result, key));
  const totals = readTotals(result.totals);
  if (totals === null || !Array.isArray(vouchers) || vouchers.length < 1 || vouchers.length > 30 || !photoCountOk(photoCount) || voucherCount !== vouchers.length) invalid();
  // Đợt 3b: mọi ảnh của lệnh gắn vào mọi phiếu ⇒ photoCount = số ảnh của kế hoạch; mã đợt (có từ 20261209144613) đúng khuôn.
  if (expected && (!Array.isArray(expected.photos) || photoCount !== expected.photos.length)) invalid();
  const batchCode = result.batchCode;
  if (!(batchCode === undefined || (typeof batchCode === 'string' && BATCH_CODE.test(batchCode)))) invalid();
  if (expected && TOTAL_KEYS.some(key => (expected.totals[key] ?? null) !== (totals[key] ?? null))) invalid();
  if (expected && ((expected.incomes !== undefined) !== income || vouchers.length !== expected.items.length)) invalid();
  const cashbooks = result.cashbooks === undefined ? undefined : result.cashbooks;
  if (!(cashbooks === undefined || (Array.isArray(cashbooks) && cashbooks.length >= 1 && cashbooks.length <= 30 && cashbooks.every(name => shortText(name, 120)))))
    invalid();
  const askedRows = result.askedRows;
  if (!(askedRows === undefined || (Array.isArray(askedRows) && askedRows.length >= 1 && askedRows.length <= 30 &&
      askedRows.every((row, i) => Number.isSafeInteger(row) && row >= 1 && (i === 0 || row > askedRows[i - 1]))))) invalid();
  const ids = new Set();
  const verified = vouchers.map((row, i) => (row.part === undefined ? voucherRow(row, ids, expected?.items[i], photoCount) : null) ?? invalid());
  let out = { totals, voucherCount, photoCount, vouchers: verified, ...(batchCode === undefined ? {} : { batchCode }),
    ...(cashbooks === undefined ? {} : { cashbooks: [...cashbooks] }),
    ...(askedRows === undefined ? {} : { askedRows: [...askedRows] }) };
  const warnings = statementWarnings(result.warnings, verified);
  if (warnings.length) out = { ...out, warnings };
  if (income && result.incomeMode === 'create') {
    const rows = result.incomeVouchers;
    if (Object.hasOwn(result, 'incomesSkipped') || !Array.isArray(rows) || rows.length < 1 || rows.length + vouchers.length > 30 ||
        expected && rows.length !== expected.incomes.length) invalid();
    // Đợt 3b: phần của dòng chia theo toà ⇒ cùng sourceRow, part tăng đúng 1 (1, 2, …); dòng khác ⇒ sourceRow tăng hẳn.
    let last = 0, lastPart;
    const incomeVouchers = rows.map((row, i) => {
      const shown = voucherRow(row, ids, expected?.incomes[i], photoCount);
      if (shown === null || vouchers.some(v => v.sourceRow === shown.sourceRow)) invalid();
      if (shown.sourceRow === last ? !(lastPart !== undefined && shown.part === lastPart + 1)
        : shown.sourceRow < last || lastPart === 1 || (shown.part ?? 1) !== 1) invalid();
      last = shown.sourceRow; lastPart = shown.part;
      return shown;
    });
    if (lastPart === 1) invalid();
    out = { ...out, incomeMode: 'create', incomeVouchers };
  } else if (income) {
    if (result.incomeMode !== 'skipped' || Object.hasOwn(result, 'incomeVouchers') || !Number.isSafeInteger(result.incomesSkipped) ||
        result.incomesSkipped < 1 || result.incomesSkipped + vouchers.length > 30 ||
        expected && result.incomesSkipped !== expected.incomes.length) invalid();
    out = { ...out, incomeMode: 'skipped', incomesSkipped: result.incomesSkipped, ghiChu: STATEMENT_INCOME_SKIPPED_RECEIPT(result.incomesSkipped) };
  }
  return { ...out, tinKetQua: statementResultText(out, { cancelable }) };
}
