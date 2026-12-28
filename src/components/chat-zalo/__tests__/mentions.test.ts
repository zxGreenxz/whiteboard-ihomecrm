import { describe, expect, it } from 'vitest';
import { matchPeople, mentionNames, mentionPeople, mentionTerm, pickAgain, pickPerson, readMentions, type PickedPeople } from '../mentions';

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
    expect(readMentions('@Nam ơi', twins, new Map([['Nam', ['8']]]))).toEqual([{ uid: '8', pos: 0, len: 4 }]);
  });
});

describe('hai người trùng tên trong một tin', () => {
  const twins = mentionPeople({ 7: { name: 'Nam' }, 8: { name: 'Nam' }, 9: { name: 'Nam Anh' } });
  const pick = (picked: PickedPeople, uid: string, before: string) => pickPerson(picked, { name: 'Nam', uid }, before, twins);
  const uids = (text: string, picked: PickedPeople) => readMentions(text, twins, picked).map(({ uid }) => uid);
  const first = pick(new Map(), '7', 'Nhờ ');

  it('chọn lần lượt thì mỗi chỗ nhắc đúng một người, chỗ gõ tay thêm về sau theo người chọn cuối', () => {
    const both = pick(first, '8', 'Nhờ @Nam và ');
    expect(uids('Nhờ @Nam và @Nam', both)).toEqual(['7', '8']);
    expect(uids('Nhờ @Nam và @Nam, @Nam nhé', both)).toEqual(['7', '8', '8']);
  });

  it('chèn người thứ hai vào trước người đã nhắc', () => {
    expect(uids('@Nam ơi, nhờ @Nam', pick(first, '8', ''))).toEqual(['8', '7']);
  });

  it('chọn nhầm, xoá đi rồi chọn người kia thì nhắc người mới', () => {
    expect(uids('Nhờ @Nam', pick(first, '8', 'Nhờ '))).toEqual(['8']);
  });

  it('tên dài hơn đứng trước không bị đếm lẫn', () => {
    expect(uids('@Nam Anh với @Nam', pick(new Map(), '8', '@Nam Anh với '))).toEqual(['9', '8']);
  });

  it('chữ được trả về đứng trước phần đang soạn thì người trong đó cũng đứng trước', () => {
    const returned = 'Nhờ @Nam', typing = pick(new Map(), '8', '');
    const picked = pickAgain(typing, returned, [{ uid: '7', pos: 4, len: 4 }], '', twins);
    expect(uids(`${returned}\n@Nam xem luôn`, picked)).toEqual(['7', '8']);
  });

  it('chữ trả về đứng dưới một tin trả về trước: người trong đó xếp sau tin trên, trước phần đang soạn', () => {
    const above = '@Nam Anh với @Nam', typing = pick(pick(new Map(), '9', ''), '7', '@Nam Anh với ');
    const picked = pickAgain(typing, '@Nam ơi', [{ uid: '8', pos: 0, len: 4 }], above, twins);
    expect(uids(`${above}\n@Nam ơi`, picked)).toEqual(['9', '7', '8']);
  });
});
