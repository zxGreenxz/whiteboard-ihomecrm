/** Phòng đang chào: trống sẵn, sắp trống, khách nhờ sang lại. Phòng đã thuê hoặc đang giữ chỗ không vào danh sách. */
import type { Building, Room } from '../sampleData';
import { isRoomVideo } from '@/lib/roomMedia';
import { roomLabel } from '../roomLabel';

export interface Offer { room: Room; building: Building }

const OFFERED = new Set<Room['status']>(['free', 'soon', 'pass']);
export const isOffered = (room: Room): boolean => OFFERED.has(room.status);

export const offersOf = (buildings: readonly Building[]): Offer[] =>
  buildings.flatMap((building) => building.rooms.filter(isOffered).map((room) => ({ room, building })));

/** Khoá phòng trên đường dẫn: «12LD-301» dễ đọc hơn mã của máy. */
export const roomKey = (room: Pick<Room, 'buildingName' | 'code'>): string => `${room.buildingName}-${room.code}`;
export const findOffer = (offers: readonly Offer[], key: string): Offer | undefined =>
  offers.find(({ room }) => roomKey(room) === key || room.id === key);

export const roomPhotos = (room: Room): string[] => (room.images ?? []).filter((src) => !isRoomVideo(src));
/** Tên tệp ảnh, chưa có đuôi: «12LD-301-01». */
export const photoName = (room: Pick<Room, 'buildingName' | 'code'>, index: number): string => `${roomKey(room)}-${String(index + 1).padStart(2, '0')}`;
export const roomVideos = (room: Room): string[] => (room.images ?? []).filter(isRoomVideo);

/** Phần chung của mọi sự kiện đo đếm gắn với một phòng. */
export const roomEvent = (room: Room) => ({
  room_id: room.id, room_code: room.code, room_name: roomLabel(room), building_id: room.buildingId, building_name: room.buildingName,
});
