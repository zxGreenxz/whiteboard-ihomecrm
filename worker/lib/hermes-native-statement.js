import { nativeId } from './hermes-native-config.js';
import { nativeDigest } from './hermes-native-journal.js';

// Số ảnh của MỘT lệnh bảng kê (Đợt 3b, 09/12/2026): từ STATEMENT_PHOTO_MIN đến STATEMENT_PHOTO_MAX ảnh gửi cùng một lần (ảnh bảng kê và
// ảnh chuyển khoản). SQL (app_private.hermes_statement_photos_ok_v1) và connector (expense.statement_create) nhận đúng khoảng này; adapter
// giữ bản sao (_STATEMENT_PHOTO_MIN / _STATEMENT_PHOTO_MAX; upstream.test.mjs truyền hai số này cho probe đối chiếu, cùng tập
// STATEMENT_REASONS). Đổi khoảng: đổi ở đây, adapter, SQL, connector. Hơn STATEMENT_PHOTO_MAX ảnh trong một lần gửi ⇒ photo_limit, không
// cấp lệnh nào, kể cả cho phần tràn bị tách thành nhóm riêng (bridge đánh dấu statementOverflow).
// Cửa sổ phát hành: worker này đi cùng SQL / connector nhận 1..6 ảnh. Worker mới chạy với SQL cũ (đúng 2 ảnh) thì lệnh 1 ảnh hay 3–6 ảnh
// bị RPC từ chối ⇒ server_refused (không ghi gì); thứ tự phát hành (SQL + connector trước, worker sau) tránh được cửa sổ này.
export const STATEMENT_PHOTO_MIN = 1;
export const STATEMENT_PHOTO_MAX = 6;
// Trần mỗi ảnh của lệnh (SQL hermes_statement_photos_ok_v1, /mcp/voucher-photo).
export const STATEMENT_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
// Cửa sổ mảnh chữ của lệnh chờ xác nhận, đúng SQL hermes_zalo_expense_statement_draft_v1: p_messages 0..10 mảnh, mỗi mảnh trong
// [neo − 6 phút, neo + 2 phút] (cả hai biên); p_text 1..2000 ký tự. Worker tự kiểm trước khi gọi RPC để trả đúng mã lý do.
export const STATEMENT_TEXT_AFTER_PHOTOS_MS = 120_000;
export const STATEMENT_TEXT_BEFORE_PHOTOS_MS = 360_000;
export const STATEMENT_MAX_MESSAGES = 10;
export const STATEMENT_TEXT_MAX = 2000;

