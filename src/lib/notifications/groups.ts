import { ClipboardList, HandCoins, House, Landmark, Radio, UsersRound, type LucideIcon } from "lucide-react";
import type { NotificationEventKey } from "@/hooks/useNotificationSettings";

export const notificationGroups: { title: string; icon: LucideIcon; keys: NotificationEventKey[] }[] = [
  { title: "Công việc & kiểm tra nhà", icon: ClipboardList, keys: ["E4", "JOB_BLOCKED", "ROUTE", "CHECK", "DEVICE"] },
  { title: "Phê duyệt thu chi", icon: HandCoins, keys: ["E1", "E2", "E3"] },
  { title: "Quỹ & bàn giao", icon: Landmark, keys: ["E5", "E6"] },
  { title: "Phòng, hợp đồng & hoá đơn", icon: House, keys: ["BILLING", "CONTRACT_EXPIRY", "DEPOSIT", "LIFECYCLE", "EXIT_HOLD"] },
  { title: "Nhân sự & lương thưởng", icon: UsersRound, keys: ["LEAVE", "ATTENDANCE", "BONUS"] },
  { title: "Camera, Hermes & Zalo", icon: Radio, keys: ["CAMERA", "HERMES_SCHEDULE", "ZALO"] },
];

export const inAppOnly = new Set<NotificationEventKey>(["JOB_BLOCKED", "CHECK", "DEVICE", "LEAVE", "ATTENDANCE", "EXIT_HOLD"]);

export function matchNotification(text: string, search: string) {
  const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  return fold(text).includes(fold(search.trim()));
}
