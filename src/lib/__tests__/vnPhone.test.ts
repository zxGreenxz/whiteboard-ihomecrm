import { describe, expect, it } from 'vitest';
import { localPhone, spacedPhone, typedPhone } from '../vnPhone';

describe('số điện thoại Việt Nam', () => {
  it.each([
    ['84900000302', '0900000302'], ['+84 900 000 302', '0900000302'], ['+84 (0) 900 000 302', '0900000302'], ['0084900000302', '0900000302'],
    ['0900 000 302', '0900000302'], ['(028) 3800 0000', '02838000000'], ['+84 28 3800 0000', '02838000000'], ['', ''], ['Chưa có', ''], [null, ''],
  ])('đưa «%s» về dạng gọi được', (raw, local) => { expect(localPhone(raw)).toBe(local); });

  it.each(['0900000302 / 0911111111', '0900 000 302 - 0911 111 111', '84900000302, 0911111111', '0900000302 (mẹ)'])(
    'ô «%s» ghi thêm số khác hay lời dặn thì gọi số đầu', raw => { expect(localPhone(raw)).toBe('0900000302'); });

  it('số nước khác giữ dấu + để gọi đúng, không bị đọc thành số Việt Nam', () => {
    expect(localPhone('+1 202 555 0100')).toBe('+12025550100');
  });

  it.each([
    ['84900000302', '0900 000 302'], ['0900000302', '0900 000 302'], ['02838000000', '02838000000'], ['Chưa có', 'Chưa có'], [undefined, ''],
    ['0900000302 / 0911111111', '0900000302 / 0911111111'], ['0900000302 (mẹ)', '0900000302 (mẹ)'],
  ])('hiện «%s» cho dễ đọc, không giấu phần nào', (raw, shown) => { expect(spacedPhone(raw)).toBe(shown); });

  it.each([
    ['84900000302', '0900000302'], ['+84 900 000 302', '0900000302'], ['+84 9', '09'], ['0900 000 302', '0900000302'], ['0900.000.302', '0900000302'],
    // Chưa đủ một số máy: có thể là mấy số cuối, số phòng hoặc số toà.
    ['84302', '84302'], ['302 32', '302 32'], ['302 - 32PVC', '302 - 32PVC'], ['Hoa 84', 'Hoa 84'], ['', ''],
  ])('chữ tìm «%s» thành «%s»', (term, asked) => { expect(typedPhone(term)).toBe(asked); });
});
