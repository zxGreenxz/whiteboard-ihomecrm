import { describe, expect, it } from 'vitest';
import { formatQuantity, isValidQuantity, parseQuantity, quantityText, roundQuantity } from '../quantity';

describe('số lượng vật tư', () => {
  it.each([
    ['1', 1], ['1,', 1], ['1,5', 1.5], ['1.000', 1000], [',5', 0.5], ['abc', null], ['1,234', 1.23], ['', null],
    ['1.5', 1.5], ['1.000.000', 1_000_000], ['0,009', 0.01], [' 0 ', 0], ['1,2,3', null], ['.', null],
  ] as const)('đọc «%s» thành %s', (text, expected) => {
    expect(parseQuantity(text)).toBe(expected);
  });

  it('làm tròn tới hai số lẻ và giữ giá trị khi nhập lại', () => {
    expect(roundQuantity(1.005)).toBe(1.01);
    expect(roundQuantity(0.1 + 0.2)).toBe(0.3);
    expect(quantityText(null)).toBe('');
    expect(quantityText(1234.5)).toBe('1234,5');
    expect(formatQuantity(1234.5)).toBe('1.234,5');
    for (const value of [0, 0.29, 1, 1.5, 19.99, 1000, 1234.56]) expect(parseQuantity(quantityText(value))).toBe(value);
  });

  it('accepts positive quantities with at most two decimals', () => {
    expect(isValidQuantity(null)).toBe(false);
    for (const value of [0, -1, 0.001, 1.234, NaN, Infinity]) expect(isValidQuantity(value)).toBe(false);
    for (const value of [0.29, 1, 1.5, 19.99]) expect(isValidQuantity(value)).toBe(true);
  });
});
