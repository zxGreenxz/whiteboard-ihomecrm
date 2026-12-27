import { getRoomDisplayStatus, type RoomDisplayStatus } from "@/lib/roomStatus";
import type { RoomStatus } from "@/types/room";

export function mobileRoomState(status?: RoomStatus, endDate?: string | null) {
  if (!endDate && (status === 'UNAVAILABLE' || status === 'OCCUPIED')) return status;
  return getRoomDisplayStatus(status, endDate);
}

export const roomMobileStatus: Record<RoomDisplayStatus | "UNAVAILABLE", { cls: string; label: string; bar: string }> = {
  OCCUPIED: { cls: "st-occ", label: "Đang thuê", bar: "#1f9d57" },
  AVAILABLE: { cls: "st-free", label: "Trống", bar: "#dc2626" },
  RESERVED: { cls: "st-res", label: "Đã cọc", bar: "#d97706" },
  EXPIRING_SOON: { cls: "st-exp", label: "Sắp trống", bar: "#7c3aed" },
  MAINTENANCE: { cls: "st-main", label: "Bảo trì", bar: "#9ca3af" },
  UNAVAILABLE: { cls: "st-main", label: "Tạm ngưng", bar: "#9ca3af" },
};
