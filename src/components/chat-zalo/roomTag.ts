import { isTenantConversation } from './conversationState';
import type { LiveStay, ZaloConversation } from './types';

/** Thẻ nhỏ đứng sau cùng trên tên: «302 - 32PVC» hoặc «Sale». */
export interface ChatTag {
  text: string;
  sale: boolean;
  /** Toà ghi trên thẻ, để gom người cùng toà. */
  building?: string;
}
export interface RoomPlace { room?: string | null; building?: string | null }
interface Building { name: string | null; code?: string | null }

/** Mã toà kiểu «32PVC», «80DS3». */
export const BUILDING_CODE = /^\d{1,5}[a-z]{1,6}\d{0,2}$/i;
const codesOf = ({ code }: Building) => (code ?? '').split(',').map(text => text.trim()).filter(Boolean);
/**
 * Chữ ghi toà trên thẻ. Toà đặt tên bằng địa chỉ («45/3 Trần Thái Tông») thì lấy mã ngắn trong ô mã của toà («45TTT»), giống
 * cách ghi trong tên gợi nhớ; ghi cả địa chỉ thì thẻ chen mất tên người.
 */
export function shortBuilding(building?: Building | null): string | null {
  const name = building?.name ?? null;
  if (!building || !name || BUILDING_CODE.test(name)) return name;
  return codesOf(building).find(code => BUILDING_CODE.test(code)) ?? name;
}

const upper = (text?: string | null) => (text ?? '').normalize('NFC').trim().toUpperCase();
/** Mọi tên và mã toà của công ty, viết hoa, trỏ về chữ ghi trên thẻ. */
export type BuildingCodes = ReadonlyMap<string, string>;
export function buildingCodes(buildings: readonly Building[]): BuildingCodes {
  const pairs = (textsOf: (building: Building) => (string | null)[]) => buildings.flatMap(building => {
    const short = shortBuilding(building);
    return short ? textsOf(building).map(text => [upper(text), short] as const) : [];
  });
  // Mã của toà này trùng tên của toà khác thì tên thắng.
  return new Map([...pairs(codesOf), ...pairs(({ name }) => [name])]);
}
const shortOf = (building: string, codes?: BuildingCodes) => codes?.get(upper(building)) ?? building;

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

/** Thẻ «302 - 32PVC». Không biết cả phòng lẫn toà thì không có thẻ. */
export function placeTag({ room, building }: RoomPlace): ChatTag | null {
  const text = [room, building].filter(Boolean).join(' - ');
  return text ? { text, sale: false, building: building ?? undefined } : null;
}
/** Để so hai cách ghi một phòng: có nơi ghi «P204», có nơi ghi «204». */
export const roomNumber = (room?: string | null) => upper(room).replace(/^P(?=\d)/, '');

/**
 * Tên và thẻ của một cuộc chat. Thẻ tin theo thứ tự: phòng trong hợp đồng của khách đã gắn; dấu sale; phòng ghi trong tên gợi
 * nhớ, khi toà ở đó đúng là toà của nhãn Zalo; toà của nhãn. Không có nhãn toà thì tên là do người đó tự đặt trên Zalo, nên không
 * đọc thành phòng. Tên chỉ bớt phần «phòng - toà» khi thẻ ghi đúng phần đó; hai bên nói khác nhau thì để cả hai cho thấy.
 */
export function namePlate(conversation: ZaloConversation, codes?: BuildingCodes): { name: string; tag: ChatTag | null } {
  const { name, peerName, isGroup, isSalePartner, stay } = conversation;
  const label = isGroup ? '' : shortOf(conversation.workBuilding ?? '', codes);
  const alias = isGroup ? null : splitRoomAlias(name);
  const written: RoomPlace | null = alias && { room: alias.room, building: shortOf(alias.building, codes) };
  // Nhãn và tên gợi nhớ do cùng một lượt đồng bộ ghi, nên lúc chưa có danh sách toà để so thì cứ tin.
  const agreed = !!written && !!label && (!codes || upper(label) === upper(written.building));
  const lives = stay && placeTag(stay) ? stay : null;
  const place = lives ?? (isSalePartner ? null : agreed ? written : { building: label });
  const same = !!written && !!place && upper(place.building) === upper(written.building) && roomNumber(place.room) === roomNumber(written.room);
  return { name: alias && same ? alias.name || peerName || name : name, tag: place ? placeTag(place) : { text: 'Sale', sale: true } };
}

const placed = new WeakMap<ZaloConversation, ZaloConversation>();
/**
 * Đưa phòng khách đang thuê vào cuộc chat, để thẻ, bộ lọc «Khách trọ» và ô tìm cùng nói một điều. Mã phòng, mã hợp đồng lưu sẵn
 * ở cuộc chat có thể là của lần thuê trước nên thay luôn. Chữ ngắn của toà cũng vào chỗ tìm, để gõ đúng chữ trên thẻ là ra. Trả
 * lại đúng vật cũ khi không có gì đổi, nhờ vậy dòng của người đó trong danh sách khỏi phải vẽ lại.
 */
export function withPlace(conversation: ZaloConversation, stay?: LiveStay | null, codes?: BuildingCodes): ZaloConversation {
  const { workBuilding, profile } = conversation;
  const label = workBuilding && shortOf(workBuilding, codes);
  const room = (stay && placeTag(stay)?.text) || (label !== workBuilding && label) || (stay === undefined ? profile.room : undefined) || undefined;
  if (stay === undefined && room === profile.room) return conversation;
  const before = placed.get(conversation);
  if (before && before.stay?.contractId === stay?.contractId && (before.stay === undefined) === (stay === undefined) && before.profile.room === room) return before;
  const next = { ...conversation, profile: { ...profile, room }, ...stay !== undefined && { stay, contractId: stay?.contractId ?? null, roomId: stay?.roomId ?? null } };
  placed.set(conversation, next);
  return next;
}

/** Dòng nhỏ dưới tên: đây là ai và đang nhắn bằng nick nào. */
export function describeConversation(conversation: ZaloConversation, accountName?: string | null): string {
  const members = conversation.profile.members;
  const who = conversation.isGroup ? (members ? `${members} người` : 'Nhóm')
    : conversation.isSalePartner ? 'Môi giới'
    : isTenantConversation(conversation) ? 'Khách trọ'
    : conversation.leadId ? 'Khách hỏi phòng'
    : conversation.customerId ? 'Khách đã có hồ sơ' : '';
  if (!accountName) return who;
  return who ? `${who}, qua ${accountName}` : `Qua ${accountName}`;
}

/** Tên đứng giữa câu: «Chị Hoa» thành «chị Hoa». */
export const inSentence = (name: string): string => name.replace(/^(Chị|Anh|Em|Cô|Chú|Bạn|Bác) /u, call => call.toLowerCase());
