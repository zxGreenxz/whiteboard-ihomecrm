import {getSessionUserId} from '@/lib/authSession';
import { notifyActionError } from '@/lib/actionFeedback';
// Tầng dữ liệu cho trang Cài đặt thông báo `/account/notifications` (plan 21/10/2026, gói D).
//
// Các lớp cấu hình RIÊNG BIỆT, đừng trộn:
//
//  1. CẤP CÔNG TY — `app_private.notification_org_config` (bật/tắt từng họ, ngưỡng tiền,
//     giờ yên công ty). Đọc/ghi qua `get/set_notification_org_config_v2(p_organization_id…)`:
//     theo CÔNG TY ĐANG CHỌN (bản v1 sửa ngầm công ty do current_admin_org_v1 chọn —
//     NOTIF-SETTINGS-14), ghi kèm `p_expected_updated_at` để hai quản trị không đè nhau
//     (máy chủ trả PT409). Server tự gate `settings.view` / `settings.edit`.
//
//  2. SỞ THÍCH CÁ NHÂN — `public.notification_preferences` (mỗi người × mỗi công ty ×
//     mỗi họ × in_app/push). Đọc/ghi qua `get/set_my_notification_preferences_v1`, server chỉ
//     kiểm membership ACTIVE ⇒ mọi thành viên tự chỉnh được, không cần `settings.view`.
//     Ghi CHỈ khoá/trường vừa đổi (NOTIF-SETTINGS-8): gửi đủ mọi khoá từ bản nháp cũ là
//     bật lại âm thầm cái người dùng vừa tắt trên máy khác.
//
//  3. GIỜ YÊN CÁ NHÂN — `public.notification_quiet_hours` qua `get/set_my_notification_quiet_hours_v1`.
//
//  4. THIẾT BỊ — `public.push_subscriptions` của chính mình (RLS select_own/update_own), đọc
//     và gỡ (gắn dấu thu hồi) qua `@/lib/push` — file duy nhất chạm cột `revoked_at`;
//     nhật ký gửi qua `get_my_push_log_v1`.
//
// Lỗi đọc phải có trạng thái riêng. Chỉ dùng giá trị mặc định khi máy chủ xác nhận chưa có cấu hình.
// RPC mới đi qua `@/lib/notifications/settingsRpc` (một file wrapper typed duy nhất).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { batBuoc } from "@/lib/queryGuard";
import { getExistingSubscription, isPushSupported, readMyPushDevices, revokeMyPushDevice, type MyPushDevice } from "@/lib/push";
import { hasPublicIosPush } from '@/lib/push/appleBridge';
import {
  NotificationOrgConfigConflictError,
  NotificationSettingsReceiptError,
  fetchDeliveryHealth,
  fetchMyPushLog,
  fetchMyQuietHours,
  fetchOrgConfigV2,
  saveMyQuietHours,
  saveOrgConfigV2,
  type MyQuietHours,
  type NotificationOrgConfigV2,
  type OrgEventConfig,
} from "@/lib/notifications/settingsRpc";
import { toast } from "sonner";

export { NotificationOrgConfigConflictError, NotificationSettingsReceiptError };
export type { MyQuietHours };

/* ────────────────────────────── Họ sự kiện ───────────────────────────── */

/**
 * 7 họ đã có trên máy chủ từ trước. `metadata.event` có 10 nhánh (E1, E2, E2b, E2c, E3, E4,
 * E5, E6a, E6b, E6c) nhưng cấu hình chỉ có khoá họ — ánh xạ `E2*` → `E2`, `E6*` → `E6` nằm ở
 * phía SQL (`notify_gate_v1`), frontend không tự ánh xạ lần nữa kẻo đẻ nguồn sự thật thứ hai.
 * Phong bì đọc THIẾU một khoá ở đây là lỗi hợp đồng.
 */
export const LEGACY_NOTIFICATION_EVENT_KEYS = ["E1", "E2", "E3", "E4", "E5", "E6", "LIFECYCLE"] as const;
/**
 * 3 họ nhắc chuyển lên máy chủ (plan B5/B8: lane lifecycle mở rộng). Máy chủ chưa áp migration
 * thì phong bì chưa có các khoá này — dòng tương ứng hiện "máy chủ chưa hỗ trợ", không vỡ cả ma trận.
 */
