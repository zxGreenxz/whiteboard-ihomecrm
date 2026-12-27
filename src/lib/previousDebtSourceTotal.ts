const DEBT_SOURCE_AMOUNT_TEXT = /^[-+]?[0-9]+([.][0-9]+)?$/;
/**
 * Tổng nguồn nợ cũ theo ĐÚNG `app_private.invoice_component_basis_v1` (migration 20261112120719): chỉ cộng nguồn
 * `invoice`/`deposit`; nguồn có loại khác, số tiền không phải số hoặc âm là không hợp lệ (trả null). Số JSON hữu hạn luôn
 * thành số ở máy chủ; chuỗi phải đúng dạng số thập phân. Nguồn thiếu loại không hỏng nhưng không được cộng (như máy chủ).
 */
export function previousDebtSourceTotal(sources: readonly unknown[]): number | null {
  let total = 0;
  for (const source of sources) {
    if (!source || typeof source !== "object" || Array.isArray(source)) return null;
    const { type, amount } = source as { type?: unknown; amount?: unknown };
    const value = typeof amount === "number" ? (Number.isFinite(amount) ? amount : null)
      : typeof amount === "string" && DEBT_SOURCE_AMOUNT_TEXT.test(amount) ? Number(amount) : null;
    const kind = type == null ? null : typeof type === "string" ? type : JSON.stringify(type);
    if (value === null || value < 0 || (kind !== null && kind !== "invoice" && kind !== "deposit")) return null;
    if (kind !== null) total += value;
  }
  return total;
}
