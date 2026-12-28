// Số điện thoại Việt Nam. Zalo trả dạng 849…, hồ sơ khách ghi 09…, có chỗ cách ra từng nhóm.

/** Chỉ còn chữ số, đầu 84 đổi thành 0, để gọi được và so được với nhau. */
export const localPhone = (value?: string | null): string => (value ?? '').replace(/\D/g, '').replace(/^84(?=\d{9}$)/, '0');

/** «0900 000 000» cho dễ đọc. Không đủ 10 số bắt đầu bằng 0 thì để nguyên như đã ghi. */
export function spacedPhone(value?: string | null): string {
  const digits = localPhone(value);
  return /^0\d{9}$/.test(digits) ? `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}` : value ?? '';
}
