// Rào xác nhận hai lượt dùng chung (Đợt 1 nền chung thao tác ghi, 21/10/2026;
// docs/plans/hermes-crm/NEN-CHUNG-THAO-TAC-GHI.md mục 3). Tách từ rào chữ công khai của crm_room_pass_upsert
// (public-text-guard.mjs, chủ chốt 18/10): lượt 1 không ghi mà cấp confirmToken; chỉ lượt gọi lại kèm đúng
// token mới ghi. Token dùng một lần, sống 10 phút, gắn một khoá binding mà người gọi dựng từ những gì đã cho
// người dùng xem (kết nối + tool/thao tác + nội dung chuẩn hoá). redeem: trình ra là mất, khớp hay không (rào chữ
// công khai, dừng chương trình Sale); lookup + take (thao tác ghi dùng chung, Đợt 1 xác nhận bằng mã 09/12/2026):
// chỉ mất khi đổi thành công, hết hạn, hoặc trình ở kết nối / thao tác khác. Bản ghi chờ
// giữ được payload riêng của người gọi (vd đầu vào đã giải tên, dấu trạng thái): mô hình không gửi lại nó nên
// không giả được. Token chờ nằm trong bộ nhớ tiến trình; khởi động lại broker chỉ làm mất token chờ (phải xin
// xác nhận lại), không mở đường ghi thẳng.
import { createHash, randomBytes } from 'node:crypto';

export const CONFIRM_TTL_MS = 10 * 60_000;
export const CONFIRM_MAX_PENDING = 1024;
export const CONFIRM_TOKEN = /^cf_[A-Za-z0-9_-]{43}$/;
// C3n (nghiệm thu TC c3m 27/10: 3/131 lượt xác nhận mô hình chép token lệch — thiếu ký tự, đổi hoa/thường, thừa một ký tự — params
// vẫn y nguyên): chuỗi "giống token" mà không đúng khuôn/không có trong sổ được thử khớp GẦN ĐÚNG (redeemNear).
export const CONFIRM_TOKEN_NEAR = /^cf_[A-Za-z0-9_-]{8,64}$/;
const NEAR_HEAD = 8;
const headOf = token => token.slice(3, 3 + NEAR_HEAD).toLowerCase();
const digest = value => createHash('sha256').update(value).digest('hex');
// Nghiệm thu Sale phòng 08/11: bulk_patch bị confirmation_invalid dù nội dung y hệt, vì mỗi phần tử items[] giữ thứ tự khoá mô hình gửi.
// JSON.stringify gọi hàm này ở MỌI cấp: khoá object sắp theo mã UTF-16 (không theo locale); mảng giữ nguyên thứ tự (thứ tự phần tử có nghĩa);
// giá trị và kiểu không đụng tới ⇒ đổi giá trị, thêm / bớt khoá, đảo phần tử mảng vẫn ra khoá khác. fromEntries tạo thuộc tính riêng nên
// khoá "__proto__" (JSON.parse sinh được) vẫn vào băm, không bị nuốt thành prototype. Tiền điều kiện: chỉ truyền đầu vào ĐÃ qua validator (giá trị
// JSON, object thuần); object đặc biệt (Map, Number bọc…) sẽ băm thành {} và mất giá trị.
const sortKeys = (_key, value) => value === null || typeof value !== 'object' || Array.isArray(value) ? value
  : Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
/** Khoá binding: sha256 của JSON các phần (thứ tự các phần do người gọi cố định; khoá object mọi cấp được chuẩn hoá). */
export const confirmBinding = parts => digest(JSON.stringify(parts, sortKeys));

// Tách confirmToken khỏi đối số TRƯỚC validator: SQL không nhận khoá lạ. Giữ nguyên descriptor của mọi khoá
// còn lại (accessor vẫn tới validator và bị từ chối ở đó). null/chuỗi trống = không gửi.
export function splitConfirmField(args) {
  if (args === null || typeof args !== 'object') return { args, confirmToken: undefined, invalid: false };
  try {
    const descriptors = Object.getOwnPropertyDescriptors(args);
    if (!Object.hasOwn(descriptors, 'confirmToken')) return { args, confirmToken: undefined, invalid: false };
    const supplied = descriptors.confirmToken;
    delete descriptors.confirmToken;
    const rest = Object.defineProperties(Object.create(Object.getPrototypeOf(args)), descriptors);
    if (!supplied.enumerable || !Object.hasOwn(supplied, 'value')) return { args: rest, confirmToken: undefined, invalid: true };
    const value = typeof supplied.value === 'string' ? supplied.value.trim() : supplied.value;
    if (value === null || value === '') return { args: rest, confirmToken: undefined, invalid: false };
    if (typeof value === 'string' && CONFIRM_TOKEN.test(value)) return { args: rest, confirmToken: value, invalid: false };
    // C3n: sai khuôn nhưng "giống token" ⇒ vẫn invalid; near mang chuỗi để người gọi nào dùng redeemNear thử khớp gần đúng.
    return { args: rest, confirmToken: undefined, invalid: true, ...(typeof value === 'string' && CONFIRM_TOKEN_NEAR.test(value) ? { near: value } : {}) };
  } catch { return { args, confirmToken: undefined, invalid: true }; }
}

