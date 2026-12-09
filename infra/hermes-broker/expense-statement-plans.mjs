// Bản giữ kế hoạch bảng kê đã xem trước (Đợt 1 xác nhận bằng mã, 09/12/2026). Sự cố 08/12: sau «ok», mô hình phải gõ lại y nguyên 23
// dòng của expense.statement_create; lệch một chữ thì SQL (so preview_snapshot) dựng bản xem trước mới ⇒ hỏi lại người dùng, 0 phiếu.
// Lượt gọi đủ kế hoạch mà SQL trả bản xem trước (awaiting_reply) ⇒ connector giữ params ĐÃ CHUẨN HOÁ theo (kết nối, orderId); lượt sau chỉ
// gửi params {orderId} ⇒ action-runtime.mjs thay bằng bản giữ rồi gửi xuống SQL như thường (SQL vẫn tự quyết: đã có «ok» còn hạn của đúng
// mã xem trước thì ghi, chưa thì trả lại bản xem trước). Không mở đường ghi nào mới: bản giữ chỉ là params mô hình đã gửi ở lượt trước.
// Bộ nhớ tiến trình: khởi động lại connector / quá hạn ⇒ không còn bản giữ, runtime trả needs_input "gửi lại đầy đủ kế hoạch".
// Đợt 3 sẽ chuyển bản giữ xuống SQL: thay mô-đun này (keep / get / drop) là đủ.
//
// Hạn 24 giờ = hạn của lệnh phía SQL (app_private.hermes_expense_statement_orders.expires_at = lúc nhận lệnh + 24 giờ, 20261205093000);
// quá hạn đó SQL từ chối mọi lượt ghi, giữ lâu hơn vô ích. Lời «ok» chỉ còn hiệu lực 15 phút nhưng bản xem trước thì không hết hạn sớm hơn
// lệnh. Trần 128 bản (mỗi bản ≤ 64 KB thân lệnh — EXPENSE_CREATE_BODY_MAX_BYTES — ⇒ ≤ 8 MB): đầy thì bỏ bản giữ cũ nhất.
export const STATEMENT_PLAN_TTL_MS = 24 * 60 * 60_000;
export const STATEMENT_PLAN_MAX = 128;
// detail của needs_input khi lượt chỉ có {orderId} mà connector không còn bản giữ (khởi động lại, quá hạn, kết nối khác).
export const STATEMENT_PLAN_MISSING = 'Connector không còn giữ kế hoạch đã xem trước của lệnh này (vừa khởi động lại hoặc đã quá hạn). '
  + 'Chưa ghi phiếu nào. Gọi lại expense.statement_create với ĐẦY ĐỦ kế hoạch như bản đã xem trước (orderId, items, photos, totals và '
  + 'incomes / voucherDate / period nếu có), không đổi dòng nào.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const keyOf = (connectionId, orderId) => JSON.stringify([connectionId, orderId]);
// connectionId: mã kết nối broker đã xác thực (identity.row.id); orderId: UUID như runtime đã kiểm.
const valid = (connectionId, orderId) => typeof connectionId === 'string' && connectionId.length > 0 && connectionId.length <= 128 &&
  typeof orderId === 'string' && UUID.test(orderId);
const deepFreeze = value => {
  if (value !== null && typeof value === 'object') { for (const item of Object.values(value)) deepFreeze(item); Object.freeze(value); }
  return value;
};

/** Lượt gọi chỉ mang {orderId} (đúng một khoá, chuỗi): runtime tra bản giữ thay vì kiểm khuôn đủ kế hoạch. */
export const statementOrderOnly = params => params !== null && typeof params === 'object' && !Array.isArray(params) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(params)) && Reflect.ownKeys(params).length === 1 &&
  Object.hasOwn(params, 'orderId') && typeof params.orderId === 'string';

export function createStatementPlans({ clock, ttlMs = STATEMENT_PLAN_TTL_MS, max = STATEMENT_PLAN_MAX } = {}) {
  if (typeof clock !== 'function' || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > STATEMENT_PLAN_TTL_MS ||
      !Number.isSafeInteger(max) || max < 1 || max > STATEMENT_PLAN_MAX) throw new TypeError('invalid_statement_plans');
  const plans = new Map();
  const live = (entry, now) => now >= entry.at && now - entry.at < ttlMs;
  return Object.freeze({
    /** Giữ (hoặc thay) bản kế hoạch vừa được SQL trả bản xem trước. Lưu bản sao đông cứng, không giữ tham chiếu của người gọi. */
    keep(connectionId, orderId, params) {
      if (!valid(connectionId, orderId) || params === null || typeof params !== 'object' || params.orderId !== orderId) throw new TypeError('invalid_statement_plan');
      const now = clock();
      for (const [key, entry] of plans) if (!live(entry, now)) plans.delete(key);
      const key = keyOf(connectionId, orderId);
      plans.delete(key);
      if (plans.size >= max) plans.delete(plans.keys().next().value);
      plans.set(key, { params: deepFreeze(structuredClone(params)), at: now });
    },
    /** Bản giữ của đúng kết nối + orderId (bản sao), hoặc null (chưa có, kết nối khác, quá hạn). */
    get(connectionId, orderId) {
      if (!valid(connectionId, orderId)) return null;
      const key = keyOf(connectionId, orderId), entry = plans.get(key);
      if (!entry) return null;
      if (!live(entry, clock())) { plans.delete(key); return null; }
      return structuredClone(entry.params);
    },
    /** Lệnh đã ghi xong: bỏ bản giữ. */
    drop(connectionId, orderId) { if (valid(connectionId, orderId)) plans.delete(keyOf(connectionId, orderId)); },
    get size() { return plans.size; },
  });
}
