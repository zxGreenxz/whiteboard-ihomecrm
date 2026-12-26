import { z } from "zod";
import { normalizeVietnamese } from "@/lib/utils";

import type {
  FleetFilters,
  FleetSummary,
  InterfaceRecord,
  MaintenanceWindow,
  NetworkActionRequest,
  NetworkActionType,
  NetworkBuilding,
  NetworkIncident,
  NetworkRolloutState,
  NetworkSettings,
} from "./contracts";

export function rateText(rx: number | null, tx: number | null, separator = "/"): string {
  return rx === null && tx === null ? "—" : `${rx ?? "—"}${separator}${tx ?? "—"} Mbps`;
}

export function loadText(cpu: number | null, memory: number | null, compact = false): string {
  if (compact && cpu !== null && memory !== null) return `${cpu}/${memory}%`;
  return `${cpu === null ? "—" : cpu + "%"} / ${memory === null ? "—" : memory + "%"}`;
}

export function isAccessPort(port: InterfaceRecord): boolean {
  return port.role === "access" && !port.protected;
}

export function allowsNetworkExecution(
  canExecute: boolean,
  rolloutState: NetworkRolloutState,
): boolean {
  return canExecute && rolloutState === "EXECUTE";
}

export function networkRolloutDisabledMessage(
  canExecute: boolean,
  rolloutState: NetworkRolloutState,
  permissionMessage: string,
): string {
  if (!canExecute) return permissionMessage;
  if (rolloutState === "READ_ONLY") return "Tòa nhà đang ở chế độ chỉ đọc";
  if (rolloutState === "OFF") return "Network Center đang tắt cho tòa nhà này";
  return permissionMessage;
}

export const NETWORK_CENTER_TABS = [
  { value: "overview", label: "Tổng quan" },
  { value: "interfaces", label: "Cổng giao tiếp" },
  { value: "clients", label: "Thiết bị kết nối" },
  { value: "topology", label: "Aruba & sơ đồ" },
  { value: "cameras", label: "Camera" },
  { value: "incidents", label: "Sự cố & SLA" },
  { value: "configuration", label: "Cấu hình" },
  { value: "backups", label: "Sao lưu & so sánh" },
  { value: "changes", label: "Thay đổi" },
  { value: "audit", label: "Nhật ký & Bảo mật" },
  { value: "settings", label: "Cài đặt" },
] as const;

export type NetworkCenterTab = (typeof NETWORK_CENTER_TABS)[number]["value"];

export const isNetworkCenterTab = (value: string | null): value is NetworkCenterTab =>
  NETWORK_CENTER_TABS.some((tab) => tab.value === value);

export const resolveNetworkCenterTab = (value: string | null): NetworkCenterTab =>
  isNetworkCenterTab(value) ? value : "overview";

export function backupAgeText(hours: number): string {
  return hours < 0 ? "Chưa có bản" : `${hours} giờ`;
}

export interface ArubaSummary {
  total: number;
  online: number | null;
}

/** Uses fleet aggregates when detail pagination has not been loaded yet. */
export function summarizeAruba(site: NetworkBuilding): ArubaSummary {
  const total = site.arubaTotal ?? site.arubaNodes.length;
  const online = site.arubaOnline
    ?? (site.arubaTotal === undefined
      ? site.arubaNodes.filter((node) => node.status === "online").length
      : null);
  return { total, online };
}

/**
 * Giống `summarizeAruba` từng chi tiết, kể cả quy ước `online === null`.
 *
 * `null` nghĩa là CHƯA BIẾT và phải hiện `—`. Trả `0` cho "chưa đo" là biến một
 * khoảng trống dữ liệu thành lời khẳng định rằng mọi thứ đã chết.
 */
export function summarizeH196a(site: NetworkBuilding): { total: number; online: number | null } {
  const total = site.h196aTotal ?? site.h196aNodes.length;
  const online = site.h196aOnline
    ?? (site.h196aTotal === undefined
      ? site.h196aNodes.filter((node) => node.status === "online").length
      : null);
  return { total, online };
}

