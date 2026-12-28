import { describe, expect, it } from 'vitest';
import type { ZaloAutomationRun } from '@/hooks/useZaloChat';
import { chuanHoaAutoReply, chuanHoaBroadcast, phutTrongNgay } from '../automationConfig';
import type { KhoiTin } from '../automationConfig';
import { describeRun, runsHint } from '../automation/nhanCheDo';
import { fillTemplate, introFields, introPreview, ROOM_FIELDS } from '../automation/preview';
import { dayLabel, nextRun, replyStatus, sendingStatus, withTime } from '../automation/schedule';

interface Worker {
  toiLuotTheoLich: (input: { now: Date; config: unknown; stats: unknown }) => { chay: boolean; gioHen?: string };
  trongKhungGio: (now: Date, antiSpam: unknown) => { trong: boolean };
}
// Nạp qua biến để trình biên dịch không phân giải tệp .js, xem automationConfig.test.ts.
const WORKER: string = '../../../../worker/lib/automation-scenario.js';
const worker = (await import(/* @vite-ignore */ WORKER)) as Worker;

/** Giờ Việt Nam. 02/03/2026 là thứ Hai. */
const at = (day: string, clock: string) => new Date(`${day}T${clock}:00+07:00`);
const MONDAY = '2026-03-02';
const allFull = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(key => [key, 'full']));
const config = (schedule: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) =>
  chuanHoaBroadcast({ recipients: ['x'], schedule: { time: '08:30', extraTimes: ['16:30'], days: allFull, ...schedule }, ...rest });
const seen = (stats: Record<string, unknown> | null, now: Date) => ({ stats, loadedAt: now.getTime() });

describe('lượt gửi kế tiếp', () => {
  const books: Record<string, Record<string, unknown> | null> = {
    'chưa chạy bao giờ': null,
    'hôm qua': { lastScheduledDate: '2026-03-01', lastScheduledTime: '16:30', lastPrimaryDate: '2026-03-01' },
    'xong lượt sáng': { lastScheduledDate: MONDAY, lastScheduledTime: '08:30', lastPrimaryDate: MONDAY },
    'xong cả ngày': { lastScheduledDate: MONDAY, lastScheduledTime: '16:30', lastPrimaryDate: MONDAY },
  };
  const times = [['08:30', ['16:30']], ['16:30', ['08:30']], ['07:00', []], ['12:00', ['09:15', '19:45']]] as const;

  it.each(Object.entries(books))('nói «sắp gửi» đúng lúc chương trình gửi quyết định chạy: %s', (_name, stats) => {
    for (const [time, extraTimes] of times) {
      const setup = config({ time, extraTimes: [...extraTimes] });
      // Từng giờ trong ngày, cộng các phút sát mép: ngay trước và sau giờ hẹn, hết hạn chạy bù, đầu và cuối khoảng được gửi.
      const edges = [time, ...extraTimes, '08:00', '20:00'].map(phutTrongNgay).flatMap(slot => [-1, 0, 1, 180, 181].map(step => slot + step));
      for (const minute of [...edges, ...Array.from({ length: 24 }, (_, hour) => hour * 60)].filter(value => value < 24 * 60)) {
        const now = new Date(at(MONDAY, '00:00').getTime() + minute * 60_000);
        const run = worker.toiLuotTheoLich({ now, config: setup, stats });
        const due = run.chay && worker.trongKhungGio(now, setup.antiSpam).trong;
        const next = nextRun(setup, seen(stats, now), now);
        const moment = `${time} ${extraTimes.join()} lúc ${now.toISOString()}`;
        expect(next?.overdue ?? false, moment).toBe(due);
        if (due) expect(next?.time, moment).toBe(run.gioHen);
      }
    }
  });

  it('qua ngày nghỉ, qua đêm, bỏ giờ nằm ngoài khoảng được gửi', () => {
    const offTuesday = config({ days: { ...allFull, tue: 'off' } });
    const evening = at(MONDAY, '18:00'), done = books['xong cả ngày'] ?? null;
    expect(nextRun(config(), seen(done, evening), evening)).toEqual({ time: '08:30', date: '2026-03-03', overdue: false });
    expect(nextRun(offTuesday, seen(done, evening), evening)).toEqual({ time: '08:30', date: '2026-03-04', overdue: false });
    const late = config({ time: '08:30', extraTimes: ['22:00'] });
    const night = at(MONDAY, '21:00');
    expect(nextRun(late, seen(done, night), night)?.date).toBe('2026-03-03');
    expect(nextRun(config({ time: '22:00', extraTimes: [] }), seen(null, night), night)).toBeNull();
    const overnight = config({ time: '22:00', extraTimes: [] }, { antiSpam: { allowedHours: { from: '20:00', to: '08:00' } } });
    expect(nextRun(overnight, seen(null, night), night)).toEqual({ time: '22:00', date: MONDAY, overdue: false });
  });

  it('thêm giờ thì xếp vào phần giờ thêm, giờ đã có hoặc chưa chọn thì lịch giữ nguyên', () => {
    const { schedule } = config();
    expect(withTime(schedule, '06:00')).toEqual({ ...schedule, time: '08:30', extraTimes: ['06:00', '16:30'] });
    for (const time of ['08:30', '16:30', null]) expect(withTime(schedule, time)).toBe(schedule);
  });

  it('không chắc lượt vừa qua đã chạy hay chưa thì chỉ nói giờ còn lại, không đoán', () => {
    // Trang mở từ trước giờ gửi, chưa tải lại.
    const morning = at(MONDAY, '09:00');
    expect(nextRun(config(), { stats: null, loadedAt: at(MONDAY, '08:00').getTime() }, morning)).toEqual({ time: '16:30', date: MONDAY, overdue: false });
    // Sổ ghi từ bản chương trình cũ, chưa có giờ của lượt đã chạy.
    const evening = at(MONDAY, '17:00');
    expect(nextRun(config(), seen({ lastScheduledDate: MONDAY }, evening), evening)).toEqual({ time: '08:30', date: '2026-03-03', overdue: false });
  });
});

