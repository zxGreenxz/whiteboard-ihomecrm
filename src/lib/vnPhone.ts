// Số điện thoại Việt Nam. Zalo trả dạng 849…, hồ sơ khách ghi 09…, có chỗ cách ra từng nhóm hoặc ghi hai số trong một ô.

/** Đầu 84 (có hoặc không có 00 đứng trước, có hoặc thừa số 0 đứng sau) đổi thành 0. */
const toLocal = (digits: string): string => digits.replace(/^(?:00)?840?(?=[1-9]\d{8,9}$)/, '0');

/**
 * Số để gọi và để so với nhau: chỉ còn chữ số, đầu 84 đổi thành 0. Ô ghi nhiều số thì lấy số đầu. Số nước khác giữ dấu + để
 * điện thoại còn gọi đúng.
 */
export function localPhone(value?: string | null): string {
  const written = /\+?\d[\d\s().-]*/.exec(value ?? '')?.[0] ?? '';
  // Hai số viết liền nhau, chỉ cách bằng khoảng trắng hoặc gạch.
  const digits = written.replace(/\D/g, '').replace(/^((?:0|84)\d{9})(?:0|84)\d{8,}$/, '$1');
  const local = toLocal(digits);
  return written.startsWith('+') && local === digits ? `+${digits}` : local;
}

/** «0900 000 000» cho dễ đọc. Không phải đúng một số 10 chữ số thì để nguyên như đã ghi, kẻo giấu mất số thứ hai hay lời ghi thêm. */
export function spacedPhone(value?: string | null): string {
  const text = value ?? '';
  const digits = /^[\d\s().+-]{9,19}$/.test(text) ? localPhone(text) : '';
  return /^0\d{9}$/.test(digits) ? `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}` : text;
}

/**
 * Chữ gõ ở ô tìm. Gõ hay dán đủ một số máy thì đổi về dạng 09… viết liền như số trong danh sách. Mới gõ vài số thì để nguyên, vì
 * có thể là mấy số cuối, số phòng hoặc số toà.
 */
export function typedPhone(term: string): string {
  const text = term.trim();
  if (!/^\+?\d[\d\s().-]*$/.test(text)) return term;
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+84')) return digits.replace(/^840?(?=[1-9])/, '0');
  return digits.length < 10 ? term : toLocal(digits);
}
