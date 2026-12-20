// Closed, read-only lookups within the page guide. No dynamically selected RPCs.
const reads = Object.freeze({
  'web:buildings': 'areas.view',
  'web:templates': 'templates.view',
  'web:settings': 'settings.view',
  'web:sale_phong': 'sale_phong.view',
  'web:dashboard': 'dashboard.view',
  'web:dashboard:finance': 'dashboard.view_finance',
  'web:thu_tien': 'thu_tien.report',
  'web:auto_debt': 'auto_debt.view',
  'web:users': 'users.view',
  'web:sale_phong:analytics': 'sale_phong.view_analytics',
});
export const WEB_ORG_READ_KEYS = Object.freeze(Object.values(reads));
export const webReadKey = page => typeof page === 'string' && Object.hasOwn(reads, page) ? reads[page] : undefined;
export const isWebRead = key => Object.values(reads).includes(key);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const subscriptions = Object.freeze({
  'dashboard.view': Object.freeze(['buildings.view','rooms.view','contracts.view']),
  'dashboard.view_finance': Object.freeze(['dashboard.view','buildings.view','invoices.view']),
  'thu_tien.report': Object.freeze(['buildings.view','thu_tien.view','invoices.view']),
});
export const canReadWeb = (read, key) => Array.isArray(read) && isWebRead(key) &&
  read.includes(key) && (key !== 'sale_phong.view_analytics' || read.includes('sale_phong.view')) &&
  (subscriptions[key] ?? []).every(extra => read.includes(extra));
export const webSearch = (key, value) => isWebRead(key) && typeof value === 'string' &&
  [...value].length <= 100 && !/[\p{Cc}]/u.test(value) && (key === 'users.view' ?
    /^[A-Za-zÀ-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ '-]{0,80}$/u.test(value) : subscriptions[key] ? uuid(value) :
    ['templates.view','areas.view'].includes(key) || value === '');

const fields = (item, keys) => item !== null && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).length === keys.length && keys.every(key => Object.hasOwn(item, key));
const short = (text, max) => typeof text === 'string' && [...text].length <= max && !/\p{Cc}/u.test(text);
const templates = ['deposit_contract', 'lease_contract', 'handover_report', 'invoice', 'receipt', 'other'];

const count = n => Number.isSafeInteger(n) && n >= 0;
const month = m => typeof m === 'string' && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(m);
const validWeek = (from,to) => {
  const valid = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  return valid(from) && valid(to) && Date.parse(to)-Date.parse(from) === 6*86400000;
};
export function validWebRead(data, key, organizationId, search) {
  if (!fields(data, ['organizationId', 'permission', 'items']) || data.organizationId !== organizationId ||
      data.permission !== key || !Array.isArray(data.items)) return false;
  if (key === 'users.view') return data.items.length <= 20 && data.items.every(row =>
    fields(row,['membershipId','name']) && uuid(row.membershipId) && short(row.name,80) &&
    /^[A-Za-zÀ-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ]+([ '-][A-Za-zÀ-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ]+)+$/u.test(row.name));
  if (key === 'sale_phong.view_analytics') {
    const [r] = data.items;
    return data.items.length === 1 && fields(r,['fromDate','toDate','roomOpens','impressions','contactClicks','favorites','depositDialogs']) &&
      validWeek(r.fromDate,r.toDate) && [r.roomOpens,r.impressions,r.contactClicks,r.favorites,r.depositDialogs].every(count);
  }
  if (key === 'templates.view') return data.items.length <= 20 && data.items.every(row =>
    fields(row, ['id', 'code', 'name', 'type', 'isDefault']) && typeof row.id === 'string' &&
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.id) && short(row.code, 50) && short(row.name, 120) &&
    templates.includes(row.type) && typeof row.isDefault === 'boolean');
  const [item] = data.items;
  if (key === 'areas.view') return data.items.length <= 20 && data.items.every(row =>
    fields(row,['id','name','status']) && uuid(row.id) && short(row.name,120) && ['ACTIVE','INACTIVE'].includes(row.status));
  if (key === 'auto_debt.view') return data.items.length === 1 && fields(item,['total','enabled']) &&
    count(item.total) && count(item.enabled) && item.enabled <= item.total;
  if (subscriptions[key]) {
    if (data.items.length !== 1 || !uuid(search) || item?.buildingId !== search) return false;
    if (key === 'dashboard.view') return fields(item,['buildingId','totalRooms','occupiedRooms','reservedRooms','expiringContracts30d']) &&
      [item.totalRooms,item.occupiedRooms,item.reservedRooms,item.expiringContracts30d].every(count);
    if (!month(item.month)) return false;
    if (key === 'dashboard.view_finance') return fields(item,['buildingId','month','revenueThisMonth','totalDebt']) &&
      Number.isSafeInteger(item.revenueThisMonth) && count(item.totalDebt);
    return key === 'thu_tien.report' && fields(item,['buildingId','month','invoiceCount','roundingAmount','roundingCount']) &&
      [item.invoiceCount,item.roundingAmount,item.roundingCount].every(count) && item.invoiceCount <= item.roundingCount;
  }
  if (data.items.length !== 1 || typeof item?.stored !== 'boolean') return false;
  if (key === 'settings.view') return fields(item, ['stored', 'showExpiringContracts']) && typeof item.showExpiringContracts === 'boolean';
  return key === 'sale_phong.view' && fields(item, ['stored', 'soonDays']) &&
    Number.isSafeInteger(item.soonDays) && item.soonDays >= 0 && item.soonDays <= 365;
}