describe('dòng tình trạng dưới công tắc', () => {
  const now = at(MONDAY, '09:00');
  const say = (on: boolean, setup: ReturnType<typeof config> | null, stats: Record<string, unknown> | null = { lastScheduledDate: MONDAY, lastScheduledTime: '08:30', lastPrimaryDate: MONDAY }) =>
    sendingStatus(on, setup, seen(stats, now), now);

  it('gửi phòng trống', () => {
    expect(say(true, config())).toEqual({ tone: 'xanh', text: 'Lượt tới 16:30 hôm nay' });
    expect(say(true, config({ extraTimes: [] })).text).toBe('Lượt tới 08:30 ngày mai');
    expect(say(true, config({ extraTimes: [], days: { ...allFull, tue: 'off', wed: 'off' } })).text).toBe('Lượt tới 08:30 thứ Năm, 05/03');
    expect(say(true, config(), null).text).toBe('Lượt 08:30 sắp gửi');
    expect(say(false, config())).toEqual({ text: 'Đang tắt' });
    expect(say(true, null)).toEqual({ tone: 'xanh', text: 'Đang bật' });
  });

  it('bật mà không gửi được thì nói vì sao, không để chữ xanh', () => {
    const off = Object.fromEntries(Object.keys(allFull).map(key => [key, 'off']));
    expect(say(true, config({}, { recipients: [] }))).toEqual({ tone: 'cam', text: 'Chờ chọn người nhận' });
    expect(say(true, config({}, { template: { blocks: [] } })).text).toBe('Chưa chọn phần nào để gửi');
    expect(say(true, config({ days: off })).text).toBe('Cả tuần đang để Nghỉ');
    expect(say(true, config({ time: '22:00', extraTimes: [] })).text).toBe('Giờ gửi nằm ngoài khoảng giờ được gửi');
  });

  it('trả lời tự động', () => {
    expect(replyStatus(true, chuanHoaAutoReply(null))).toEqual({ tone: 'xanh', text: 'Đang chạy' });
    expect(replyStatus(true, chuanHoaAutoReply({ keywords: [] }))).toEqual({ tone: 'cam', text: 'Chưa có từ khoá nên chưa trả lời ai' });
    expect(replyStatus(true, chuanHoaAutoReply({ keywords: [], saleAdvisor: true })).tone).toBe('xanh');
    expect(replyStatus(false, null).text).toBe('Đang tắt');
  });
});

