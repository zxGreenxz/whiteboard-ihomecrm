// Allow-list URL điều hướng của THÔNG BÁO (`notifications.metadata.url`).
//
// Vì sao cần: `metadata` là JSONB do trigger/RPC/cron ghi — FE không được
// `navigate()` thẳng vào giá trị đó. Một chuỗi lạ (URL tuyệt đối, `//evil.tld`,
// `javascript:…`) lọt vào `navigate()`/`<a href>` là mở đường đưa người dùng ra
// ngoài app. File này là CỔNG DUY NHẤT: chuỗi nào không nằm trong bảng dưới thì
// trả `null` và UI phải bỏ qua (không điều hướng).
//
// Nguồn sự thật của bảng: `src/App.tsx` (route + `RequirePermission module=…`).
// Sửa route ở App.tsx mà quên file này ⇒ thông báo bấm vào ra NotFound.
//
// KHÔNG có trong allow-list (cố ý):
//   - `/issues/:id`  — route KHÔNG TỒN TẠI, 2 file UI cũ đang trỏ vào (→ NotFound).
//   - `/approvals`   — màn "Chờ duyệt" đã bỏ 25/11/2026; đường dẫn chỉ còn chuyển hướng về Thu chi › Chưa chi.
//                      Thông báo trỏ thẳng E1 bên dưới.
//
// Ánh xạ với §B.7 (metadata.event → url):
//   E1  → /income-expense?approval_status=UNAPPROVED&layer=PENDING   (cặp giá trị cũ, trang mở thẻ Chưa chi)
//   E2* → /income-expense/voucher/{ie_id}
//   E3  → /income-expense/voucher/{id} hoặc /income-expense
//   E4  → /tasks?job={job_id}
//   E5  → /thu-tien?handover={handover_id}
//   E6a → /finance/cashbooks?close={cashbook_id}       (nhắc chốt sau bàn giao)
//   E6b → /finance/cashbooks?confirm={request_id}      (đề nghị chờ tôi ký)
//   E6c → /finance/cashbooks/closure/{closure_id}      (biên bản — id là BIGINT)

import { canUse, type PermsLike } from "@/lib/permissionPages";

/** Đích dự phòng khi biết route nhưng người dùng KHÔNG có quyền vào. */
export const NOTIFICATION_FALLBACK_URL = "/my-day";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (v: string) => UUID_RE.test(v);

/**
 * `app_private.cashbook_closures.id` là BIGSERIAL, không phải uuid — biên bản
 * chốt sổ (E6c) là route duy nhất có khoá số. Chặn số 0/âm/có dấu và giới hạn
 * 12 chữ số để không nhận chuỗi rác dài.
 */
const isPositiveInt = (v: string) => /^[1-9]\d{0,11}$/.test(v);

/**
 * Giá trị `?approval_status=` mà trang Thu chi hiểu: trạng thái đang dùng, và giá trị của bản web cũ còn nằm trong
 * thông báo đã gửi (chuanHoaTrangThai ở src/lib/thuChi/boLoc.ts đổi sang trạng thái đang dùng). Trang dùng CHUNG danh
 * sách này — allow-list nhận param mà trang lại không hiểu là deep-link chết câm.
 */
export const IE_APPROVAL_STATUS_PARAM_VALUES: ReadonlySet<string> = new Set([
  "CHUA_CHI",
  "DA_CHI",
  "DA_THU",
  "DA_HUY",
  "UNAPPROVED",
  "APPROVED",
  "CANCELLED",
  "ALL_ACTIVE",
  "APPROVED_UNPOSTED",
  "POSTED",
  "REVERSED",
]);

/** Giá trị `?layer=` của thông báo cũ: PENDING mở Chưa chi, hai giá trị còn lại mở Tất cả. */
export const IE_LAYER_PARAM_VALUES: ReadonlySet<string> = new Set([
  "CASH",
  "INTERNAL",
  "PENDING",
]);

