import type { RoomDisplayStatus } from "@/lib/roomStatus";

export const roomMobileStatus: Record<RoomDisplayStatus, { cls: string; label: string; bar: string }> = {
  OCCUPIED: { cls: "st-occ", label: "Đang thuê", bar: "#1f9d57" },
  AVAILABLE: { cls: "st-free", label: "Trống", bar: "#dc2626" },
  RESERVED: { cls: "st-res", label: "Đã cọc", bar: "#d97706" },
  EXPIRING_SOON: { cls: "st-exp", label: "Sắp trống", bar: "#7c3aed" },
  MAINTENANCE: { cls: "st-main", label: "Ngừng HĐ", bar: "#9ca3af" },
};