export function isMaintenanceActive(
  maintenance: Pick<MaintenanceWindow, "startsAt" | "endsAt"> | null,
  now: number | Date = Date.now(),
): boolean {
  if (!maintenance) return false;
  const currentTime = now instanceof Date ? now.getTime() : now;
  return Date.parse(maintenance.startsAt) <= currentTime && currentTime <= Date.parse(maintenance.endsAt);
}

export function summarizeFleet(
  fleet: NetworkBuilding[],
  now: number | Date = Date.now(),
  severity: FleetFilters["severity"] = "all",
): FleetSummary {
  const summary: FleetSummary = {
    online: 0,
    degraded: 0,
    offline: 0,
    openIncidents: 0,
    staleBackups: 0,
    activeMaintenance: 0,
  };

  for (const site of fleet) {
    summary[site.health] += 1;
    summary.openIncidents += site.incidents.filter(
      (incident) => incident.status !== "resolved"
        && (!severity || severity === "all" || incident.severity === severity),
    ).length;
    if (site.backupStatus === "stale") summary.staleBackups += 1;
    if (isMaintenanceActive(site.maintenance, now)) summary.activeMaintenance += 1;
  }
  return summary;
}

export function hasFirmwareDrift({ router }: NetworkBuilding) {
  return router.firmwareComparable !== false && router.firmware !== router.targetFirmware;
}

export interface FleetDetailState {
  loadingFleetDetailIds?: ReadonlySet<string>;
  fleetCountsById?: ReadonlyMap<string, { openIncidents: number; maintenanceActive: boolean }>;
}

/** Lúc chưa có chi tiết chỉ dùng số tổng hợp máy chủ cấp, không suy ra 0 từ mảng rỗng. */
export function pendingFleetCounts(site: NetworkBuilding, state: FleetDetailState) {
  return site.detailError || state.loadingFleetDetailIds?.has(site.buildingId)
    ? state.fleetCountsById?.get(site.buildingId)
    : undefined;
}

export function filterFleet(
  fleet: NetworkBuilding[],
  filters: FleetFilters,
  now: number | Date = Date.now(),
): NetworkBuilding[] {
  return deriveFleetView(fleet, filters, now).fleet;
}

const INCIDENT_SEVERITY_PRIORITY = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
} as const;

const compareIncidentPriority = (left: NetworkIncident, right: NetworkIncident) =>
  INCIDENT_SEVERITY_PRIORITY[left.severity] - INCIDENT_SEVERITY_PRIORITY[right.severity]
  || right.openedAt.localeCompare(left.openedAt);

export const INCIDENT_RAIL_CAPACITY = 8;

export function selectPriorityIncidents(
  incidents: NetworkIncident[],
  capacity = INCIDENT_RAIL_CAPACITY,
): NetworkIncident[] {
  // Tất cả mức nghiêm trọng luôn đứng đầu, ngay cả khi số lượng vượt sức chứa.
  const ordered = [...incidents].sort(compareIncidentPriority);
  let end = Math.max(0, capacity);
  while (ordered[end]?.severity === "critical") end++;
  return ordered.slice(0, end);
}

