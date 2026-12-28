// Chữ của một tin: tách link, lời nhắc tên và chữ đang tìm để tô; gọi tên một tin bằng một dòng ngắn (đầu menu, khay trả
// lời, tin được trích). Thuần, kiểm được không cần DOM.
import { linkMediaAnToan, tenTrang } from '@/lib/zaloContent';
import { normalizeVn } from './threadItems';
import type { ZaloCard, ZaloGroupMembers, ZaloMessage } from './types';

export interface TextPiece { text: string; /** Trúng chữ đang tìm. */ hit: boolean }
export interface TextSegment { kind: 'text' | 'link' | 'mention'; href?: string; pieces: TextPiece[] }

const LETTER = /[\p{L}\p{N}]/u;
const LINK = /(?:https?:\/\/|www\.)[^\s<>"]+|(?:[a-z0-9-]+\.)+(?:com|vn|net|org|info|io|app|link|shop|store|site|online|me(?=\/))(?![a-z0-9-])(?:[/?#][^\s<>"]*)?/gi;

/** Dấu câu dính sau link là của câu văn, không phải của link. Ngoặc đóng thì giữ khi trong link có ngoặc mở. */
function trimLink(raw: string): string {
  let end = raw.length;
  for (; end > 0; end--) {
    const last = raw.charAt(end - 1);
    if (last === ')' ? raw.slice(0, end).includes('(') : !'.,;:!?…"\'”’»]}'.includes(last)) break;
  }
  return raw.slice(0, end);
}

interface Mark { start: number; end: number; kind: 'link' | 'mention'; href?: string }

function findLinks(text: string): Mark[] {
  const found: Mark[] = [];
  for (const match of text.matchAll(LINK)) {
    const start = match.index ?? 0;
    // Địa chỉ email và chữ dính liền phía trước không phải link. Không dùng lookbehind vì iPhone cũ không đọc được.
    const before = text.charAt(start - 1);
    if (LETTER.test(before) || (before && '@._-/'.includes(before))) continue;
    const shown = trimLink(match[0]);
    const href = linkMediaAnToan(/^https?:/i.test(shown) ? shown : `https://${shown}`);
    if (href) found.push({ start, end: start + shown.length, kind: 'link', href });
  }
  return found;
}

function findMentions(text: string, names: readonly string[]): Mark[] {
  const found: Mark[] = [];
  if (!names.length) return found;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (LETTER.test(text.charAt(at - 1))) continue;
    const from = at + 1;
    const name = names.find(one => text.startsWith(one, from) && !LETTER.test(text.charAt(from + one.length)));
    if (name) found.push({ start: at, end: from + name.length, kind: 'mention' });
  }
  return found;
}

/** Tên có thể được nhắc trong nhóm, tên dài đứng trước để «An Bình» không bị nhận thành «An». */
export function mentionNames(members: ZaloGroupMembers | undefined): string[] {
  const names = new Set(['Tất cả', 'All']);
  for (const member of Object.values(members ?? {})) if (member.name) names.add(member.name);
  return [...names].sort((a, b) => b.length - a.length);
}

/** Chỗ trúng chữ đang tìm, tính trên chữ gốc. Gõ không dấu vẫn trúng chữ có dấu. */
function hitRanges(text: string, term: string | undefined): [number, number][] {
  const needle = normalizeVn(term ?? '').trim();
  if (!needle) return [];
  let flat = '';
  const origin: number[] = [];
  let index = 0;
  for (const char of text) {
    const plain = normalizeVn(char);
    for (let i = 0; i < plain.length; i++) origin.push(index);
    flat += plain;
    index += char.length;
  }
  const ranges: [number, number][] = [];
  for (let at = flat.indexOf(needle); at !== -1; at = flat.indexOf(needle, at + needle.length)) {
    const start = origin[at] ?? 0;
    ranges.push([start, Math.max(start + 1, origin[at + needle.length] ?? text.length)]);
  }
  return ranges;
}

const NOBODY: readonly string[] = [];

/** Cắt chữ thành đoạn thường, link, lời nhắc tên; trong mỗi đoạn tách phần trúng chữ đang tìm. */
export function segmentText(text: string, { term, names = NOBODY }: { term?: string; names?: readonly string[] } = {}): TextSegment[] {
  const hits = hitRanges(text, term);
  const cut = (start: number, end: number): TextPiece[] => {
    const pieces: TextPiece[] = [];
    let from = start;
    for (const [a, b] of hits) {
      const open = Math.max(a, from), close = Math.min(b, end);
      if (open >= close) continue;
      if (open > from) pieces.push({ text: text.slice(from, open), hit: false });
      pieces.push({ text: text.slice(open, close), hit: true });
      from = close;
    }
    if (from < end) pieces.push({ text: text.slice(from, end), hit: false });
    return pieces;
  };
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const mark of [...findLinks(text), ...findMentions(text, names)].sort((a, b) => a.start - b.start)) {
    if (mark.start < cursor) continue;
    if (mark.start > cursor) segments.push({ kind: 'text', pieces: cut(cursor, mark.start) });
    segments.push({ kind: mark.kind, href: mark.href, pieces: cut(mark.start, mark.end) });
    cursor = mark.end;
  }
  if (cursor < text.length) segments.push({ kind: 'text', pieces: cut(cursor, text.length) });
  return segments;
}

