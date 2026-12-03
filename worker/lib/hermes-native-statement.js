import { nativeId } from './hermes-native-config.js';

// The capability is issued for a complete, directly captioned provider album.
// Ordinary chat/media coalescing also accepts nearby text for convenience; its
// temporal proximity is insufficient to authorize a financial write.
// Closed grammar for a personal instruction: a create clause alone, or paired with
// an attachment clause in either order. No substring matching on arbitrary chat.
const allVouchers = '(?:(?:tat ca|toan bo)(?: cac)?|het|cac)';
const createClause = '(?:tao|lap|ghi|lam) (?:' + allVouchers + ' )?phieu chi' +
  '(?: (?:theo|tu|cho) (?:(?:ca|toan bo) )?bang(?: ke)?(?: (?:nay|tren|o tren))?)?';
const attachClause = '(?:kem|gan|dinh kem|dinh) (?:ca )?(?:hai|2) (?:anh|hinh)(?: nay)?' +
  '(?: (?:vao |cho |tren )?(?:tung|moi|' + allVouchers + ') phieu(?: chi)?(?: (?:nay|tren|o tren))?)?';
const joinClauses = '(?:,? va |,? )';
const createExpense = new RegExp('^(?:(?:em|bot) )?(?:' + createClause + '(?:' + joinClauses + attachClause + ')?|' +
  attachClause + joinClauses + createClause + ')(?: giup (?:anh|em|minh|toi))?(?: (?:nhe|nha))?[.!]?$');

export function isDirectExpenseStatementOrder(text) {
  if (typeof text !== 'string' || text.length > 500 || /[\x00-\x1f\x7f]/.test(text)) return false;
  const normalized = text.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd').replace(/ +/g, ' ');
  return createExpense.test(normalized);
}

// Only the native worker calls this RPC. The SQL side resolves the live lease,
// paired sender, account, organization and connection epoch from its own state.
export async function registerZaloStatementOrder(sb, accountId, source, order) {
  if (!source) return null;
  const { data, error } = await sb.rpc('hermes_zalo_expense_statement_order_v1', {
    p_account: accountId, p_instance: source.instanceId, p_generation: source.generation,
    p_sender: order.senderUid, p_message: order.providerMessageId, p_sent_ms: order.sentAt,
    p_confirmation: order.text, p_photos: order.photos,
  }).abortSignal(AbortSignal.timeout(5000));
  if (error) throw new Error('native_statement_order_unavailable');
  return validStatementOrderId(data?.orderId) ? data.orderId : null;
}

export const validStatementOrderId = value => typeof value === 'string' && value.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export const STATEMENT_ALBUM_TTL_MS = 24 * 3600_000;
// Version 1 kept two locally observed photos and had no provider count or
// frame positions. A reply after an upgrade must not acquire authority from it.
const albumPrefix = 'native.expense.album.v2 ';
export const validPhotoRef = ref => typeof ref === 'string' && ref.length === 37 && /^zimg_[0-9a-f]{32}$/.test(ref);

export function completeStatementAlbum(photos) {
  if (!Array.isArray(photos) || photos.length !== 2) return false;
  const [first, second] = photos;
  return photos.every(photo => photo && nativeId(photo.messageId) && nativeId(photo.layout) && photo.totalItemInGroup === 2 &&
    (photo.idInGroup === 0 || photo.idInGroup === 1)) && first.layout === second.layout &&
    first.idInGroup !== second.idInGroup && first.messageId !== second.messageId;
}

export function encodeStatementAlbum(photos, refs) {
  if (!completeStatementAlbum(photos) || !Array.isArray(refs) || refs.length !== 2 || !refs.every(validPhotoRef) || refs[0] === refs[1]) return null;
  return albumPrefix + JSON.stringify(photos.map((row, index) => ({
    messageId: row.messageId, sentAt: row.sentAt, layout: row.layout, idInGroup: row.idInGroup, totalItemInGroup: row.totalItemInGroup,
    photoRef: refs[index], sha256: row.sha256, mime: row.mime, bytes: row.bytes.length,
  })));
}

export function decodeStatementAlbum(record) {
  if (record?.status !== 'accepted' || typeof record.text !== 'string' || !record.text.startsWith(albumPrefix)) return null;
  try {
    const rows = JSON.parse(record.text.slice(albumPrefix.length));
    if (completeStatementAlbum(rows) && rows[0].messageId === record.messageId && rows.every(row =>
        Number.isSafeInteger(row.sentAt) && validPhotoRef(row.photoRef) && typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256) &&
        ['image/jpeg','image/png','image/webp'].includes(row.mime) && Number.isInteger(row.bytes) && row.bytes > 0 && row.bytes <= 5 * 1024 * 1024) &&
        rows[0].sha256 !== rows[1].sha256 && rows[0].photoRef !== rows[1].photoRef) return rows;
  } catch { /* A malformed receipt cannot establish any authority. */ }
  return null;
}
