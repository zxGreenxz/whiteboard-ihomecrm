/** Số lượng vật tư: lưu tối đa hai số lẻ, trên màn viết kiểu Việt Nam (1,5). */
export const roundQuantity = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/** So lại sau khi chia về đơn vị gốc vì 0,29 nhân 100 không ra đúng 29 trong JavaScript. */
export function isValidQuantity(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0 && roundQuantity(value) === value;
}

export const formatQuantity = (value: number): string => roundQuantity(value).toLocaleString('vi-VN', { maximumFractionDigits: 2 });

/** Chữ hiện trong ô nhập: không chấm hàng nghìn, để gõ tiếp không bị hiểu sai. */
export const quantityText = (value: number | null): string => (value === null ? '' : String(roundQuantity(value)).replace('.', ','));

/** Phẩy hay chấm đều là dấu thập phân; ba chữ số sau dấu chấm thì là hàng nghìn (1.000), vì số lượng chỉ có hai số lẻ. */
export function parseQuantity(text: string): number | null {
  const plain = text.trim();
  if (!/\d/.test(plain) || !/^\d*[.,]?\d*$/.test(plain)) return /^[1-9]\d{0,2}(\.\d{3})+$/.test(plain) ? Number(plain.replace(/\./g, '')) : null;
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(plain)) return Number(plain.replace('.', ''));
  return roundQuantity(Number(plain.replace(',', '.')));
}