export interface NotificationRoute {
  /**
   * Phần path CỐ ĐỊNH. Với `idSegment` = true thì URL hợp lệ là
   * `${path}/<uuid>` (đúng MỘT đoạn UUID, không sâu hơn).
   */
  readonly path: string;
  /** true = còn đúng một đoạn khoá phía sau `path` (kiểu theo `idKind`). */
  readonly idSegment?: boolean;
  /**
   * Kiểu của đoạn khoá khi `idSegment` = true. Mặc định `"uuid"`.
   * `"int"` dành cho khoá BIGSERIAL — hiện chỉ biên bản chốt sổ.
   */
  readonly idKind?: "uuid" | "int";
  /**
   * Module dùng cho `RequirePermission` trong App.tsx (action luôn là `view`).
   * `null` = route KHÔNG bọc `RequirePermission` ⇒ ai đăng nhập cũng vào được.
   */
  readonly module: string | null;
  /**
   * Query param được GIỮ LẠI + validator giá trị. Param ngoài danh sách bị bỏ;
   * param có giá trị không hợp lệ cũng bị bỏ (vẫn tới được trang, chỉ mất lọc).
   * Thứ tự khai báo = thứ tự query string sau khi chuẩn hoá.
   */
  readonly params?: readonly (readonly [string, (v: string) => boolean])[];
}

/**
 * Bảng allow-list. Khớp theo path CHÍNH XÁC (sau khi bỏ query/hash và cắt đúng
 * một dấu `/` thừa ở cuối) — không có khớp tiền tố lỏng lẻo.
 */
