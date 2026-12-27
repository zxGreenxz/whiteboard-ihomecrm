import { expect, it } from 'vitest';
import { lowerElectricReadingMessage, zeroElectricReason } from '../zeroElectricReason';

const base = { hasMeter: true, previous: 1000, current: 1120, amount: 0, rate: 3500 };

it.each([
  [{ amount: 420_000 }, null],
  [{ amount: 300_000, current: null, overridden: true }, null],
  [{ current: '' }, 'missing'],
  [{ current: 999 }, 'lower'],
  [{ current: 0 }, 'lower'],
  [{ current: 1000 }, 'equal'],
  [{ current: 1120, rate: 0 }, 'zero-rate'],
  [{ overridden: true }, 'manual-zero'],
  [{ hasMeter: false }, 'no-meter'],
  [{ current: '', capturedReadingsEqual: true }, 'equal'],
  [{ current: '', capturedReadingsEqual: true, amount: 420_000 }, null],
  [{ current: 1000.00001, amount: 0.35 }, 'rounded'],
] satisfies Array<[Partial<Parameters<typeof zeroElectricReason>[0]>, string | null]>)('phân loại điện 0đ với %j', (patch, kind) => {
  expect(zeroElectricReason({ ...base, ...patch })?.kind ?? null).toBe(kind);
});

it('giải thích số thấp hơn bị bỏ qua và cách sửa khi lập lại kỳ đã huỷ', () => {
  expect(lowerElectricReadingMessage(6200, 5279)).toContain('Số 5.279 sẽ không được lưu');
  expect(lowerElectricReadingMessage(6200, '')).toBeNull();
  const sameReading = zeroElectricReason({ ...base, previous: 1120 });
  expect(sameReading?.message).toMatch(/lập lại hoá đơn đã huỷ.*bấm bút chì/i);
  expect(zeroElectricReason({ ...base, amount: 420_000 })).toBeNull();
});

it.each(['single', 'excel'] as const)('giải thích cả hai lý do số đầu trùng số cuối trên %s', form => {
  const result = zeroElectricReason({ ...base, current: base.previous, form });
  expect(result?.message).toContain('đã ghi số mà chưa có hoá đơn, hoặc đang lập lại hoá đơn đã huỷ');
  expect(result?.message).toContain(form === 'single' ? 'sửa ô Chỉ số đầu' : 'bút chì sửa lại số đầu');
});

it('đang gõ dở số cuối thì không coi đó là số thấp hơn hoặc hiển thị NaN', () => {
  expect(lowerElectricReadingMessage(6200, NaN)).toBeNull();
  expect(lowerElectricReadingMessage(NaN, 6320)).toBeNull();
  expect(zeroElectricReason({ ...base, current: NaN })?.message).toBe('Số cuối chưa hợp lệ.');
  expect(lowerElectricReadingMessage(6200, 0)).toBe('Chưa nhập số cuối, hoặc đang là 0.');
});

it.each([999, 1000])('form lẻ chỉ đúng ô cho phép sửa khi số cuối là %d', current => {
  const reason = zeroElectricReason({ ...base, form: 'single', current });
  expect(reason?.message).toContain('sửa ô Chỉ số đầu');
  expect(reason?.message).not.toContain('bút chì');
});
