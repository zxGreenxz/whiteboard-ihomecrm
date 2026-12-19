/**
 * Hạn chờ một lần tải lên kho — chủ chốt 30/09/2026: CHỜ TỐI ĐA 20 GIÂY. Mọi ảnh
 * chứng từ sau khi nén đều dưới 1 MB (bill ~70 KB, ảnh camera ~340 KB, đo E2E) nên
 * đúng 20 giây. Tệp lớn thật (PDF nhiều MB, tệp gửi Zalo tới 25 MB) được thêm 20
 * giây cho mỗi MB vượt quá 1 MB, để tải chậm-mà-vẫn-chạy không bị báo lỗi oan.
 * Quá hạn nghĩa là request đã kẹt trên mạng (chủ gặp 30/09/2026: kẹt "Đang
 * tải..." tới khi tắt app), nên báo lỗi để người dùng thử lại thay vì chờ mãi.
 *
 * Tách riêng khỏi storage.ts để storage/r2Client dùng được mà không vòng import.
 */
export function uploadDeadlineMs(bytes: number): number {
  const extraMb = Math.max(0, Math.ceil(bytes / (1024 * 1024)) - 1);
  return 20_000 + extraMb * 20_000;
}

/**
 * Hạn TỔNG của đường tải chịu mạng chập chờn (`storage/resilientUpload.ts`) — chủ
 * chốt 03/10/2026: tính cả các lần tự tải lại, không quá 45 giây cho ảnh (mọi ảnh
 * chứng từ sau nén dưới 1 MB). Tệp lớn thêm 20 giây cho mỗi MB vượt 1 MB, như trên.
 */
export function resilientUploadDeadlineMs(bytes: number): number {
  const extraMb = Math.max(0, Math.ceil(bytes / (1024 * 1024)) - 1);
  return 45_000 + extraMb * 20_000;
}

/**
 * Hạn TỔNG của đường tải "kiên nhẫn" (`patient`): ảnh giấy tờ gửi nguyên byte — hồ sơ tạm
 * trú, CCCD. Đo trên production 28/11–04/12/2026 (97 lượt tải ≥150 KB): đường gửi lên tới
 * biên Cloudflare Hong Kong trung vị 117 KB/giây trên Viettel, 438 KB/giây trên mạng khác,
 * nhưng ở cả hai nhóm 1/10 số lượt chỉ còn ≤21 KB/giây (thấp nhất 10); ảnh 2,8 MB mất 25–46
 * giây và hạn 20 giây + 20 giây/MB cắt oan lượt vẫn đang nhích byte. 90 giây đủ cho ảnh dưới
 * 1 MB ở ~12 KB/giây; mỗi MB vượt 1 MB thêm 65 giây (~16 KB/giây). Mạng ĐỨNG thật thì bộ canh trong
 * `storage/resilientUpload.ts` cắt sớm hơn nhiều — hạn này chỉ là trần cho lượt còn nhích.
 */
export function patientUploadDeadlineMs(bytes: number): number {
  const extraMb = Math.max(0, Math.ceil(bytes / (1024 * 1024)) - 1);
  return 90_000 + extraMb * 65_000;
}

export class UploadTimeoutError extends Error {
  /** Hạn đã chờ (ms) — để câu báo nói đúng số giây (tệp lớn được chờ lâu hơn 20 giây). */
  readonly ms?: number;
  constructor(ms?: number) {
    super("Tải file quá lâu — mạng đang chậm hoặc chập chờn. Kiểm tra mạng rồi thử lại.");
    this.name = "UploadTimeoutError";
    this.ms = ms;
  }
}

/** Tệp SAU khi nén vẫn vượt cỡ cho phép — từ chối trước khi gửi byte nào. */
export class UploadTooLargeError extends Error {
  readonly bytes: number;
  readonly limit: number;
  constructor(bytes: number, limit: number) {
    super(`Tệp ${Math.ceil(bytes / 1024)} KB vượt giới hạn ${Math.round(limit / (1024 * 1024))} MB`);
    this.name = "UploadTooLargeError";
    this.bytes = bytes;
    this.limit = limit;
  }
}

/**
 * Máy chủ lưu trữ trả lỗi hẳn (quyền, định dạng… hoặc 5xx sau khi đã tự tải lại).
 * `statusCode` là mã thật trong thân trả lời (Storage bọc 403/409 trong HTTP 400).
 */
export class UploadRejectedError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "UploadRejectedError";
    this.statusCode = statusCode;
  }
}

/** Lỗi do chính người dùng huỷ lệnh tải (gỡ ảnh, đóng hộp) — không phải lỗi để báo. */
export function uploadAbortError(): DOMException {
  return new DOMException("Đã huỷ tải tệp", "AbortError");
}

export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && (error as { name: unknown }).name === "AbortError";
}
