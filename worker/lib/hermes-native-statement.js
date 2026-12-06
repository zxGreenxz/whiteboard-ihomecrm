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

// Đợt 3 (05/12/2026): "đường lỏng". Chữ người dùng có ý lập phiếu chi theo bảng kê / ảnh nhưng không khớp ngữ
// pháp đóng ở trên chỉ được cấp lệnh CHỜ XÁC NHẬN (bản xem trước + tin «ok» do worker ghi nhận), không bao giờ ghi
// thẳng. Mẫu tất định, so trên chữ đã gập dấu: cần (1) động từ lập / tạo / làm / ghi / nhập / lên, tối đa ba từ, rồi
// "phiếu chi"; (2) chỉ tới nguồn: "bảng kê", hoặc theo / kèm / gắn / đính / từ / trong + tối đa hai từ + ảnh / hình /
// bảng / chứng từ; (3) không có dấu hỏi, ngoặc trích; phủ định / hoãn / điều kiện chỉ chặn khi tác động THẲNG lên động
// từ lập ("đừng lập", "không cần lập", "chưa lập", "khoan lập", "nếu … thì lập"), hoặc là câu hoãn / huỷ ("đợi chút",
// "thôi khỏi"). "dòng nào không rõ thì hỏi anh" không phải phủ định lệnh. Câu đúng ngữ pháp đóng cũng là có ý.
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd');
const wordsOf = text => ' ' + fold(text).replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
const INTENT_VERB = / (?:lap|tao|lam|ghi|nhap|len)(?: [a-z0-9]+){0,3} phieu chi /;
const INTENT_SOURCE = / (?:bang ke|(?:theo|kem|gan|dinh kem|dinh|tu|trong)(?: [a-z0-9]+){0,2} (?:anh|hinh|bang|chung tu|hoa don)) /;
const INTENT_VERB_WORD = '(?:lap|tao|lam|ghi|nhap|len)';
// Phủ định / hoãn đứng NGAY trước động từ lập (dấu phẩy chen giữa thì không: "không, lập phiếu chi …" là đính chính), cho phép
// tối đa hai trợ từ: cần, phải, nên, được, có, muốn, vội, kịp, hãy, vô.
const INTENT_NEGATED = new RegExp(' (?:dung|khong|ko|k|chua|khoan|chang|cha|khoi|hong|hok)(?: (?:can|phai|nen|duoc|co|muon|voi|kip|hay|vo)){0,2} ' +
  INTENT_VERB_WORD + ' ');
// Điều kiện lên chính việc lập: "nếu lập …", "nếu … thì (…) lập …".
const INTENT_CONDITIONAL = new RegExp(' neu (?:(?:[a-z0-9,]+ )*?thi (?:[a-z0-9]+ )?)?' + INTENT_VERB_WORD + ' ');
// Hoãn / huỷ cả câu.
const INTENT_HOLD = / (?:(?:doi|cho) (?:da|chut|xiu|ti)|thoi (?:khoi|khong|dung|bo|huy)) /;
// Chữ có dấu gập ra trùng một từ phủ định nhưng không phải từ phủ định (đúng / dùng ≠ đừng, Hồng ≠ hông, khói / khối ≠ khỏi,
// chà ≠ chả, chàng ≠ chẳng …) được đánh dấu riêng TRƯỚC khi gập dấu; gõ không dấu thì vẫn tính là phủ định (bảo thủ).
const NEGATION_SPELLINGS = new Set(['đừng', 'dung', 'không', 'khong', 'ko', 'k', 'chưa', 'chua', 'khoan', 'chẳng', 'chang', 'chả', 'cha', 'khỏi', 'khoi',
  'hông', 'hong', 'hok']);
const NEGATION_FOLDS = new Set([...NEGATION_SPELLINGS].map(fold));
const clauseWords = text => ' ' + fold(text.normalize('NFC').toLowerCase().replace(/[\p{L}\p{N}]+/gu, token =>
  NEGATION_FOLDS.has(fold(token)) && !NEGATION_SPELLINGS.has(token) ? fold(token) + 'x' : token))
  .replace(/[,:]+/g, ' , ').replace(/[^a-z0-9,]+/g, ' ').trim() + ' ';