export const NOTIFICATION_URL_ALLOWLIST: readonly NotificationRoute[] = [
  // Ngày của tôi — App.tsx:380, KHÔNG bọc RequirePermission ⇒ đích dự phòng an toàn.
  { path: "/my-day", module: null },
  // Máy chủ kiểm quyền theo người xem, nhân viên và công ty.
  {
    path: "/my-day/so-ngay",
    module: null,
    params: [
      ["tab", (v) => ["timeline", "scores", "tasks"].includes(v)],
      ["day", (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v],
      ["person", isUuid],
      ["org", isUuid],
    ],
  },
  // Ba đích dưới chỉ ProtectedRoute. Thêm 21/10/2026 vì bấm push giờ cũng điều hướng
  // SPA qua bảng này (cầu nối service worker): thiếu chúng thì "Gửi thông báo thử"
  // (url '/') và nhắc "Việc của tôi" (url '/viec-cua-toi') bấm vào không đi đâu.
  { path: "/", module: null },
  { path: "/viec-cua-toi", module: null },
  { path: "/account/notifications", module: null },
  // settingsRoutes.tsx — chỉ ProtectedRoute, trang tự kiểm quyền. Đích của cảnh báo lịch
  // Hermes (hermes_schedule_notify_v1/v2). Thiếu dòng này thì bấm push khi app đang mở
  // không đi đâu, còn mở tab mới lại tới đúng trang (NOTIF-CLIENT-5).
  { path: "/settings/hermes", module: null },
  // App.tsx:316
  { path: "/notifications", module: "notifications" },
  // App.tsx:367. Trang Thu chi đọc hai param trạng thái ở useVoucherFilters.
  {
    path: "/income-expense",
    module: "income_expenses",
    params: [
      ["approval_status", (v) => IE_APPROVAL_STATUS_PARAM_VALUES.has(v)],
      ["layer", (v) => IE_LAYER_PARAM_VALUES.has(v)],
      ["account_id", isUuid],
      ["doi-soat", (v) => v === "tien-vao" || v === "phieu-thu"],
    ],
  },
  // Không đưa mã hồ sơ hay tên khách lên đường dẫn từ chuông.
  { path: "/sale-phong", module: "sale_phong", params: [["tab", (v) => v === "deposits"]] },
  // App.tsx:369 — VoucherDetailPage nhận đúng `income_expenses.id`.
  { path: "/income-expense/voucher", idSegment: true, module: "income_expenses" },
  // App.tsx:379 — resolver `?job=` ở TaskManagementPage.tsx + TasksMobilePage.tsx.
  { path: "/tasks", module: "tasks", params: [["job", isUuid]] },
  // App.tsx:358 — resolver `?handover=` ở ThuTien.tsx.
  { path: "/thu-tien", module: "thu_tien", params: [["handover", isUuid]] },
  // App.tsx:434 — chỉ ProtectedRoute, trang tự rẽ admin ↔ self-view theo quyền.
  { path: "/finance/salary", module: null },
  // App.tsx:468 — PA4. `?close=` mở CloseCashbookDialog (E6a),
  // `?confirm=` mở ConfirmCashbookClosingDialog (E6b). Hai param loại trừ nhau
  // về mặt sử dụng nhưng khai cả hai để một URL sai không làm mất luôn param kia.
  {
    path: "/finance/cashbooks",
    module: "cashbooks",
    params: [
      ["close", isUuid],
      ["confirm", isUuid],
    ],
  },
  // App.tsx:471 — biên bản chốt sổ (E6c). `:closureId` là BIGINT, KHÔNG uuid.
  { path: "/finance/cashbooks/closure", idSegment: true, idKind: "int", module: "cashbooks" },
  // App.tsx:365 / :345 — fallback cho các dòng thông báo cũ mang invoice_id/contract_id.
  { path: "/invoices", idSegment: true, module: "invoices" },
  // Nhắc hoá đơn sắp đến hạn/quá hạn phía server (lane lifecycle mở rộng 21/10/2026) trỏ danh sách.
  { path: "/invoices", module: "invoices" },
  { path: "/contracts", idSegment: true, module: "contracts" },
  { path: "/contracts", module: "contracts" },
  { path: "/rooms", module: "rooms" },
  { path: "/rooms", idSegment: true, module: "rooms" },
  // capabilities/registry.ts — trang `chat-zalo.list`, quyền chat_zalo.view. Đích của cảnh báo
  // "Zalo mất kết nối" do bộ canh gác worker gửi chủ công ty (10/2026).
  { path: "/chat-zalo", module: "chat_zalo" },
  // NetworkCenterApp.tsx — `/network-center/buildings/:buildingId`, BuildingTabs đọc `?tab=`.
  // Đích chuông của cảnh báo camera (migration 20261124171943, spec 2026-11-24 §6).
  {
    path: "/network-center/buildings",
    idSegment: true,
    module: "network_center",
    params: [["tab", (v) => v === "cameras"]],
  },
  // Trang Trung tâm mạng. Đích của tin «Giám sát mạng / camera đã ngừng» (migration 20261223025321).
  { path: "/network-center", module: "network_center" },
];

/** Cắt hash + query, chuẩn hoá `/` thừa ở cuối. Trả null nếu chuỗi đáng ngờ. */
function splitPath(raw: string): { path: string; query: string } | null {
  // Ký tự điều khiển / khoảng trắng bên trong: không route nào của ta có.
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) <= 0x20 || raw.charCodeAt(i) === 0x7f) return null;
  }
  // `\` bị nhiều trình duyệt coi như `/` khi phân giải URL ⇒ `/\evil.tld` là
  // protocol-relative trá hình. Không route nào cần backslash.
  if (raw.includes("\\")) return null;
  // Scheme (`javascript:`, `https:`, `mailto:`) — dấu `:` đứng trước `/` đầu tiên.
  const colon = raw.indexOf(":");
  if (colon >= 0) {
    const slash = raw.indexOf("/");
    if (slash === -1 || colon < slash) return null;
  }
  // Phải là đường dẫn tuyệt đối NỘI BỘ.
  if (!raw.startsWith("/")) return null;
  // `//host` = protocol-relative ⇒ ra ngoài app.
  if (raw.startsWith("//")) return null;

  const noHash = raw.split("#", 1)[0];
  const qIdx = noHash.indexOf("?");
  let path = qIdx === -1 ? noHash : noHash.slice(0, qIdx);
  const query = qIdx === -1 ? "" : noHash.slice(qIdx + 1);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return { path, query };
}