export const ADDITIONAL_NOTIFICATION_KEYS = [
  "JOB_BLOCKED", "ROUTE", "CHECK", "DEVICE", "LEAVE", "ATTENDANCE", "BONUS",
  "EXIT_HOLD", "CAMERA", "HERMES_SCHEDULE", "ZALO",
  "SALE_DEPOSIT_INBOX", "BANK_INCOMING",
] as const;
export const SERVER_REMINDER_EVENT_KEYS = ["BILLING", "CONTRACT_EXPIRY", "DEPOSIT", ...ADDITIONAL_NOTIFICATION_KEYS] as const;
export const NOTIFICATION_EVENT_KEYS = [...LEGACY_NOTIFICATION_EVENT_KEYS, ...SERVER_REMINDER_EVENT_KEYS] as const;
export type LegacyNotificationEventKey = (typeof LEGACY_NOTIFICATION_EVENT_KEYS)[number];
export type ServerReminderEventKey = (typeof SERVER_REMINDER_EVENT_KEYS)[number];
export type NotificationEventKey = (typeof NOTIFICATION_EVENT_KEYS)[number];

/** Bảy họ nhắc dùng chung bốn công tắc, riêng phần việc trong ngày theo E4. */
export const MORNING_MERGE_KEYS: ReadonlySet<NotificationEventKey> =
  new Set<NotificationEventKey>(["E4", "LIFECYCLE", "BILLING", "CONTRACT_EXPIRY", "DEPOSIT"]);

/**
 * Họ mà producer CHỈ ghi dòng chuông khi `in_app` bật và push đi KÈM dòng đó (E1–E6 và nhắc
 * việc Hermes dùng cổng E4 — NOTIF-SETTINGS-6). Với các họ này "Trong app tắt + Đẩy bật" không
 * giao gì ⇒ UI khoá công tắc Đẩy. Không đổi phép đọc ở máy chủ: hook so biên nhận từng trường.
 * Lane lifecycle (LIFECYCLE + 3 họ nhắc) tách push khỏi dòng hộp thư nên không khoá.
 */
export const PUSH_FOLLOWS_IN_APP_KEYS: ReadonlySet<NotificationEventKey> = new Set<NotificationEventKey>(["E1", "E2", "E3", "E4", "E5", "E6", ...ADDITIONAL_NOTIFICATION_KEYS]);

/**
 * Ô ngưỡng tiền chỉ có nghĩa ở họ THÔNG TIN có truyền số tiền (NOTIF-SETTINGS-9): E4 và phần đếm
 * phiếu của E1 truyền NULL nên ngưỡng vô tác dụng, còn cảnh báo chi vượt mức (cùng họ E1) phải tới đủ; E5/E6a/E6b là việc chờ tôi — lọc theo tiền là nuốt việc. Cấu hình
 * chỉ có MỘT khoá `E6` cho cả E6a/b/c nên chưa tách được E6c ⇒ chỉ E2, E3.
 */
export const ORG_MIN_AMOUNT_KEYS: ReadonlySet<NotificationEventKey> = new Set<NotificationEventKey>(["E2", "E3"]);

/** Nhãn tiếng Việt cho các họ — dùng chung cho thẻ công ty lẫn ma trận cá nhân. */
export const NOTIFICATION_EVENT_LABELS: Record<
  NotificationEventKey,
  { title: string; desc: string }
