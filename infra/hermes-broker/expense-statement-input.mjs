// Canonicalize the source notation before the batch is bound to its DM order.
// Entity resolution and permission checks still run in CRM under the caller's identity.
const BUILDING_CODE = /^\d{1,6}[a-z][a-z0-9]{0,12}$/i;
const ROOM_BUILDING = /^(\d{1,5}[a-z]?)\s*[-–—]\s*(\d{1,6}[a-z][a-z0-9]{0,12})$/i;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

// Mirror of public.ie_dien_lanh_text_v1 (supabase/migrations/20261204055228_ie_quick_entry_shared_rules_v4.sql), the one
// definition of "refrigeration appliance" shared by category suggestion and app_private.hermes_statement_context_v1.
// ie-quick-entry-rules-sql.test.mjs pins every pattern string and compares results with SQL on the same sentences.
// Every pattern runs on quickText(text) — diacritics kept as typed — and lists both accented and bare words, so an appliance typed
// without diacritics inside an accented sentence ("vệ sinh may lanh") still matches while "tự động" never becomes "tu dong".
const DEVICE = 'máy lạnh|máy điều hoà|máy điều hòa|điều hoà|điều hòa|máy giặt|tủ lạnh|tủ đông|tủ mát|may lanh|may dieu hoa|dieu hoa|may giat|tu lanh|tu mat';
// Quantity / unit words allowed between "mua" and the part it buys, and the parts / consumables that make a purchase a repair.
const QTY = '[0-9]+|một|mot|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|muoi|vài|vai|mấy|cái|cai|chiếc|chiec|bộ|bo|con|cục|cuc|sợi|soi|cuộn|cuon|cây|cay|m|mét|met|thêm|them';
const PART = `ron|gioăng|gioang|tụ|tu(?= (may|dien) )|board|bo mạch|bo mach|(gas|ga)(?= (lạnh|lanh|${DEVICE}) )|block|lốc|mô tơ|môtơ|mo to|moto|motor|cảm biến|cam bien|phao|van (cấp|xả|nước|gas|điện từ|cap|xa|nuoc|dien tu)|bơm xả|bom xa|dây curoa|day curoa|curoa|bạc đạn|bac dan|lưới lọc|luoi loc|ống đồng|ong dong|linh kiện|linh kien|phụ tùng|phu tung|vật tư|vat tu|nhớt|nhot`;
// An appliance right after a connector (quantity words and the fillers theo / cả / lại / các / những may stand between) is a second
// thing bought ("mua ống đồng và máy lạnh", "mua vật tư và 2 máy lạnh", "mua vật tư kèm theo máy lạnh"); connectors and counts elsewhere
// between the part and the appliance do not block ("mua ống đồng 5 mét lắp máy lạnh", "mua tụ cho 2 máy lạnh", "mua ron, tụ máy giặt").
// Commas, semicolons, + and &, and a dash "-" / "–" with spaces on both sides, in the raw text become "và" (sep) before the buying rule
// runs, because quickText drops them ("mua ống đồng, máy lạnh cho phòng 301", "mua ống đồng - máy lạnh mới"); "103-102lvt" is untouched.
const CONN = 'và|va|kèm|kem|với|voi|cùng|cung';
const FILL = 'theo|cả|ca|lại|lai|các|cac|những|nhung|bon|nam|sau|bay|tam|chin';
export const DIEN_LANH_PATTERNS = Object.freeze({
  device: ` (${DEVICE}) `,
  gas: ' (sạc|bơm|nạp|sac|bom) (gas|ga) | nap gas ',
  kitchen: ' (bình|bếp|binh|bep) (gas|ga) | (gas|ga) (cho )?(bếp|bep|bình|binh|bật lửa|bat lua|hộp quẹt|hop quet|bật quẹt|bat quet|xe|mini) | (bật lửa|bat lua|hộp quẹt|hop quet|bật quẹt|bat quet) ',
  bill: `^ (điện|nước|dien|nuoc) (${DEVICE}) | (trả|đóng|chi|phí|tiền|hoá đơn|hóa đơn|thanh toán|nộp|dong|phi|tien|hoa don|thanh toan|nop) (điện|nước|dien|nuoc) (${DEVICE}) `,
  semi: ' (bán|ban) (tự động|tu dong) ',
  sell: ` (bán|thanh lý|thanh lí|thanh ly|thanh li) | ban( (thêm|them|lại|lai|cái|cai|chiếc|chiec|bộ|bo|một|mot|hai|ba|[0-9]+))* (${DEVICE}) `,
  buy: ' (mua|sắm) ',
  buyObj: ` (mua|sắm)( (${QTY}))* (${PART}) `,
  buyPart: ` (mua|sắm)( (${QTY}))* (${PART}) ((?!(${CONN})( (${QTY}|${FILL}))* (${DEVICE}) )\\S+ )*(${DEVICE}) `,
  sep: '[,;+&]| +[-–] +',
});
// The three money-flow owner rules at the head of c_owner in public.ie_category_suggest_v1 (bo_sung_hoan_coc, tra_tien_thua_khach, noi_bo),
// same strings and same matching (bare patterns only when the whole text is typed without diacritics): a text matching one of them is
// never Điện lạnh, even when that rule's own exclusions reject it ("hoàn cọc khách trừ tiền lắp máy lạnh").
export const DIEN_LANH_MONEY_FLOW = Object.freeze({
  acc: Object.freeze([' (hoàn|trả|trả lại) cọc | bổ sung hoàn cọc ',
    ' thối tiền | khách đóng dư | đóng dư tiền phòng | tiền phòng \\d+ ngày | hoàn (lại )?(\\d+ ngày )?tiền phòng | tiền phòng thừa ',
    ' kết tiền (resident|sổ|quỹ) | kết sổ | bàn giao (tiền|về sổ|(a|anh|chị|c|em|cô|chú)) | (chuyển|chi|đóng) (tiền \\S+ )?(dùm|giùm|hộ) (a|anh|chị|c|em|cô|chú) ']),
  bare: Object.freeze([' hoan coc | tra lai coc ', ' thoi tien | khach dong du ',
    ' ket tien (resident|so|quy) | ket so | ban giao (tien|ve so|a|anh|chi) | (chuyen|chi|dong) (tien \\S+ )?(dum|gium) (a|anh|chi|c|em|co|chu) ']),
});
const dienLanh = Object.fromEntries(Object.entries(DIEN_LANH_PATTERNS).map(([key, source]) => [key, new RegExp(source, 'u')]));
const strip = (text, key) => text.replace(new RegExp(DIEN_LANH_PATTERNS[key], 'gu'), ' ');
const moneyFlow = { acc: DIEN_LANH_MONEY_FLOW.acc.map(source => new RegExp(source, 'u')), bare: DIEN_LANH_MONEY_FLOW.bare.map(source => new RegExp(source, 'u')) };

