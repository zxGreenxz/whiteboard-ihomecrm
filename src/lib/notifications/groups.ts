import { ClipboardList, HandCoins, House, Landmark, Radio, UsersRound, type LucideIcon } from "lucide-react";
import type { NotificationEventKey } from "@/hooks/useNotificationSettings";

export type GroupId = "work" | "approval" | "cash" | "rooms" | "staff" | "systems";
export type NotificationGroup = { id: GroupId; short: string; title: string; icon: LucideIcon; keys: NotificationEventKey[] };
export const notificationGroups: NotificationGroup[] = [
  { id: "work", short: "Công việc", title: "Công việc & kiểm tra nhà", icon: ClipboardList, keys: ["E4", "JOB_BLOCKED", "ROUTE", "CHECK", "DEVICE"] },
  { id: "approval", short: "Thu chi", title: "Phiếu thu chi", icon: HandCoins, keys: ["E1", "E2", "E3", "BANK_INCOMING"] },
  { id: "cash", short: "Quỹ", title: "Quỹ & bàn giao", icon: Landmark, keys: ["E5", "E6"] },
  { id: "rooms", short: "Phòng", title: "Phòng, hợp đồng & hoá đơn", icon: House, keys: ["BILLING", "CONTRACT_EXPIRY", "DEPOSIT", "LIFECYCLE", "EXIT_HOLD", "SALE_DEPOSIT_INBOX"] },
  { id: "staff", short: "Nhân sự", title: "Nhân sự & lương thưởng", icon: UsersRound, keys: ["LEAVE", "ATTENDANCE", "BONUS"] },
  { id: "systems", short: "Hệ thống", title: "Camera, Hermes & Zalo", icon: Radio, keys: ["CAMERA", "HERMES_SCHEDULE", "ZALO"] },
];

export const inAppOnly = new Set<NotificationEventKey>([
  "JOB_BLOCKED", "CHECK", "DEVICE", "LEAVE", "ATTENDANCE", "EXIT_HOLD", "SALE_DEPOSIT_INBOX", "BANK_INCOMING",
]);

export function matchNotification(text: string, search: string) {
  const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  return fold(text).includes(fold(search.trim()));
}