// Đợt 2 (09/12/2026, sự cố Zalo PC 08/12): tư cách mang lệnh bảng kê của một nhóm ảnh KHÔNG còn dựa vào bộ đếm album của Zalo
// (idInGroup / totalItemInGroup / isGroupLayout chỉ dùng để xếp thứ tự; thiếu hay lệch kiểu không làm trượt). Nhóm do worker tự gom đủ
// tư cách khi: STATEMENT_PHOTO_MIN..STATEMENT_PHOTO_MAX ảnh, mọi ảnh do chính người đã ghép gửi TRỰC TIẾP trong phiên đang hoạt động (không
// chuyển tiếp / trích dẫn), tải xong, mỗi ảnh ≤ 5 MiB, sha256 khác nhau, và được GỬI CÙNG MỘT LẦN theo cả giờ Zalo ghi (sentAt) lẫn giờ worker
// nhận (arrivedAt): cùng khoá album (groupLayoutId) thì cách nhau ≤ waitMs theo cả hai giờ; không cùng khoá thì ≤ settleMs theo cả hai giờ.
// Trả mã lý do đóng (STATEMENT_REASONS) hoặc null. Hơn STATEMENT_PHOTO_MAX ảnh (nhóm, phần tràn của nhóm, hay album tự khai) ⇒ photo_limit;
// album tự khai tổng số ảnh khác (đọc được, ≥ 2, ≤ STATEMENT_PHOTO_MAX) là album chưa tới đủ ⇒ photo_count.
export const STATEMENT_REASONS = Object.freeze([
  'photo_count',        // album chưa tới đủ ảnh (album tự khai số ảnh khác số ảnh nhận được), hoặc không có ảnh nào
  'photo_limit',        // hơn STATEMENT_PHOTO_MAX ảnh gửi cùng một lần (kể cả phần tràn bị tách nhóm, album tự khai > STATEMENT_PHOTO_MAX)
  'forwarded',          // có ảnh chuyển tiếp / trích dẫn
  'photo_conflict',     // ảnh nhận lặp không khớp (thời điểm, nguồn) hoặc phiên Zalo đổi giữa chừng
  'photo_failed',       // có ảnh tải về lỗi
  'photo_too_large',    // có ảnh quá STATEMENT_PHOTO_MAX_BYTES
  'duplicate_photos',   // hai ảnh trùng sha256
  'photos_apart',       // các ảnh không gửi cùng một lần (giờ Zalo hoặc giờ worker nhận cách nhau quá settleMs / waitMs), hoặc nhóm là
                        // phần tới sau của một album đã giao trước (một album một kết cục)
  'text_unclear',       // chữ không rõ ý lập phiếu (phủ định, hoãn, chú thích khác nhau, lẫn chữ chuyển tiếp)
  'text_too_long',      // chữ vượt ngân sách một sự kiện hoặc quá STATEMENT_TEXT_MAX ký tự
  'no_photos',          // chữ có ý nhưng không có ảnh nào đi cùng (kể cả ngay sau /new: phiên mới chưa có ảnh)
  'text_between',       // có tin khác của người gửi chen giữa lệnh và ảnh theo thứ tự worker nhận (chữ, lệnh /…, nhãn dán, tệp, tin
                        // bị bỏ), lệnh phải đi riêng trước nhóm ảnh đang chờ, hoặc /new gõ sau ảnh trước khi nhóm được giao
  'photos_too_old',     // ảnh đã giao quá xa trước lệnh (SQL chỉ nhận chữ ≤ 2 phút sau ảnh)
  'photos_unavailable', // kênh không còn giữ bằng chứng của nhóm ảnh đã giao (hết hạn, đã dùng, /new, kết nối Zalo vừa đổi)
  'server_refused',     // CRM không cấp lệnh
  'server_unavailable', // không tới được CRM / phiên Zalo không dùng được
  'too_many_texts',     // quá STATEMENT_MAX_MESSAGES tin chữ làm nên lệnh (SQL p_messages 0..10)
  'text_apart',         // có tin chữ gõ quá 6 phút trước hoặc quá 2 phút sau ảnh neo
]);
// Lý do «mềm»: tin phiếu chi thường, không phải bảng kê hỏng. Worker quyết từng sự kiện (cờ statementReasonSoft); adapter chỉ coi là mềm
// khi có cờ VÀ mã thuộc tập này (_STATEMENT_SOFT_REASONS, probe đối chiếu). Đợt 3b: chỉ còn no_photos (lượt chỉ có chữ). Một ảnh kèm ý lập
// phiếu chi theo bảng kê nay là bảng kê hợp lệ (STATEMENT_PHOTO_MIN = 1), không còn là «một ảnh hoá đơn» đi luồng expense.create.
export const STATEMENT_SOFT_REASONS = Object.freeze(['no_photos']);
// overflow: nhóm này hay nhóm liền kề của CÙNG một lần gửi đã vượt trần gom (photosPerEvent) hoặc cộng với phần đã giao trước của cùng
// album thì quá STATEMENT_PHOTO_MAX ⇒ photo_limit. split: nhóm là phần tới sau của một album đã giao (không quá trần) ⇒ photos_apart.
export function statementGroupIssue(photos, { session, settleMs, waitMs, conflict = false, overflow = false, split = false } = {}) {
  if (!Array.isArray(photos) || photos.length < STATEMENT_PHOTO_MIN) return 'photo_count';
  const declared = photos.flatMap(photo => Array.isArray(photo?.declaredTotal) ? photo.declaredTotal : []);
  if (overflow || photos.length > STATEMENT_PHOTO_MAX || declared.some(total => total > STATEMENT_PHOTO_MAX)) return 'photo_limit';
  if (declared.some(total => total >= 2 && total !== photos.length)) return 'photo_count';
  if (photos.some(photo => photo.sourceNote !== null || typeof photo.directCaption !== 'string')) return 'forwarded';
  if (!session) return 'server_unavailable';
  if (conflict || photos.some(photo => photo.session !== session || !nativeId(photo.messageId)) ||
      new Set(photos.map(photo => photo.messageId)).size !== photos.length) return 'photo_conflict';
  if (photos.some(photo => photo.state !== 'ready' || !photo.bytes)) return 'photo_failed';
  if (photos.some(photo => photo.bytes.length > STATEMENT_PHOTO_MAX_BYTES)) return 'photo_too_large';
  if (new Set(photos.map(photo => photo.sha256)).size !== photos.length) return 'duplicate_photos';
  if (split || photos.some((photo, index) => index > 0 && !sentTogether(photo, photos[index - 1], photo.layout && photo.layout === photos[index - 1].layout
    ? waitMs : settleMs))) return 'photos_apart';
  return null;
}
// «Cùng một lần gửi»: giờ Zalo ghi (sentAt) VÀ giờ worker nhận (arrivedAt) đều cách nhau ≤ gap. Chỉ giờ worker thì hai ảnh gửi cách
// nhau lâu nhưng tới dồn (bắt kịp sau kết nối lại) sẽ lọt; chỉ giờ Zalo thì không chặn được ảnh tới worker rời rạc.
const sentTogether = (photo, previous, gap) => Number.isFinite(gap) && gap >= 0 &&
  Math.abs(photo.sentAt - previous.sentAt) <= gap && Math.abs(photo.arrivedAt - previous.arrivedAt) <= gap;

