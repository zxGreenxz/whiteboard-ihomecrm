import { expect, it } from 'vitest';
import {
  addPlaces, buildingName, callsEveryone, countPlaces, dropPlaces, NO_PLACES, pageOf, placeFinder, reachable, togglePlace, type Places,
} from '../recipients';
import type { ZaloAccount, ZaloConversation } from '../types';

it('không lặp chữ «Toà» khi tên toà đã có sẵn', () => {
  expect(['32PVC', 'Toà Mẫu', 'Tòa Mẫu', 'Toàn Thắng'].map(buildingName)).toEqual(['Toà 32PVC', 'Toà Mẫu', 'Tòa Mẫu', 'Toà Toàn Thắng']);
});

it('trang đang xem không vượt quá trang cuối khi danh sách ngắn lại', () => {
  const rows = Array.from({ length: 405 }, (_, n) => n);
  expect(pageOf(rows, 1)).toEqual({ last: 1, current: 1, visible: [400, 401, 402, 403, 404] });
  expect(pageOf(rows.slice(0, 3), 1)).toEqual({ last: 0, current: 0, visible: [0, 1, 2] });
  expect(pageOf([], 4)).toEqual({ last: 0, current: 0, visible: [] });
});

const chat = (id: string, accountId: string, threadId: string, isGroup = true, more: Partial<ZaloConversation> = {}) =>
  ({ id, accountId, threadId, isGroup, phone: '', ...more } as ZaloConversation);
const nick = (id: string, name: string, status: ZaloAccount['status'] = 'connected'): ZaloAccount => ({ id, name, kind: 'personal', status });

// Zalo cho mỗi nick thấy cùng một người dưới một mã khác nhau, nên các mã ở đây cố ý khác nhau.
const PHONE = { phone: '0900000201' }, FILE = { name: 'Hoa', customerId: 'kh-hoa' };
const photo = (file: string, host = 's1') => ({ avatarUrl: `https://${host}.example.test/120/${file}.jpg` });
const OWN = photo('0123456789abcdef'.repeat(2));
it.each<[string, boolean, Partial<ZaloConversation>[]]>([
  ['cùng số điện thoại', true, [PHONE, PHONE]],
  ['cùng ảnh tự đặt, chưa nick nào thấy số', true, [OWN, photo('0123456789abcdef'.repeat(2), 's2')]],
  ['cùng ảnh tự đặt, một nick thấy số', true, [{ ...PHONE, ...OWN }, OWN]],
  ['nối qua nick thứ ba biết cả số lẫn ảnh', true, [PHONE, OWN, { ...PHONE, ...OWN }]],
  ['cùng ảnh tự đặt nhưng mỗi người một số', false, [{ ...OWN, ...PHONE }, { ...OWN, phone: '0900000202' }]],
  ['cùng số nhưng mỗi người một ảnh, như số vừa sang chủ mới', false, [{ ...PHONE, ...OWN }, { ...PHONE, ...photo('fedcba9876543210'.repeat(2)) }]],
  ['cùng tên và ảnh có sẵn của Zalo', false, [{ name: 'Hoa', ...photo('default') }, { name: 'Hoa', ...photo('default') }]],
  ['cùng tên và hồ sơ khách, như vợ chồng ở chung phòng', false, [FILE, FILE]],
])('hai nick nhắn với một người, %s: coi là một nơi = %s', (_, same, rows) => {
  const chats = rows.map((more, n) => chat(`chat-${n}`, `nick-${n}`, `ma-${n}`, false, more));
  expect(countPlaces(chats, placeFinder(chats))).toBe(same ? 1 : rows.length);
});

it('gộp lại mà một nick có hai cuộc chat thì là hai người, không ai bị bớt', () => {
  const couple = [chat('chồng', 'a', 'ma-1', false, OWN), chat('vợ', 'a', 'ma-2', false, OWN)];
  expect(countPlaces(couple, placeFinder(couple))).toBe(2);
  // Hoa ở hai nick, nhận ra nhờ số. Tú dùng chung ảnh với Hoa nhưng cùng nhắn với nick a nên vẫn là người khác.
  const rows = [chat('Hoa qua a', 'a', 'ma-3', false, PHONE), chat('Hoa qua b', 'b', 'ma-4', false, { ...PHONE, ...OWN }), chat('Tú qua a', 'a', 'ma-5', false, OWN)];
  const [hoa, hoaAgain, tu] = rows.map(placeFinder(rows));
  expect(hoaAgain).toBe(hoa);
  expect(tu).not.toBe(hoa);
});