export function isExpenseStatementIntent(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 || /[\x00-\x09\x0b-\x1f\x7f]/.test(text)) return false;
  if (/[?？"“”«»]/.test(text)) return false;
  // Mỗi câu / dòng xét riêng; một câu có phủ định / điều kiện lên việc lập, hoặc hoãn / huỷ, làm cả tin không có ý lập.
  const sentences = text.split(/[\n.!;]+/u).map(clauseWords);
  if (sentences.some(words => INTENT_NEGATED.test(words) || INTENT_CONDITIONAL.test(words) || INTENT_HOLD.test(words))) return false;
  const words = wordsOf(text);
  return text.split('\n').some(isDirectExpenseStatementOrder) || INTENT_VERB.test(words) && INTENT_SOURCE.test(words);
}

// Tập ĐÓNG lời xác nhận bản xem trước: một lời xác nhận rồi tối đa hai tiểu từ lịch sự trong tập đóng; có / không dấu
// (đúng dấu của từ, không gập dấu: "à" không phải "a"), hoa / thường, khoảng trắng (kể cả NBSP) gộp lại, bỏ . / ! ở cuối.
// Câu có thêm bất kỳ chữ nào khác không phải xác nhận ("ok nhưng sửa dòng 3", "ok chưa?", "được không?"). SQL kiểm lại
// đúng tập này (public.hermes_zalo_expense_statement_consent_v1).
export const STATEMENT_CONFIRM_BASES = Object.freeze(['ok', 'oke', 'okay', 'oki', 'okie', 'okê', 'đồng ý', 'dong y', 'xác nhận', 'xac nhan',
  'ghi đi', 'ghi di', 'lập đi', 'lap di', 'được', 'duoc', 'đc', 'dc', 'ừ', 'u', 'ừm', 'um', 'uh', 'yes']);
export const STATEMENT_CONFIRM_PARTICLES = Object.freeze(['ạ', 'a', 'á', 'nha', 'nhé', 'nhe', 'nè', 'ne', 'em', 'anh', 'chị', 'chi', 'bạn', 'ban',
  'luôn', 'luon', 'đi', 'di', 'rồi', 'roi']);
const CONFIRM_PATTERN = new RegExp('^(?:' + STATEMENT_CONFIRM_BASES.join('|') + ')(?: (?:' + STATEMENT_CONFIRM_PARTICLES.join('|') + ')){0,2}$', 'u');
export function isStatementConfirmation(text) {
  if (typeof text !== 'string' || text.length > 40 || /[\x00-\x1f\x7f]/.test(text)) return false;
  const words = text.normalize('NFC').toLowerCase().replace(/[ \u00a0\u2000-\u200a\u202f\u205f\u3000]+/gu, ' ').replace(/^ | $/g, '')
    .replace(/[.!]+$/u, '').replace(/^ | $/g, '');
  return CONFIRM_PATTERN.test(words);
}

// Dòng xác nhận do máy chủ dựng cho bản xem trước (mô hình chép nguyên văn vào tin gửi người dùng). Trả đúng dòng đó khi
// tin có ĐÚNG MỘT dòng như vậy (một mã), không thì null. Mã thật được máy chủ đối chiếu (mã + nguyên dòng đang hiệu lực).
const PREVIEW_LINE = /^Trả lời "ok" vào tin này để lập .{1,200} · mã XT-[ACDEFHJKMNPQRTUVWXY34679]{6}$/u;
export function statementPreviewLine(text) {
  if (typeof text !== 'string' || text.length > 32768) return null;
  const lines = [...new Set(text.split(/\r\n|\r|\n/).map(line => line.trim()).filter(line => PREVIEW_LINE.test(line)))];
  return lines.length === 1 ? lines[0] : null;
}

// Tin xem trước bot vừa gửi (worker gọi sau khi nhà cung cấp trả id tin): SQL ghi id tin + lúc bắt đầu gửi (đồng hồ
// worker) vào lệnh có đúng mã và đúng dòng xác nhận đang hiệu lực. Trả orderId hoặc null (không ghi nhận ⇒ không «ok» nào hợp lệ).
export async function recordZaloStatementPreview(sb, accountId, source, preview) {
  if (!source) return null;
  const { data, error } = await sb.rpc('hermes_zalo_expense_statement_preview_sent_v1', {
    p_account: accountId, p_instance: source.instanceId, p_generation: source.generation,
    p_sender: preview.senderUid, p_line: preview.line, p_message: preview.messageId, p_sent_ms: preview.sentMs,
  }).abortSignal(AbortSignal.timeout(5000));
  if (error) throw new Error('native_statement_preview_unavailable');
  return validStatementOrderId(data?.orderId) ? data.orderId : null;
}

// Lệnh chờ xác nhận: chỉ worker gọi (service_role). SQL tự giải lease, người gửi đã ghép, công ty và epoch.
// message / sentAt là ảnh mới nhất của album (neo của lệnh); messages là các tin chữ / chú thích làm nên lệnh, KHÁC neo.
export async function registerZaloStatementDraft(sb, accountId, source, draft) {
  if (!source) return null;
  const { data, error } = await sb.rpc('hermes_zalo_expense_statement_draft_v1', {
    p_account: accountId, p_instance: source.instanceId, p_generation: source.generation,
    p_sender: draft.senderUid, p_message: draft.providerMessageId, p_sent_ms: draft.sentAt,
    p_text: draft.text, p_photos: draft.photos, p_messages: draft.messages,
  }).abortSignal(AbortSignal.timeout(5000));
  if (error) throw new Error('native_statement_draft_unavailable');
  return validStatementOrderId(data?.orderId) ? data.orderId : null;
}

// Tin «ok» thật của người gửi, gắn vào ĐÚNG một tin xem trước đã ghi nhận: previewMessageId là tin được Trả lời
// (mode 'reply') hoặc tin bot gần nhất khi không có tin người dùng nào xen giữa (mode 'next'). observedMs: lúc worker
// thấy tin «ok» (cùng đồng hồ với lúc gửi tin xem trước). SQL chọn lệnh theo tin xem trước, kiểm mã và 15 phút rồi ghi vết.
export async function confirmZaloStatement(sb, accountId, source, reply) {
  if (!source) return null;
  const { data, error } = await sb.rpc('hermes_zalo_expense_statement_consent_v1', {
    p_account: accountId, p_instance: source.instanceId, p_generation: source.generation,
    p_sender: reply.senderUid, p_message: reply.providerMessageId, p_sent_ms: reply.sentAt, p_text: reply.text,
    p_observed_ms: reply.observedMs, p_preview_message: reply.previewMessageId, p_mode: reply.mode,
  }).abortSignal(AbortSignal.timeout(5000));
  if (error) throw new Error('native_statement_consent_unavailable');
  return validStatementOrderId(data?.orderId) ? data.orderId : null;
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
