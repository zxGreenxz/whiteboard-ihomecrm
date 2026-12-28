import { nameInSentence } from './recipients';
import type { ZaloMessage } from './types';

const MEDIA_KINDS = new Set<ZaloMessage['type']>(['image', 'video', 'voice', 'file']);

/** The server rechecks access and source data; this explains unavailable UI actions. */
export function forwardMediaIssue(messages: ZaloMessage[]): string | null {
  if (!messages.length) return 'Chọn ảnh, video, ghi âm hoặc tệp muốn gửi.';
  if (messages.length > 12) return 'Mỗi lần chỉ gửi được nhiều nhất 12 ảnh.';
  if (messages.some(message => !MEDIA_KINDS.has(message.type))) return 'Ở đây chỉ gửi được ảnh, video, ghi âm hoặc tệp.';
  if (messages.length > 1 && messages.some(message => message.type !== 'image')) return 'Chỉ ảnh mới gửi được nhiều cái cùng lúc.';
  if (messages.some(message => message.tick === 'pending' || message.tick === 'failed')) return 'Tin này còn đang gửi hoặc gửi lỗi nên chưa gửi cho người khác được. Xem lại tin gốc trước.';
  if (messages.some(message => !message.id?.trim())) return 'Tin này chưa lưu xong nên chưa gửi cho người khác được.';
  if (new Set(messages.map(message => message.id)).size !== messages.length) return 'Có ảnh bị trùng. Mở lại tin gốc rồi chọn lại.';
  if (messages.some(message => !message.mediaUrl?.trim())) return 'Tin này không còn tệp gốc nên không gửi cho người khác được.';
  return null;
}

export function forwardMediaName(message: ZaloMessage): string {
  const filename = message.mediaMeta?.filename;
  return typeof filename === 'string' && filename.trim() ? filename : message.label || forwardMediaKind(message);
}

export function forwardMediaKind(message: ZaloMessage): string {
  return ({ image: 'Ảnh', video: 'Video', voice: 'Ghi âm', file: 'Tệp', sticker: 'Sticker', sys: 'Tin hệ thống' } as const)[message.type ?? 'sys'];
}

/** Tên ngắn của thứ sắp gửi: «2 ảnh», «Video», hoặc tên tệp. */
export function forwardMediaTitle(messages: ZaloMessage[]): string {
  const [first] = messages;
  if (!first) return 'Chưa có gì để gửi';
  if (messages.every(message => message.type === 'image')) return `${messages.length} ảnh`;
  if (messages.length > 1) return `${messages.length} tin`;
  return first.type === 'file' ? forwardMediaName(first) : forwardMediaKind(first);
}

/** Tin này của ai. Tin chữ không mang theo chiều gửi nên chỉ nói được là lấy từ cuộc chat nào. */
export function forwardSource(messages: ZaloMessage[], from?: string): string | undefined {
  const [first] = messages;
  if (!first) return from && `Tin trong cuộc chat với ${nameInSentence(from)}`;
  if (first.dir === 'out') return 'Tin của bạn';
  const name = from || first.sender?.name;
  return name && `Tin của ${nameInSentence(name)}`;
}

export function forwardMediaCaption(messages: ZaloMessage[]): string | undefined {
  const captions = messages.map(message => message.text?.trim())
    .filter((text): text is string => !!text && !/^\[(Hình ảnh|Video|Ghi âm|Tệp|File)\]$/i.test(text));
  return [...new Set(captions)].join('\n') || undefined;
}
