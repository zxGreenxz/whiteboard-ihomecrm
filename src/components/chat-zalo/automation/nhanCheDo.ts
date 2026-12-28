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
  failed: { label: 'Lỗi', tone: 'loi' },
};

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
    // Lý do giữ nguyên văn. Riêng lượt lỗi có thể mang câu báo lỗi của máy chủ, người dùng đọc không được gì.
    reason: mode === 'failed' ? 'Lượt này chưa xong. Xem lại kết nối của nick Zalo, vẫn lỗi thì báo quản trị viên.' : reason || 'Không ghi lý do.',
  };
}

export type RunView = ReturnType<typeof describeRun>;

/** «2 lượt hôm nay». */
export function runsHint(runs: readonly ZaloAutomationRun[], now: Date): string {
  if (!runs.length) return 'Chưa có lượt nào';
  const today = vnTodayISO(now), count = runs.filter(run => vnTodayISO(new Date(run.createdAt)) === today).length;
  return `${count}${count >= RUNS_LOADED ? '+' : ''} lượt hôm nay`;
}