function matchRoute(path: string): NotificationRoute | null {
  for (const route of NOTIFICATION_URL_ALLOWLIST) {
    if (!route.idSegment) {
      if (path === route.path) return route;
      continue;
    }
    const prefix = `${route.path}/`;
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    // ĐÚNG một đoạn khoá — chặn `/invoices/<uuid>/../../x`.
    if (route.idKind === "int" ? isPositiveInt(rest) : isUuid(rest)) return route;
  }
  return null;
}

function buildQuery(route: NotificationRoute, query: string): string {
  if (!route.params?.length || !query) return "";
  const src = new URLSearchParams(query);
  const out = new URLSearchParams();
  for (const [key, isValid] of route.params) {
    const value = src.get(key);
    if (value !== null && isValid(value)) out.set(key, value);
  }
  const s = out.toString();
  return s ? `?${s}` : "";
}

/**
 * Chuẩn hoá + kiểm duyệt URL lấy từ `notification.metadata.url`.
 *
 * @param raw  giá trị thô trong metadata (kiểu bất kỳ — JSONB không hứa gì).
 * @param perms bản đồ quyền của người đang đăng nhập (`useMyPermissions`).
 * @returns
 *   - đường dẫn nội bộ ĐÃ chuẩn hoá (chỉ giữ query param hợp lệ), hoặc
 *   - `'/my-day'` khi route hợp lệ nhưng người dùng thiếu quyền module
 *     (điều hướng vào sẽ bị `RequirePermission` đá về `/` — thà đưa thẳng tới
 *     trang ai cũng vào được còn hơn nháy một cú redirect khó hiểu), hoặc
 *   - `null` khi chuỗi không nằm trong allow-list ⇒ UI KHÔNG được điều hướng.
 */
export function resolveNotificationUrl(
  raw: unknown,
  perms: PermsLike,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parts = splitPath(trimmed);
  if (!parts) return null;

  const route = matchRoute(parts.path);
  if (!route) return null;

  if (route.module && !canUse(perms, route.module, "view")) {
    return NOTIFICATION_FALLBACK_URL;
  }

  return `${parts.path}${buildQuery(route, parts.query)}`;
}

/**
 * Đích THÔ của một dòng thông báo, đưa vào `resolveNotificationUrl` (allow-list vẫn là cổng duy nhất).
 *
 * `metadata.url` do nơi phát gắn luôn đứng trước. Riêng loại nơi phát không gắn url thì suy từ nhãn
 * `metadata.v5`:
 *   - `leave_request`: `request_paid_leave` báo chủ «Xin phép nghỉ có lương» KHÔNG kèm url ⇒ trước
 *     19/11/2026 bấm vào chỉ đánh dấu đã đọc. Nay mở `/my-day`, nơi super admin duyệt ngay trên thẻ
 *     «Đơn xin nghỉ chờ duyệt». Suy ở client nên phủ cả các dòng cũ, không cần migration. Đơn gửi qua
 *     `request_paid_leave_range` (từ 20261119020927) tự gắn `metadata.url = '/my-day'`.
 */
export function notificationRawUrl(metadata: unknown): unknown {
  if (!metadata || typeof metadata !== "object") return undefined;
  const meta = metadata as { url?: unknown; v5?: unknown; event?: unknown; work_day?: unknown; topic?: unknown };
  // Dòng đã xếp hàng trước khi URL thông báo có ngày và người.
  if (meta.event === "WORK_DAY" && meta.url === "/my-day/so-ngay" && typeof meta.work_day === "string" &&
      typeof meta.topic === "string" && /^(review:|gap:|evening$)/.test(meta.topic)) {
    const params = new URLSearchParams({ tab: "timeline", day: meta.work_day });
    if (meta.topic.startsWith("review:")) params.set("person", meta.topic.slice(7));
    return meta.url + "?" + params;
  }
  if (meta.url !== undefined && meta.url !== null && meta.url !== "") return meta.url;
  if (meta.v5 === "leave_request") return "/my-day";
  return meta.url;
}

export default resolveNotificationUrl;
