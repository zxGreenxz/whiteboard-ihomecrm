// Dịch lý do "kỳ đã đóng" từ server sang câu người dùng đọc hiểu (Đợt 3).
//
// Server ném lỗi có tiền tố ổn định thay vì mã Postgres trần, và RPC đọc
// `check_voucher_period_open_v1` chỉ trả về MÃ (không kèm tên sổ quỹ) để một
// hàm SECURITY DEFINER không thành cửa dò thông tin sổ của người khác.

export const CASHBOOK_CLOSED_PREFIX = "[CASHBOOK_CLOSED]";
export const HANDOVER_LOCKED_PREFIX = "[HANDOVER_LOCKED]";
export const PROFIT_LOCKED_PREFIX = "[PROFIT_LOCKED]";

export type PeriodBlockCode =
  | "CASHBOOK_CLOSED"
  | "HANDOVER_LOCKED"
  | "PROFIT_LOCKED"
  | "UNKNOWN";

/** Lý do ngắn gọn để hiện cạnh nút bị mờ. */
export const PERIOD_BLOCK_SHORT: Record<PeriodBlockCode, string> = {
  CASHBOOK_CLOSED: "Sổ quỹ đã chốt & bàn giao",
  HANDOVER_LOCKED: "Đang trong phiên bàn giao",
  PROFIT_LOCKED: "Tháng đã chốt lợi nhuận",
  UNKNOWN: "Kỳ đã đóng",
};

/** Giải thích đầy đủ cho hộp thoại. */
export const PERIOD_BLOCK_DETAIL: Record<PeriodBlockCode, string> = {
  CASHBOOK_CLOSED:
    "Sổ quỹ chứa phiếu này đã được chốt và bàn giao. Mọi phiếu có ngày phát sinh trong kỳ đã chốt bị khóa. Muốn điều chỉnh, hãy lập phiếu mới ở kỳ hiện tại hoặc nhờ chủ tổ chức mở khóa sổ, ghi rõ lý do và lưu lịch sử. Các khóa riêng của tháng lợi nhuận và phiên bàn giao vẫn có hiệu lực.",
  HANDOVER_LOCKED:
    "Phiếu đang nằm trong một phiên bàn giao tiền mặt đã xác nhận. Muốn sửa hoặc huỷ, hai bên phải huỷ phiên bàn giao đó trước.",
  // Khoá tháng lợi nhuận là TUYỆT ĐỐI (chủ chốt 25/09/2026): mọi phiếu có ngày
  // trong tháng đã chốt, mọi loại, với mọi người kể cả chủ công ty. Từ 22/10/2026 (F06)
  // cả phiếu có KỲ tính lợi nhuận rơi vào tháng đó (trừ thu tiền hoá đơn).
  // Từ 16/11/2026: ghi sổ (Chi/Thu) phiếu đã duyệt chờ ghi sổ không bị khoá — không đổi lợi nhuận.
  // Từ kỳ 12/2026: phiếu chi Chưa chi đã nằm trong số chốt nên Chi, Hoàn tác, thêm ảnh không bị khoá.
  PROFIT_LOCKED:
    "Tháng của phiếu này đã chốt lợi nhuận — mọi phiếu có ngày hoặc có kỳ tính lợi nhuận trong tháng đó không ai sửa hay huỷ được, kể cả chủ công ty. Muốn sửa, nhờ chủ công ty mở khoá tháng ở tab Chốt LN (phải ghi lý do). Chỉ cần thêm ảnh chứng từ hoặc ghi chú thì dùng nút “Bổ sung”. Từ kỳ 12/2026, phiếu chi vẫn bấm Chi và Hoàn tác được.",
  UNKNOWN:
    "Kỳ kế toán của phiếu này đã đóng nên không thao tác được nữa. Hãy lập phiếu điều chỉnh ở kỳ hiện tại.",
};

/**
 * CHỈ dùng cho CASHBOOK_CLOSED (quyết định #8): trigger khoá sổ quỹ còn cho thêm
 * ảnh chứng từ / ghi chú ngay trên phiếu. KHÔNG hiện cho PROFIT_LOCKED — tháng đã
 * chốt lợi nhuận khoá tuyệt đối cả ảnh/ghi chú trên phiếu, chỉ còn nút “Bổ sung”
 * (lưu riêng). Đo 25/09/2026: chưa màn hình nào dùng hằng này.
 */
export const ANNOTATE_STILL_ALLOWED_NOTE =
  "Sổ quỹ đã chốt vẫn cho bổ sung ảnh chứng từ và ghi chú trên phiếu — số tiền và mọi thông tin khác bị khoá cứng.";

export function periodBlockCodeFromError(message: string | null | undefined): PeriodBlockCode | null {
  const msg = message ?? "";
  if (msg.includes(CASHBOOK_CLOSED_PREFIX)) return "CASHBOOK_CLOSED";
  if (msg.includes(HANDOVER_LOCKED_PREFIX)) return "HANDOVER_LOCKED";
  if (msg.includes(PROFIT_LOCKED_PREFIX)) return "PROFIT_LOCKED";
  return null;
}

/**
 * Câu hiển thị cho một lỗi bất kỳ từ writer thu chi. Trả về null khi lỗi không
 * phải chuyện kỳ đã đóng — để caller giữ nguyên thông báo gốc.
 */
export function periodBlockMessage(message: string | null | undefined): string | null {
  const code = periodBlockCodeFromError(message);
  if (!code) return null;
  // Thông báo gốc từ server đã có tên sổ + ngày chốt; giữ lại vì người dùng
  // này chứng minh được là có quyền (họ vừa thực hiện hành động).
  const raw = (message ?? "").replace(/^\[[A-Z_]+\]\s*/, "").trim();
  return raw || PERIOD_BLOCK_DETAIL[code];
}