export function deriveFleetView(
  fleet: NetworkBuilding[],
  filters: FleetFilters,
  now: number | Date = Date.now(),
  state: FleetDetailState = {},
) {
  const search = normalizeVietnamese(filters.search?.trim() ?? "");
  const severity = filters.severity ?? "all";
  const summary: FleetSummary = { online: 0, degraded: 0, offline: 0, openIncidents: 0, staleBackups: 0, activeMaintenance: 0 };
  const filteredFleet: NetworkBuilding[] = [];
  const incidents: NetworkIncident[] = [];
  let openIncidentCount = 0;

  for (const site of fleet) {
    if (search && !normalizeVietnamese(site.buildingName).includes(search)) continue;
    if (filters.firmware === "drift" && !hasFirmwareDrift(site)) continue;

    const health = !filters.health || filters.health === "all" || filters.health === site.health;
    const backup = !filters.backup || filters.backup === "all" || filters.backup === site.backupStatus;
    if (!health && !backup) continue;
    const counts = pendingFleetCounts(site, state);
    const maintenance = counts?.maintenanceActive ?? isMaintenanceActive(site.maintenance, now);
    const showIncidents = health && backup && (filters.focus !== "maintenance" || maintenance);
    let open = 0;
    for (const incident of site.incidents) {
      if (incident.status === "resolved" || (severity !== "all" && incident.severity !== severity)) continue;
      open++;
      if (showIncidents) incidents.push(incident);
    }
    if (severity === "all" && counts) open = counts.openIncidents;
    if (severity !== "all" && open === 0) continue;
    const focus = filters.focus === "maintenance" ? maintenance : filters.focus !== "incidents" || open > 0;

    // Mỗi ô bỏ qua đúng bộ lọc của nó. Tính cả sáu ô trong cùng lượt duyệt.
    if (backup && focus) summary[site.health]++;
    if (health && focus && site.backupStatus === "stale") summary.staleBackups++;
    if (!health || !backup) continue;
    summary.openIncidents += open;
    if (maintenance) summary.activeMaintenance++;
    if (focus) {
      filteredFleet.push(site);
      openIncidentCount += open;
    }
  }

  return { fleet: filteredFleet, summary, incidents: selectPriorityIncidents(incidents), openIncidentCount };
}

export interface ActionFieldDefinition {
  key: string;
  label: string;
  type: "select" | "number";
  required: boolean;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  defaultValue?: string | number | boolean;
}

export interface NetworkActionDefinition {
  type: NetworkActionType;
  label: string;
  risk: "Thấp" | "Trung bình" | "Cao";
  description: string;
  preview: string;
  backupRule: string;
  postCheck: string;
  requiresIdentity: boolean;
  fields: ActionFieldDefinition[];
}

export const NETWORK_ACTION_DEFINITIONS: NetworkActionDefinition[] = [
  {
    type: "flush_dns_cache",
    label: "Làm mới bộ nhớ đệm DNS",
    risk: "Thấp",
    description: "Xoá bộ nhớ đệm DNS, không thay DNS upstream.",
    preview: "DNS cache: giữ cấu hình → làm mới dữ liệu tạm",
    backupRule: "Chụp metadata trước thao tác",
    postCheck: "Kiểm tra phân giải tên",
    requiresIdentity: false,
    fields: [],
  },
  {
    type: "renew_dhcp_lease",
    label: "Gia hạn DHCP uplink",
    risk: "Trung bình",
    description: "Gia hạn kết nối DHCP trên uplink hiện hữu, không đổi tuyến mặc định.",
    preview: "Lease uplink: hiện tại → cấp lại địa chỉ",
    backupRule: "Chụp cấu hình trước thao tác",
    postCheck: "Kiểm tra WAN và DNS",
    requiresIdentity: false,
    fields: [],
  },
  {
    type: "cycle_access_port",
    label: "Khởi động lại cổng truy cập",
    risk: "Trung bình",
    description: "Tắt/bật một cổng LAN trong danh sách được phép; cổng WAN và uplink bị khoá.",
    preview: "Cổng LAN đã chọn: up → down ngắn → up",
    backupRule: "Chụp cấu hình trước thao tác",
    postCheck: "Kiểm tra link và client quay lại",
    requiresIdentity: true,
    fields: [
      {
        key: "interfaceId",
        label: "Cổng LAN",
        type: "select",
        required: true,
      },
      {
        key: "durationSeconds",
        label: "Thời gian ngắt (giây)",
        type: "number",
        required: true,
        min: 5,
        max: 30,
        defaultValue: 10,
      },
    ],
  },
  {
    type: "reboot_router",
    label: "Khởi động lại MikroTik",
    risk: "Cao",
    description: "Khởi động lại router sau khi sao lưu và kiểm tra đầu vào.",
    preview: "Router: đang hoạt động → khởi động lại → kiểm tra sau",
    backupRule: "Bắt buộc chụp cấu hình trước thao tác",
    postCheck: "Kiểm tra router, WAN, DNS và trạng thái Aruba liên quan",
    requiresIdentity: true,
    fields: [],
  },
];