> = {
  E1: {
    title: "Phiếu chưa chi và khoản chi cần xem lại",
    desc: "Có bao nhiêu phiếu chưa chi bạn được chi; báo ngay khi có khoản chi vượt mức.",
  },
  E2: {
    title: "Phiếu của tôi được chi hoặc bị huỷ",
    desc: "Kết quả xử lý phiếu do bạn lập.",
  },
  E3: {
    // Máy chủ chỉ còn gửi E3 cho phiếu THU đang chờ (`notify_ie_lifecycle_v1`); phiếu chi chưa chi bị huỷ thì không gửi.
    title: "Phiếu chờ thu bị huỷ",
    desc: "Báo người duyệt phiếu thu biết không cần xử lý nữa.",
  },
  E4: {
    title: "Việc được giao & nhắc việc",
    // NOTIF-SETTINGS-13: cổng E4 điều khiển cả 7 loại nhắc việc Hermes (due, overdue,
    // overdue_report, done, progress, cancelled, deleted), có loại gửi cho NGƯỜI GIAO.
    desc: "Việc được giao, bản tin sáng, sổ ngày và nhắc việc sắp tới hạn / quá hạn. Hermes cũng báo tiến độ, hoàn tất và huỷ việc.",
  },
  JOB_BLOCKED: { title: "Báo vướng công việc", desc: "Nhân viên báo có trở ngại cần hỗ trợ." },
  SALE_DEPOSIT_INBOX: { title: "Giấy cọc mới từ sale", desc: "Báo riêng cho chủ công ty khi có hồ sơ mới trong Sale phòng." },
  BANK_INCOMING: { title: "Tiền vào chưa liên kết", desc: "Báo cho chủ có quyền đối soát. Các khoản mới dùng chung một chuông chưa đọc." },
  ROUTE: { title: "Tuyến kiểm tra hôm nay", desc: "Danh sách các toà nên ghé trong ngày." },
  CHECK: { title: "Kiểm tra nhà sau thu tiền", desc: "Nhắc hoàn tất lượt kiểm tra để chốt ngày công." },
  DEVICE: { title: "Sự cố thiết bị khi kiểm tra", desc: "Báo sự cố và kết quả duyệt lượt kiểm tra nhà." },
  LEAVE: { title: "Nghỉ phép", desc: "Đơn xin nghỉ có lương và kết quả duyệt phép." },
  ATTENDANCE: { title: "Xem xét ngày công", desc: "Yêu cầu xem lại bằng chứng, kháng nghị và kết luận." },
  BONUS: { title: "Thưởng công việc", desc: "Thưởng và phụ cấp khi hoàn thành việc. Tắt thông báo vẫn giữ nguyên tiền thưởng." },
  EXIT_HOLD: { title: "Hết hạn giữ phòng", desc: "Hết thời gian giữ phòng chờ khách nhận sang nhượng." },
  CAMERA: { title: "Cảnh báo camera", desc: "Sự cố, khôi phục và bản tin từ Trung tâm mạng, kể cả khi giám sát mạng hoặc camera ngừng, hoặc khoá sắp hết hạn. Đẩy về máy còn phụ thuộc cài đặt camera." },
  HERMES_SCHEDULE: { title: "Lịch gửi của Hermes", desc: "Lịch gửi gặp lỗi hoặc hoạt động trở lại." },
  ZALO: { title: "Giám sát kết nối Zalo", desc: "Cảnh báo dịch vụ Zalo và tình trạng khôi phục." },
  E5: {
    title: "Bàn giao tiền mặt chờ tôi xác nhận",
    desc: "Ai đó bàn giao quỹ và đang đợi bạn nhận.",
  },
  E6: {
    title: "Chốt sổ quỹ",
    desc: "Nhắc chốt sổ sau khi bàn giao xong, đề nghị chốt chờ bạn ký, và biên bản đã ký.",
  },
  LIFECYCLE: {
    title: "Việc cần theo dõi khi trả phòng",
    desc: "Nhắc báo trả đến hẹn, phòng dọn/sửa quá hạn hoặc chưa hẹn, và hồ sơ trả phòng chờ hoàn tất.",
  },
  BILLING: {
    title: "Hoá đơn sắp đến hạn / quá hạn",
    desc: "Gộp mỗi ngày: hoá đơn đến hạn trong 3 ngày tới và hoá đơn đã quá hạn ở các toà bạn phụ trách.",
  },
  CONTRACT_EXPIRY: {
    title: "Hợp đồng sắp hết hạn",
    desc: "Gộp mỗi ngày: hợp đồng đang hiệu lực sẽ hết hạn trong 30 ngày tới.",
  },
  DEPOSIT: {
    title: "Hợp đồng còn thiếu cọc",
    desc: "Gộp mỗi ngày: hợp đồng đang hiệu lực vẫn còn nợ tiền cọc.",
  },
};

/* ────────────────────────────── Kiểu dữ liệu ───────────────────────────── */

// `type` chứ không phải `interface`: chỉ type alias mới gán được vào `Json`.
export type NotificationEventConfig = OrgEventConfig;
export type NotificationOrgEventMap = Record<LegacyNotificationEventKey, NotificationEventConfig>
  & Partial<Record<ServerReminderEventKey, NotificationEventConfig>>;