// Mảnh chữ (khác neo) của lệnh chờ xác nhận nằm ngoài khuôn SQL ⇒ mã lý do đúng nghĩa thay vì để RPC từ chối (server_refused).
export function statementMessagesIssue(anchor, messages) {
  if (messages.length > STATEMENT_MAX_MESSAGES) return 'too_many_texts';
  return messages.some(piece => piece.sentAt < anchor.sentAt - STATEMENT_TEXT_BEFORE_PHOTOS_MS ||
    piece.sentAt > anchor.sentAt + STATEMENT_TEXT_AFTER_PHOTOS_MS) ? 'text_apart' : null;
}

// Ảnh neo của lệnh: ảnh gửi sau cùng (thời điểm nhà cung cấp); trùng thời điểm ⇒ vị trí album lớn hơn khi cả hai đọc được và khác
// nhau, không thì ảnh đến sau. Mọi tin chữ / chú thích khác neo là chứng cứ đi kèm (SQL đòi khác neo).
export function statementAnchor(photos) {
  return photos.reduce((latest, photo) => !latest || photo.sentAt > latest.sentAt || photo.sentAt === latest.sentAt &&
    !(Number.isInteger(photo.idInGroup) && Number.isInteger(latest.idInGroup) && photo.idInGroup < latest.idInGroup) ? photo : latest, null);
}

// The capability is issued for a directly sent photo group of the paired person.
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
// pháp đóng ở trên đi qua draft. Từ Đợt 3a CRM có thể ghi ngay khi khớp nên chỉ nhận câu sai khiến rõ ràng.
// Mẫu tất định, so trên chữ đã gập dấu: cần (1) động từ lập / tạo / làm / ghi / nhập / lên, tối đa ba từ, rồi
// "phiếu chi"; (2) chỉ tới nguồn: "bảng kê", hoặc theo / kèm / gắn / đính / từ / trong + tối đa hai từ + ảnh / hình /
// bảng / chứng từ; (3) không có dấu hỏi, ngoặc trích; phủ định / hoãn / điều kiện chỉ chặn khi tác động THẲNG lên động
// từ lập ("đừng lập", "không cần lập", "chưa lập", "khoan lập", "nếu … thì lập"), hoặc là câu hoãn / huỷ ("đợi chút",
// "thôi khỏi"). "dòng nào không rõ thì hỏi anh" không phải phủ định lệnh. Câu đúng ngữ pháp đóng cũng là có ý.
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd');
const wordsOf = text => ' ' + fold(text).replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
// Album không có bộ đếm Zalo vẫn phải khớp số ảnh người gửi nêu trong lệnh.
export function statementPhotoCountIssue(text, count) {
  const words = wordsOf(text);
  for (const [, quantity] of words.matchAll(/ (?:kem|gan|theo|tu|dinh|trong) (?:ca )?([0-9]+|hai) (?:anh|hinh)(?= )/g)) {
    if ((quantity === 'hai' ? 2 : Number(quantity)) !== count) return 'photo_count';
  }
  return null;
}

