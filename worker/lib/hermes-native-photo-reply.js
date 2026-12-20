import { imageDetails } from './hermes-native-media.js';
import { providerTextReceipt } from './hermes-native-receipt.js';

// A missing frame, another sender/session, or a second album must never shift
// the meaning of "ảnh số 3". Without frame numbers use direct arrival order.
export function roomAlbum(item, source, limits, { allowCopies = false } = {}) {
  const rows = item.photos;
  if (!source || !rows?.length || rows.length > 10 || item.statementFrameConflict || item.statementOverflow ||
      item.statementReset || item.statementSplit || new Set(rows.map(p => p.layout).filter(Boolean)).size > 1) return null;
  // A forwarded album is data only. Never accept a mixed group or let
  // the original caption issue an instruction on behalf of this user.
  const copies = rows.some(row => row.sourceNote !== null);
  if (copies && (!allowCopies || !rows.every(row => row.roomCopy && row.sourceNote !== null &&
      (rows.length === 1 || row.layout)))) return null;
  for (const [i, row] of rows.entries()) {
    if (row.session !== source || (!copies && typeof row.directCaption !== 'string') ||
        row.state !== 'ready' || !row.bytes || row.declaredTotal.some(n => n >= 2 && n !== rows.length) ||
        (row.roomTotal >= 2 && row.roomTotal !== rows.length) ||
        (row.roomPosition != null && row.idInGroup !== null && row.roomPosition !== row.idInGroup)) return null;
    if (i) {
      const last = rows[i - 1];
      const gap = row.layout && row.layout === last.layout ? limits.waitMs : limits.settleMs;
      if (Math.abs(row.sentAt - last.sentAt) > gap || Math.abs(row.arrivedAt - last.arrivedAt) > gap) return null;
    }
  }
  const position = row => row.idInGroup ?? row.roomPosition;
  if (rows.every(row => position(row) == null)) return rows;
  if (rows.some(row => position(row) == null)) return null;
  const ordered = [...rows].sort((a, b) => position(a) - position(b));
  const first = position(ordered[0]);
  return first <= 1 && ordered.every((row, i) => position(row) === first + i) ? ordered : null;
}

export async function roomReply(rows, command, brighten, current) {
  if (!rows) return { text: 'Em chưa xác định được trọn bộ ảnh cần chỉnh. Anh gửi lại tối đa 10 ảnh cùng lúc, rồi nhắn riêng “Làm sáng ảnh” ngay sau đó nhé.' };
  const indices = command.indices ?? Array.from({ length: command.count ?? rows.length }, (_, i) => i + 1);
  if (indices.some(n => n > rows.length)) return { text: `Em chỉ nhận được ${rows.length} ảnh. Anh gửi lại đủ ảnh kèm yêu cầu làm sáng nhé.` };
  const attachments = [];
  let total = 0;
  try {
    for (const n of indices) {
      if (!current()) return null;
      const data = await brighten(rows[n - 1].bytes);
      const { width, height, extension } = imageDetails(data);
      total += data.length;
      if (total > 16 * 1024 * 1024) return { text: 'Bộ ảnh sau chỉnh sáng quá lớn. Anh chia thành các lượt ít ảnh hơn nhé.' };
      if (extension !== 'jpg' && extension !== 'jpeg') throw new Error('invalid_copy');
      attachments.push({ filename: `anh-sang-${n}.jpg`, data, metadata: { width, height, totalSize: data.length } });
    }
    return { attachments };
  } catch (error) {
    if (error?.code === 'busy') return { text: 'Em đang xử lý một bộ ảnh khác. Anh gửi lại ảnh kèm yêu cầu sau một lát nhé.' };
    return { text: 'Em chưa làm sáng được cả bộ nên chưa gửi ảnh nào. Anh gửi ảnh tĩnh JPG, PNG hoặc WebP tối đa 5 triệu điểm ảnh, cạnh tối đa 4096 px nhé.' };
  }
}

// zca-js 2.x, msg = '' so the provider must acknowledge *every* photo.
// Keep one terminal ID in the existing journal only after verifying them all.
export function roomReceipt(result, count) {
  const own = (obj, key) => obj && Object.getOwnPropertyDescriptor(obj, key)?.value;
  const rows = own(result, 'attachment');
  if (!Array.isArray(rows) || rows.length !== count || own(result, 'message') != null) return null;
  const ids = Array.from({ length: count }, (_, i) => providerTextReceipt({ message: own(rows, i) }));
  return ids.every(id => id && id.length <= 16) && new Set(ids).size === count ? ids.at(-1) : null;
}