export interface NotificationOrgConfig {
  organizationId: string;
  organizationName: string | null;
  events: NotificationOrgEventMap;
  /** Giờ bắt đầu / kết thúc khoảng yên (0..23, theo giờ công ty). Bằng nhau = không có khoảng yên. */
  quietStart: number;
  quietEnd: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type NotificationCadence = "IMMEDIATE" | "DIGEST" | "OFF";

export type PushWindow = { quiet_start: number; quiet_end: number; start_min: number | null; end_min: number | null; updated_at: string | null };

function parseWindow(value: unknown): PushWindow | undefined {
  if (value === undefined) return undefined;
  const row = asRecord(value);
  if (!row) throw new NotificationSettingsReceiptError();
  const { start_min, end_min, updated_at, quiet_start, quiet_end } = row;
  const minute = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 1440;
  if (!(start_min === null && end_min === null || minute(start_min) && minute(end_min) && start_min !== end_min)
      || updated_at !== null && (typeof updated_at !== "string" || !Number.isFinite(Date.parse(updated_at))))
    throw new NotificationSettingsReceiptError();
  if (!minute(quiet_start) || quiet_start > 23 || !minute(quiet_end) || quiet_end > 23)
    throw new NotificationSettingsReceiptError();
  return {
    start_min: typeof start_min === "number" ? start_min : null,
    end_min: typeof end_min === "number" ? end_min : null,
    updated_at: typeof updated_at === "string" ? updated_at : null,
    quiet_start, quiet_end,
  };
}

export interface NotificationPreferenceRow {
  pushWindow?: PushWindow;
  event_key: NotificationEventKey;
  in_app: boolean;
  push: boolean;
  cadence: NotificationCadence;
  companyEnabled?: boolean;
  updatedAt?: string | null;
}

export type NotificationPreferenceMap = Record<LegacyNotificationEventKey, NotificationPreferenceRow>
  & Partial<Record<ServerReminderEventKey, NotificationPreferenceRow>>;

export interface MyNotificationPreferences {
  prefs: NotificationPreferenceMap;
  available: boolean;
}

/* ───────────────────────────── Tiện ích nội bộ ──────────────────────────── */

type Json = Record<string, unknown>;

const asRecord = (v: unknown): Json | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;

const CADENCES: readonly string[] = ["IMMEDIATE", "DIGEST", "OFF"];

function readPreference(key: NotificationEventKey, raw: unknown): NotificationPreferenceRow {
  const pref = asRecord(raw);
  if (!pref || typeof pref.in_app !== "boolean" || typeof pref.push !== "boolean" || !CADENCES.includes(String(pref.cadence)))
    throw new NotificationSettingsReceiptError();
  const at = pref.updated_at;
  if ((at != null && (typeof at !== "string" || !Number.isFinite(Date.parse(at))))
    || (pref.company_enabled !== undefined && typeof pref.company_enabled !== "boolean"))
    throw new NotificationSettingsReceiptError();
  return { event_key: key, ...(pref.push_window === undefined ? {} : { pushWindow: parseWindow(pref.push_window) }), in_app: pref.in_app, push: pref.push, cadence: pref.cadence as NotificationCadence,
    companyEnabled: pref.company_enabled as boolean | undefined, updatedAt: at as string | null | undefined };
}

// Phong bì phải đúng người, đúng công ty và đủ 7 khoá cũ. Khoá nhắc mới: có thì phải đúng hình dạng.
export function parseNotificationPreferences(data: unknown, organizationId: string, actorId: string): MyNotificationPreferences {
  const row = asRecord(data);
  const bag = asRecord(row?.preferences);
  if (!row || row.organization_id !== organizationId || row.user_id !== actorId || !bag) throw new NotificationSettingsReceiptError();
  const prefs = Object.fromEntries(LEGACY_NOTIFICATION_EVENT_KEYS.map(key => [key, readPreference(key, bag[key])])) as NotificationPreferenceMap;
  for (const key of SERVER_REMINDER_EVENT_KEYS) if (bag[key] !== undefined) prefs[key] = readPreference(key, bag[key]);
  return { prefs, available: true };
}

function toOrgConfig(row: NotificationOrgConfigV2): NotificationOrgConfig {
  const events = Object.fromEntries(LEGACY_NOTIFICATION_EVENT_KEYS.map(key => [key, row.events[key]])) as NotificationOrgEventMap;
  for (const key of SERVER_REMINDER_EVENT_KEYS) if (row.events[key]) events[key] = row.events[key];
  return {
    organizationId: row.organizationId, organizationName: row.organizationName, events,
    quietStart: row.quietStart, quietEnd: row.quietEnd, updatedAt: row.updatedAt, updatedBy: row.updatedBy,
  };
}

async function requireActor(): Promise<string> {
  const actorId = await getSessionUserId();
  if (!actorId) throw { code: "PGRST301", message: "Not authenticated" };
  return actorId;
}

/* ─────────────────────────── Công ty: đọc / ghi (v2) ─────────────────────────── */

export const NOTIFICATION_ORG_CONFIG_KEY = (orgId: string | null) => ["notification-org-config", orgId] as const;

export function useNotificationOrgConfig(organizationId: string | null, enabled = true) {
  return useQuery({
    queryKey: NOTIFICATION_ORG_CONFIG_KEY(organizationId),
    enabled: enabled && !!organizationId,
    meta: { label: "cấu hình thông báo của công ty", errorDisplay: "inline" },
    queryFn: async (): Promise<NotificationOrgConfig> =>
      toOrgConfig(await fetchOrgConfigV2(batBuoc(organizationId, "organizationId"), LEGACY_NOTIFICATION_EVENT_KEYS)),
    staleTime: 60_000,
    retry: false,
  });
}

export interface NotificationOrgConfigChange {
  /** CHỈ họ/trường vừa đổi. */
  events: Partial<Record<NotificationEventKey, Partial<NotificationEventConfig>>>;
  quietStart: number;
  quietEnd: number;
  /** `updatedAt` của lần đọc mà bản nháp dựa trên. */
  expectedUpdatedAt: string | null;
}

/**
 * Chỉ họ × trường khác giữa bản đọc máy chủ (`base`) và bản nháp. Họ không đổi không có mặt;
 * trong một họ chỉ trường đổi có mặt — máy chủ merge sâu tới cấp trường.
 */
export function diffOrgEvents(base: NotificationOrgEventMap, draft: NotificationOrgEventMap): NotificationOrgConfigChange["events"] {
  const out: NotificationOrgConfigChange["events"] = {};
  for (const key of NOTIFICATION_EVENT_KEYS) {
    const before = base[key];
    const after = draft[key];
    if (!before || !after) continue;
    const patch: Partial<NotificationEventConfig> = {};
    if (after.enabled !== before.enabled) patch.enabled = after.enabled;
    if (!Object.is(after.min_amount, before.min_amount)) patch.min_amount = after.min_amount;
    if (Object.keys(patch).length) out[key] = patch;
  }
  return out;
}

export function useSetNotificationOrgConfig(organizationId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (change: NotificationOrgConfigChange): Promise<NotificationOrgConfig> => {
      if (!organizationId) throw new Error("Chưa xác định được công ty đang chọn");
      const saved = toOrgConfig(await saveOrgConfigV2({
        organizationId, events: change.events, quietStart: change.quietStart, quietEnd: change.quietEnd,
        expectedUpdatedAt: change.expectedUpdatedAt,
      }, LEGACY_NOTIFICATION_EVENT_KEYS));
      // Biên nhận: đúng công ty, đúng giờ yên, và từng trường vừa gửi phải có hiệu lực.
      const mismatch = saved.organizationId !== organizationId || saved.quietStart !== change.quietStart || saved.quietEnd !== change.quietEnd
        || Object.entries(change.events).some(([key, patch]) => {
          const actual = saved.events[key as NotificationEventKey];
          return !actual || Object.entries(patch ?? {}).some(([field, value]) => actual[field as keyof NotificationEventConfig] !== value);
        });
      if (mismatch) throw new NotificationSettingsReceiptError();
      return saved;
    },
    onSuccess: (saved) => {
      qc.setQueryData(NOTIFICATION_ORG_CONFIG_KEY(organizationId), saved);
      void qc.invalidateQueries({ queryKey: MY_NOTIFICATION_PREFS_KEY(organizationId) });
      void qc.invalidateQueries({ queryKey: ["notification-members", organizationId] });
      toast.success("Đã lưu cấu hình thông báo của công ty");
    },
    onError: async (e: Error) => {
      if (e instanceof NotificationOrgConfigConflictError) {
        // Đọc lại TRƯỚC khi báo "đã tải lại" — mutation chỉ kết thúc sau khi refetch xong.
        await qc.refetchQueries({ queryKey: NOTIFICATION_ORG_CONFIG_KEY(organizationId) });
        toast.warning(e.message);
        return;
      }
      notifyActionError(e, "Không lưu được cấu hình thông báo của công ty");
    },
  });
}

