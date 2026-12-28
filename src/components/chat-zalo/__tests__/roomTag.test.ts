import { describe, expect, it } from 'vitest';
import { roomAlias } from '../../../../worker/lib/work-zalo.js';
import { filterConversations } from '../conversationState';
import { buildingCodes, describeConversation, namePlate, shortBuilding, splitRoomAlias, withPlace } from '../roomTag';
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

const codes = buildingCodes([
  { name: '32PVC', code: '32' }, { name: '65NTG', code: '65ntg, NTG' }, { name: '45/3 Trần Thái Tông', code: '45, 45TTT' }, { name: '80DS3', code: '80,80ds' },
]);
const stay = (room: string, building = '32PVC') => ({ contractId: `hd-${room}`, roomId: `p-${room}`, room, building });

describe('namePlate', () => {
  it('tên gợi nhớ đi cùng nhãn toà thì phòng lên thẻ, tên chỉ còn tên người; toà viết kiểu nào cũng nhận ra', () => {
    const plate = (name: string, workBuilding: string) => namePlate(conversation({ name, workBuilding }), codes);
    expect(plate('Đông - 103 - 32PVC', '32PVC')).toEqual({ name: 'Đông', tag: { text: '103 - 32PVC', sale: false } });
    expect(plate('An - mb - 45ttt (ở ghép)', '45/3 Trần Thái Tông')).toEqual({ name: 'An (ở ghép)', tag: { text: 'MB - 45TTT', sale: false } });
    expect(plate('Tú - 101 - 80DS', '80DS3')).toEqual({ name: 'Tú', tag: { text: '101 - 80DS3', sale: false } });
    expect(namePlate(conversation({ name: '302 - 32PVC', peerName: 'Hoa Nguyễn', workBuilding: '32PVC' }), codes).name).toBe('Hoa Nguyễn');
  });
  it('hợp đồng còn hiệu lực thắng tên gợi nhớ, và chỗ lệch vẫn thấy được', () => {
    const khach = (room: string, building?: string) => namePlate(conversation({ name: 'Đông - 103 - 32PVC', workBuilding: '32PVC', stay: stay(room, building) }), codes);
    expect(khach('205', '65NTG')).toEqual({ name: 'Đông - 103 - 32PVC', tag: { text: '205 - 65NTG', sale: false } });
    expect(khach('P103')).toEqual({ name: 'Đông', tag: { text: 'P103 - 32PVC', sale: false } });
  });
  it('tên gợi nhớ ghi một toà, nhãn ghi toà khác thì thẻ chỉ nói toà của nhãn', () => {
    expect(namePlate(conversation({ name: 'Đông - 103 - 32PVC', workBuilding: '65NTG' }), codes)).toEqual({ name: 'Đông - 103 - 32PVC', tag: { text: '65NTG', sale: false } });
  });
  it('không có nhãn toà thì tên là do người đó tự đặt, không đọc thành phòng', () => {
    expect(namePlate(conversation({ name: 'Phòng trọ - 302 - 32PVC' }), codes)).toEqual({ name: 'Phòng trọ - 302 - 32PVC', tag: null });
  });
  it('môi giới mang thẻ Sale dù tên có ghi phòng, trừ khi chính họ đang thuê', () => {
    const sale = conversation({ name: 'Tuấn - 302 - 32PVC', workBuilding: '32PVC', isSalePartner: true });
    expect(namePlate(sale, codes)).toEqual({ name: 'Tuấn - 302 - 32PVC', tag: { text: 'Sale', sale: true } });
    expect(namePlate({ ...sale, stay: stay('302') }, codes)).toEqual({ name: 'Tuấn', tag: { text: '302 - 32PVC', sale: false } });
  });
  it('chỉ biết toà thì thẻ ghi mã ngắn của toà; không biết gì thì không có thẻ', () => {
    expect(namePlate(conversation({ workBuilding: '45/3 Trần Thái Tông' }), codes).tag).toEqual({ text: '45TTT', sale: false });
    expect(namePlate(conversation(), codes).tag).toBeNull(); expect(namePlate(conversation({ stay: null }), codes).tag).toBeNull();
  });
  it('danh sách toà chưa về thì tạm tin tên gợi nhớ, để thẻ khỏi nháy', () => {
    expect(namePlate(conversation({ name: 'An - MB - 45TTT', workBuilding: '45/3 Trần Thái Tông' }))).toEqual({ name: 'An', tag: { text: 'MB - 45TTT', sale: false } });
  });
  it('tên nhóm không bị đọc thành phòng', () => {
    expect(namePlate(conversation({ name: 'Nhóm - 302 - 32PVC', isGroup: true, isSalePartner: true }), codes))
      .toEqual({ name: 'Nhóm - 302 - 32PVC', tag: { text: 'Sale', sale: true } });
    expect(namePlate(conversation({ name: 'Nhóm - 302 - 32PVC', isGroup: true, workBuilding: '32PVC' }), codes).tag).toBeNull();
  });
});

it('mã của toà này trùng tên toà khác thì tên thắng', () => {
  expect(buildingCodes([{ name: '80DS', code: null }, { name: '80DS3', code: '80,80DS' }]).get('80DS')).toBe('80DS');
});

describe('withPlace', () => {
  const find = (conv: ZaloConversation, text: string) => filterConversations([conv], 'all', text, null).length === 1;
  it('tìm được theo phòng đang thuê; không đổi gì thì trả đúng vật cũ để dòng khỏi vẽ lại', () => {
    const hoa = conversation({ name: 'Chị Hoa', customerId: 'k1' });
    const placed = withPlace(hoa, stay('302'), codes);
    expect(find(placed, '32pvc 302')).toBe(true);
    expect(withPlace(hoa, stay('302'), codes)).toBe(placed);
    expect(withPlace(hoa, stay('205'), codes)).not.toBe(placed);
    expect(withPlace(hoa, undefined, codes)).toBe(hoa);
  });
  it('khách đã trả phòng không còn nằm trong «Khách trọ» theo hợp đồng cũ; chưa đọc xong thì chưa kết luận', () => {
    const cu = conversation({ customerId: 'k1', contractId: 'hd-cu', roomId: 'p-cu', profile: { kind: 'unknown', room: '101 - 32PVC' } });
    const tenants = (conv: ZaloConversation) => filterConversations([conv], 'tenant', '', null).length;
    expect(tenants(withPlace(cu, undefined, codes))).toBe(1);
    expect(tenants(withPlace(cu, null, codes))).toBe(0); expect(find(withPlace(cu, null, codes), '101')).toBe(false);
    expect(tenants(withPlace(cu, stay('302'), codes))).toBe(1); expect(find(withPlace(cu, stay('302'), codes), '101')).toBe(false);
  });
  it('thẻ ghi mã ngắn của toà thì gõ mã đó phải ra', () => {
    const an = conversation({ name: 'An', workBuilding: '45/3 Trần Thái Tông' });
    expect(find(withPlace(an, undefined, codes), '45ttt')).toBe(true); expect(find(withPlace(an, undefined, codes), 'tran thai tong')).toBe(true);
    expect(withPlace(an, undefined, codes)).toBe(withPlace(an, undefined, codes)); expect(withPlace(an)).toBe(an);
  });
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
