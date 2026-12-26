import type { Room, RoomStatus } from '@/types/room';

export type RoomVersion = Pick<Room, 'id' | 'building_id' | 'status' | 'updated_at'>;
export type ActivityState = 'AVAILABLE' | 'UNAVAILABLE';

export function activityLabel(status: RoomStatus, occupied: boolean, editable: boolean): string | null {
  if (occupied || status === 'OCCUPIED') return 'Đang thuê';
  if (status === 'RESERVED') return 'Đang giữ chỗ';
  if (status === 'MAINTENANCE') return 'Bảo trì';
  if (editable && (status === 'AVAILABLE' || status === 'UNAVAILABLE')) return null;
  return status === 'UNAVAILABLE' ? 'Tạm ngưng' : 'Chỉ xem';
}

export function manualStatusAllowed(from: RoomStatus, to: RoomStatus) {
  const manual = (s: RoomStatus) => s === 'AVAILABLE' || s === 'UNAVAILABLE' || s === 'MAINTENANCE';
  return from !== to && manual(from) && manual(to);
}