/* ──────────────────────── Cá nhân: sở thích theo họ ──────────────────────── */

export const MY_NOTIFICATION_PREFS_KEY = (orgId: string | null) =>
  ["my-notification-preferences", orgId] as const;

export function useMyNotificationPreferences(organizationId: string | null) {
  return useQuery({
    queryKey: MY_NOTIFICATION_PREFS_KEY(organizationId),
    enabled: !!organizationId,
    retry: false,
    staleTime: 60_000,
    queryFn: async (): Promise<MyNotificationPreferences> => {
      const { data, error } = await supabase.rpc(
        "get_my_notification_preferences_v1",
        // `p_organization_id uuid` KHÔNG có DEFAULT — `enabled: !!organizationId`
        // ở trên đã bảo đảm có giá trị, `batBuoc` giữ đúng bất biến đó.
        { p_organization_id: batBuoc(organizationId, "organizationId") },
      );
      if (error) {
        throw error;
      }
      const actorId = await requireActor();
      return parseNotificationPreferences(data, batBuoc(organizationId, "organizationId"), actorId);
    },
  });
}

export type NotificationPreferenceChange = {
  changes: NotificationPreferencePatch;
} | {
  key: NotificationEventKey;
  field: "in_app" | "push";
  value: boolean;
}

export type NotificationPreferencePatch = Partial<Record<NotificationEventKey, { in_app?: boolean; push?: boolean }>>;
export function preferencePatch(change: NotificationPreferenceChange): NotificationPreferencePatch {
  return "changes" in change ? change.changes : { [change.key]: { [change.field]: change.value } };
}
export function verifyPreferences(saved: MyNotificationPreferences, patch: NotificationPreferencePatch) {
  for (const [key, values] of Object.entries(patch)) {
    const row = saved.prefs[key as NotificationEventKey];
    if (!row || (values.in_app !== undefined && row.in_app !== values.in_app)
      || (values.push !== undefined && row.push !== values.push)) throw new NotificationSettingsReceiptError();
  }
  return saved;
}