const INTENT_VERB = / (?:lap|tao|lam|ghi|nhap|len)(?: [a-z0-9]+){0,3} phieu chi /;
const INTENT_SOURCE = / (?:bang ke|(?:theo|kem|gan|dinh kem|dinh|tu|trong)(?: [a-z0-9]+){0,2} (?:anh|hinh|bang|chung tu|hoa don)) /;
// Người gửi ảnh thường gõ riêng "tạo phiếu chi hàng loạt", không nhắc lại chữ "ảnh".
// Giới hạn cả câu, không nhận trích dẫn, lời kể, số tiền hay chỉ dẫn tách thu mơ hồ.
// Bridge vẫn phải ghép đúng nhóm ảnh trực tiếp của người gửi và xin mã lệnh từ CRM.
// Cụm kỳ theo hermes_statement_date_said_v1. "kỳ 11" thiếu năm, "ký" là ký tên.
const batchMonth = '(?:0?[1-9]|1[0-2])';
const batchPeriod = '(?:(?:tinh vao ky|ky|tinh vao|ghi vao|thuoc) thang (?:' +
  batchMonth + '(?:(?:/| nam )20[0-9]{2})?|nay|truoc)|ky ' + batchMonth + '/20[0-9]{2})';
const batchDate = '(?:ngay lap(?: phieu)?|ngay hach toan|lap ngay) ([0-9]{1,2})/([0-9]{1,2})/(20[0-9]{2})';
const batchPhotos = '(?:theo|tu|kem|kem theo|dinh kem) (?:(?:[1-6]|hai) )?(?:anh|hinh)(?: nay)?';
const batchSplit = '(?:(?:dong|khoan) )?thu hoi (?:chia|tach|phan bo) cho (?:[2-6]|hai) toa';
// Mỗi cụm xuất hiện tối đa một lần. Dòng tiếp chỉ được bổ sung kỳ khi worker ghép chung lượt ảnh.
const BATCH_REQUEST = new RegExp('^(?:(?:em|bot) )?(?:tao|lap|ghi|lam) (?:giup (?:anh|em|minh|toi) )?' +
  '(?:phieu chi hang loat|hang loat phieu chi|phieu chi theo danh sach nay)' +
  '(?: (?:theo|tu|kem) bang ke(?: nay)?)?(?:,? ' + batchPhotos + ')?(?:,? ' + batchSplit + ')?' +
  '(?:,? (' + batchPeriod + '))?(?:,? ' + batchDate + ')?(?: (?:nhe|nha))?[.!]?' +
  '(?:\\n(' + batchPeriod + ')[.!]?)?$');

function isBatchRequest(text) {
  const match = BATCH_REQUEST.exec(fold(text.trim().normalize('NFC').replace(/ký/giu, 'ki')).replace(/ +/g, ' '));
  if (!match) return false;
  const [, period, day, month, year, secondPeriod] = match;
  if (period && secondPeriod) return false;
  if (!year) return true;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCMonth() + 1 === Number(month) && date.getUTCDate() === Number(day);
}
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

