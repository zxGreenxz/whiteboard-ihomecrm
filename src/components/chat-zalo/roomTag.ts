import { isTenantConversation } from './conversationState';
import type { ZaloConversation } from './types';

/** Thẻ nhỏ đứng sau cùng trên tên: «302 - 32PVC» hoặc «Sale». */
export interface ChatTag { text: string; sale: boolean }
export interface RoomPlace { room?: string | null; building?: string | null }

/** Mã toà kiểu «32PVC», «80DS3». */
export const BUILDING_CODE = /^\d{1,5}[a-z]{1,6}\d{0,2}$/i;
/**
 * Chữ ghi toà trên thẻ. Toà đặt tên bằng địa chỉ («45/3 Trần Thái Tông») thì lấy mã ngắn trong ô mã của toà («45TTT»), giống
 * cách ghi trong tên gợi nhớ; ghi cả địa chỉ thì thẻ chen mất tên người.
 */
export function shortBuilding(building?: { name: string | null; code?: string | null } | null): string | null {
  const name = building?.name ?? null;
  if (!name || BUILDING_CODE.test(name)) return name;
  return building?.code?.split(',').map(code => code.trim()).find(code => BUILDING_CODE.test(code)) ?? name;
}

// Cùng luật đọc tên gợi nhớ với chương trình đồng bộ danh bạ (worker/lib/work-zalo.js, hàm roomAlias): mã phòng rồi mã toà,
// phải có đúng một cặp, sau mã toà chỉ được là hết chữ, khoảng trắng hoặc ngoặc.
const ROOM_IN_ALIAS = /(^|[\s–—-])([A-Z]{0,3}\d{1,4}|MB)\s*[-–—]\s*(\d{1,5}[A-Z]{1,6}\d{0,2})(?=$|[\s(])/giu;

/** Tách «Đông - 103 - 32PVC» thành tên «Đông», phòng 103, toà 32PVC. Không có đúng một cặp phòng - toà thì trả null. */
export function splitRoomAlias(alias: string): { name: string; room: string; building: string } | null {
  const text = alias.normalize('NFC');
  const found = [...text.matchAll(ROOM_IN_ALIAS)];
  const [match] = found;
  if (found.length !== 1 || !match) return null;
  const [whole, , room = '', building = ''] = match;
  const before = text.slice(0, match.index).replace(/[\s–—-]+$/u, '');
  const after = text.slice((match.index ?? 0) + whole.length).replace(/^[\s–—-]+/u, '');
  return { name: [before, after].filter(Boolean).join(' ').trim(), room: room.toUpperCase(), building: building.toUpperCase() };
}

const place = ({ room, building }: RoomPlace) => [room, building].filter(Boolean).join(' - ');

/**
 * Tên và thẻ của một cuộc chat. Hồ sơ đã gắn nói đúng nhất nên đứng trước; chưa gắn thì đọc tên gợi nhớ đã đặt trong Zalo;
 * không có phòng thì chỉ hiện toà; người bán phòng hộ mang thẻ «Sale».
 */
export function namePlate(conversation: ZaloConversation, linked?: RoomPlace | null): { name: string; tag: ChatTag | null } {
  const alias = conversation.isGroup ? null : splitRoomAlias(conversation.name);
  const name = alias ? alias.name || conversation.peerName || conversation.name : conversation.name;
  const text = (linked && place(linked)) || (alias && place(alias)) || (!conversation.isGroup && conversation.workBuilding) || '';
  if (text) return { name, tag: { text, sale: false } };
  return { name, tag: conversation.isSalePartner ? { text: 'Sale', sale: true } : null };
}

const searchable = new WeakMap<ZaloConversation, { room: string; conv: ZaloConversation }>();
/**
 * Đưa phòng và toà của hồ sơ đã gắn vào chỗ tìm, để gõ «302 32PVC» ra đúng khách dù tên gợi nhớ không ghi phòng. Trả lại đúng
 * vật cũ khi không có gì đổi, nhờ vậy dòng của người đó trong danh sách khỏi phải vẽ lại.
 */
export function searchableRoom(conversation: ZaloConversation, linked?: RoomPlace | null): ZaloConversation {
  const room = linked ? place(linked) : '';
  if (!room) return conversation;
  const known = searchable.get(conversation);
  if (known?.room === room) return known.conv;
  const conv = { ...conversation, profile: { ...conversation.profile, room } };
  searchable.set(conversation, { room, conv });
  return conv;
}

/** Dòng nhỏ dưới tên: đây là ai và đang nhắn bằng nick nào. */
export function describeConversation(conversation: ZaloConversation, accountName?: string | null, linked?: RoomPlace | null): string {
  const members = conversation.profile.members;
  const who = conversation.isGroup ? (members ? `${members} người` : 'Nhóm')
    : conversation.isSalePartner ? 'Môi giới'
    : linked || isTenantConversation(conversation) ? 'Khách trọ'
    : conversation.leadId ? 'Khách hỏi phòng'
    : conversation.customerId ? 'Khách đã có hồ sơ' : '';
  if (!accountName) return who;
  return who ? `${who}, qua ${accountName}` : `Qua ${accountName}`;
}

/** Tên đứng giữa câu: «Chị Hoa» thành «chị Hoa». */
export const inSentence = (name: string): string => name.replace(/^(Chị|Anh|Em|Cô|Chú|Bạn|Bác) /u, call => call.toLowerCase());
