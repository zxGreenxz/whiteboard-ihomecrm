// Lượt chỉ mang {orderId} của bảng kê (expense.statement_create). Sự cố 08/12: sau «ok», mô hình phải gõ lại y nguyên 23 dòng; lệch một chữ
// thì SQL dựng bản xem trước mới ⇒ hỏi lại người dùng, 0 phiếu. Đợt 1 (09/12) giữ kế hoạch trong bộ nhớ connector; Đợt 3a (09/12/2026, phương
// án A) chuyển bản giữ xuống SQL: hàm gắn (app_private.hermes_store_bind_expense_statement_v1, 20261209083407) lưu kế hoạch đầy đủ của lệnh
// (bound_input, kèm photoRef) mỗi lần gắn; lượt chỉ {orderId} dùng đúng bản đó (không so lại chữ mô hình gõ) và trả về cho connector lấy ảnh.
// Connector không còn giữ gì: khởi động lại không mất kế hoạch.

// detail của needs_input khi lượt chỉ có {orderId} mà lệnh chưa có kế hoạch nào được gắn (mô hình chưa từng gửi đủ kế hoạch, hoặc lệnh vừa
// được người gửi làm mới bằng tin lệnh mới kèm cùng hai ảnh). Câu tĩnh của broker (facts invalid_params {field:'plan', why:'missing'}).
export const STATEMENT_PLAN_MISSING = 'CRM chưa giữ kế hoạch nào của lệnh này (chưa từng gửi đủ kế hoạch, hoặc người gửi vừa gửi lại lệnh). '
  + 'Chưa ghi phiếu nào. Đọc lại hai ảnh của lệnh rồi gọi expense.statement_create với ĐẦY ĐỦ kế hoạch (orderId, items, photos, totals và '
  + 'incomes / voucherDate / period nếu có).';

/** Lượt gọi chỉ mang {orderId} (đúng một khoá, chuỗi): runtime gửi nguyên {orderId}, SQL dùng kế hoạch đã lưu. */
export const statementOrderOnly = params => params !== null && typeof params === 'object' && !Array.isArray(params) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(params)) && Reflect.ownKeys(params).length === 1 &&
  Object.hasOwn(params, 'orderId') && typeof params.orderId === 'string';
