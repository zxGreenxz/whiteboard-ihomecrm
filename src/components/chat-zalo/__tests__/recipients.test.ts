import { expect, it } from 'vitest';
import { buildingName, buildingOf, nameInSentence, pageOf } from '../recipients';
import type { ZaloConversation } from '../types';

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

it('viết thường danh xưng khi tên đứng giữa câu, tên riêng giữ nguyên', () => {
  expect(['Chị Hoa', 'Anh Đức', 'Bảo An', 'Anh'].map(nameInSentence)).toEqual(['chị Hoa', 'anh Đức', 'Bảo An', 'Anh']);
});

it('trang đang xem không vượt quá trang cuối khi danh sách ngắn lại', () => {
  const rows = Array.from({ length: 405 }, (_, n) => n);
  expect(pageOf(rows, 1)).toEqual({ last: 1, current: 1, visible: [400, 401, 402, 403, 404] });
  expect(pageOf(rows.slice(0, 3), 1)).toEqual({ last: 0, current: 0, visible: [0, 1, 2] });
  expect(pageOf([], 4)).toEqual({ last: 0, current: 0, visible: [] });
});
