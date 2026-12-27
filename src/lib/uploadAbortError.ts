// Khi đổi tài khoản, ảnh đang tải phải được hủy ngay cả trước khi mở màn hình tải tệp.
export function uploadAbortError(): DOMException {
  return new DOMException("Đã huỷ tải tệp", "AbortError");
}
