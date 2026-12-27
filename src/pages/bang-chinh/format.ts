import type { ValueKind } from './types';

const vn = (value: number, digits: number) =>
  value.toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: digits });

/** Số tiền tách làm hai phần để con số to, đơn vị nhỏ: 31.800.000 thành «31,8» + «triệu». */
export function moneyParts(value: number): { text: string; unit: string } {
  const n = Math.round(value);
  const abs = Math.abs(n);
  if (abs >= 999_500_000) return { text: vn(n / 1_000_000_000, 2), unit: 'tỷ' };
  if (abs >= 100_000_000) return { text: vn(n / 1_000_000, 0), unit: 'triệu' };
  if (abs >= 999_500) return { text: vn(n / 1_000_000, 1), unit: 'triệu' };
  if (abs >= 1_000) return { text: vn(n / 1_000, 0), unit: 'nghìn' };
  return { text: vn(n, 0), unit: 'đồng' };
}

export function shortMoney(value: number): string {
  const { text, unit } = moneyParts(value);
  return `${text} ${unit}`;
}

export function fullMoney(value: number): string {
  return `${Math.round(value).toLocaleString('vi-VN')} ₫`;
}

export function formatValue(kind: ValueKind, value: number, unit = ''): string {
  if (kind === 'money') return shortMoney(value);
  return unit ? `${vn(value, 0)} ${unit}` : vn(value, 0);
}

/** «10 → 9», «12,5 → 13,2»: đơn vị đã nằm ngay trên, cạnh con số lớn. Làm tròn mà trùng nhau thì ghi phần chênh. */
export function movedText(kind: ValueKind, from: number, to: number): string {
  if (kind === 'count') return `${vn(from, 0)} → ${vn(to, 0)}`;
  const [a, b] = [moneyParts(from), moneyParts(to)];
  if (a.unit !== b.unit) return `${shortMoney(from)} → ${shortMoney(to)}`;
  if (a.text === b.text) return `${to > from ? 'tăng' : 'giảm'} ${shortMoney(Math.abs(to - from))}`;
  return `${a.text} → ${b.text}`;
}

export function formatCount(value: number): string {
  return vn(value, 0);
}

/** «2026-12» thành «Tháng 12/2026». */
export function monthTitle(month: string): string {
  const [y = '', m = ''] = month.split('-');
  return `Tháng ${Number(m)}/${y}`;
}

export function shiftMonth(month: string, step: number): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  const index = y * 12 + (m - 1) + step;
  return `${Math.floor(index / 12)}-${String((((index % 12) + 12) % 12) + 1).padStart(2, '0')}`;
}

/** Ngày đầu tháng và ngày đầu tháng kế tiếp, dạng nửa mở. */
export function monthRange(month: string): [string, string] {
  return [`${month}-01`, `${shiftMonth(month, 1)}-01`];
}

/** Giờ:phút theo giờ Việt Nam. */
export function clockVN(at: number): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(at));
}
