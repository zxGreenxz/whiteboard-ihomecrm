// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listenBills } from '@/lib/bank-reconcile/billProgress';
import { BankError } from '@/lib/bank-reconcile/service';
import { startReading } from '../AutoBills';

const mocks = vi.hoisted(() => ({
  list: vi.fn(), compare: vi.fn(), create: vi.fn(), dispose: vi.fn(), linked: vi.fn(), denied: vi.fn(),
}));
vi.mock('@/lib/ocr/client', () => ({ createOcrScanner: mocks.create }));
vi.mock('@/lib/bank-reconcile/automatic', () => ({ pendingBills: mocks.list, compareBills: mocks.compare }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
const scope = { org: 'org', actor: 'actor', permissions: 1 };
const one = { key: 'a'.repeat(64), items: [{ id: 'one' }] };
const two = { key: 'b'.repeat(64), items: [{ id: 'two' }] };
const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  sessionStorage.clear();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  mocks.list.mockResolvedValue([one, two]);
  mocks.compare.mockResolvedValue('unclear');
  mocks.create.mockReturnValue({ dispose: mocks.dispose });
});
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
  vi.restoreAllMocks();
  vi.useRealTimers();
  sessionStorage.clear();
});

it('ưu tiên phiếu vừa mở, báo lại khi ghép, chỉ nhớ phiên bản mờ và quét lại khi đổi ảnh', async () => {
  const changes = vi.fn();
  cleanup.push(listenBills(scope, ['two'], changes)!);
  mocks.compare.mockResolvedValueOnce('linked');
  cleanup.push(startReading(scope, mocks));
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.compare.mock.calls.map(c => c[1])).toEqual([two, one]);
  expect(changes.mock.calls).toEqual([['two', 'reading'], ['two', 'linked']]);
  expect(mocks.linked).toHaveBeenCalledTimes(1);
  expect(mocks.dispose).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).not.toMatch(/one|two|path|url|payer/i);
  mocks.list.mockResolvedValue([one]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(mocks.compare).toHaveBeenCalledTimes(2);
  mocks.list.mockResolvedValue([{ ...one, key: 'c'.repeat(64) }]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(mocks.compare).toHaveBeenCalledTimes(3);
});

it('không tải bộ đọc khi không có phiếu, báo mất quyền và không tự xác nhận lại', async () => {
  mocks.list.mockResolvedValueOnce([]).mockRejectedValueOnce(new BankError('42501'));
  cleanup.push(startReading(scope, mocks));
  await vi.advanceTimersByTimeAsync(61500);
  expect(mocks.list).toHaveBeenCalledTimes(2);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.denied).toHaveBeenCalledTimes(1);
  expect(mocks.linked).not.toHaveBeenCalled();
});

it('tạm dừng khi ẩn trang và huỷ lượt đọc khi đổi công ty', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  let resolve: (state: string) => void = () => undefined;
  mocks.compare.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const stop = startReading(scope, mocks);
  cleanup.push(stop);
  await vi.advanceTimersByTimeAsync(90000);
  expect(mocks.list).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(750);
  const current = mocks.compare.mock.calls[0][3];
  expect(current.aborted).toBe(false);
  stop();
  expect(current.aborted).toBe(true);
  resolve('linked');
  await vi.advanceTimersByTimeAsync(90000);
  expect(mocks.linked).not.toHaveBeenCalled();
  expect(mocks.list).toHaveBeenCalledTimes(1);
});

it('mở lại phiếu thấy giờ tham khảo đúng phiên bản, không ghi giờ lên thiết bị', async () => {
  const clock = { day: '2025-03-18', time: '10:12:23' };
  const notices = vi.fn();
  mocks.list.mockResolvedValue([one]);
  mocks.compare.mockImplementationOnce(async (_s, _g, _r, _a, show) => {
    show('one', clock);
    return 'unclear';
  });
  cleanup.push(startReading(scope, mocks));
  await vi.advanceTimersByTimeAsync(1500);
  cleanup.push(listenBills(scope, ['one'], notices)!);
  await vi.advanceTimersByTimeAsync(250);
  expect(notices).toHaveBeenCalledWith('one', 'unclear', clock);
  expect(mocks.compare).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).not.toMatch(/10:12:23|2025-03-18/);
  mocks.list.mockResolvedValue([{ ...one, key: 'd'.repeat(64) }]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(notices).toHaveBeenLastCalledWith('one', 'unclear');
});

it('ảnh thay đổi khi đang đọc thì chỉ làm mới dữ liệu, không gán bừa cho báo có khác', async () => {
  mocks.compare.mockRejectedValueOnce(new BankError('PT409'));
  cleanup.push(startReading(scope, mocks));
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.compare).toHaveBeenCalledTimes(1);
  expect(mocks.linked).toHaveBeenCalledTimes(1);
  expect(sessionStorage.length).toBe(0);
});
