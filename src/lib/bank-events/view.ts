import type { BankEvent, BankSource, BankStatus, EventFilters, bankEventService } from '@/lib/bank-events/service';

/** Chỉ tin có số tiền dương và xác định được chiều mới được xếp vào nhóm giao dịch. */
export type Flow = 'in' | 'out' | 'other';
export type FlowFilter = Flow | 'all';

const VN_TZ = 'Asia/Ho_Chi_Minh';
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: VN_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeZone: VN_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const moneyFormat = new Intl.NumberFormat('vi-VN');
const WEEKDAYS = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

export const flowOf = (event: BankEvent): Flow => {
  const summary = event.summary;
  if (event.eventType === 'gateway.test' || event.summaryStatus === 'unavailable' || event.summaryStatus === 'unparsed') return 'other';
  return summary && summary.amount !== null && Number.isFinite(summary.amount) && summary.amount > 0
    && (summary.direction === 'in' || summary.direction === 'out') ? summary.direction : 'other';
};

export interface InboxSelection { flow: FlowFilter; bank: string }
export function matchesInbox(event: BankEvent, { flow, bank }: InboxSelection) {
  if (bank && event.summary?.bank !== bank) return false;
  const direction = flowOf(event);
  return flow === 'all' ? direction !== 'other' : direction === flow;
}

type EventReader = ReturnType<typeof bankEventService>['events'];
/** Chỉ bỏ qua lô không có kết quả. Giữ nguyên con trỏ cuối lô để không bỏ sót tin ở ranh giới trang. */
export async function readInboxPage(
  read: EventReader, filters: EventFilters, selection: InboxSelection, signal: AbortSignal,
) {
  const cursors = new Set<string>();
  let request = filters;
  let scanned = 0;
  for (let batch = 1; ; batch++) {
    signal.throwIfAborted();
    if (request.cursor) cursors.add(request.cursor);
    const page = await read(request);
    signal.throwIfAborted();
    scanned += page.events.length;
    const { nextCursor } = page;
    if (nextCursor && cursors.has(nextCursor)) throw new Error('Máy chủ trả lại trang đã xem.');
    if (!nextCursor || page.events.some(event => matchesInbox(event, selection))) return { ...page, scanned, limited: false };
    if (batch >= 4) return { ...page, scanned, limited: true };
    request = { ...filters, cursor: nextCursor };
  }
}

/** Ngày theo giờ Việt Nam dạng YYYY-MM-DD. */
export const vnDay = (iso: string) => dayFormat.format(new Date(iso));
export const vnClock = (iso: string) => clockFormat.format(new Date(iso));
/** 08:14:33 19/10/26 — dạng gọn cho đồng hồ máy chủ và mốc liên lạc. */
export const vnStamp = (iso: string | null | undefined) => {
  if (!iso || !Number.isFinite(Date.parse(iso))) return 'Chưa ghi nhận';
  const [y, m, d] = vnDay(iso).split('-');
  return `${vnClock(iso)} ${d}/${m}/${y.slice(2)}`;
};
export const dayStartIso = (day: string) => new Date(`${day}T00:00:00+07:00`).toISOString();
const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const weekday = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
export const dayText = (day: string) => day.split('-').reverse().join('/');
export const dayLabel = (day: string, today: string) => day === today ? 'Hôm nay' : day === shiftDay(today, -1) ? 'Hôm qua' : weekday(day);

export const shortId = (value: string) => value.length > 18 ? `${value.slice(0, 9)}…${value.slice(-6)}` : value;
export const money = (value: number) => moneyFormat.format(Math.abs(value));
export const signedMoney = (value: number, flow: Flow) => `${flow === 'in' ? '+' : flow === 'out' ? '−' : ''}${money(value)}`;

export interface FlowTotals { inSum: number; inCount: number; outSum: number; outCount: number; net: number; inShare: number | null }
export function flowTotals(events: readonly BankEvent[]): FlowTotals {
  let inSum = 0, inCount = 0, outSum = 0, outCount = 0;
  for (const event of events) {
    const flow = flowOf(event), amount = event.summary?.amount ?? 0;
    if (flow === 'in') { inSum += amount; inCount++; }
    else if (flow === 'out') { outSum += amount; outCount++; }
  }
  const moved = inSum + outSum;
  return { inSum, inCount, outSum, outCount, net: inSum - outSum, inShare: moved > 0 ? Math.round(inSum / moved * 100) : null };
}

