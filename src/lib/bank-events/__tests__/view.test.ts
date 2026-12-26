import { describe, expect, it, vi } from 'vitest';
import type { BankEvent, BankSummary, EventFilters } from '../service';
import { arrivals, bankCode, dayLabel, eventFacts, eventTimeNotice, flowCounts, flowOf, flowTotals, groupByDay, intakeState, isSilentGmail, maskAccount, matchesInbox, readInboxPage, relativeTime, sourceHealth, sourceState, vnDay, vnStamp } from '../view';
import { fixtureEvent, fixtureSource, fixtureStatus } from './fixtures';

const summary = (patch: Partial<BankSummary>): BankSummary => ({ direction: null, amount: null, balance: null, account: null, description: null, bank: null, transactedAt: null, ...patch });
const event = (id: string, receivedAt: string, patch: Partial<BankEvent> = {}): BankEvent => ({ ...fixtureEvent, id, receivedAt, ...patch });
const incoming = (id: string, receivedAt: string, amount: number) => event(id, receivedAt, { summary: summary({ direction: 'in', amount }), summaryStatus: 'parsed' });
const outgoing = (id: string, receivedAt: string, amount: number) => event(id, receivedAt, { summary: summary({ direction: 'out', amount }), summaryStatus: 'parsed' });

describe('chiều tiền và tổng', () => {
  it('chỉ tin tách được số tiền và chiều mới là vào/ra', () => {
    expect(flowOf(incoming('a', '2026-10-19T01:00:00Z', 5))).toBe('in');
    expect(flowOf(outgoing('b', '2026-10-19T01:00:00Z', 5))).toBe('out');
    expect(flowOf(event('c', '2026-10-19T01:00:00Z', { summary: summary({ direction: 'in' }) }))).toBe('other');
    expect(flowOf(event('d', '2026-10-19T01:00:00Z', { summary: summary({ amount: 9 }) }))).toBe('other');
    expect(flowOf(event('e', '2026-10-19T01:00:00Z'))).toBe('other');
  });
  it('cộng riêng vào/ra, tin khác không vào tổng', () => {
    const list = [incoming('a', '2026-10-19T01:00:00Z', 5_500_000), incoming('b', '2026-10-19T02:00:00Z', 3_200_000), outgoing('c', '2026-10-19T03:00:00Z', 1_250_000), event('d', '2026-10-19T04:00:00Z')];
    expect(flowTotals(list)).toEqual({ inSum: 8_700_000, inCount: 2, outSum: 1_250_000, outCount: 1, net: 7_450_000, inShare: 87 });
    expect(flowCounts(list)).toEqual({ all: 3, in: 2, out: 1, other: 1 });
    expect(flowTotals([event('x', '2026-10-19T01:00:00Z')]).inShare).toBeNull();
  });
});