// Mirror of public.ie_quick_text_v1(text, bare): NFC, lower case, every run of characters other than letters, digits,
// '/' and space becomes one space, padded with one space on each side; bare also drops diacritics and maps đ to d.
export function quickText(text, bare = false) {
  const accented = ' ' + String(text ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{Nd}/ ]+/gu, ' ')
    .replace(/ +/g, ' ').replace(/^ +| +$/g, '') + ' ';
  return bare ? accented.normalize('NFD').replace(/[̀-ͯ]/g, '').replaceAll('đ', 'd') : accented;
}

// An appliance, or charging gas that is not kitchen / lighter / vehicle gas; never an appliance's electricity / water bill nor a
// money-flow text; never selling or liquidating ("bán tự động" is a washer type, not a sale); buying counts only when every "mua"
// takes a repair part or consumable as its direct object and the appliance comes after it, not right after a connector or a separator
// (remote, battery, controller are not parts).
export function isDienLanhText(text) {
  const a = quickText(text), b = quickText(text, true);
  if (!(dienLanh.device.test(a) || (dienLanh.gas.test(a) && !dienLanh.kitchen.test(a))) || dienLanh.bill.test(a)
    || moneyFlow.acc.some(re => re.test(a)) || (a === b && moneyFlow.bare.some(re => re.test(b)))) return false;
  const m = strip(a, 'semi');
  if (dienLanh.sell.test(m)) return false;
  if (!dienLanh.buy.test(m)) return true;
  // Only the buyPart test sees the separators turned into "và"; stripping the direct objects and the kitchen test keep the plain text,
  // so separators can only reject more texts, never accept new ones.
  const j = strip(quickText(String(text ?? '').replace(new RegExp(DIEN_LANH_PATTERNS.sep, 'gu'), ' và ')), 'semi');
  return dienLanh.buyPart.test(j) && !dienLanh.buy.test(strip(m, 'buyObj')) && !dienLanh.kitchen.test(m);
}

function normalizeRow(row, categoryDefault) {
  if (!plain(row)) return row;
  const next = { ...row };
  if (typeof row.buildingName === 'string') {
    const value = row.buildingName.trim();
    const parts = ROOM_BUILDING.exec(value);
    if (parts && (row.roomName === undefined ||
        typeof row.roomName === 'string' && row.roomName.trim().toUpperCase() === parts[1].toUpperCase())) {
      next.roomName = parts[1].toUpperCase();
      next.buildingName = parts[2].toUpperCase();
    } else if (BUILDING_CODE.test(value)) {
      next.buildingName = value.toUpperCase();
    }
  }
  if (typeof categoryDefault === 'string' && categoryDefault && typeof row.content === 'string' &&
      (row.category === undefined || typeof row.category === 'string' && fold(row.category.trim()) === 'dien may') &&
      isDienLanhText(row.content)) {
    next.category = categoryDefault;
  }
  return next;
}