export interface DayGroup { day: string; events: BankEvent[]; totals: FlowTotals }
/** Nhóm theo ngày máy chủ nhận (giờ Việt Nam), giữ nguyên thứ tự mới → cũ của danh sách. */
export function groupByDay(events: readonly BankEvent[]): DayGroup[] {
  const groups = new Map<string, BankEvent[]>();
  for (const event of events) {
    const day = vnDay(event.receivedAt);
    const list = groups.get(day);
    if (list) list.push(event); else groups.set(day, [event]);
  }
  return [...groups].map(([day, list]) => ({ day, events: list, totals: flowTotals(list) }));
}

export const flowCounts = (events: readonly BankEvent[]) => {
  const counts: Record<FlowFilter, number> = { all: 0, in: 0, out: 0, other: 0 };
  for (const event of events) counts[flowOf(event)]++;
  counts.all = counts.in + counts.out;
  return counts;
};

const BANK_CODES: Record<string, string> = {
  Vietcombank: 'VCB', Techcombank: 'TCB', VietinBank: 'CTG', Agribank: 'AGR', Sacombank: 'STB', HDBank: 'HDB',
  SeABank: 'SSB', Eximbank: 'EIB', LPBank: 'LPB', 'Nam A Bank': 'NAB', 'BAOVIET Bank': 'BAOV', PVcomBank: 'PVB',
  KienlongBank: 'KLB', 'Bac A Bank': 'BAB', 'Viet Capital Bank': 'BVB', Saigonbank: 'SGB', VietABank: 'VAB',
  'Standard Chartered': 'SC', 'Public Bank': 'PBB', TPBank: 'TPB', VPBank: 'VPB',
};
/** Mã ngắn cho ô ngân hàng; tên lạ thì lấy 4 chữ đầu. */
export const bankCode = (bank: string) => BANK_CODES[bank] ?? (bank.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || '—');
/** Bộ tách chỉ trả 4 số cuối dạng '••5847'; hiển thị thống nhất '•••• 5847'. */
export const maskAccount = (account: string) => `•••• ${account.replace(/^[•.*\s]+/, '')}`;

export const emptySummaryText = (event: BankEvent) => event.summaryStatus === 'unavailable' ? 'Không giải mã được để tóm tắt'
  : event.eventType === 'gateway.test' ? 'Tin thử từ nguồn'
  : event.summaryStatus === 'unparsed' ? 'Không phải tin biến động số dư' : 'Chưa có tóm tắt';

/** So sánh hai mốc thời gian, không suy ra thời gian xử lý của ứng dụng hay giờ giao dịch. */
export function eventTimeNotice(event: Pick<BankEvent, 'occurredAt' | 'receivedAt'>): string | null {
  const delta = Date.parse(event.receivedAt) - Date.parse(event.occurredAt);
  if (!Number.isFinite(delta) || Math.abs(delta) <= 5 * 60_000) return null;
  const minutes = Math.round(Math.abs(delta) / 60_000);
  const duration = minutes === 5 ? 'hơn 5 phút' : minutes < 60 ? `${minutes} phút`
    : `${Math.floor(minutes / 60)} giờ${minutes % 60 ? ` ${minutes % 60} phút` : ''}`;
  return delta > 0 ? `Nhận sau nguồn ${duration}` : `Giờ nguồn đi trước ${duration}`;
}

/** Những gì danh sách và chi tiết hiển thị từ tóm tắt đã tách; thiếu thì ghi rõ lý do thay vì để trống. */
export function eventFacts(event: BankEvent) {
  const summary = event.summary ?? null, flow = flowOf(event);
  const amount = summary?.amount ?? null, bank = summary?.bank ?? null;
  return {
    timeNotice: eventTimeNotice(event),
    flow, bank, code: bank ? bankCode(bank) : null,
    account: summary?.account ? maskAccount(summary.account) : null,
    description: summary?.description || (amount !== null ? 'Không có nội dung chuyển khoản' : emptySummaryText(event)),
    hasDescription: !!summary?.description,
    amountText: amount !== null ? signedMoney(amount, flow) : null,
    balanceText: summary?.balance != null ? money(summary.balance) : null,
  };
}

