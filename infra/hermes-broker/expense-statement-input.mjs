// Canonicalize the source notation before the batch is bound to its DM order.
// Entity resolution and permission checks still run in CRM under the caller's identity.
const BUILDING_CODE = /^\d{1,6}[a-z][a-z0-9]{0,12}$/i;
const ROOM_BUILDING = /^(\d{1,5}[a-z]?)\s*[-–—]\s*(\d{1,6}[a-z][a-z0-9]{0,12})$/i;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

// Mirror of public.ie_dien_lanh_text_v1 (supabase/migrations/20261204055228_ie_quick_entry_shared_rules_v4.sql), the one
// definition of "refrigeration appliance" shared by category suggestion and app_private.hermes_statement_context_v1.
// ie-quick-entry-rules-sql.test.mjs pins every pattern string and compares results with SQL on the same sentences.
export const DIEN_LANH_PATTERNS = Object.freeze({
  accHit: ' (máy lạnh|máy điều hoà|máy điều hòa|điều hoà|điều hòa|máy giặt|tủ lạnh|tủ đông|tủ mát|sạc gas|bơm gas|nạp gas) ',
  accBuy: ' (mua|bán|thanh lý|thanh lí)( (thêm|mới|lại|về|cái|chiếc|bộ|giúp|hộ|dùm|giùm|và|lắp|đặt|[0-9]+))* (máy lạnh|máy điều hoà|máy điều hòa|điều hoà|điều hòa|máy giặt|tủ lạnh|tủ đông|tủ mát) ',
  accBill: '^ nước (máy lạnh|máy điều hoà|máy điều hòa|điều hoà|điều hòa|máy giặt|tủ lạnh|tủ đông|tủ mát) | (tiền|hoá đơn|hóa đơn) (điện|nước) (máy lạnh|máy điều hoà|máy điều hòa|điều hoà|điều hòa|máy giặt|tủ lạnh|tủ đông|tủ mát) ',
  bareHit: ' (may lanh|may dieu hoa|dieu hoa|may giat|tu lanh|tu mat|sac gas|bom gas|nap gas) ',
  bareBuy: ' (mua|ban|thanh ly|thanh li)( (them|moi|lai|ve|cai|chiec|bo|giup|ho|dum|gium|va|lap|dat|[0-9]+))* (may lanh|may dieu hoa|dieu hoa|may giat|tu lanh|tu mat) ',
  bareBill: '^ nuoc (may lanh|may dieu hoa|dieu hoa|may giat|tu lanh|tu mat) | (tien|hoa don) (dien|nuoc) (may lanh|may dieu hoa|dieu hoa|may giat|tu lanh|tu mat) ',
});
const dienLanh = Object.fromEntries(Object.entries(DIEN_LANH_PATTERNS).map(([key, source]) => [key, new RegExp(source, 'u')]));

// Mirror of public.ie_quick_text_v1(text, bare): NFC, lower case, every run of characters other than letters, digits,
// '/' and space becomes one space, padded with one space on each side; bare also drops diacritics and maps đ to d.
export function quickText(text, bare = false) {
  const accented = ' ' + String(text ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{Nd}/ ]+/gu, ' ')
    .replace(/ +/g, ' ').replace(/^ +| +$/g, '') + ' ';
  return bare ? accented.normalize('NFD').replace(/[̀-ͯ]/g, '').replaceAll('đ', 'd') : accented;
}

// Text typed without any diacritics is matched against the bare patterns only, accented text against the accented ones.
export function isDienLanhText(text) {
  const accented = quickText(text), bare = quickText(text, true);
  if (accented === bare) return dienLanh.bareHit.test(bare) && !dienLanh.bareBuy.test(bare) && !dienLanh.bareBill.test(bare);
  return dienLanh.accHit.test(accented) && !dienLanh.accBuy.test(accented) && !dienLanh.accBill.test(accented);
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

export function normalizeExpenseStatementInput(params, { categoryDefault } = {}) {
  if (!plain(params) || !Array.isArray(params.items)) return params;
  return { ...params, items: params.items.map(row => normalizeRow(row, categoryDefault)) };
}

// Amounts are integer VND from the table and transfer evidence. Never repair a discrepancy by changing a row.
export function expenseStatementTotalsMatch(params) {
  if (!plain(params) || !Array.isArray(params.items) || !plain(params.totals)) return false;
  const { count, expense, offset, paid } = params.totals;
  if (![count, expense, offset, paid].every(Number.isSafeInteger) ||
      count !== params.items.length || count < 1 || count > 30 || offset > 0 || paid < 0) return false;
  let previous = 0;
  let total = 0n;
  for (const row of params.items) {
    if (!plain(row) || !Number.isSafeInteger(row.sourceRow) || row.sourceRow <= previous ||
        !Number.isSafeInteger(row.amount) || row.amount <= 0) return false;
    previous = row.sourceRow;
    total += BigInt(row.amount);
  }
  return total === BigInt(expense) && total + BigInt(offset) === BigInt(paid);
}
