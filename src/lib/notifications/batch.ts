import type { NotificationMember } from "@/hooks/useNotificationMembers";
import {
  PUSH_FOLLOWS_IN_APP_KEYS,
  type MyNotificationPreferences,
  type NotificationPreferencePatch,
  type PushWindow,
} from "@/hooks/useNotificationSettings";
import { inAppOnly, notificationGroups, type GroupId, type NotificationGroup } from "./groups";

export const modes = { all: "Bật tất cả", app: "Chỉ trong app", off: "Tắt tất cả" } as const;
export type Mode = keyof typeof modes;
export type Pattern = Partial<Record<GroupId, Mode>>;
export const rolePatterns: { name: string; modes: Pattern }[] = [
  { name: "Kế toán", modes: { work: "app", approval: "all", cash: "all", rooms: "all", staff: "app", systems: "app" } },
  {
    name: "Quản lý nhà",
    modes: { work: "all", approval: "all", cash: "all", rooms: "all", staff: "all", systems: "all" },
  },
  {
    name: "Kỹ thuật",
    modes: { work: "all", approval: "app", cash: "app", rooms: "app", staff: "app", systems: "all" },
  },
  { name: "Sale", modes: { work: "all", approval: "app", cash: "app", rooms: "all", staff: "app", systems: "app" } },
];
export type Range = Pick<PushWindow, "start_min" | "end_min">;
export type WindowPatch = Partial<Record<GroupId, Range & { expected: string | null }>>;
export type BatchRow = {
  user_id: string;
  prefs: NotificationPreferencePatch;
  expected: Record<string, string | null>;
  windows: WindowPatch;
};

export function groupWindow(person: MyNotificationPreferences, group: NotificationGroup) {
  const key = group.keys[0];
  return key && person.prefs[key]?.pushWindow;
}

export function formatMinute(n: number) {
  return [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, "0")).join(":");
}
export function windowLabel(w?: Range) {
  return w?.start_min != null && w.end_min != null
    ? formatMinute(w.start_min) + " – " + formatMinute(w.end_min)
    : "Cả ngày";
}
export function parseTime(s: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null;
}
export function windowWarning(range: Range, quiet: PushWindow, rooms: boolean) {
  const { start_min: a, end_min: b } = range;
  if (a == null || b == null) return "";
  const inRange = (m: number, x: number, y: number) => (x < y ? x <= m && m < y : x > y && (x <= m || m < y));
  let allowed = false;
  for (let m = 0; m < 1440; m++) {
    if (!inRange(m, a, b) || inRange(m, quiet.quiet_start * 60, quiet.quiet_end * 60)) continue;
    allowed = true;
    if (!rooms || m >= 480) return "";
  }
  return allowed
    ? "Nhắc phòng chỉ được tạo từ 08:00 và hết hiệu lực cuối ngày. Hãy chọn giờ muộn hơn."
    : "Toàn bộ khung này nằm trong giờ yên của công ty.";
}

export function summary(person: NotificationMember, group: NotificationGroup) {
  let total = 0,
    app = 0,
    push = 0,
    possible = 0;
  for (const key of group.keys) {
    const row = person.prefs[key];
    if (!row || row.companyEnabled === false || row.cadence === "OFF") continue;
    total++;
    if (row.in_app) app++;
    if (!inAppOnly.has(key) && row.cadence === "IMMEDIATE") {
      possible++;
      if (row.push && (row.in_app || !PUSH_FOLLOWS_IN_APP_KEYS.has(key))) push++;
    }
  }
  const mode =
    total === 0
      ? "locked"
      : app === 0 && push === 0
        ? "off"
        : app === total && push === 0
          ? "app"
          : app === total && push === possible
            ? "all"
            : "mixed";
  return { mode, total, app, push } as const;
}

// Không chép quyền, thiết bị, giờ yên hay phiên bản của người nguồn sang người nhận.
export function planChange(
  person: NotificationMember,
  pattern: Pattern,
  source?: NotificationMember,
  windows: Partial<Record<GroupId, Range>> = {},
): BatchRow | null {
  const row: BatchRow = { user_id: person.id, prefs: {}, expected: {}, windows: {} };
  if (person.id === source?.id) return null;
  for (const group of notificationGroups) {
    const mode = pattern[group.id];
    if (mode || source)
      for (const key of group.keys) {
        const current = person.prefs[key];
        const copied = source?.prefs[key];
        if (!current || current.companyEnabled === false || current.cadence === "OFF" || (source && !copied)) continue;
        // Cờ lưu có thể vẫn bật dù lịch đã chặn. Chỉ sao chép kênh mà người nguồn thực sự bật.
        const enabled = copied?.companyEnabled !== false && copied?.cadence !== "OFF";
        const app = copied ? enabled && copied.in_app : mode !== "off";
        const push = copied
          ? enabled && copied.cadence === "IMMEDIATE" && copied.push && (app || !PUSH_FOLLOWS_IN_APP_KEYS.has(key))
          : mode === "all";
        const patch: { in_app?: boolean; push?: boolean } = {};
        if (app !== current.in_app) patch.in_app = app;
        if (!inAppOnly.has(key) && current.cadence === "IMMEDIATE" && current.push !== push) patch.push = push;
        if (!Object.keys(patch).length) continue;
        if (current.updatedAt === undefined) throw new Error("Thiếu phiên bản tuỳ chọn");
        row.prefs[key] = patch;
        row.expected[key] = current.updatedAt;
      }
    const window = windows[group.id];
    const existing = groupWindow(person, group);
    if (window && existing && (existing.start_min !== window.start_min || existing.end_min !== window.end_min)) {
      row.windows[group.id] = { start_min: window.start_min, end_min: window.end_min, expected: existing.updated_at };
    }
  }
  return Object.keys(row.prefs).length || Object.keys(row.windows).length ? row : null;
}
