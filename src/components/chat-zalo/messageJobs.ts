import { captionOf } from './messageText';
import type { ZaloMessage } from './types';

/** Việc nào bỏ trống thì không hiện nút. Bấm vào chùm ảnh thì `messages` là cả chùm: với người dùng đó là một tin. */
export interface MessageHandlers {
  /** Cảm xúc rỗng là bỏ cảm xúc đang có. */
  onReact?: (message: ZaloMessage, emoji: string) => void;
  onReply?: (messages: ZaloMessage[]) => void;
  onShare?: (messages: ZaloMessage[]) => void;
  onRecall?: (messages: ZaloMessage[]) => void;
  onDelete?: (messages: ZaloMessage[]) => void;
  onResend?: (messages: ZaloMessage[]) => void;
  /** Nhắn cho số điện thoại trong danh thiếp. */
  onMessagePhone?: (phone: string) => void;
}

/** Chữ chép được: lời nhắn, chú thích ảnh, hoặc nội dung thẻ kèm đường link. */
function copyable(messages: ZaloMessage[]): string {
  const first = messages[0];
  if (!first || first.type === 'sys') return '';
  if (first.card) return [first.card.title, first.card.kind === 'link' ? first.card.description : '', first.card.href].filter(Boolean).join('\n');
  return first.type ? messages.map(captionOf).find(Boolean) ?? '' : first.text ?? '';
}

export interface MessageJobs extends MessageHandlers {
  /** Chữ chép được, rỗng là không có gì để chép. */
  copy: string;
  /** Có ảnh, video hoặc tệp để lưu về máy. */
  save: boolean;
}

/** Những việc làm được với tin này. Tin chưa ghi vào CRM, còn chờ gửi, gửi hỏng hay đã thu hồi thì bớt việc chắc chắn hỏng. */
export function messageJobs(messages: ZaloMessage[], handlers: MessageHandlers): MessageJobs | null {
  const first = messages[0];
  if (!first || first.type === 'sys') return null;
  const mine = first.dir === 'out';
  const saved = messages.every(message => message.id);
  const waiting = messages.some(message => message.tick === 'pending');
  const failed = messages.some(message => message.tick === 'failed');
  const reached = saved && !waiting && !failed;
  const jobs: MessageJobs = {
    onReact: reached ? handlers.onReact : undefined,
    onReply: reached ? handlers.onReply : undefined,
    // Sticker chưa gửi tiếp được cho người khác.
    onShare: saved && first.type !== 'sticker' ? handlers.onShare : undefined,
    onRecall: mine && reached ? handlers.onRecall : undefined,
    // Tin còn chờ mà ẩn đi thì vẫn được gửi, khách nhận mà bạn không thấy.
    onDelete: saved && !waiting ? handlers.onDelete : undefined,
    onResend: mine && saved && failed ? handlers.onResend : undefined,
    copy: copyable(messages),
    save: messages.some(message => ['image', 'video', 'file'].includes(message.type ?? '') && (message.mediaUrl || message.localUrl)),
  };
  return Object.values(jobs).some(Boolean) ? jobs : null;
}
