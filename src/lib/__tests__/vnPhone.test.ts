import { describe, expect, it } from 'vitest';
import { localPhone, spacedPhone } from '../vnPhone';

describe('số điện thoại Việt Nam', () => {
  it.each([['84900000302', '0900000302'], ['+84 900 000 302', '0900000302'], ['0900 000 302', '0900000302'], ['0900000302', '0900000302'], ['02838000000', '02838000000'], ['', ''], [null, '']])(
    'đưa «%s» về dạng gọi được', (raw, local) => { expect(localPhone(raw)).toBe(local); });

  it.each([['84900000302', '0900 000 302'], ['0900000302', '0900 000 302'], ['02838000000', '02838000000'], ['Chưa có', 'Chưa có'], [undefined, '']])(
    'hiện «%s» cho dễ đọc', (raw, shown) => { expect(spacedPhone(raw)).toBe(shown); });
});
