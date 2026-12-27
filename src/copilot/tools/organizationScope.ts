/** Mã lỗi ổn định khi tool có phạm vi công ty bị gọi lúc chưa chốt công ty. */
export const LOI_THIEU_TO_CHUC = 'organization_required';

/**
 * Chặn TRƯỚC mọi truy vấn khi chưa chốt công ty.
 *
 * Gọi ở đầu `execute` của tool có phạm vi công ty. Đặt ở đây thay vì để RLS lo:
 * RLS trả về union của các công ty người dùng thuộc về, tức một câu trả lời
 * "đúng" nhưng cộng gộp sổ của nhiều công ty — không có lỗi nào nổ ra, và con số
 * sai theo cách không ai nhìn ra được.
 */
export function chotToChuc(ctx: { organizationId: string | null }, tenTool: string): string {
  if (!ctx.organizationId) {
    throw new Error(
      `${LOI_THIEU_TO_CHUC}: chưa chọn công ty nên không chạy được "${tenTool}". ` +
        'Người dùng thuộc nhiều công ty — hãy bảo họ chọn công ty ở nhãn trên thanh đầu trang.',
    );
  }
  return ctx.organizationId;
}
