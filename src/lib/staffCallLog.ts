// Hợp đồng dữ liệu và nhãn của nhật ký cuộc gọi từ máy nhân viên (thẻ «Cuộc gọi» của app iHome Gateway, từ bản 2.1.0).
import { z } from "zod";
import { addDays, vnDateOf, type Tone } from "@/lib/staffDay";

/**
 * Bản iHome Gateway có thẻ «Cuộc gọi». Đăng GitHub Release từ artifact CI của `main` rồi mới sửa hằng số này.
 * Trang Điểm danh vẫn trỏ app riêng 1.0.1 (`GPS_CHECKIN_APK`) cho tới khi iHome Gateway được cài thử trên máy thật.
 */
export const CALL_LOG_APK = {
  version: "2.1.0",
  url: "https://github.com/zxGreenxz/whiteboard-ihomecrm/releases/download/v2.1.0/ihome-gateway.apk",
};

export const CALL_TYPES = [
  "incoming", "outgoing", "missed", "rejected", "blocked", "voicemail", "answered_elsewhere", "other",
] as const;
export type CallType = (typeof CALL_TYPES)[number];

const CALL_TYPE_LABEL: Record<CallType, string> = {
  incoming: "Gọi đến · đã nghe",
  outgoing: "Gọi đi",
  missed: "Nhỡ",
  rejected: "Từ chối",
  blocked: "Bị chặn",
  voicemail: "Hộp thư thoại",
  answered_elsewhere: "Nghe ở máy khác",
  other: "Khác",
};
export const callTypeLabel = (type: CallType): string => CALL_TYPE_LABEL[type];

const CALL_TYPE_TONE: Record<CallType, Tone> = {
  incoming: "success",
  outgoing: "info",
  missed: "danger",
  rejected: "warning",
  blocked: "neutral",
  voicemail: "neutral",
  answered_elsewhere: "neutral",
  other: "neutral",
};
export const callTypeTone = (type: CallType): Tone => CALL_TYPE_TONE[type];

const stamp = z.string().min(1);
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().nonnegative();

export const CALL_LOG_STATES = ["on", "off", "denied"] as const;
export type CallLogState = (typeof CALL_LOG_STATES)[number];

const countsSchema = z.object({
  incoming: count,
  outgoing: count,
  missed: count,
  rejected: count,
  blocked: count,
  voicemail: count,
  answered_elsewhere: count,
  other: count,
  total: count,
});

const memberSchema = z.object({
  id: z.string(),
  name: z.string(),
  role_title: z.string().nullable().optional(),
  paired: z.boolean(),
  call_log: z.enum(CALL_LOG_STATES).nullable(),
  app_version: z.string().nullable().optional(),
  last_seen_at: stamp.nullable().optional(),
  counts: countsSchema,
  talk_seconds: count,
});
export type CallLogMember = z.infer<typeof memberSchema>;

const callSchema = z.object({
  id: z.number().int(),
  user_id: z.string(),
  started_at: stamp,
  type: z.enum(CALL_TYPES),
  duration_sec: count,
  number: z.string().nullable(),
});
export type CallLogEntry = z.infer<typeof callSchema>;

export const callLogDocSchema = z.object({
  as_of: stamp,
  scope: z.enum(["team", "user", "self"]),
  organization_id: z.string().nullable(),
  enabled: z.boolean(),
  can_manage: z.boolean(),
  range: z.object({ from: dateKey, to: dateKey, tz: z.string() }),
  members: z.array(memberSchema),
  calls: z.array(callSchema),
  limit: z.number().int().positive(),
  truncated: z.boolean(),
});
export type CallLogDoc = z.infer<typeof callLogDocSchema>;

export const callLogSettingsSchema = z.object({
  organization_id: z.string(),
  enabled: z.boolean(),
  configured: z.boolean(),
  updated_at: stamp.nullable(),
  updated_by: z.object({ id: z.string(), name: z.string(), role_title: z.string().nullable().optional() }).nullable(),
});
export type CallLogSettings = z.infer<typeof callLogSettingsSchema>;

export const callLogSetResultSchema = z.object({
  organization_id: z.string(),
  enabled: z.boolean(),
  changed: z.boolean(),
  updated_at: stamp.nullable(),
});

/** Thời lượng một cuộc gọi: `m:ss`, từ một giờ trở lên `h:mm:ss`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** Tổng thời gian nói của một người: «1 giờ 05 phút», «12 phút», «45 giây», «0 phút». */
export function formatTalkTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total > 0 && total < 60) return `${total} giây`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} phút`;
  return `${Math.floor(minutes / 60)} giờ ${String(minutes % 60).padStart(2, "0")} phút`;
}

export type CallRangeKey = "today" | "yesterday" | "7d";
export const CALL_RANGES: readonly { key: CallRangeKey; label: string }[] = [
  { key: "today", label: "Hôm nay" },
  { key: "yesterday", label: "Hôm qua" },
  { key: "7d", label: "7 ngày" },
];

/** Khoảng ngày theo giờ Việt Nam; máy chủ nhận tối đa 31 ngày. */
export function callRange(key: CallRangeKey, now: Date = new Date()): { from: string; to: string } {
  const today = vnDateOf(now);
  if (key === "yesterday") {
    const day = addDays(today, -1);
    return { from: day, to: day };
  }
  if (key === "7d") return { from: addDays(today, -6), to: today };
  return { from: today, to: today };
}

/** Công tắc trên máy: `null` là app chưa báo (bản cũ chưa có tính năng, hoặc chưa ghép máy). */
export function phoneStateLabel(member: Pick<CallLogMember, "paired" | "call_log">): { text: string; tone: Tone } {
  if (!member.paired) return { text: "Chưa ghép máy", tone: "neutral" };
  if (member.call_log === "on") return { text: "Đã bật trên máy", tone: "success" };
  if (member.call_log === "denied") return { text: "Máy chặn quyền", tone: "danger" };
  if (member.call_log === "off") return { text: "Chưa bật trên máy", tone: "warning" };
  return { text: "App chưa báo", tone: "neutral" };
}

/**
 * Liên kết gọi lại: chỉ giữ chữ số, `+`, `*`, `#`; số không có chữ số nào thì không gọi được.
 * `#` phải mã hoá, nếu không trình duyệt coi phần sau nó là neo và máy chỉ quay `*31` thay vì `*31#`.
 */
export function telHref(number: string | null): string | null {
  if (!number || !/\d/.test(number)) return null;
  return `tel:${number.replace(/[^\d+*#]/g, "").replace(/#/g, "%23")}`;
}

export type CallTypeFilter = "all" | CallType;
export function filterCalls(calls: readonly CallLogEntry[], type: CallTypeFilter): CallLogEntry[] {
  return type === "all" ? [...calls] : calls.filter((call) => call.type === type);
}