export function relativeTime(iso: string | null | undefined, nowIso: string | undefined): string {
  if (!iso) return 'Chưa ghi nhận';
  if (!nowIso) return vnStamp(iso);
  const minutes = Math.round((Date.parse(nowIso) - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'Vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} giờ trước` : `${Math.round(hours / 24)} ngày trước`;
}

// Script Gmail báo sống tối đa 10 phút/lần (đêm 10 phút/lượt): quá 30 phút theo đồng hồ máy chủ là đáng ngờ.
export const isSilentGmail = (source: BankSource, serverTime: string | undefined) => source.kind === 'gmail' && !!source.deviceId
  && source.enabled && !source.revokedAt && !!serverTime
  && (!source.lastSeenAt || Date.parse(serverTime) - Date.parse(source.lastSeenAt) > 30 * 60_000);

/** Có mã thiết bị chỉ xác nhận đã liên kết nguồn, không đảm bảo thiết bị đang gửi tin. */
export function sourceHealth(sources: readonly BankSource[] | undefined, failed: boolean, serverTime: string | undefined) {
  const list = failed ? [] : sources ?? [];
  const active = list.filter(source => source.enabled && !source.revokedAt);
  const unlinked = active.filter(source => !source.deviceId).length;
  const silent = active.filter(source => isSilentGmail(source, serverTime));
  const loading = !failed && !sources;
  const issues = [
    unlinked && `${unlinked} chưa kết nối`,
    silent.length && `${silent.length} Gmail im lặng`,
  ].filter(Boolean).join(' · ');
  const description = failed ? 'Chưa tải được danh sách nguồn' : loading ? 'Đang tải nguồn…'
    : issues || (active.length ? `${active.length} nguồn đã liên kết` : 'Chưa có nguồn nào đang bật');
  const caption = failed || loading ? description : `${active.length}/${list.length} đang bật${issues ? ' · ' + issues : ''}`;
  return {
    enabled: active.length, total: list.length, unlinked, silent: silent.length, firstSilent: silent[0],
    loading, error: failed, warning: failed || !!issues, description, caption,
  };
}
export type SourceHealth = ReturnType<typeof sourceHealth>;

export type SourceState = 'revoked' | 'silent' | 'enabled' | 'paused';
export const sourceState = (source: BankSource, serverTime: string | undefined): SourceState =>
  source.revokedAt ? 'revoked' : isSilentGmail(source, serverTime) ? 'silent' : source.enabled ? 'enabled' : 'paused';

/** Danh sách thiết bị và địa chỉ nhận chỉ cho biết cấu hình, không chứng minh luồng tin còn chạy. */
export function intakeState(status: BankStatus | undefined, failed: boolean, health: SourceHealth): string {
  if (failed || health.error) return 'Chưa tải được trạng thái';
  if (!status || health.loading) return 'Đang kiểm tra';
  if (!status.ingestUrl) return 'Chưa cấu hình địa chỉ nhận';
  if (!status.enabledSources || !health.enabled) return 'Chưa có nguồn đang bật';
  if (health.unlinked === health.enabled) return 'Chưa kết nối nguồn';
  if (health.warning) return 'Cần kiểm tra nguồn';
  return 'Đã cấu hình tiếp nhận';
}

export const silentMinutes =(source: BankSource, serverTime: string) => source.lastSeenAt ? Math.round((Date.parse(serverTime) - Date.parse(source.lastSeenAt)) / 60_000) : null;

/** Tin mới xuất hiện so với lần tải trước của cùng bộ lọc: chưa từng thấy và nhận không sớm hơn tin mới nhất đã thấy. */
export function arrivals(previous: readonly BankEvent[], next: readonly BankEvent[]): BankEvent[] {
  const seen = new Set(previous.map(event => event.id));
  const newest = previous.reduce((max, event) => flowOf(event) === 'other' ? max : Math.max(max, Date.parse(event.receivedAt)), -Infinity);
  return next.filter(event => flowOf(event) !== 'other' && !seen.has(event.id) && Date.parse(event.receivedAt) >= newest);
}
