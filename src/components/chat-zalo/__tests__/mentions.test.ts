import { describe, expect, it } from 'vitest';
import { matchPeople, mentionNames, mentionPeople, mentionTerm, readMentions } from '../mentions';

const members = { 1: { name: 'Lê Văn An' }, 2: { name: 'An Phát' }, 3: {}, 4: { name: 'Bình' } };
const people = mentionPeople(members, '4');

it('danh sách nhắc được: «Tất cả» đứng đầu, bỏ người không tên và chính nick đang nhắn', () => {
  expect(people.map(({ uid, name }) => [uid, name])).toEqual([['-1', 'Tất cả'], ['2', 'An Phát'], ['1', 'Lê Văn An']]);
  expect(mentionNames(members)).toEqual(['Lê Văn An', 'An Phát', 'Tất cả', 'Bình', 'All']);
});

it.each([['Nhờ @an', 'an'], ['@', ''], ['(@Bì', 'Bì'], ['an@gmail', null], ['Nhờ @an nhé', null], ['', null]])('chữ đang gõ dở trong «%s» là %o', (text, term) => {
  expect(mentionTerm(text)).toBe(term);
});

it('gõ không dấu, trúng đầu một chữ bất kỳ trong tên', () => {
  expect(matchPeople(people, 'an').map(person => person.name)).toEqual(['An Phát', 'Lê Văn An']);
  expect(matchPeople(people, 'tat').map(person => person.name)).toEqual(['Tất cả']);
  expect(matchPeople(people, 'hat')).toEqual([]);
});

describe('chỗ nhắc trong tin gửi đi', () => {
  it('vị trí và độ dài tính cả dấu @', () => {
    expect(readMentions('Nhờ @Lê Văn An và @Tất cả xem', people, new Map())).toEqual([{ uid: '1', pos: 4, len: 10 }, { uid: '-1', pos: 18, len: 7 }]);
  });

  it('trùng tên mà gõ tay thì không nhắc ai, đã chọn thì nhắc đúng người đó', () => {
    const twins = mentionPeople({ 7: { name: 'Nam' }, 8: { name: 'Nam' } });
    expect(readMentions('@Nam ơi', twins, new Map())).toEqual([]);
    expect(readMentions('@Nam ơi', twins, new Map([['Nam', '8']]))).toEqual([{ uid: '8', pos: 0, len: 4 }]);
  });
});