/**
 * Mỗi công tắc ghi đúng một trường, thao tác nhóm chỉ gửi các trường khác biệt: `{[key]:{[field]:value}}`. Máy chủ (`notification_prefs_normalize_v1`)
 * phát `null` cho trường vắng và setter giữ giá trị cũ, nên các khoá/trường khác không bị đụng.
 * Phong bì trả về là trạng thái ĐẦY ĐỦ mới nhất ⇒ ghi thẳng vào cache, các công tắc khác cũng
 * bắt kịp thay đổi từ máy khác.
 */
export function useSetMyNotificationPreference(organizationId: string | null) {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (change: NotificationPreferenceChange): Promise<MyNotificationPreferences> => {
      if (!organizationId) throw new Error("Chưa xác định được công ty đang chọn");
      const actorId = await requireActor();
      const { data, error } = await supabase.rpc(
        "set_my_notification_preferences_v1",
        { p_organization_id: organizationId, p_prefs: preferencePatch(change) },
      );
      if (error) throw error;
      const saved = parseNotificationPreferences(data, organizationId, actorId);
      return verifyPreferences(saved, preferencePatch(change));
    },
    onSuccess: (saved) => {
      qc.setQueryData(MY_NOTIFICATION_PREFS_KEY(organizationId), saved);
    },
    onError: (e: Error) => {
      notifyActionError(e, "Không lưu được tuỳ chọn thông báo");
    },
  });
}

/* ──────────────────────── Cá nhân: giờ yên ──────────────────────── */

export const MY_QUIET_HOURS_KEY = (orgId: string | null) => ["my-notification-quiet-hours", orgId] as const;

export function useMyQuietHours(organizationId: string | null) {
  return useQuery({
    queryKey: MY_QUIET_HOURS_KEY(organizationId),
    enabled: !!organizationId,
    retry: false,
    staleTime: 60_000,
    meta: { label: "giờ yên của bạn", errorDisplay: "inline" },
    queryFn: () => fetchMyQuietHours(batBuoc(organizationId, "organizationId")),
  });
}

export function useSetMyQuietHours(organizationId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { enabled: boolean; quietStart: number; quietEnd: number }): Promise<MyQuietHours> => {
      if (!organizationId) throw new Error("Chưa xác định được công ty đang chọn");
      const saved = await saveMyQuietHours({ organizationId, ...input });
      if (saved.enabled !== input.enabled || saved.quietStart !== input.quietStart || saved.quietEnd !== input.quietEnd)
        throw new NotificationSettingsReceiptError();
      return saved;
    },
    onSuccess: (saved) => {
      qc.setQueryData(MY_QUIET_HOURS_KEY(organizationId), saved);
      toast.success("Đã lưu giờ yên của bạn");
    },
    onError: (e: Error) => {
      notifyActionError(e, "Không lưu được giờ yên của bạn");
    },
  });
}