// Dòng thu hồi (incomes, Đợt 4) chỉ tách mã phòng / toà; KHÔNG bao giờ nhận hạng mục dịch vụ mặc định (hạng mục THU do CRM chọn hoặc hỏi).
export function normalizeExpenseStatementInput(params, { categoryDefault } = {}) {
  if (!plain(params) || !Array.isArray(params.items)) return params;
  return { ...params, items: params.items.map(row => normalizeRow(row, categoryDefault)),
    ...(Array.isArray(params.incomes) ? { incomes: params.incomes.map(row => normalizeRow(row, undefined)) } : {}) };
}

const STATEMENT_ROWS_MAX = 30;
const vnd = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
export const STATEMENT_TOTALS_DETAIL = 'Đối chiếu số thứ tự dòng, số khoản, tổng chi, khoản thu hồi và số thực chuyển với bảng kê và chứng từ.';
// Amounts are integer VND from the table and transfer evidence. Never repair a discrepancy by changing a row.
// null = khớp; chuỗi = câu tĩnh nói ĐÚNG chỗ lệch (Đợt 4: tổng dòng thu hồi khác −totals.offset, quá 30 dòng, số dòng trùng / lùi).
export function expenseStatementTotalsProblem(params) {
  if (!plain(params) || !Array.isArray(params.items) || !plain(params.totals)) return STATEMENT_TOTALS_DETAIL;
  const { count, expense, offset, paid } = params.totals;
  if (![count, expense, offset, paid].every(Number.isSafeInteger) ||
      count !== params.items.length || count < 1 || count > STATEMENT_ROWS_MAX || offset > 0) return STATEMENT_TOTALS_DETAIL;
  let previous = 0;
  let total = 0n;
  for (const row of params.items) {
    if (!plain(row) || !Number.isSafeInteger(row.sourceRow) || row.sourceRow <= previous ||
        !Number.isSafeInteger(row.amount) || row.amount <= 0) return STATEMENT_TOTALS_DETAIL;
    previous = row.sourceRow;
    total += BigInt(row.amount);
  }
  if (total !== BigInt(expense) || total + BigInt(offset) !== BigInt(paid)) return STATEMENT_TOTALS_DETAIL;
  // Review #588 Nit 2: thu hồi lớn hơn chi (thực trả âm) — số đã khớp nhau nhưng bot không lập bảng này (mặc định của điều phối 05/12/2026,
  // chờ chủ chốt): nói đúng lý do, không bảo đối chiếu lại số.
  if (paid < 0) {
    return `Tổng thu hồi của bảng (${vnd(-offset)} đ) lớn hơn tổng chi (${vnd(expense)} đ) nên thực trả âm; bot chỉ lập bảng kê có thực trả `
      + 'từ 0 đ trở lên. Bảng này lập trên web, không sửa số hay bỏ dòng cho khớp. Chưa lập phiếu nào.';
  }
  if (params.incomes === undefined) return null;
  const incomes = params.incomes;
  if (!Array.isArray(incomes) || incomes.length < 1) return STATEMENT_TOTALS_DETAIL;
  if (params.items.length + incomes.length > STATEMENT_ROWS_MAX) {
    return `Bảng kê có ${params.items.length} dòng chi và ${incomes.length} dòng thu hồi; một lệnh tối đa ${STATEMENT_ROWS_MAX} dòng cả hai loại. `
      + 'Lập phần còn lại trên web, không gộp hay bỏ dòng cho vừa.';
  }
  const expenseRows = new Set(params.items.map(row => row.sourceRow));
  let last = 0;
  let recovered = 0n;
  for (const row of incomes) {
    if (!plain(row) || !Number.isSafeInteger(row.amount) || row.amount <= 0) return STATEMENT_TOTALS_DETAIL;
    if (!Number.isSafeInteger(row.sourceRow) || row.sourceRow <= last || expenseRows.has(row.sourceRow)) {
      return 'Số thứ tự dòng (sourceRow) của các dòng thu hồi phải tăng dần, đúng số dòng trên bảng kê và không trùng số dòng chi nào.';
    }
    last = row.sourceRow;
    recovered += BigInt(row.amount);
  }
  if (recovered !== -BigInt(offset)) {
    return `Tổng các dòng thu hồi (incomes) là ${vnd(recovered)} đ nhưng khoản thu hồi của bảng (totals.offset) là ${vnd(-BigInt(offset))} đ. `
      + 'Đọc lại từng dòng thu hồi và ô tổng trên bảng kê; không sửa số cho khớp. Chưa ghi phiếu nào.';
  }
  return null;
}
export const expenseStatementTotalsMatch = params => expenseStatementTotalsProblem(params) === null;
