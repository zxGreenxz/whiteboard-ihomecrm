import { describe, expect, it } from 'vitest';
import { roomAlias } from '../../../../worker/lib/work-zalo.js';
import { filterConversations } from '../conversationState';
import { describeConversation, namePlate, searchableRoom, shortBuilding, splitRoomAlias } from '../roomTag';
import type { ZaloConversation } from '../types';

const conversation = (patch: Partial<ZaloConversation> = {}): ZaloConversation => ({
  id: 'c1', name: 'Khách A', initials: 'A', tone: 'emerald', time: '', sub: '', preview: '', unread: 0, online: false,
  headerTag: { l: '', t: 'neutral' }, headerSub: '', phone: '', day: '', profile: { kind: 'unknown' }, messages: [],
  pinned: false, muted: false, markedUnread: false, hasMessages: true, isGroup: false, isSalePartner: false, ...patch,
});

describe('splitRoomAlias', () => {
  it.each([
    ['Đông - 103 - 32PVC', { name: 'Đông', room: '103', building: '32PVC' }],
    ['An – mb - 45ttt (ở ghép)', { name: 'An (ở ghép)', room: 'MB', building: '45TTT' }],
    ['Lan-Anh - 1205 - 481NVK', { name: 'Lan-Anh', room: '1205', building: '481NVK' }],
    ['302 - 32PVC', { name: '', room: '302', building: '32PVC' }],
    // Hai phòng: thẻ ghi một phòng, phần còn lại vẫn nằm nguyên trong tên nên không mất chữ nào.
    ['Hà 101 - 12LD, 102 - 12LD', { name: 'Hà 101 - 12LD,', room: '102', building: '12LD' }],
  ])('tách «%s»', (alias, expected) => expect(splitRoomAlias(alias)).toEqual(expected));

  it.each(['Đông', '32PVC', 'Đông 103', '101 - 12LD 102 - 12LD', '0900 - 123 456'])('không đoán bừa với «%s»', alias => {
    expect(splitRoomAlias(alias)).toBeNull();
  });

  it('đọc cùng một kết quả với chương trình đồng bộ danh bạ', () => {
    for (const alias of ['Đông - 103 - 32PVC', 'An – MB - 123abc (ở ghép)', 'Đông', '101 - 12LD 102 - 12LD', 'Bình - P12 - 65NTG', 'Tú - 5 - 9A1']) {
      const mine = splitRoomAlias(alias);
      expect(mine && { room: mine.room, building: mine.building }).toEqual(roomAlias(alias));
    }
  });
});

it.each([
  ['32PVC', '32', '32PVC'], ['45/3 Trần Thái Tông', '45, 45TTT', '45TTT'], ['Kho Văn Phòng', 'Kho, VP', 'Kho Văn Phòng'], ['Nhà phụ', null, 'Nhà phụ'], [null, null, null],
])('chữ ghi toà trên thẻ: tên «%s», mã «%s» thành «%s»', (name, code, expected) => { expect(shortBuilding({ name, code })).toBe(expected); });

describe('namePlate', () => {
  it('hồ sơ đã gắn thắng tên gợi nhớ', () => {
    expect(namePlate(conversation({ name: 'Đông - 103 - 32PVC' }), { room: '205', building: '65NTG' }))
      .toEqual({ name: 'Đông', tag: { text: '205 - 65NTG', sale: false } });
  });
  it('chưa gắn hồ sơ thì đọc tên gợi nhớ', () => {
    expect(namePlate(conversation({ name: 'Đông - 103 - 32PVC' }))).toEqual({ name: 'Đông', tag: { text: '103 - 32PVC', sale: false } });
  });
  it('tên gợi nhớ chỉ có mã phòng thì hiện tên Zalo', () => {
    expect(namePlate(conversation({ name: '302 - 32PVC', peerName: 'Hoa Nguyễn' })).name).toBe('Hoa Nguyễn');
  });
  it('chỉ biết toà thì thẻ ghi toà, người bán phòng hộ ghi Sale, còn lại không có thẻ', () => {
    expect(namePlate(conversation({ workBuilding: '32PVC' })).tag).toEqual({ text: '32PVC', sale: false });
    expect(namePlate(conversation({ isSalePartner: true })).tag).toEqual({ text: 'Sale', sale: true });
    expect(namePlate(conversation()).tag).toBeNull();
  });
  it('tên nhóm không bị đọc thành phòng', () => {
    expect(namePlate(conversation({ name: 'Nhóm - 302 - 32PVC', isGroup: true, isSalePartner: true })))
      .toEqual({ name: 'Nhóm - 302 - 32PVC', tag: { text: 'Sale', sale: true } });
  });
});

it('tìm được theo phòng của hồ sơ đã gắn; không đổi gì thì trả đúng vật cũ để dòng khỏi vẽ lại', () => {
  const hoa = conversation({ name: 'Chị Hoa', roomId: 'p302' });
  const found = searchableRoom(hoa, { room: '302', building: '32PVC' });
  expect(filterConversations([found], 'all', '32pvc 302', null)).toEqual([found]);
  expect(searchableRoom(hoa, { room: '302', building: '32PVC' })).toBe(found);
  expect(searchableRoom(hoa, { room: '205', building: '32PVC' })).not.toBe(found);
  expect(searchableRoom(hoa)).toBe(hoa); expect(searchableRoom(hoa, { room: null, building: null })).toBe(hoa);
});

describe('describeConversation', () => {
  it.each([
    [{ isGroup: true, profile: { kind: 'unknown', members: 42 } }, '42 người, qua Nick A'],
    [{ isGroup: true }, 'Nhóm, qua Nick A'],
    [{ isSalePartner: true }, 'Môi giới, qua Nick A'],
    [{ workBuilding: '32PVC' }, 'Khách trọ, qua Nick A'],
    [{ leadId: 'l1' }, 'Khách hỏi phòng, qua Nick A'],
    [{ customerId: 'k1' }, 'Khách đã có hồ sơ, qua Nick A'],
    [{}, 'Qua Nick A'],
  ] as [Partial<ZaloConversation>, string][])('%j', (patch, expected) => {
    expect(describeConversation(conversation(patch), 'Nick A')).toBe(expected);
  });
});
