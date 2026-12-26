// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useMeterReadingDialog } from '../useMeterReadingDialog';

const KEY = 'flt:meter-readings:new';
const open = (month: string, building_id: string | null = 'b1') => renderHook(() => useMeterReadingDialog({ building_id, month })).result;

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-26T05:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); sessionStorage.clear(); });

it('mở trang cách thường, hoặc chưa rõ toà: hộp không tự bật', () => {
  expect(open('2026-12').current).toMatchObject({ start: undefined, isFormOpen: false });
  sessionStorage.setItem(KEY, '"WATER"');
  expect(open('2026-12', null).current).toMatchObject({ start: undefined, isFormOpen: false });
});

it.each([['2026-11', '2026-11-30'], ['2026-12', '2026-12-26'], ['2027-01', '2027-01-31']])('ghi cho tháng %s thì ngày chốt là %s', (month, day) => {
  sessionStorage.setItem(KEY, '"WATER"');
  expect(open(month).current).toMatchObject({ start: { buildingId: 'b1', month, day, type: 'WATER' }, isFormOpen: true });
});

it('đóng hộp thì thôi chọn sẵn; rời trang rồi quay lại không tự bật', () => {
  sessionStorage.setItem(KEY, '"ELECTRICITY"');
  const dialog = open('2026-12');
  act(() => dialog.current.setIsFormOpen(false));
  act(() => dialog.current.setIsFormOpen(true));
  expect(dialog.current).toMatchObject({ start: undefined, isFormOpen: true });
  expect(open('2026-12').current.isFormOpen).toBe(false);
});
