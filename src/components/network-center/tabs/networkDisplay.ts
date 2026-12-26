import type { JobStage, MaintenanceWindow } from "@/lib/network-center/contracts";
import { isMaintenanceActive } from "@/lib/network-center/model";

// Nhiều bảng hiển thị cùng lúc hàng trăm mốc, chỉ khởi tạo bộ định dạng một lần.
const dateTime = new Intl.DateTimeFormat("vi-VN", {
  year: "numeric", month: "numeric", day: "numeric",
  hour: "numeric", minute: "numeric", second: "numeric",
});

export function networkDateTime(value: string) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? dateTime.format(ms) : "Chưa có thời điểm";
}

/** Máy chủ có thể trả cả lịch sắp tới lẫn lịch chưa được dọn sau giờ kết thúc. */
export function maintenanceDisplay(window: MaintenanceWindow | null, now = Date.now()) {
  if (!window) return null;
  if (isMaintenanceActive(window, now)) return { ...window, active: true };
  return Date.parse(window.startsAt) > now ? { ...window, active: false } : null;
}

export const stageLabels: Record<JobStage["status"], string> = {
  pending: "Đang chờ",
  running: "Đang chạy",
  success: "Thành công",
  failed: "Thất bại",
  skipped: "Bỏ qua",
};
