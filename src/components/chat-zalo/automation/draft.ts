// Bản đang sửa của hộp cài đặt tự động hoá: dựng từ dữ liệu máy chủ, so có thay đổi chưa, gói lại phần đã đổi để lưu.
import type { ZaloAutomationRow } from '@/hooks/useZaloChat';
import { chuanHoaAutoReply, chuanHoaBroadcast } from '../automationConfig';
import type { CauHinhAutoReply, CauHinhBroadcast } from '../automationConfig';
import { placeFinder } from '../recipients';
import type { ZaloConversation } from '../types';
import { withTime } from './schedule';

export interface Draft {
  /** Bản máy chủ đang giữ, để nguyên. Lúc lưu gửi kèm phần cũ, máy chủ từ chối nếu người khác vừa sửa đúng phần đó. */
  raw: Record<string, unknown>;
  broadcast: CauHinhBroadcast;
  /** Giờ gửi đã chọn mà chưa bấm «Thêm». Vẫn tính là phần đang sửa, lưu là thêm luôn. */
  newTime: string | null;
  savedReply: CauHinhAutoReply;
  reply: CauHinhAutoReply;
  /** Lúc bản máy chủ này được tải về hoặc được lưu. */
  loadedAt: number;
}

/** Bản ghi cũ có thể thiếu khoá nên phải chuẩn hoá ngay lúc nạp, bằng đúng hàm chương trình gửi dùng. */
export function loadDraft(rows: Record<string, ZaloAutomationRow>, loadedAt: number): Draft {
  const config = rows.broadcast_vacant?.config, reply = chuanHoaAutoReply(rows.auto_reply?.config);
  const raw: Record<string, unknown> = config && typeof config === 'object' && !Array.isArray(config) ? { ...config } : {};
  return { raw, broadcast: chuanHoaBroadcast(raw), newTime: null, savedReply: reply, reply, loadedAt };
}

const toSave = ({ broadcast, newTime }: Draft): CauHinhBroadcast => ({ ...broadcast, schedule: withTime(broadcast.schedule, newTime) });

/** Bỏ chọn rồi chọn lại một nơi làm đổi thứ tự chứ không đổi nội dung, nên xếp lại trước khi so. */
const content = ({ recipients, groupBuildings, ...rest }: CauHinhBroadcast) =>
  JSON.stringify([rest, [...recipients].sort(), Object.entries(groupBuildings).sort()]);

export const isDirty = (draft: Draft) =>
  content(chuanHoaBroadcast(draft.raw)) !== content(toSave(draft)) || JSON.stringify(draft.savedReply) !== JSON.stringify(draft.reply);

/**
 * Dữ liệu tự tải lại khi quay về trang. Chưa sửa gì thì lấy bản mới, để không lưu đè lên thay đổi của người khác; đang sửa dở
 * thì giữ nguyên phần đang sửa.
 */
export function freshDraft(now: Draft | null, rows: Record<string, ZaloAutomationRow>, loadedAt: number): Draft {
  if (now && isDirty(now)) return now;
  const next = loadDraft(rows, loadedAt);
  return now && JSON.stringify(now) === JSON.stringify(next) ? now : next;
}

/** Mỗi nick đang giữ bao nhiêu nơi nhận. */
export function recipientsByNick(recipients: readonly string[], conversations: readonly ZaloConversation[]): Map<string, number> {
  const chosen = new Set(recipients), counts = new Map<string, number>();
  for (const { id, accountId } of conversations) if (accountId && chosen.has(id)) counts.set(accountId, (counts.get(accountId) ?? 0) + 1);
  return counts;
}

/** Tra xem một nơi đang nhận tin qua nick nào khác `accountId`. Hai nick cùng chọn một nơi thì nơi đó nhận hai lần mỗi lượt. */
export function otherSender(recipients: readonly string[], conversations: readonly ZaloConversation[], accountId?: string) {
  const chosen = new Set(recipients), placeOf = placeFinder(conversations), senders = new Map<string, string>();
  for (const conv of conversations) if (conv.accountId && conv.accountId !== accountId && chosen.has(conv.id)) senders.set(placeOf(conv), conv.accountId);
  return (conv: ZaloConversation) => senders.get(placeOf(conv));
}

/**
 * Chỉ gửi phần đã đổi. Lịch gửi là của cả công ty còn danh sách nơi nhận chia theo nick, nên phạm vi toà cũng chỉ gửi các
 * nhóm thuộc nick đang sửa.
 */
export function broadcastPayload(draft: Draft, accountId: string, conversations: readonly ZaloConversation[]) {
  const { raw } = draft, before = chuanHoaBroadcast(raw), after = chuanHoaBroadcast(toSave(draft));
  const changes: Record<string, unknown> = {}, expected: Record<string, unknown> = {};
  for (const part of ['schedule', 'template', 'antiSpam', 'eventDriven'] as const) {
    if (JSON.stringify(before[part]) === JSON.stringify(after[part])) continue;
    changes[part] = after[part];
    expected[part] = raw[part];
  }
  const scope: Record<string, string | null> = {}, oldScope: Record<string, string | null> = {};
  for (const { threadId } of conversations) {
    if (!threadId || before.groupBuildings[threadId] === after.groupBuildings[threadId]) continue;
    scope[threadId] = after.groupBuildings[threadId] ?? null;
    oldScope[threadId] = before.groupBuildings[threadId] ?? null;
  }
  if (Object.keys(scope).length) {
    changes.groupBuildings = scope;
    expected.groupBuildings = oldScope;
  }
  return {
    kind: 'broadcast_vacant' as const, accountId, changes, expected,
    add: after.recipients.filter(id => !before.recipients.includes(id)),
    remove: before.recipients.filter(id => !after.recipients.includes(id)),
  };
}
