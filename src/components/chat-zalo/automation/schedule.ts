// Giờ giấc của lượt gửi phòng trống, tính theo giờ Việt Nam như chương trình gửi. Toàn hàm thuần, giờ hiện tại luôn truyền vào.
import { addDaysISO, formatISODayMonth, vnTodayISO } from '@/lib/vnDate';
import { phutTrongNgay } from '../automationConfig';
import type { CauHinhAutoReply, CauHinhBroadcast, CheDoNgay, KhoaNgay, LichGui } from '../automationConfig';

interface WeekDay { key: KhoaNgay; name: string; short: string }

const SUNDAY: WeekDay = { key: 'sun', name: 'Chủ Nhật', short: 'CN' };

/** Tuần bắt đầu từ thứ Hai, khác KHOA_NGAY vốn xếp theo Date.getDay(). */
export const WEEK: readonly WeekDay[] = [
  { key: 'mon', name: 'Thứ Hai', short: 'T2' },
  { key: 'tue', name: 'Thứ Ba', short: 'T3' },
  { key: 'wed', name: 'Thứ Tư', short: 'T4' },
  { key: 'thu', name: 'Thứ Năm', short: 'T5' },
  { key: 'fri', name: 'Thứ Sáu', short: 'T6' },
  { key: 'sat', name: 'Thứ Bảy', short: 'T7' },
  SUNDAY,
];

/** Tên và lớp màu của ba kiểu gửi trong ngày. */
export const DAY_MODES: Record<CheDoNgay, { label: string; className: string }> = {
  full: { label: 'Đầy đủ', className: 'day' },
  compact: { label: 'Gọn', className: 'gon' },
  off: { label: 'Nghỉ', className: 'nghi' },
};

const CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** «08:30» theo giờ Việt Nam. */
export const vnClock = (at: Date) => CLOCK.format(at);

export const weekDayOf = (date: string): WeekDay => WEEK[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7] ?? SUNDAY;

/** «Hôm nay» hoặc «Chủ Nhật, 27/12», bản ngắn là «CN 27/12». */
export function dayLabel(date: string, today: string, short = false): string {
  if (date === today) return 'Hôm nay';
  const day = weekDayOf(date);
  return short ? `${day.short} ${formatISODayMonth(date)}` : `${day.name}, ${formatISODayMonth(date)}`;
}

/** Mọi giờ gửi trong ngày, sớm trước muộn sau. */
export const sendTimes = ({ time, extraTimes }: LichGui) => [time, ...extraTimes].sort();

/** Lịch có thêm một giờ gửi, giờ đã có sẵn thì để nguyên. Giờ chính mỗi ngày chỉ chạy một lần nên giờ mới không chiếm chỗ của nó. */
export const withTime = (schedule: LichGui, time: string | null): LichGui =>
  (!time || sendTimes(schedule).includes(time) ? schedule : { ...schedule, extraTimes: [...schedule.extraTimes, time].sort() });

/** Sổ trạng thái do chương trình gửi ghi (`zalo_automations.stats`) và lúc trang này tải nó về. */
export interface RunState { stats: Record<string, unknown> | null; loadedAt: number }

/** Lỡ giờ thì chương trình gửi còn chạy bù trong chừng này phút: TRE_TOI_DA_PHUT của worker/lib/automation-scenario.js. */
const CATCH_UP_MINUTES = 180;
/** Sổ cũ hơn chừng này không còn nói được lượt vừa qua đã chạy hay chưa. */
const FRESH_MS = 5 * 60_000;