it('mỗi nơi chỉ giữ một cuộc chat: chọn, đổi nick, chọn thêm cả danh sách, bỏ', () => {
  // Nhóm và người trùng mã thì vẫn là hai nơi khác nhau.
  const groupA = chat('nhóm qua a', 'a', '10'), groupB = chat('nhóm qua b', 'b', '10');
  const rows = [groupA, groupB, chat('người qua a', 'a', '10', false, PHONE), chat('người qua b', 'b', '11', false, PHONE)];
  const placeOf = placeFinder(rows), ids = (places: Places) => [...places.values()].map(({ id }) => id);
  expect(countPlaces(rows, placeOf)).toBe(2);
  const all = addPlaces(NO_PLACES, rows, placeOf);
  expect(ids(all)).toEqual(['nhóm qua a', 'người qua a']);
  expect(ids(addPlaces(NO_PLACES, rows, placeOf, 1))).toEqual(['nhóm qua a']);

  const switched = togglePlace(all, groupB, placeOf);
  expect(ids(switched)).toEqual(['nhóm qua b', 'người qua a']);
  // Chọn thêm cả danh sách thì nơi đã chọn giữ nguyên nick.
  expect(ids(addPlaces(switched, rows, placeOf))).toEqual(['nhóm qua b', 'người qua a']);
  expect(ids(togglePlace(switched, groupB, placeOf))).toEqual(['người qua a']);
  expect(ids(dropPlaces(switched, [groupA], placeOf))).toEqual(['người qua a']);
});

it('nick mất kết nối: bỏ cuộc chat của nick đó ra, chỉ đếm nơi không nick nào khác nhắn được', () => {
  const rows = [chat('a1', 'a', '1'), chat('b1', 'b', '1'), chat('b2', 'b', '2'), chat('c2', 'c', '2'), chat('c3', 'c', '3', false)];
  const ihome = nick('a', 'Ihome');
  expect(reachable(rows)).toMatchObject({ rows, lost: '' });
  expect(reachable(rows, [ihome, nick('b', 'Joey'), nick('c', 'Nathan')])).toMatchObject({ rows, lost: '' });

  const one = reachable(rows, [ihome, nick('b', 'Joey'), nick('c', 'Nathan', 'disconnected')]);
  expect(one.rows.map(({ id }) => id)).toEqual(['a1', 'b1', 'b2']);
  expect(one.lost).toBe('Nick Nathan đang mất kết nối nên 1 nơi của nick này chưa gửi được.');

  const two = reachable(rows, [ihome, nick('b', 'Joey', 'error'), nick('c', 'Nathan', 'waiting_scan')]);
  expect(two.rows.map(({ id }) => id)).toEqual(['a1']);
  expect(two.lost).toBe('Nick Joey và Nathan đang mất kết nối nên 2 nơi của các nick này chưa gửi được.');

  // Nick mất kết nối chỉ kể tên khi thật sự có nơi không gửi được.
  const three = reachable([...rows, chat('d4', 'd', '4', false)], [ihome, nick('b', 'Joey'), nick('c', 'Nathan', 'error'), nick('d', 'Kho', 'error'), nick('e', 'Phụ', 'error')]);
  expect(three.lost).toBe('Nick Nathan và Kho đang mất kết nối nên 2 nơi của các nick này chưa gửi được.');
  const four = reachable([...rows, chat('d4', 'd', '4')], [ihome, nick('b', 'Joey', 'error'), nick('c', 'Nathan', 'error'), nick('d', 'Kho', 'error')]);
  expect(four.lost).toBe('Nick Joey, Nathan và Kho đang mất kết nối nên 3 nơi của các nick này chưa gửi được.');
});

it.each([
  ['@all', true], ['Chào cả nhà @all', true], ['Mai cúp nước\n@all: nhớ trữ nước', true], ['Nhớ nhé @all.', true],
  ['@allo', false], ['Gửi về tam@all.vn', false], ['@all.vn', false], ['(@all)', false], ['@ALL', false],
])('«%s» có nhắc cả nhóm: %s', (body, expected) => {
  expect(callsEveryone(body)).toBe(expected);
});
