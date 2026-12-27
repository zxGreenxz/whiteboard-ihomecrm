import { expect, it } from 'vitest';
import { compactAmount, formatHandoverAmount } from './amountDisplay';

it.each([
  [0, '0'], [999, '999'], [1_000, '1k'], [-1_500, '-2k'],
  [999_999, '1000k'], [1_000_000, '1tr'], [-2_500_000, '-2.5tr'],
  [1_000_000_000, '1tỷ'], [1_200_000_000, '1.2tỷ'],
] as const)('giữ cách viết rút gọn của %s', (value, expected) => {
  expect(compactAmount(value)).toBe(expected);
});

it('giữ cách hiển thị số thiếu, âm và số lẻ của cả hai báo cáo bàn giao', () => {
  const vn = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
  for (const amount of [undefined, null, NaN, -0, 0, -1234.5, 9_999_999.99]) {
    expect(formatHandoverAmount(amount)).toBe(vn.format(amount || 0));
  }
});
