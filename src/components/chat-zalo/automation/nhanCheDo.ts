// Cách đọc một lượt tự động. Nhật ký và dòng «lượt gần nhất» của màn tổng cùng dùng, để chương trình gửi thêm kiểu mới thì
// hai chỗ không lệch nhau. Tập `mode` khớp ràng buộc CHECK của bảng zalo_automation_runs.
import type { ZaloAutomationRun } from '@/hooks/useZaloChat';
import { vnTodayISO } from '@/lib/vnDate';
import { vnClock } from './schedule';

/** Hook nhật ký chỉ lấy chừng này lượt mới nhất. */
export const RUNS_LOADED = 50;

/** `bo` là lượt không gửi, `loi` là lượt lỗi, bỏ trống là lượt có gửi. */
interface ModeLabel { label: string; tone?: 'bo' | 'loi' }

const MODES: Record<string, ModeLabel> = {
  full: { label: 'Đầy đủ' },
  compact: { label: 'Gọn' },
  event: { label: 'Gửi thêm' },
  reply: { label: 'Trả lời' },
  skipped: { label: 'Bỏ lượt', tone: 'bo' },
  off: { label: 'Nghỉ', tone: 'bo' },
  stopped: { label: 'Đã dừng', tone: 'bo' },
  failed: { label: 'Lỗi', tone: 'loi' },
};

/** Lượt lỗi: câu chương trình gửi tự viết thì giữ nguyên văn, còn câu báo lỗi của máy thì người dùng đọc không được gì. */
function whyFailed(reason: string | null): string {
  // Hai câu này kết bằng lỗi của máy, chỉ giữ phần trước dấu hai chấm.
  const unread = /^(Lượt gửi một lần \(.+?\): )?(Không đọc được danh sách phòng|Chưa đọc được trạng thái tự dừng của đợt trước)/.exec(reason ?? '');
  if (unread) return `${unread[0]} nên chưa gửi.`;
  if (reason && /^(Lượt gửi một lần|Chỉ xếp hàng được|Chưa xác nhận được tin|Cần đối soát tin|Đợt gửi đã hết|Tự dừng đợt)/.test(reason)) return reason;
  return 'Lượt này chưa xong. Xem lại kết nối của nick Zalo, vẫn lỗi thì báo quản trị viên.';
}

export function describeRun({ id, kind, mode, reason, recipientsCount, messagesCount, createdAt }: ZaloAutomationRun) {
  const at = new Date(createdAt), sent = messagesCount > 0, reply = kind === 'auto_reply';
  return {
    id,
    day: vnTodayISO(at),
    clock: vnClock(at),
    // Chương trình gửi mới hơn web thì vẫn đọc được: kiểu lạ hiện đúng chữ đã ghi.
    ...(MODES[mode] ?? { label: mode }),
    messages: messagesCount,
    places: sent ? `${recipientsCount} nơi` : reply ? 'Không trả lời' : 'Không gửi',
    title: sent ? `${recipientsCount} nơi nhận` : reply ? 'Không trả lời' : 'Không gửi tin nào',
    reason: mode === 'failed' ? whyFailed(reason) : reason || 'Không ghi lý do.',
  };
}

export type RunView = ReturnType<typeof describeRun>;

/** «2 lượt hôm nay». */
export function runsHint(runs: readonly ZaloAutomationRun[], now: Date): string {
  if (!runs.length) return 'Chưa có lượt nào';
  const today = vnTodayISO(now), count = runs.filter(run => vnTodayISO(new Date(run.createdAt)) === today).length;
  return `${count}${count >= RUNS_LOADED ? '+' : ''} lượt hôm nay`;
}
