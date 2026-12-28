// Nhắc tên trong nhóm: gợi ý người khi đang gõ dở sau dấu @, và tính chỗ nhắc của tin lúc gửi.
import { findMentions } from './messageText';
import { normalizeVn } from './threadItems';
import type { ZaloGroupMembers } from './types';

export interface MentionPerson { uid: string; name: string; avatarUrl?: string }
/** Chỗ nhắc tên theo cách của Zalo: vị trí và độ dài tính cả dấu @. */
export interface Mention { uid: string; pos: number; len: number }

/** Zalo hiểu mã -1 là cả nhóm. */
const EVERYONE: MentionPerson = { uid: '-1', name: 'Tất cả' };
const SHOWN = 20;
const byName = new Intl.Collator('vi', { sensitivity: 'base' });

/** Người nhắc được trong nhóm, «Tất cả» đứng đầu, không có chính nick đang nhắn. */
export function mentionPeople(members: ZaloGroupMembers | undefined, selfUid?: string | null): MentionPerson[] {
  const people = Object.entries(members ?? {}).flatMap(([uid, { name, avatarUrl }]) => name && uid !== selfUid ? [{ uid, name, avatarUrl }] : []);
  return [EVERYONE, ...people.sort((a, b) => byName.compare(a.name, b.name))];
}

/** Tên để tô trong dòng tin, tên dài đứng trước để «An Bình» không bị nhận thành «An». */
export function mentionNames(members: ZaloGroupMembers | undefined): string[] {
  const names = new Set([EVERYONE.name, 'All']);
  for (const member of Object.values(members ?? {})) if (member.name) names.add(member.name);
  return [...names].sort((a, b) => b.length - a.length);
}

/** Chữ đang gõ dở sau dấu @, đọc từ phần chữ đứng trước con trỏ. Không gõ dở thì trả null. */
export const mentionTerm = (beforeCaret: string): string | null => /(?:^|[\s(])@([^\s@]*)$/.exec(beforeCaret)?.[1] ?? null;

/** Người có một chữ trong tên bắt đầu bằng phần đang gõ: «an» ra «An Bình» và «Lê Văn An». */
export function matchPeople(people: readonly MentionPerson[], term: string): MentionPerson[] {
  const typed = normalizeVn(term);
  return people.filter(({ name }) => normalizeVn(name).split(/\s+/).some(word => word.startsWith(typed))).slice(0, SHOWN);
}

/**
 * Những người được nhắc trong tin sắp gửi. `picked` nhớ người đã chọn từ gợi ý, để hai người trùng tên không bị nhắc nhầm;
 * trùng tên mà gõ tay thì thôi không nhắc ai.
 */
export function readMentions(text: string, people: readonly MentionPerson[], picked: ReadonlyMap<string, string>): Mention[] {
  const uids = new Map<string, string | null>();
  for (const { uid, name } of people) uids.set(name, uids.has(name) ? null : uid);
  picked.forEach((uid, name) => uids.set(name, uid));
  const names = [...uids.keys()].sort((a, b) => b.length - a.length);
  return findMentions(text, names).flatMap(({ start, end, name }) => {
    const uid = uids.get(name);
    return uid ? [{ uid, pos: start, len: end - start }] : [];
  });
}