describe('lọc hộp thư và lật trang tin cũ', () => {
  const at = '2026-10-19T01:00:00Z';
  const all = { flow: 'all', bank: '' } as const;
  const hidden = { flow: 'other', bank: '' } as const;
  const filters = { limit: 25, sourceId: 'nguon', query: 'tim', eventType: 'sms.received', from: at } as const;
  const signal = new AbortController().signal;
  const junk = Array.from({ length: 25 }, (_, i) => event('tin-an-' + i, at, { summaryStatus: 'unparsed' }));
  const payment = incoming('vao', at, 55_000);
  const debit = event('ra', at, { summaryStatus: 'parsed', summary: summary({ direction: 'out', amount: 8_000, bank: 'MB' }) });

  it('chỉ giao dịch hợp lệ được hiện mặc định, tính tổng và báo mới', () => {
    const invalid: BankEvent[] = [
      { ...payment, eventType: 'gateway.test' }, { ...payment, summaryStatus: 'unavailable' },
      { ...payment, summaryStatus: 'unparsed' }, fixtureEvent, event('khong-chieu', at, { summary: summary({ amount: 100 }) }),
      ...[0, -8, NaN, Infinity].map((amount, index) => incoming('loi-' + index, at, amount)),
    ];
    const mix = [...invalid, payment, debit];
    expect(mix.filter(row => matchesInbox(row, all))).toEqual([payment, debit]);
    expect(mix.filter(row => matchesInbox(row, hidden))).toEqual(invalid);
    expect(flowCounts(mix)).toEqual({ all: 2, in: 1, out: 1, other: invalid.length });
    expect(flowTotals(mix)).toMatchObject({ inCount: 1, outCount: 1, inSum: 55_000, outSum: 8_000, net: 47_000 });
    expect(arrivals([], invalid)).toEqual([]);
    expect(arrivals([], mix)).toEqual([payment, debit]);
    expect(arrivals([payment], [...junk, payment])).toEqual([]);
  });

  it('tìm tiếp sau 25 tin ẩn, giữ bộ lọc, không bỏ sót giao dịch ở hai đầu trang', async () => {
    const read = vi.fn(async ({ cursor }: EventFilters) => {
      if (!cursor) return { events: junk, nextCursor: 'cu-hon' };
      if (cursor === 'cu-hon') return { events: [payment, ...junk.slice(0, 23), debit], nextCursor: 'tiep' };
      return { events: [incoming('cu', at, 3_000)], nextCursor: null };
    });
    const page = await readInboxPage(read, filters, all, signal);
    expect(page.events.filter(row => matchesInbox(row, all))).toEqual([payment, debit]);
    expect(page).toMatchObject({ scanned: 50, nextCursor: 'tiep', limited: false });
    expect(read.mock.calls).toEqual([[filters], [{ ...filters, cursor: 'cu-hon' }]]);
    const next = await readInboxPage(read, { ...filters, cursor: page.nextCursor! }, all, signal);
    expect(next.events.map(row => row.id)).toEqual(['cu']);
    const viewHidden = await readInboxPage(read, filters, hidden, signal);
    expect(viewHidden.events).toEqual(junk);
    expect(viewHidden.nextCursor).toBe('cu-hon');
  });

  it('đổi chiều, ngân hàng hoặc loại tin thì dò lại từ đầu theo đúng điều kiện', async () => {
    const test = { ...fixtureEvent, eventType: 'gateway.test' as const };
    const read = vi.fn(async (input: EventFilters) => input.eventType === 'gateway.test'
      ? { events: [test], nextCursor: null }
      : input.cursor ? { events: [debit], nextCursor: null } : { events: [payment], nextCursor: 'cu-hon' });
    const out = await readInboxPage(read, filters, { flow: 'out', bank: 'MB' }, signal);
    expect(out.events).toEqual([debit]);
    const reset = await readInboxPage(read, filters, all, signal);
    expect(reset.events).toEqual([payment]);
    const tests = await readInboxPage(read, { eventType: 'gateway.test', limit: 25 }, hidden, signal);
    expect(tests.events).toEqual([test]);
    expect(read.mock.calls.map(([f]) => f.cursor)).toEqual([undefined, 'cu-hon', undefined, undefined]);
  });

  it('dừng sau bốn lô rỗng và tiếp tục đúng con trỏ, phân biệt hết dữ liệu', async () => {
    const read = vi.fn(async ({ cursor }: EventFilters) => cursor === '4'
      ? { events: [payment], nextCursor: null }
      : { events: junk, nextCursor: String(Number(cursor ?? 0) + 1) });
    const empty = await readInboxPage(read, filters, all, signal);
    expect(read).toHaveBeenCalledTimes(4);
    expect(empty).toMatchObject({ nextCursor: '4', limited: true, scanned: 100 });
    expect(await readInboxPage(read, { ...filters, cursor: empty.nextCursor! }, all, signal))
      .toMatchObject({ nextCursor: null, limited: false, events: [payment] });
    const end = await readInboxPage(async () => ({ events: junk, nextCursor: null }), filters, all, signal);
    expect(end.limited).toBe(false);
    expect(end.events.some(row => matchesInbox(row, all))).toBe(false);
  });

  it('không duyệt tiếp khi đổi truy vấn, không nuốt lỗi máy chủ hay con trỏ bị lặp', async () => {
    const controller = new AbortController();
    const read = vi.fn(async () => {
      controller.abort();
      return { events: junk, nextCursor: 'cu-hon' };
    });
    await expect(readInboxPage(read, filters, all, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).toHaveBeenCalledTimes(1);
    await expect(readInboxPage(async () => { throw Error('Lỗi quyền'); }, filters, all, signal)).rejects.toThrow('Lỗi quyền');
    await expect(readInboxPage(async () => ({ events: junk, nextCursor: 'lap' }), filters, all, signal)).rejects.toThrow('trang đã xem');
  });
});

describe('ngày theo giờ Việt Nam', () => {
  it('nhóm theo ngày máy chủ nhận ở múi +07, giữ thứ tự', () => {
    const groups = groupByDay([incoming('late', '2026-10-18T17:30:00Z', 1), outgoing('day', '2026-10-18T16:59:59Z', 2), incoming('prev', '2026-10-18T01:00:00Z', 3)]);
    expect(groups.map(group => [group.day, group.events.map(item => item.id)])).toEqual([['2026-10-19', ['late']], ['2026-10-18', ['day', 'prev']]]);
    expect(groups[1].totals.outSum).toBe(2);
  });
  it('nhãn Hôm nay / Hôm qua / thứ, kể cả qua đầu tháng', () => {
    expect(dayLabel('2026-10-19', '2026-10-19')).toBe('Hôm nay');
    expect(dayLabel('2026-09-30', '2026-10-01')).toBe('Hôm qua');
    expect(dayLabel('2026-10-17', '2026-10-19')).toBe('Thứ Bảy');
    expect(vnDay('2026-10-18T17:00:00Z')).toBe('2026-10-19');
    expect(vnStamp('2026-10-19T10:48:20Z')).toBe('17:48:20 19/10/26');
  });
});

describe('chênh giờ giữa nguồn và máy chủ nhận', () => {
  const receivedAt = '2026-10-19T00:04:00+07:00';
  it('giữ ngày nhận và số tiền khi tin đến sau nửa đêm', () => {
    const item = { ...incoming('late', receivedAt, 320_000), occurredAt: '2026-10-18T16:52:00Z' };
    expect(eventFacts(item).timeNotice).toBe('Nhận sau nguồn 12 phút');
    expect(groupByDay([item])).toMatchObject([{ day: '2026-10-19', totals: { inCount: 1, inSum: 320_000 } }]);
  });
  it('chỉ cảnh báo nếu chênh quá 5 phút theo cả hai chiều', () => {
    const notice = (occurredAt: string) => eventTimeNotice({ occurredAt, receivedAt });
    expect(notice('2026-10-18T16:59:00Z')).toBeNull();
    expect(notice('2026-10-18T17:04:01Z')).toBeNull();
    expect(notice('2026-10-18T17:09:00Z')).toBeNull();
    expect(notice('2026-10-18T16:58:59Z')).toBe('Nhận sau nguồn hơn 5 phút');
    expect(notice('2026-10-18T17:09:01Z')).toBe('Giờ nguồn đi trước hơn 5 phút');
    expect(notice('2026-10-18T18:05:00Z')).toBe('Giờ nguồn đi trước 1 giờ 1 phút');
  });
  it('không suy đoán khi một trong hai mốc giờ không hợp lệ', () => {
    expect(eventTimeNotice({ occurredAt: '', receivedAt })).toBeNull();
    expect(eventTimeNotice({ occurredAt: receivedAt, receivedAt: 'invalid' })).toBeNull();
    expect(vnStamp('invalid')).toBe('Chưa ghi nhận');
  });
});

describe('hiển thị tóm tắt', () => {
  it('mã ngân hàng và số tài khoản rút gọn', () => {
    expect(bankCode('Vietcombank')).toBe('VCB');
    expect(bankCode('MB')).toBe('MB');
    expect(bankCode('Kho Bac Moi')).toBe('KHOB');
    expect(maskAccount('••5847')).toBe('•••• 5847');
  });
  it('thiếu tóm tắt thì nói rõ lý do, có số tiền thì có dấu', () => {
    expect(eventFacts(event('u', '2026-10-19T01:00:00Z', { summaryStatus: 'unavailable', summary: null })).description).toBe('Không giải mã được để tóm tắt');
    expect(eventFacts(event('t', '2026-10-19T01:00:00Z', { eventType: 'gateway.test' })).description).toBe('Tin thử từ nguồn');
    expect(eventFacts(event('n', '2026-10-19T01:00:00Z', { summaryStatus: 'unparsed', summary: null })).description).toBe('Không phải tin biến động số dư');
    const facts = eventFacts(event('p', '2026-10-19T01:00:00Z', { summary: summary({ direction: 'out', amount: 1_250_000, balance: 22_880_000, bank: 'MB', account: '••7730' }) }));
    expect(facts).toMatchObject({ flow: 'out', code: 'MB', account: '•••• 7730', amountText: '−1.250.000', balanceText: '22.880.000', description: 'Không có nội dung chuyển khoản', hasDescription: false });
  });
});

describe('tin mới giữa hai lần tải', () => {
  const first = [incoming('b', '2026-10-19T10:41:00Z', 1), incoming('a', '2026-10-19T10:22:00Z', 1)];
  it('báo tin chưa thấy và không cũ hơn tin mới nhất đã thấy', () => {
    const next = [incoming('c', '2026-10-19T10:48:00Z', 1), ...first];
    expect(arrivals(first, next).map(item => item.id)).toEqual(['c']);
  });
  it('tin cũ lộ ra do tin khác rời trang không bị báo là mới', () => {
    expect(arrivals(first, [first[0], incoming('old', '2026-10-19T09:00:00Z', 1)])).toEqual([]);
  });
  it('lần tải trước rỗng thì tin đến đầu tiên là mới', () => {
    expect(arrivals([], first).map(item => item.id)).toEqual(['b', 'a']);
  });
});

describe('nguồn Gmail im lặng', () => {
  const gmail = { ...fixtureSource, kind: 'gmail' as const, heartbeat: null, lastSeenAt: '2026-10-19T10:00:00Z' };
  it('quá 30 phút theo đồng hồ máy chủ mới cảnh báo; nguồn tắt, thu hồi hay chưa gắn script thì không', () => {
    expect(isSilentGmail(gmail, '2026-10-19T10:30:00Z')).toBe(false);
    expect(isSilentGmail(gmail, '2026-10-19T10:31:00Z')).toBe(true);
    expect(isSilentGmail({ ...gmail, enabled: false }, '2026-10-19T12:00:00Z')).toBe(false);
    expect(isSilentGmail({ ...gmail, revokedAt: '2026-10-19T11:00:00Z' }, '2026-10-19T12:00:00Z')).toBe(false);
    expect(isSilentGmail({ ...gmail, deviceId: null }, '2026-10-19T12:00:00Z')).toBe(false);
    expect(isSilentGmail({ ...fixtureSource, lastSeenAt: null }, '2026-10-19T12:00:00Z')).toBe(false);
    expect(isSilentGmail(gmail, undefined)).toBe(false);
  });
  it('nhãn nguồn: thu hồi > cần kiểm tra > đang bật > tạm dừng', () => {
    expect(sourceState({ ...gmail, revokedAt: '2026-10-19T11:00:00Z' }, '2026-10-19T12:00:00Z')).toBe('revoked');
    expect(sourceState(gmail, '2026-10-19T12:00:00Z')).toBe('silent');
    expect(sourceState(gmail, '2026-10-19T10:10:00Z')).toBe('enabled');
    expect(sourceState({ ...fixtureSource, enabled: false }, '2026-10-19T12:00:00Z')).toBe('paused');
  });
  it('đếm riêng nguồn chưa kết nối và Gmail im lặng, bỏ qua nguồn tắt và đã thu hồi', () => {
    const unlinked = { ...fixtureSource, deviceId: null };
    const sources = [unlinked, { ...gmail, deviceId: null }, gmail, { ...unlinked, enabled: false }, { ...unlinked, revokedAt: fixtureStatus.serverTime }];
    const health = sourceHealth(sources, false, '2026-10-19T12:00:00Z');
    expect(health).toMatchObject({ enabled: 3, total: 5, unlinked: 2, silent: 1, warning: true, firstSilent: gmail });
    expect(health.caption).toBe('3/5 đang bật · 2 chưa kết nối · 1 Gmail im lặng');
    expect(intakeState(fixtureStatus, false, health)).toBe('Cần kiểm tra nguồn');
    const androidOnly = sourceHealth([unlinked], false, fixtureStatus.serverTime);
    expect(androidOnly).toMatchObject({ enabled: 1, unlinked: 1, silent: 0, description: '1 chưa kết nối' });
    expect(intakeState(fixtureStatus, false, androidOnly)).toBe('Chưa kết nối nguồn');
  });
  it('phân biệt chưa tải, lỗi tải, không có nguồn và thiếu đồng hồ máy chủ', () => {
    const loading = sourceHealth(undefined, false, undefined);
    const failed = sourceHealth([fixtureSource], true, fixtureStatus.serverTime);
    expect(intakeState(fixtureStatus, false, loading)).toBe('Đang kiểm tra');
    expect(failed).toMatchObject({ enabled: 0, total: 0, warning: true, error: true, caption: 'Chưa tải được danh sách nguồn' });
    expect(intakeState(fixtureStatus, false, failed)).toBe('Chưa tải được trạng thái');
    expect(intakeState(fixtureStatus, false, sourceHealth([], false, undefined))).toBe('Chưa có nguồn đang bật');
    const noClock = sourceHealth([gmail], false, undefined);
    expect(noClock).toMatchObject({ silent: 0, description: '1 nguồn đã liên kết' });
    expect(intakeState(undefined, true, noClock)).toBe('Chưa tải được trạng thái');
  });
  it('nguồn đã liên kết và có địa chỉ nhận chỉ xác nhận cấu hình', () => {
    const health = sourceHealth([{ ...fixtureSource, heartbeat: null, lastSeenAt: null }], false, fixtureStatus.serverTime);
    expect(health.description).toBe('1 nguồn đã liên kết');
    expect(intakeState(fixtureStatus, false, health)).toBe('Đã cấu hình tiếp nhận');
    expect(intakeState({ ...fixtureStatus, ingestUrl: null }, false, health)).toBe('Chưa cấu hình địa chỉ nhận');
    expect(intakeState({ ...fixtureStatus, enabledSources: 0 }, false, health)).toBe('Chưa có nguồn đang bật');
  });
  it('mốc tương đối theo đồng hồ máy chủ', () => {
    expect(relativeTime('2026-10-19T10:47:58Z', '2026-10-19T10:48:20Z')).toBe('Vừa xong');
    expect(relativeTime('2026-10-19T10:06:10Z', '2026-10-19T10:48:20Z')).toBe('42 phút trước');
    expect(relativeTime('2026-10-19T02:30:00Z', '2026-10-19T10:48:20Z')).toBe('8 giờ trước');
    expect(relativeTime(null, '2026-10-19T10:48:20Z')).toBe('Chưa ghi nhận');
  });
});