describe('một lượt trong nhật ký', () => {
  const run = (over: Partial<ZaloAutomationRun>): ZaloAutomationRun => ({
    id: 'r', kind: 'broadcast_vacant', mode: 'full', reason: 'Thứ 2 theo lịch: ĐẦY ĐỦ.', recipientsCount: 5, messagesCount: 35, detail: {},
    createdAt: at(MONDAY, '08:30').toISOString(), ...over,
  });

  it('đọc theo giờ Việt Nam, lý do giữ nguyên văn', () => {
    expect(describeRun(run({}))).toMatchObject({ day: MONDAY, clock: '08:30', label: 'Đầy đủ', places: '5 nơi', title: '5 nơi nhận', messages: 35, reason: 'Thứ 2 theo lịch: ĐẦY ĐỦ.' });
    // 23:40 đêm ở Việt Nam vẫn là ngày hôm đó, dù máy chạy giờ quốc tế.
    expect(describeRun(run({ createdAt: at(MONDAY, '23:40').toISOString() }))).toMatchObject({ day: MONDAY, clock: '23:40' });
  });

  it('lượt không gửi và lượt lỗi không được trông như đã gửi', () => {
    expect(describeRun(run({ mode: 'skipped', recipientsCount: 5, messagesCount: 0 }))).toMatchObject({ label: 'Bỏ lượt', tone: 'bo', places: 'Không gửi', title: 'Không gửi tin nào' });
    expect(describeRun(run({ kind: 'auto_reply', mode: 'skipped', messagesCount: 0, reason: null }))).toMatchObject({ title: 'Không trả lời', reason: 'Không ghi lý do.' });
    const failed = describeRun(run({ mode: 'failed', reason: 'ECONNRESET at socket 10.0.0.1' }));
    expect(failed).toMatchObject({ label: 'Lỗi', tone: 'loi' });
    expect(failed.reason).not.toContain('ECONNRESET');
    expect(describeRun(run({ mode: 'failed', reason: 'Không đọc được danh sách phòng: timeout of 8000ms' })).reason).toBe('Không đọc được danh sách phòng nên chưa gửi.');
    const partly = 'Chỉ xếp hàng được một phần (714 tin); còn 60 tin chưa xếp. Không tự chạy lại phần còn thiếu.';
    expect(describeRun(run({ mode: 'failed', reason: partly })).reason).toBe(partly);
    expect(describeRun(run({ mode: 'stopped', messagesCount: 0 }))).toMatchObject({ label: 'Đã dừng', tone: 'bo', title: 'Không gửi tin nào' });
  });

  it.each([
    'Lượt gửi một lần (CRM): chỉ xếp hàng được 12 tin; còn 5 tin chưa xếp. Không tự chạy lại phần thiếu.',
    'Lượt gửi một lần (Hermes): Không có nhóm sale nào của lượt này đang có tài khoản Zalo kết nối.',
    'Lượt gửi một lần: quá hạn',
  ])('lượt gửi một lần hỏng thì giữ nguyên câu chương trình gửi đã viết: %s', reason => {
    expect(describeRun(run({ mode: 'failed', reason })).reason).toBe(reason);
  });

  it.each(['Không đọc được danh sách phòng', 'Chưa đọc được trạng thái tự dừng của đợt trước'])('lượt gửi một lần hỏng vì lỗi máy thì bỏ phần lỗi máy: %s', what => {
    const { reason } = describeRun(run({ mode: 'failed', reason: `Lượt gửi một lần (CRM): ${what}: ECONNRESET 10.0.0.1` }));
    expect(reason).toBe(`Lượt gửi một lần (CRM): ${what} nên chưa gửi.`);
  });

  it('đếm lượt hôm nay', () => {
    const now = at(MONDAY, '20:00'), old = run({ createdAt: at('2026-03-01', '23:59').toISOString() });
    expect(runsHint([run({}), run({}), old], now)).toBe('2 lượt hôm nay');
    expect(runsHint([old], now)).toBe('0 lượt hôm nay');
    expect(runsHint([], now)).toBe('Chưa có lượt nào');
    // Hook chỉ lấy 50 dòng: cả 50 đều của hôm nay thì có thể còn nữa.
    expect(runsHint(Array.from({ length: 50 }, () => run({})), now)).toBe('50+ lượt hôm nay');
  });

  it('tên ngày', () => {
    expect(dayLabel(MONDAY, MONDAY)).toBe('Hôm nay');
    expect(dayLabel('2026-03-01', MONDAY)).toBe('Chủ Nhật, 01/03');
    expect(dayLabel('2026-02-28', MONDAY, true)).toBe('T7 28/02');
  });
});

describe('xem thử tin', () => {
  it('chỉ ngày và link là thật, chỗ không có dữ liệu thì bỏ trống như chương trình gửi', () => {
    const fields = introFields('https://vi-du.test/phong', at(MONDAY, '00:30'));
    expect(fillTemplate('Phòng trống {ngay}: {link}\n\n\n\n{khong_co} Gọi {hotline}', fields)).toBe('Phòng trống 02/03: https://vi-du.test/phong\n\n Gọi 0900 000 000');
    expect(fillTemplate('{ngay}: {link}', introFields('', at(MONDAY, '00:30')))).toBe('02/03:');
  });

  it('dòng @all chỉ còn khi lời mở đầu gửi sau cùng và có ảnh bảng, như chương trình gửi', () => {
    const intro = (...blocks: KhoiTin[]) => introPreview('Còn 10 phòng\n@all', blocks, []);
    expect(intro('table_image', 'link')).toEqual({ callsAll: true, text: 'Còn 10 phòng\n@all' });
    expect(intro('room_details', 'table_image', 'link').text).toBe('Còn 10 phòng\n@all');
    // Ngày Gọn không gửi từng phòng, nên hôm đó lời mở đầu vẫn là phần sau cùng.
    expect(intro('table_image', 'link', 'room_details').text).toBe('Còn 10 phòng\n@all');
    expect(intro('link', 'table_image', 'room_details')).toEqual({ callsAll: true, text: 'Còn 10 phòng' });
    expect(intro('room_details', 'link').text).toBe('Còn 10 phòng');
    // Không đứng riêng một dòng ở cuối thì chỉ là chữ thường, chương trình gửi để nguyên.
    expect(introPreview('Chào @all nhé', ['link'], [])).toEqual({ callsAll: false, text: 'Chào @all nhé' });
  });

  it('mọi chỗ tự điền trong mẫu có sẵn đều có chữ ví dụ', () => {
    const { introText, roomTemplate } = chuanHoaBroadcast(null).template;
    const keys = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]);
    expect(keys(introText).filter(key => !introFields('x', new Date()).some(field => field.key === key))).toEqual([]);
    expect(keys(roomTemplate).filter(key => !ROOM_FIELDS.some(field => field.key === key))).toEqual([]);
  });
});