/** Các giờ còn chạy hôm nay, cùng luật với toiLuotTheoLich của chương trình gửi: giờ chính mỗi ngày chỉ chạy một lần. */
function runsLeftToday({ time, extraTimes }: LichGui, { stats, loadedAt }: RunState, now: Date) {
  const today = vnTodayISO(now), clock = vnClock(now);
  // Sổ ghi từ bản cũ không có giờ của lượt đã chạy (null): coi như hôm nay đã chạy tới lúc này.
  const ranAt = stats?.lastScheduledDate !== today ? '' : typeof stats.lastScheduledTime === 'string' ? stats.lastScheduledTime : null;
  const primaryDone = stats?.lastPrimaryDate === today || ranAt === null;
  const times = (primaryDone ? [...extraTimes] : [time, ...extraTimes]).sort();
  const last = times.filter(slot => slot <= clock).at(-1);
  const overdue = last && ranAt !== null && last > ranAt && now.getTime() - loadedAt < FRESH_MS
    && phutTrongNgay(clock) - phutTrongNgay(last) <= CATCH_UP_MINUTES ? last : null;
  return { overdue, upcoming: times.filter(slot => slot > clock) };
}

interface NextRun {
  time: string;
  date: string;
  /** Giờ đã qua nhưng chưa chạy: chương trình gửi sắp chạy bù. */
  overdue: boolean;
}

/** Lượt gửi theo lịch kế tiếp. null khi không còn ngày hay giờ nào gửi được. */
export function nextRun({ schedule, antiSpam }: Pick<CauHinhBroadcast, 'schedule' | 'antiSpam'>, state: RunState, now: Date): NextRun | null {
  const today = vnTodayISO(now);
  const { from, to } = antiSpam.allowedHours;
  // Khoảng giờ được phép vắt qua nửa đêm, ví dụ 20:00 tới 08:00.
  const allowed = (clock: string) => (from <= to ? clock >= from && clock <= to : clock >= from || clock <= to);
  const left = runsLeftToday(schedule, state, now);
  // Bảy ngày tới đã đủ mọi thứ trong tuần; ngày thứ tám là hôm nay của tuần sau.
  for (let ahead = 0; ahead <= 7; ahead++) {
    const date = addDaysISO(today, ahead) ?? today;
    if (schedule.days[weekDayOf(date).key] === 'off') continue;
    if (!ahead && left.overdue && allowed(vnClock(now))) return { time: left.overdue, date, overdue: true };
    const time = (ahead ? sendTimes(schedule) : left.upcoming).find(allowed);
    if (time) return { time, date, overdue: false };
  }
  return null;
}

/** Dòng tình trạng dưới tên công tắc: xanh là đang chạy, cam là bật mà chưa chạy được, không có màu là tắt. */
export interface Status { tone?: 'xanh' | 'cam'; text: string }

const running = (text: string): Status => ({ tone: 'xanh', text });
const stuck = (text: string): Status => ({ tone: 'cam', text });
const OFF: Status = { text: 'Đang tắt' };

/** `config` là null khi chưa đọc được cài đặt: chỉ nói bật hay tắt, không đoán giờ. */
export function sendingStatus(on: boolean, config: CauHinhBroadcast | null, state: RunState, now: Date): Status {
  if (!on) return OFF;
  if (!config) return running('Đang bật');
  if (!config.recipients.length) return stuck('Chờ chọn người nhận');
  if (!config.template.blocks.length) return stuck('Chưa chọn phần nào để gửi');
  if (WEEK.every(({ key }) => config.schedule.days[key] === 'off')) return stuck('Cả tuần đang để Nghỉ');
  const next = nextRun(config, state, now);
  if (!next) return stuck('Giờ gửi nằm ngoài khoảng giờ được gửi');
  if (next.overdue) return running(`Lượt ${next.time} sắp gửi`);
  const today = vnTodayISO(now);
  const day = next.date === today ? 'hôm nay' : next.date === addDaysISO(today, 1) ? 'ngày mai'
    : dayLabel(next.date, today).replace(/^Thứ/, 'thứ');
  return running(`Lượt tới ${next.time} ${day}`);
}

/** Có Hermes tư vấn hoặc có từ khoá thì mới trả lời được ai đó. */
export const canReply = ({ saleAdvisor, keywords }: CauHinhAutoReply) => !!saleAdvisor || keywords.length > 0;

export function replyStatus(on: boolean, config: CauHinhAutoReply | null): Status {
  if (!on) return OFF;
  return config && !canReply(config) ? stuck('Chưa có từ khoá nên chưa trả lời ai') : running('Đang chạy');
}
