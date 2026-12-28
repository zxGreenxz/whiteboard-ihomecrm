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

/** Người đã chọn từ gợi ý. Mỗi tên một dãy mã, xếp theo thứ tự tên đó đứng trong chữ, để hai người trùng tên không bị nhắc nhầm. */
export type PickedPeople = ReadonlyMap<string, readonly string[]>;

const longestFirst = (people: readonly MentionPerson[], picked: PickedPeople): string[] =>
  [...new Set([...people.map(({ name }) => name), ...picked.keys()])].sort((a, b) => b.length - a.length);

/** Nhớ người vừa chọn. `before` là chữ đứng trước chỗ nhắc: trong đó đã có mấy lần tên này thì người mới xếp ngay sau mấy lần ấy. */
export function pickPerson(picked: PickedPeople, { name, uid }: MentionPerson, before: string, people: readonly MentionPerson[]): PickedPeople {
  const uids = [...picked.get(name) ?? []];
  uids.splice(findMentions(before, longestFirst(people, picked)).filter(found => found.name === name).length, 0, uid);
  return new Map(picked).set(name, uids);
}

/** Nhớ lại những người đã nhắc trong chữ vừa trả về ô soạn. `above` là những dòng đứng trên chữ ấy; người nhắc ở phần dưới thì xếp sau. */
export const pickAgain = (picked: PickedPeople, body: string, mentions: readonly Mention[], above: string, people: readonly MentionPerson[]): PickedPeople =>
  mentions.reduceRight((all, { uid, pos, len }) => pickPerson(all, { uid, name: body.slice(pos + 1, pos + len) }, above, people), picked);

/** Những người được nhắc trong tin sắp gửi. Trùng tên mà gõ tay, không chọn từ gợi ý, thì thôi không nhắc ai. */
export function readMentions(text: string, people: readonly MentionPerson[], picked: PickedPeople): Mention[] {
  const typed = new Map<string, string | null>();
  for (const { uid, name } of people) typed.set(name, typed.has(name) ? null : uid);
  const times = new Map<string, number>();
  return findMentions(text, longestFirst(people, picked)).flatMap(({ start, end, name }) => {
    const nth = times.get(name) ?? 0, uids = picked.get(name) ?? [];
    times.set(name, nth + 1);
    const uid = uids[Math.min(nth, uids.length - 1)] ?? typed.get(name);
    return uid ? [{ uid, pos: start, len: end - start }] : [];
  });
}
