// Canonicalize the source notation before the batch is bound to its DM order.
// Entity resolution and permission checks still run in CRM under the caller's identity.
const BUILDING_CODE = /^\d{1,6}[a-z][a-z0-9]{0,12}$/i;
const ROOM_BUILDING = /^(\d{1,5}[a-z]?)\s*[-–—]\s*(\d{1,6}[a-z][a-z0-9]{0,12})$/i;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();
const appliance = /\b(?:may (?:lanh|giat)|dieu hoa)\b/;
const serviceWork = /\b(?:sua(?: chua)?|bao tri|ve sinh|vs)\b/;
const purchase = /\b(?:mua|thanh ly|ban may)\b/;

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
      (row.category === undefined || typeof row.category === 'string' && fold(row.category.trim()) === 'dien may')) {
    const description = fold(row.content);
    if (appliance.test(description) && serviceWork.test(description) && !purchase.test(description)) {
      next.category = categoryDefault;
    }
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