/** Sổ token chờ. `now` do người gọi đưa (một lần đọc đồng hồ cho cả lượt); vắng thì đọc clock(). */
export function createConfirmStore({ clock, ttlMs = CONFIRM_TTL_MS, maxPending = CONFIRM_MAX_PENDING } = {}) {
  if (typeof clock !== 'function') throw new TypeError('invalid_confirm_clock');
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > CONFIRM_TTL_MS || !Number.isSafeInteger(maxPending) || maxPending < 1 ||
      maxPending > CONFIRM_MAX_PENDING) throw new TypeError('invalid_confirm_limits');
  const pending = new Map();
  // Đồng hồ lùi: token coi là hết hạn.
  const live = (entry, now) => now >= entry.issuedAt && now - entry.issuedAt < ttlMs;
  const instant = now => now === undefined ? clock() : now;
  const HEX64 = /^[0-9a-f]{64}$/;
  // binding là chuỗi, hoặc hàm payload ⇒ chuỗi (xem redeem); hàm ném ⇒ không khớp.
  const matches = (entry, binding) => {
    let expected = binding;
    if (typeof binding === 'function') { try { expected = binding(entry.payload); } catch { expected = null; } }
    return typeof expected === 'string' && entry.binding === expected;
  };
  // C3n: khoá của ĐÚNG MỘT bản ghi chờ còn hạn cùng khoá binding + 8 ký tự đầu; 0 hoặc ≥ 2 ⇒ null (không đoán).
  const nearKey = (supplied, binding, at) => {
    if (typeof supplied !== 'string' || !CONFIRM_TOKEN_NEAR.test(supplied) || typeof binding !== 'function') return null;
    const head = headOf(supplied), hits = [];
    for (const [key, entry] of pending) if (entry.head === head && live(entry, at) && matches(entry, binding)) hits.push(key);
    return hits.length === 1 ? hits[0] : null;
  };
  // Bản ghi đang giữ (lookup / lookupNear): take() tiêu token — true chỉ khi chính lời gọi này lấy được bản ghi còn hạn (lời gọi khác chưa lấy
  // trước); mark() đánh dấu "mô hình đã trình token này kèm params khác bản xem trước" để issue cùng phạm vi bỏ nó (xem issue).
  const held = (key, entry, near) => Object.freeze({ ok: true, payload: entry.payload, issuedAt: entry.issuedAt, ...(near ? { near: true } : {}),
    take(now) {
      if (pending.get(key) !== entry) return false;
      pending.delete(key);
      return live(entry, instant(now));
    },
    mark() { if (pending.get(key) === entry) entry.changed = true; } });
  return Object.freeze({
    ttlMs,
    // scope (tuỳ chọn, hex 64 — Đợt 1 xác nhận bằng mã 09/12/2026): phạm vi của bản xem trước (vd kết nối + thao tác). Cấp token mới cho một
    // phạm vi thì bỏ các token CÙNG phạm vi đã bị mark() (mô hình đã trình kèm nội dung khác rồi xem trước lại ⇒ bản cũ không còn là bản người
    // dùng sẽ đồng ý; giữ nó thì một lượt xác nhận chỉ bằng token nhầm token cũ sẽ ghi nội dung cũ). Token chưa bị mark() không bị đụng.
    issue(binding, payload = null, now, scope) {
      if (typeof binding !== 'string' || !HEX64.test(binding)) throw new TypeError('invalid_confirm_binding');
      if (scope !== undefined && (typeof scope !== 'string' || !HEX64.test(scope))) throw new TypeError('invalid_confirm_scope');
      const at = instant(now);
      for (const [key, entry] of pending) if (!live(entry, at) || (scope !== undefined && entry.scope === scope && entry.changed)) pending.delete(key);
      if (pending.size >= maxPending) pending.delete(pending.keys().next().value);
      const token = `cf_${randomBytes(32).toString('base64url')}`;
      pending.set(digest(token), { binding, payload, issuedAt: at, head: headOf(token), ...(scope === undefined ? {} : { scope }), changed: false });
      return { token, issuedAt: at, expiresAt: new Date(at + ttlMs).toISOString() };
    },
    // Trình ra là dùng: khớp hay không token cũng không còn. why (Thu chi lượt 14): unknown (sai dạng / đã dùng / không có), expired, mismatch
    // (lệch binding — kèm payload của bản ghi chờ để người gọi nói đúng phần lệch; payload không bao giờ tới mô hình).
    // binding là chuỗi, hoặc (Thu chi lượt 16) hàm payload ⇒ chuỗi: người gọi dựng khoá từ phần của bản ghi chờ mà mô hình hay chép sai
    // (requestId) cùng phần còn lại mô hình gửi — khoá vẫn phải trùng đúng khoá lúc cấp, nên không nới gì ngoài phần lấy từ bản ghi.
    redeem(token, binding, now) {
      const at = instant(now);
      if (typeof token !== 'string' || !CONFIRM_TOKEN.test(token)) return { ok: false, why: 'unknown' };
      const key = digest(token), entry = pending.get(key);
      pending.delete(key);
      if (!entry) return { ok: false, why: 'unknown' };
      if (!live(entry, at)) return { ok: false, why: 'expired' };
      if (!matches(entry, binding)) return { ok: false, why: 'mismatch', payload: entry.payload };
      return { ok: true, payload: entry.payload, issuedAt: entry.issuedAt };
    },
    // C3n: CHỈ gọi sau khi redeem trả unknown (token chép lệch). Nhận khi có ĐÚNG MỘT bản ghi chờ còn hạn mà khoá binding trùng hẳn
    // (cùng kết nối + thao tác + params chuẩn hoá + requestId lúc cấp — binding là hàm payload như redeem) VÀ 8 ký tự đầu sau "cf_" trùng
    // (không phân biệt hoa/thường). Không nới gì về nội dung: vẫn phải có bản xem trước thật với đúng params đó, vẫn dùng một lần. 0 hoặc
    // ≥ 2 bản khớp ⇒ unknown (không đoán), bản ghi chờ giữ nguyên.
    redeemNear(supplied, binding, now) {
      const key = nearKey(supplied, binding, instant(now));
      if (key === null) return { ok: false, why: 'unknown' };
      const entry = pending.get(key);
      pending.delete(key);
      return { ok: true, payload: entry.payload, issuedAt: entry.issuedAt, near: true };
    },
    // Đợt 1 xác nhận bằng mã (09/12/2026; sự cố 08/12: expense.create 23 khoản, lượt xác nhận mô hình gõ lại params lệch một chữ ⇒ redeem đốt token,
    // xem trước lại, lặp hai lần, 0 phiếu): tra bản ghi chờ mà KHÔNG tiêu token — người gọi kiểm hết (params, lời đồng ý, thời gian) rồi mới
    // take(). Token chỉ mất khi take() thành công, khi hết hạn (bản ghi bị bỏ ngay lúc tra), hoặc khi khoá binding lệch (token của kết nối /
    // thao tác khác: vẫn đốt như redeem). why như redeem; ok ⇒ { ok, payload, issuedAt, take, mark }.
    lookup(token, binding, now) {
      const at = instant(now);
      if (typeof token !== 'string' || !CONFIRM_TOKEN.test(token)) return { ok: false, why: 'unknown' };
      const key = digest(token), entry = pending.get(key);
      if (!entry) return { ok: false, why: 'unknown' };
      if (!live(entry, at)) { pending.delete(key); return { ok: false, why: 'expired' }; }
      if (!matches(entry, binding)) { pending.delete(key); return { ok: false, why: 'mismatch', payload: entry.payload }; }
      return held(key, entry, false);
    },
    // C3n cho lookup: CHỈ gọi sau khi lookup trả unknown; cùng luật khớp gần đúng như redeemNear nhưng không tiêu token (take() mới tiêu).
    lookupNear(supplied, binding, now) {
      const key = nearKey(supplied, binding, instant(now));
      return key === null ? { ok: false, why: 'unknown' } : held(key, pending.get(key), true);
    },
    get size() { return pending.size; },
  });
}