const requestSchema = z.object({
  type: z.enum(["flush_dns_cache", "renew_dhcp_lease", "cycle_access_port", "reboot_router"]),
  reason: z.string().trim().min(8, "Lý do phải có ít nhất 8 ký tự"),
  fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  confirmation: z.string().optional(),
});

export function validateNetworkAction(site: NetworkBuilding, input: unknown): NetworkActionRequest {
  const parsed = requestSchema.parse(input);
  const request: NetworkActionRequest = {
    type: parsed.type,
    reason: parsed.reason,
    fields: parsed.fields,
    confirmation: parsed.confirmation,
  };
  const definition = NETWORK_ACTION_DEFINITIONS.find((candidate) => candidate.type === request.type)!;

  if (definition.requiresIdentity && request.confirmation !== site.router.identity) {
    throw new Error("Tên định danh router không khớp");
  }

  if (request.type === "cycle_access_port") {
    const interfaceId = String(request.fields.interfaceId ?? "");
    const durationSeconds = Number(request.fields.durationSeconds);
    const target = site.interfaces.find((candidate) => candidate.id === interfaceId);
    if (!target || !isAccessPort(target)) {
      throw new Error("Cổng được chọn không nằm trong danh sách LAN được phép");
    }
    if (target.status === "unknown") throw new Error("Chưa rõ trạng thái cổng, hãy tải lại trước khi thao tác");
    if (target.status !== "up") {
      throw new Error("Cổng được chọn đang down; không thể thực hiện chu kỳ tắt/bật");
    }
    if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 30) {
      throw new Error("Thời gian ngắt phải từ 5 đến 30 giây");
    }
  }

  return request;
}

const backupHourPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function validateNetworkSettings(input: unknown): NetworkSettings {
  if (!input || typeof input !== "object") {
    throw new Error("Cài đặt mạng không hợp lệ");
  }
  const settings = input as Record<string, unknown>;
  const pollingSeconds = Number(settings.pollingSeconds);
  if (!Number.isInteger(pollingSeconds)) {
    throw new Error("Chu kỳ polling phải là số nguyên");
  }
  // 30..3600 — SAO CHÉP từ ràng buộc `network_site_settings_poll_check` trong
  // migration 20260729010000. Bản trước chặn ở 300 trong khi cơ sở dữ liệu cho
  // tới 3600, và ngày 30/08/2026 ai đó đặt cả 22 toà thành 1800: hợp lệ với cơ
  // sở dữ liệu, nhưng zod ở tầng đọc bác nó và giết TOÀN BỘ trang Network
  // Center — không toà nào mở được. Ràng buộc phía đọc chặt hơn cơ sở dữ liệu
  // nghĩa là dữ liệu hợp lệ làm sập giao diện.
  if (pollingSeconds < 30 || pollingSeconds > 3600) {
    throw new Error("Chu kỳ polling phải từ 30 đến 3600 giây");
  }

  const backupHour = typeof settings.backupHour === "string" ? settings.backupHour.trim() : "";
  if (!backupHourPattern.test(backupHour)) {
    throw new Error("Giờ backup phải đúng định dạng HH:mm");
  }

  if (settings.alertSensitivity !== "standard" && settings.alertSensitivity !== "strict") {
    throw new Error("Ngưỡng cảnh báo không hợp lệ");
  }
  if (typeof settings.dependencyGrouping !== "boolean" || typeof settings.changesPaused !== "boolean") {
    throw new Error("Tuỳ chọn cài đặt mạng không hợp lệ");
  }

  return {
    pollingSeconds,
    backupHour,
    alertSensitivity: settings.alertSensitivity,
    dependencyGrouping: settings.dependencyGrouping,
    changesPaused: settings.changesPaused,
  };
}