/** Nhãn máy ghi thay cho tin không có chữ, như «[Hình ảnh]», «[Danh thiếp] Anh Nam»: bỏ ngoặc vuông cho dễ đọc. */
export const plainLabel = (text: string): string => text.replace(/^\[([^\][]+)\]$/u, '$1').replace(/^\[Danh thiếp\] /u, 'Danh thiếp ');

const MACHINE_LABEL = /^\[[^\][]+\]$/u;

/** Tên tệp: tệp mình gửi có tên trong phần mô tả, tệp khách gửi thì tên nằm ở nhãn. */
export function fileName(message: ZaloMessage): string {
  const own = message.mediaMeta?.filename;
  return (typeof own === 'string' && own.trim()) || message.label?.trim() || plainLabel(message.text?.trim() ?? '') || 'Tệp đính kèm';
}

/** Chữ người gửi tự viết kèm ảnh, video, tệp. Nhãn máy ghi và tên tệp không phải lời người gửi. */
export function captionOf(message: ZaloMessage): string {
  const text = message.text?.trim() ?? '';
  return !text || MACHINE_LABEL.test(text) || (message.type === 'file' && text === fileName(message)) ? '' : text;
}

/** Chữ tìm được của một tin. */
export const searchableText = (message: ZaloMessage): string =>
  message.type === 'sys' || message.call ? '' : message.type ? captionOf(message) : message.text ?? '';

/** Thời lượng từ mili giây, ví dụ 0:14. */
export function clock(ms: number | undefined): string {
  if (!ms || ms < 0) return '';
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Tin mình gửi ghi `duration_ms`, video khách gửi ghi `duration`, cùng là mili giây. */
export function mediaLength(message: ZaloMessage): number | undefined {
  const value = Number(message.mediaMeta?.duration_ms ?? message.mediaMeta?.duration);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function fileSize(bytes: unknown): string {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return '';
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
}

/** Ô màu trước tên tệp: PDF đỏ, bảng tính xanh lá, văn bản xanh dương, còn lại xám. */
export function fileBadge(name: string): { text: string; color: string } {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(name.trim())?.[1]?.toLowerCase() ?? '';
  if (extension === 'pdf') return { text: 'PDF', color: 'var(--do)' };
  if (['xls', 'xlsx', 'csv'].includes(extension)) return { text: 'XLS', color: 'var(--xanh)' };
  if (['doc', 'docx'].includes(extension)) return { text: 'DOC', color: '#2b5c9a' };
  return { text: extension ? extension.slice(0, 4).toUpperCase() : 'TỆP', color: 'var(--vua)' };
}

/** Số trong danh thiếp Zalo nằm ở phần mô tả, thường là một đoạn JSON có khi bị cắt cụt. Không thấy số thì trả chuỗi rỗng. */
export function contactPhone(card: ZaloCard): string {
  const text = card.description ?? '';
  const raw = /"phone"\s*:\s*"([+\d][\d\s.-]{7,16})"/.exec(text)?.[1] ?? /(?:^|\D)((?:84|0)\d{9})(?!\d)/.exec(text)?.[1] ?? '';
  const digits = raw.replace(/\D/g, '');
  if (/^84\d{9}$/.test(digits)) return `0${digits.slice(2)}`;
  return /^0\d{9}$/.test(digits) ? digits : '';
}

/** Một dòng ngắn nói tin này là gì. */
export function messageSummary(message: ZaloMessage, album?: readonly ZaloMessage[]): string {
  const caption = (album?.length ? album : [message]).map(captionOf).find(Boolean);
  switch (message.type) {
    case 'image': return caption || (album && album.length > 1 ? `${album.length} ảnh` : 'Ảnh');
    case 'video': return caption || ['Video', clock(mediaLength(message))].filter(Boolean).join(' ');
    case 'voice': return ['Tin thoại', clock(mediaLength(message))].filter(Boolean).join(' ');
    case 'file': return fileName(message);
    case 'sticker': return 'Sticker';
  }
  const { card } = message;
  if (card?.kind === 'contact') return ['Danh thiếp', card.title].filter(Boolean).join(' ');
  if (card) return card.title || card.description || tenTrang(card.href) || 'Tin dạng thẻ';
  return plainLabel(message.text?.trim() ?? '') || 'Tin nhắn';
}
