import { expect, it } from 'vitest';
import { addPlaces, buildingName, buildingOf, callsEveryone, countPlaces, dropPlaces, pageOf, reachable, togglePlace, type Places } from '../recipients';
import type { ZaloAccount, ZaloConversation } from '../types';

const conversation = (workBuilding?: string) => ({ id: 'c1', workBuilding } as ZaloConversation);

it.each([
  ['302 - 32PVC', undefined, '32PVC'],
  ['32PVC', '32PVC', '32PVC'],
  // Gắn hồ sơ rồi mà phòng không có toà: thẻ chỉ ghi số phòng thì lấy toà đọc từ nhãn Zalo.
  ['302', '32PVC', '32PVC'],
  [null, 'Toà Mẫu', 'Toà Mẫu'],
  [null, undefined, ''],
])('toà của cuộc chat mang thẻ «%s», nhãn Zalo «%s»', (text, workBuilding, expected) => {
  expect(buildingOf(conversation(workBuilding), text ? { text, sale: false } : null)).toBe(expected);
});

it('thẻ «Sale» không phải tên toà', () => {
  expect(buildingOf(conversation(), { text: 'Sale', sale: true })).toBe('');
});

it('không lặp chữ «Toà» khi tên toà đã có sẵn', () => {
  expect(['32PVC', 'Toà Mẫu', 'Tòa Mẫu', 'Toàn Thắng'].map(buildingName)).toEqual(['Toà 32PVC', 'Toà Mẫu', 'Tòa Mẫu', 'Toà Toàn Thắng']);
});

it('trang đang xem không vượt quá trang cuối khi danh sách ngắn lại', () => {
  const rows = Array.from({ length: 405 }, (_, n) => n);
  expect(pageOf(rows, 1)).toEqual({ last: 1, current: 1, visible: [400, 401, 402, 403, 404] });
  expect(pageOf(rows.slice(0, 3), 1)).toEqual({ last: 0, current: 0, visible: [0, 1, 2] });
  expect(pageOf([], 4)).toEqual({ last: 0, current: 0, visible: [] });
});

const chat = (id: string, accountId: string, threadId: string, isGroup = true) => ({ id, accountId, threadId, isGroup } as ZaloConversation);
const nick = (id: string, name: string, status: ZaloAccount['status'] = 'connected'): ZaloAccount => ({ id, name, kind: 'personal', status });

it('một nhóm hay một người mà hai nick cùng thấy vẫn là một nơi, chỉ giữ một cuộc chat', () => {
  // Nhóm và người trùng số thì vẫn là hai nơi khác nhau.
  const groupA = chat('nhóm qua a', 'a', '10'), groupB = chat('nhóm qua b', 'b', '10');
  const rows = [groupA, groupB, chat('người qua a', 'a', '10', false), chat('người qua b', 'b', '10', false)];
  const ids = (places: Places) => [...places.values()].map(({ id }) => id);
  expect(countPlaces(rows)).toBe(2);
  const all = addPlaces(new Map(), rows);
  expect(ids(all)).toEqual(['nhóm qua a', 'người qua a']);
  expect(ids(addPlaces(new Map(), rows, 1))).toEqual(['nhóm qua a']);

  const switched = togglePlace(all, groupB);
  expect(ids(switched)).toEqual(['nhóm qua b', 'người qua a']);
  // Chọn thêm cả danh sách thì nơi đã chọn giữ nguyên nick.
  expect(ids(addPlaces(switched, rows))).toEqual(['nhóm qua b', 'người qua a']);
  expect(ids(togglePlace(switched, groupB))).toEqual(['người qua a']);
  expect(ids(dropPlaces(switched, [groupA]))).toEqual(['người qua a']);
});

it('nick mất kết nối: bỏ cuộc chat của nick đó ra, chỉ đếm nơi không nick nào khác nhắn được', () => {
  const rows = [chat('a1', 'a', '1'), chat('b1', 'b', '1'), chat('b2', 'b', '2'), chat('c2', 'c', '2'), chat('c3', 'c', '3', false)];
  const ihome = nick('a', 'Ihome');
  expect(reachable(rows)).toEqual({ rows, lost: '' });
  expect(reachable(rows, [ihome, nick('b', 'Joey'), nick('c', 'Nathan')])).toEqual({ rows, lost: '' });

  const one = reachable(rows, [ihome, nick('b', 'Joey'), nick('c', 'Nathan', 'disconnected')]);
  expect(one.rows.map(({ id }) => id)).toEqual(['a1', 'b1', 'b2']);
  expect(one.lost).toBe('Nick Nathan đang mất kết nối nên 1 nơi của nick này chưa gửi được.');

  const two = reachable(rows, [ihome, nick('b', 'Joey', 'error'), nick('c', 'Nathan', 'waiting_scan')]);
  expect(two.rows.map(({ id }) => id)).toEqual(['a1']);
  expect(two.lost).toBe('2 nick đang mất kết nối nên 2 nơi của các nick này chưa gửi được.');
});

it.each([
  ['@all', true], ['Chào cả nhà @all', true], ['Mai cúp nước\n@all: nhớ trữ nước', true], ['Nhớ nhé @all.', true],
  ['@allo', false], ['Gửi về tam@all.vn', false], ['@all.vn', false], ['(@all)', false], ['@ALL', false],
])('«%s» có nhắc cả nhóm: %s', (body, expected) => {
  expect(callsEveryone(body)).toBe(expected);
});
