// Sáu mục của phần Tự động hoá. Màn tổng và hộp cài đặt cùng lấy tên, hình và chữ nhỏ ở đây.
import { CalendarDays, MessageSquareText, Reply, ScrollText, ShieldCheck, Users, type LucideIcon } from 'lucide-react';
import type { CauHinhAutoReply, CauHinhBroadcast } from '../automationConfig';
import { sendTimes } from './schedule';

export type AutomationSection = 'schedule' | 'recipients' | 'content' | 'safety' | 'autoReply' | 'log';

export const SECTIONS: Record<AutomationSection, { label: string; icon: LucideIcon }> = {
  schedule: { label: 'Lịch gửi', icon: CalendarDays },
  recipients: { label: 'Người nhận', icon: Users },
  content: { label: 'Nội dung tin', icon: MessageSquareText },
  safety: { label: 'Giữ an toàn', icon: ShieldCheck },
  autoReply: { label: 'Tự động trả lời', icon: Reply },
  log: { label: 'Nhật ký', icon: ScrollText },
};

export const SENDING_SECTIONS = ['schedule', 'recipients', 'content', 'safety'] as const;
export const SECTION_ORDER: readonly AutomationSection[] = [...SENDING_SECTIONS, 'autoReply', 'log'];

/** Chữ nhỏ cạnh tên mục, tính từ cài đặt. Nhật ký đếm từ các lượt đã chạy nên không nằm ở đây. */
export function sectionHints({ schedule, recipients, template, antiSpam }: CauHinhBroadcast, reply: CauHinhAutoReply): Record<Exclude<AutomationSection, 'log'>, string> {
  return {
    schedule: sendTimes(schedule).join(', '),
    recipients: recipients.length ? `${recipients.length} nơi` : 'Chưa chọn ai',
    content: `${template.blocks.length} phần`,
    safety: `${antiSpam.dailyCap} tin mỗi ngày`,
    autoReply: reply.saleAdvisor ? 'Hermes' : `${reply.keywords.length} từ khoá`,
  };
}

/** Các luật chính nói thành câu, cho người chỉ được xem: họ không mở được từng mục. */
export const sectionNotes = ({ schedule, eventDriven }: CauHinhBroadcast, reply: CauHinhAutoReply) => ({
  schedule: [
    schedule.upgradeOnNewRooms && 'Có phòng mới thì gửi Đầy đủ.',
    schedule.skipIfUnchanged && 'Không có gì mới thì bỏ lượt.',
    eventDriven.enabled && 'Phòng vừa trống thì gửi thêm.',
  ].filter(Boolean).join(' '),
  autoReply: reply.saleAdvisor ? `Mỗi ngày nhiều nhất ${reply.dailyCap} câu.` : [
    reply.keywords.length > 0 && `Thấy từ này thì trả lời: ${reply.keywords.join(', ')}.`,
    `Có ${reply.blockedKeywords.length} từ thì im lặng.`,
    `Nghỉ ${reply.cooldownMinutes} phút giữa hai lần, mỗi ngày nhiều nhất ${reply.dailyCap} tin.`,
  ].filter(Boolean).join(' '),
});