// Chốt hẹp trước khi xin mã cho một nghiệp vụ có thể tự ghi. Không dùng để định tuyến toàn bộ DM.
// Kể cả khi trong đoạn cần xử lý có một dòng khớp trọn cú pháp lệnh.
export function isTextTransformation(text) {
  const words = wordsOf(text);
  return / (?:soan|viet lai|viet giup|viet ho|viet tin|viet mot|viet cho|nhan tin|bien tap|rut gon|tom tat|giai thich|phan tich|huong dan|minh hoa|trich dan|chep lai|kiem tra chinh ta|chinh sua cau|sua cau|doi cach noi|chuyen (?:sang|thanh) tieng|translate|rewrite|draft|summarize|rephrase) /.test(words) ||
    // Quét toàn văn, kể cả đề bài và lệnh mẫu ở hai dòng khác nhau.
    /(?<!giao) dich (?!vu )| viet (?:cau|doan|thanh|ngan|gon|l[ao]i|bai|noi dung|email|thu|theo|bang|nhu|lich su) /.test(words) ||
    /^(?:(?:em|bot|nho|hay|giup|anh|chi|minh|ban|vui long) )*viet /.test(words.trimStart()) ||
    / (?:noi|bao|nhan|gui) (?:rang|la|tin) /.test(words) ||
    /(?:^|[\s:])['‘「『\x60]|(?:^|\n)\s*>/u.test(text);
}

export function isExpenseStatementIntent(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > STATEMENT_TEXT_MAX || /[\x00-\x09\x0b-\x1f\x7f]/.test(text)) return false;
  if (/[?？"“”«»]/.test(text) || isTextTransformation(text)) return false;
  // Mỗi câu / dòng xét riêng; một câu có phủ định / điều kiện lên việc lập, hoặc hoãn / huỷ, làm cả tin không có ý lập.
  const sentences = text.split(/[\n.!;]+/u).map(clauseWords);
  if (sentences.some(words => INTENT_NEGATED.test(words) || INTENT_CONDITIONAL.test(words) || INTENT_HOLD.test(words))) return false;
  const words = wordsOf(text);
  // Không lấy lời kể, ví dụ, điều kiện hay đề nghị chỉ xem trước làm lệnh ghi.
  // Giữ các câu như “dòng nào không rõ thì hỏi anh” nói về cách xử lý từng dòng.
  if (/^ (?:hom qua|lan truoc|luc truoc|truoc day|da tung) /.test(words) ||
      / (?:vi du|gia su|neu duoc|chi xem truoc|chua can ghi|khoan ghi) /.test(words)) return false;
  // Câu hàng loạt phải khớp toàn bộ, kể cả khi có “theo ảnh” hoặc “bảng kê”.
  // Nếu thử tiếp mẫu nguồn chung thì cả lời kể “hôm qua tạo ... theo ảnh bị lỗi” cũng lọt.
  if (words.includes(' hang loat ') || words.includes(' phieu chi theo danh sach nay '))
    return isBatchRequest(text);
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

// Đợt 3b: mã đợt bảng kê đã ghi. Connector thêm ĐÚNG một dòng như dưới vào CUỐI result.tinKetQua; mô hình chép nguyên văn tin đó. Worker
// chỉ xét DÒNG CUỐI (khác rỗng, bỏ khoảng trắng hai đầu, chuẩn NFC) của tin gửi đi; trả mã BK-… hoặc null. Mã chỉ là gợi ý để người gửi
// Trả lời đúng tin kết quả: worker không gọi SQL, không cấp quyền gì; CRM tự kiểm quyền và đợt khi huỷ (expense.statement_cancel).
const BATCH_LINE = /^Muốn huỷ cả đợt này thì trả lời "huỷ đợt" vào tin này · mã (BK-[ACDEFHJKMNPQRTUVWXY34679]{6})$/u;
const BATCH_CODE = /^BK-[ACDEFHJKMNPQRTUVWXY34679]{6}$/;
export function statementBatchLine(text) {
  if (typeof text !== 'string' || text.length > 32768) return null;
  const last = text.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean).at(-1);
  return last?.normalize('NFC').match(BATCH_LINE)?.[1] ?? null;
}
// Ghi bền mã đợt của một tin bot đã gửi thật (id tin nhà cung cấp) thành MỘT bản ghi inbound «accepted» khuôn cũ của sổ (sổ kiểm chặt từng
// khoá, nên không thêm trường mới vào outbound: worker cũ đọc lại sổ vẫn qua và bỏ qua bản ghi này). Chỉ đọc lại khi người đã ghép Trả lời
// đúng tin đó (ownerId = uid bot) trong STATEMENT_BATCH_TTL_MS kể từ lúc bắt đầu gửi; quá hạn thì bridge xoá chữ (tombstone). Review #612 N3:
// giữ 30 ngày (không phải 24 giờ) để Trả lời tin kết quả cũ vẫn mang đúng mã ⇒ CRM báo đợt đã quá hạn huỷ qua bot thay vì tự chọn đợt khác.
export const STATEMENT_BATCH_TTL_MS = 30 * 24 * 3600_000;
const batchPrefix = 'native.statement.batch.v1 ';
export const isStatementBatchRecord = text => typeof text === 'string' && text.startsWith('native.statement.batch.');
export const encodeStatementBatch = code => typeof code === 'string' && BATCH_CODE.test(code) ? batchPrefix + code : null;
export function decodeStatementBatch(record) {
  if (record?.status !== 'accepted' || typeof record.text !== 'string' || !record.text.startsWith(batchPrefix) ||
      record.digest !== nativeDigest([record.messageId, record.sentAt, record.text])) return null;
  const code = record.text.slice(batchPrefix.length);
  return BATCH_CODE.test(code) ? code : null;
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
// Bằng chứng nhóm ảnh đã giao (ghi vào sổ lúc ACK, dùng MỘT lần, hết hạn sau 24 giờ). v1 thiếu số lượng / vị trí; v2 chỉ cấp cho album có
// đủ siêu dữ liệu Zalo. v3 (Đợt 2) ghi đúng ảnh của nhóm đủ tư cách theo statementGroupIssue. Bản cũ không bao giờ cấp lệnh sau khi nâng.
// Đợt 3b: v3 giữ nguyên khuôn, nhận STATEMENT_PHOTO_MIN..STATEMENT_PHOTO_MAX dòng (bằng chứng hai dòng ghi trước khi nâng vẫn đọc được).
const albumPrefix = 'native.expense.album.v3 ';
export const isStatementAlbumReceipt = text => typeof text === 'string' && text.startsWith('native.expense.album.');
export const validPhotoRef = ref => typeof ref === 'string' && ref.length === 37 && /^zimg_[0-9a-f]{32}$/.test(ref);
const MANIFEST_KEYS = ['messageId', 'sentAt', 'photoRef', 'sha256', 'mime', 'bytes'];

// photos: nhóm đã qua statementGroupIssue (bridge kiểm trước khi đánh dấu); refs: mã ảnh cache adapter trả trong ACK, cùng thứ tự.
export function encodeStatementAlbum(photos, refs) {
  if (!statementPhotoCount(photos) || !photos.every(photo => photo?.state === 'ready' && photo.bytes) ||
      !Array.isArray(refs) || refs.length !== photos.length || !refs.every(validPhotoRef) || new Set(refs).size !== refs.length) return null;
  const rows = photos.map((row, index) => ({ messageId: row.messageId, sentAt: row.sentAt, photoRef: refs[index], sha256: row.sha256,
    mime: row.mime, bytes: row.bytes.length }));
  return validManifest(rows) ? albumPrefix + JSON.stringify(rows) : null;
}

// Số phần tử (ảnh của nhóm, dòng bằng chứng, mã ảnh trong ACK) nằm trong khoảng của một lệnh.
export const statementPhotoCount = list => Array.isArray(list) && list.length >= STATEMENT_PHOTO_MIN && list.length <= STATEMENT_PHOTO_MAX;

function validManifest(rows) {
  return statementPhotoCount(rows) && rows.every(row => row !== null && typeof row === 'object' &&
      !Array.isArray(row) && Object.keys(row).length === MANIFEST_KEYS.length && MANIFEST_KEYS.every(key => Object.hasOwn(row, key)) &&
      nativeId(row.messageId) && Number.isSafeInteger(row.sentAt) && row.sentAt > 0 && validPhotoRef(row.photoRef) &&
      typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256) && ['image/jpeg', 'image/png', 'image/webp'].includes(row.mime) &&
      Number.isInteger(row.bytes) && row.bytes > 0 && row.bytes <= STATEMENT_PHOTO_MAX_BYTES) &&
    ['messageId', 'sha256', 'photoRef'].every(key => new Set(rows.map(row => row[key])).size === rows.length);
}

export function decodeStatementAlbum(record) {
  if (record?.status !== 'accepted' || typeof record.text !== 'string' || !record.text.startsWith(albumPrefix)) return null;
  try {
    const rows = JSON.parse(record.text.slice(albumPrefix.length));
    if (validManifest(rows) && rows[0].messageId === record.messageId) return rows;
  } catch { /* A malformed receipt cannot establish any authority. */ }
  return null;
}