/* ──────────────────────── Sức khoẻ giao thông báo (settings.view) ──────────────────────── */

export function useNotificationDeliveryHealth(organizationId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["notification-delivery-health", organizationId] as const,
    enabled: enabled && !!organizationId,
    retry: false,
    staleTime: 60_000,
    meta: { label: "sức khoẻ giao thông báo", errorDisplay: "inline" },
    queryFn: () => fetchDeliveryHealth(batBuoc(organizationId, "organizationId")),
  });
}

/* ──────────────────────── Thiết bị & nhật ký push của tôi ──────────────────────── */

export const MY_PUSH_LOG_KEY = ["my-push-log"] as const;

export function useMyPushLog(limit = 5) {
  return useQuery({
    queryKey: [...MY_PUSH_LOG_KEY, limit] as const,
    retry: false,
    staleTime: 30_000,
    meta: { label: "nhật ký gửi thông báo", errorDisplay: "inline" },
    queryFn: () => fetchMyPushLog(limit),
  });
}

export type { MyPushDevice };

export const MY_PUSH_DEVICES_KEY = ["my-push-devices"] as const;

export function useMyPushDevices() {
  return useQuery({
    queryKey: MY_PUSH_DEVICES_KEY,
    retry: false,
    staleTime: 30_000,
    meta: { label: "thiết bị nhận thông báo", errorDisplay: "inline" },
    queryFn: async (): Promise<MyPushDevice[]> => {
      const devices = await readMyPushDevices(await requireActor());
      if (!devices) throw new NotificationSettingsReceiptError();
      return devices;
    },
  });
}

/**
 * Gỡ một máy KHÁC của chính mình (máy đang dùng thì tắt bằng công tắc để huỷ cả đăng ký trình
 * duyệt). Gắn dấu thu hồi chứ không xoá dòng — xem revokeMyPushDevice ở src/lib/push.ts.
 */
export function useRemovePushDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (deviceId: string): Promise<string> => {
      const actorId = await requireActor();
      if (!(await revokeMyPushDevice(deviceId, actorId))) throw new NotificationSettingsReceiptError();
      return deviceId;
    },
    onSuccess: () => {
      toast.success("Đã gỡ thiết bị — máy đó thôi nhận thông báo đẩy");
    },
    onError: (e: Error) => {
      notifyActionError(e, "Chưa gỡ được thiết bị");
    },
    onSettled: () => qc.invalidateQueries({ queryKey: MY_PUSH_DEVICES_KEY }),
  });
}

/* ──────────────────────── Trạng thái cục bộ của máy đang dùng ──────────────────────── */

export const CURRENT_PUSH_DEVICE_KEY = ["push-current-device"] as const;

export interface CurrentPushDeviceState {
  /** Endpoint đăng ký push của trình duyệt này; null = chưa đăng ký. */
  endpoint: string | null;
  serviceWorker: "active" | "waiting" | "none" | "unsupported";
}

/**
 * Chẩn đoán phía trình duyệt: service worker có chạy không, máy này đang đăng ký endpoint nào
 * (để đánh dấu "Máy này" trong danh sách và đối chiếu với máy chủ). Không gọi mạng.
 */
export function useCurrentPushDevice() {
  return useQuery({
    queryKey: CURRENT_PUSH_DEVICE_KEY,
    retry: false,
    staleTime: 30_000,
    queryFn: async (): Promise<CurrentPushDeviceState> => {
      if (hasPublicIosPush()) {
        const { currentAppleEndpoint } = await import('@/lib/push/appleSubscription');
        return { endpoint: await currentAppleEndpoint(), serviceWorker: "unsupported" };
      }
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return { endpoint: null, serviceWorker: "unsupported" };
      const reg = await navigator.serviceWorker.getRegistration();
      const serviceWorker = !reg ? "none" : reg.active ? "active" : "waiting";
      const endpoint = serviceWorker === "active" && isPushSupported() ? (await getExistingSubscription())?.endpoint ?? null : null;
      return { endpoint, serviceWorker };
    },
  });
}
