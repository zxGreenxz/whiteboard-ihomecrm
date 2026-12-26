import { supabase } from "@/integrations/supabase/client";
import type {
  ArubaPage,
  ArubaPageCursor,
  H196aPage,
  H196aPageCursor,
  ConfigDiff,
  MaintenanceInput,
  MaintenanceWindow,
  NetworkActionRequest,
  NetworkActor,
  NetworkBuilding,
  NetworkCenterRepository,
  NetworkJob,
  NetworkSettings,
} from "./contracts";
import {
  NETWORK_CENTER_ARUBA_MAX_PAGE_SIZE,
  NETWORK_CENTER_ARUBA_PAGE_SIZE,
  NETWORK_CENTER_FLEET_BATCH_SIZE,
  NETWORK_CENTER_H196A_MAX_PAGE_SIZE,
  NETWORK_CENTER_H196A_PAGE_SIZE,
  NETWORK_CENTER_PAGE_SIZE,
  mapInterface,
  mapNetworkCenterArubaPage,
  mapNetworkCenterCommand,
  mapNetworkCenterH196aPage,
  mapNetworkCenterExecuteResult,
  mapNetworkCenterFleetItem,
  mapNetworkCenterLists,
  mergeNetworkCenterBuilding,
  parseNetworkCenterAcknowledgementResult,
  parseNetworkCenterArubaPage,
  parseNetworkCenterAuditPage,
  parseNetworkCenterH196aPage,
  parseNetworkCenterBuilding,
  parseNetworkCenterCancellationResult,
  parseNetworkCenterClientPage,
  parseNetworkCenterCommand,
  parseNetworkCenterCommandPage,
  parseNetworkCenterDiff,
  parseNetworkCenterExecuteResult,
  parseNetworkCenterFleet,
  parseNetworkFleetDetails,
  parseNetworkCenterMaintenanceResult,
  parseNetworkCenterSettingsResult,
  parseNetworkCenterSnapshotRequestResult,
  type NetworkCenterBuildingDto,
} from "./dto";
import { isAccessPort } from "./model";

export type NetworkCenterRpcResult = {
  data: unknown;
  error: null | { code?: string; message?: string; details?: string };
};

export type NetworkCenterRpcCall = (
  name: string,
  args?: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<NetworkCenterRpcResult>;

type RpcRequest = PromiseLike<NetworkCenterRpcResult> & {
  abortSignal(signal: AbortSignal): PromiseLike<NetworkCenterRpcResult>;
};

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

/**
 * Gọi qua một hàm bọc thay vì `supabase.rpc.bind(supabase)`.
 *
 * `.bind` buộc TypeScript khởi tạo lại TOÀN BỘ chồng overload của `rpc` (hơn 640
 * tên hàm trong kiểu sinh từ DB) và dưới `strict` thì tsc bỏ cuộc với
 * `TS2589: Type instantiation is excessively deep`. Bọc bằng arrow thì phép ép
 * kiểu xảy ra MỘT lần trên `supabase.rpc`, không đi qua `bind`.
 */
export const defaultNetworkCenterRpc: NetworkCenterRpcCall = async (name, args, signal) => {
  checkAbort(signal);
  const request = (supabase.rpc as unknown as (
    name: string,
    args?: Record<string, unknown>,
  ) => RpcRequest)(name, args);
  const result = await (signal ? request.abortSignal(signal) : request);
  checkAbort(signal);
  return {
    data: result.data,
    error: result.error ? {
      code: result.error.code,
      message: result.error.message,
      details: result.error.details,
    } : null,
  };
};

export class NetworkCenterRepositoryError extends Error {
  readonly rpcName?: string;
  readonly code?: string;
  readonly duplicateCode?: string;
  readonly commandId?: string;

  constructor(message: string, options?: {
    rpcName?: string;
    code?: string;
    duplicateCode?: string;
    commandId?: string;
  }) {
    super(message);
    this.name = "NetworkCenterRepositoryError";
    this.rpcName = options?.rpcName;
    this.code = options?.code;
    this.duplicateCode = options?.duplicateCode;
    this.commandId = options?.commandId;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DUPLICATE_CODES = new Set([
  "NETWORK_CENTER_DUPLICATE_INTENT",
  "NETWORK_CENTER_COOLDOWN",
]);

function duplicateDetails(error: NonNullable<NetworkCenterRpcResult["error"]>) {
  if (!error.details) return null;
  try {
    const parsed = JSON.parse(error.details) as Record<string, unknown>;
    const code = typeof parsed.code === "string" ? parsed.code : "";
    const commandId = typeof parsed.commandId === "string" ? parsed.commandId : "";
    if (!DUPLICATE_CODES.has(code) || !UUID_PATTERN.test(commandId)) return null;
    return { code, commandId: commandId.toLowerCase() };
  } catch {
    return null;
  }
}

function requestId(value?: string): string {
  return value ?? crypto.randomUUID();
}

/**
 * Hàng hạm đội chỉ hiển thị thêm được interface WAN, sự cố đang mở và bảo trì.
 * Cả ba đều đòi hỏi ít nhất một trong các dấu hiệu dưới đây do CHÍNH RPC hạm đội
 * trả về, nên khi cả ba đều rỗng thì gọi `network_center_get_building_v1` chỉ
 * tốn một round-trip mà không thêm dữ liệu nào cho màn hình hạm đội.
 */
function fleetItemNeedsDetail(item: {
  routerId?: string | null;
  openIncidents?: number | null;
  maintenanceActive?: boolean | null;
}): boolean {
  return Boolean(item.routerId)
    || (item.openIncidents ?? 0) > 0
    || Boolean(item.maintenanceActive);
}

export interface NetworkFleetRow extends NetworkBuilding {
  openIncidents: number;
  maintenanceActive: boolean;
  detailNeeded: boolean;
  lastSeenAt: string | null;
}

export type NetworkListTab = "clients" | "changes" | "audit" | "overview";

// Không chiếm hết kết nối khi người dùng mở một tòa trước lúc danh sách tải xong.
// Mỗi màn có hàng đợi riêng. Hủy tác vụ chưa chạy ngay khi rời màn.
export const FLEET_DETAIL_CONCURRENCY = 4;
export function createFleetDetailQueue() {
  const waiting = new Set<() => void>();
  const completed = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = 0;
  function publish() {
    for (const done of completed) done();
  }
  return async function read<T>(
    load: () => Promise<T>,
    signal?: AbortSignal,
    canGroup?: (value: T) => boolean,
  ): Promise<T> {
    checkAbort(signal);
    if (running < FLEET_DETAIL_CONCURRENCY) {
      running++;
    } else {
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          waiting.delete(start);
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        const start = () => {
          waiting.delete(start);
          signal?.removeEventListener("abort", abort);
          running++;
          resolve();
        };
        waiting.add(start);
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    let value: T;
    try {
      checkAbort(signal);
      value = await load();
    } finally {
      running--;
      waiting.values().next().value?.();
      if (!running) publish();
    }
    checkAbort(signal);
    if (!running || !canGroup?.(value)) return value;

    // Đã nhường kết nối cho lượt kế tiếp. Các kết quả đầu về sát nhau
    // được chuyển cho React Query cùng lúc, không đợi quá 28 ms vì tòa chậm.
    await new Promise<void>(resolve => {
      const done = () => {
        completed.delete(done);
        signal?.removeEventListener("abort", done);
        if (!completed.size) {
          clearTimeout(timer);
          timer = undefined;
        }
        resolve();
      };
      completed.add(done);
      signal?.addEventListener("abort", done, { once: true });
      if (completed.size >= FLEET_DETAIL_CONCURRENCY) publish();
      else timer ??= setTimeout(publish, 28);
    });
    checkAbort(signal);
    return value;
  };
}

function actionName(type: NetworkActionRequest["type"]): string {
  return type.toUpperCase();
}

const operationNames: Record<string, string> = {
  network_center_list_fleet_v1: "tải danh sách thiết bị",
  network_center_get_building_v1: "tải trạng thái mạng của tòa nhà",
  network_center_fleet_details_v1: "xem chi tiết trạng thái mạng của các tòa nhà",
  network_center_list_clients_v1: "tải thiết bị đang kết nối",
  network_center_list_commands_v1: "tải lịch sử thao tác",
  network_center_get_command_v1: "kiểm tra trạng thái yêu cầu",
  network_center_list_audit_v1: "tải lịch sử thay đổi",
  network_center_list_h196a_v1: "tải danh sách thiết bị H196A",
  network_center_list_aruba_v1: "tải danh sách thiết bị Aruba",
  network_center_ack_incident_v1: "xác nhận sự cố",
  network_center_create_maintenance_v1: "tạo lịch bảo trì",
  network_center_cancel_maintenance_v1: "hủy lịch bảo trì",
  network_center_request_snapshot_v1: "sao lưu cấu hình thiết bị",
  network_center_compare_snapshots_v1: "so sánh hai bản cấu hình",
  network_center_execute_action_v1: "thực hiện thao tác trên thiết bị",
  network_center_update_settings_v1: "lưu cài đặt mạng",
};
function operationName(rpcName: string) { return operationNames[rpcName] ?? "xử lý yêu cầu tại Trung tâm mạng"; }
function invalidResultMessage(rpcName: string) {
  return `Chưa nhận được kết quả hợp lệ cho ${operationName(rpcName)}. Tải lại trạng thái trước khi thử lại.`;
}
function unknownResultMessage(rpcName: string) {
  return `Chưa xác nhận được kết quả ${operationName(rpcName)}. Tải lại trạng thái để kiểm tra yêu cầu trước khi tiếp tục.`;
}

function denialMessage(
  rpcName: string,
  error: NonNullable<NetworkCenterRpcResult["error"]>,
): string {
  const stableError = `${error.message ?? ""} ${error.details ?? ""}`;
  if (stableError.includes("NETWORK_CENTER_READ_ONLY")) {
    return "Tòa nhà đang ở chế độ chỉ đọc; không thể thực thi thay đổi";
  }
  if (stableError.includes("NETWORK_CENTER_OFF")) {
    return "Network Center đang tắt cho tòa nhà này";
  }
  // Phiên bản cài đặt đã đổi: PT409 (HTTP 409) từ 20261116015253; 40001 là mã cũ.
  if (rpcName === "network_center_update_settings_v1" && (error.code === "PT409" || error.code === "40001")) {
    return "Cài đặt đã thay đổi; vui lòng tải lại trước khi lưu";
  }
  if (error.code === "42501") return `Bạn không có quyền ${operationName(rpcName)}.`;
  if (error.code === "PGRST301" || error.code === "PGRST302" || error.code === "PGRST303") {
    return "Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.";
  }
  return `Chưa thực hiện được ${operationName(rpcName)}. Kiểm tra trạng thái hiện tại trước khi thử lại.`;
}

export class SupabaseNetworkCenterRepository implements NetworkCenterRepository {
  constructor(private readonly rpc: NetworkCenterRpcCall = defaultNetworkCenterRpc) {}

  async listFleetSummary(signal?: AbortSignal): Promise<NetworkFleetRow[]> {
    // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_fleet)
    const fleet = await this.call(
      "network_center_list_fleet_v1",
      undefined,
      parseNetworkCenterFleet,
      signal,
    );
    // hermes-parity:end w2c-network-center
    const now = Date.now();
    return fleet.items.map((item) => ({
      ...mapNetworkCenterFleetItem(item, undefined, now),
      openIncidents: item.openIncidents,
      maintenanceActive: item.maintenanceActive,
      lastSeenAt: item.lastSeenAt,
      detailNeeded: fleetItemNeedsDetail(item),
    }));
  }

  async listFleet(): Promise<NetworkBuilding[]> {
    const fleet = await this.listFleetSummary();
    const enqueue = createFleetDetailQueue();
    return Promise.all(fleet.map(async (item): Promise<NetworkBuilding> => {
      if (!item.detailNeeded) return item;
      try {
        const detail = await enqueue(() => this.fetchBuildingDto(item.buildingId));
        return { ...mergeNetworkCenterBuilding(item, detail, [], [], [], []), arubaOnline: null };
      } catch (error) {
        // Lỗi chi tiết một tòa vẫn giữ được số liệu của danh sách chung.
        return {
          ...item,
          detailError: error instanceof Error
            ? error.message
            : "Không tải được chi tiết toà nhà",
        };
      }
    }));
  }

  async getBuilding(
    buildingId: string,
    fallback?: NetworkBuilding,
  ): Promise<NetworkBuilding | null> {
    const normalizedBuildingId = buildingId.trim().toLowerCase();
    let base = fallback;
    if (!base) {
      const fleet = await this.listFleetSummary();
      base = fleet.find((item) => item.buildingId === normalizedBuildingId);
    }
    if (!base) return null;

    const [detail, clients, commands, audit] = await Promise.all([
      this.fetchBuildingDto(normalizedBuildingId),
      this.listTab(base, "clients"),
      this.listTab(base, "changes"),
      this.listTab(base, "audit"),
    ]);
    return {
      ...mergeNetworkCenterBuilding(base, detail, [], [], [], []),
      clients: clients.clients,
      jobs: commands.jobs,
      audit: audit.audit,
    };
  }

  async listTab(
    building: NetworkBuilding,
    tab: NetworkListTab,
    signal?: AbortSignal,
  ): Promise<Pick<NetworkBuilding, "clients" | "jobs" | "audit">> {
    const normalizedBuildingId = building.buildingId.trim().toLowerCase();
    if (tab === "clients") {
      // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_clients)
      const clients = await this.call(
        "network_center_list_clients_v1",
        {
          p_building_id: normalizedBuildingId,
          p_before_seen_at: null,
          p_before_id: null,
          p_limit: NETWORK_CENTER_PAGE_SIZE,
        },
        parseNetworkCenterClientPage,
        signal,
      );
      // hermes-parity:end w2c-network-center
      return mapNetworkCenterLists(building, clients.items, [], []);
    }
    if (tab === "changes") {
      // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_commands)
      const commands = await this.call(
        "network_center_list_commands_v1",
        {
          p_building_id: normalizedBuildingId,
          p_before_created_at: null,
          p_before_id: null,
          p_limit: NETWORK_CENTER_PAGE_SIZE,
        },
        parseNetworkCenterCommandPage,
        signal,
      );
      // hermes-parity:end w2c-network-center
      return mapNetworkCenterLists(building, [], commands.items, []);
    }
    // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_audit)
    const audit = await this.call(
      "network_center_list_audit_v1",
      {
        p_building_id: normalizedBuildingId,
        p_before_occurred_at: null,
        p_before_id: null,
        p_limit: tab === "overview" ? 5 : NETWORK_CENTER_PAGE_SIZE,
      },
      parseNetworkCenterAuditPage,
      signal,
    );
    // hermes-parity:end w2c-network-center
    return mapNetworkCenterLists(building, [], [], audit.items);
  }

  async listH196aPage(
    buildingId: string,
    cursor: H196aPageCursor | null = null,
    limit = NETWORK_CENTER_H196A_PAGE_SIZE,
    signal?: AbortSignal,
  ): Promise<H196aPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > NETWORK_CENTER_H196A_MAX_PAGE_SIZE) {
      throw new NetworkCenterRepositoryError(
        `Kích thước trang H196A phải từ 1 đến ${NETWORK_CENTER_H196A_MAX_PAGE_SIZE}`,
      );
    }
    const normalizedBuildingId = buildingId.trim().toLowerCase();
    // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_h196a)
    const page = await this.call(
      "network_center_list_h196a_v1",
      {
        p_building_id: normalizedBuildingId,
        p_after_sort_order: cursor?.sortOrder ?? null,
        p_after_id: cursor?.id ?? null,
        p_limit: limit,
      },
      parseNetworkCenterH196aPage,
      signal,
    );
    // hermes-parity:end w2c-network-center
    return mapNetworkCenterH196aPage(page);
  }

  async listArubaPage(
    buildingId: string,
    cursor: ArubaPageCursor | null = null,
    limit = NETWORK_CENTER_ARUBA_PAGE_SIZE,
    signal?: AbortSignal,
  ): Promise<ArubaPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > NETWORK_CENTER_ARUBA_MAX_PAGE_SIZE) {
      throw new NetworkCenterRepositoryError(
        `Kích thước trang Aruba phải từ 1 đến ${NETWORK_CENTER_ARUBA_MAX_PAGE_SIZE}`,
      );
    }
    const normalizedBuildingId = buildingId.trim().toLowerCase();
    // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_aruba)
    const page = await this.call(
      "network_center_list_aruba_v1",
      {
        p_building_id: normalizedBuildingId,
        p_after_sort_order: cursor?.sortOrder ?? null,
        p_after_id: cursor?.id ?? null,
        p_limit: limit,
      },
      parseNetworkCenterArubaPage,
      signal,
    );
    // hermes-parity:end w2c-network-center
    return mapNetworkCenterArubaPage(page);
  }

  async acknowledgeIncident(
    _buildingId: string,
    incidentId: string,
    _actor: NetworkActor,
    idempotencyKey?: string,
  ): Promise<void> {
    await this.call(
      "network_center_ack_incident_v1",
      { p_incident_id: incidentId, p_request_id: requestId(idempotencyKey) },
      parseNetworkCenterAcknowledgementResult,
    );
  }

  async createMaintenance(
    buildingId: string,
    input: MaintenanceInput,
    _actor: NetworkActor,
    idempotencyKey?: string,
  ): Promise<MaintenanceWindow> {
    const result = await this.call(
      "network_center_create_maintenance_v1",
      {
        p_building_id: buildingId,
        p_duration_minutes: input.durationMinutes,
        p_reason: input.reason,
        p_request_id: requestId(idempotencyKey),
      },
      parseNetworkCenterMaintenanceResult,
    );
    return {
      id: result.id,
      reason: result.reason,
      startsAt: result.startsAt,
      endsAt: result.endsAt,
      durationMinutes: Math.max(
        0,
        Math.round((Date.parse(result.endsAt) - Date.parse(result.startsAt)) / 60_000),
      ),
    };
  }

  async cancelMaintenance(
    buildingId: string,
    maintenanceId: string,
    _actor: NetworkActor,
    idempotencyKey?: string,
  ): Promise<void> {
    await this.call(
      "network_center_cancel_maintenance_v1",
      {
        p_building_id: buildingId,
        p_maintenance_id: maintenanceId,
        p_request_id: requestId(idempotencyKey),
      },
      parseNetworkCenterCancellationResult,
    );
  }

  async captureConfiguration(
    buildingId: string,
    label: string,
    _actor: NetworkActor,
    idempotencyKey?: string,
    expectedRouterId?: string,
  ): Promise<void> {
    const { router } = await this.requireWritableRouter(buildingId, expectedRouterId);
    await this.call(
      "network_center_request_snapshot_v1",
      {
        p_device_id: router.id,
        p_label: label,
        p_request_id: requestId(idempotencyKey),
      },
      parseNetworkCenterSnapshotRequestResult,
    );
  }

  async compareRevisions(
    buildingId: string,
    fromRevisionId: string,
    toRevisionId: string,
  ): Promise<ConfigDiff> {
    // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_config_diff)
    return this.call(
      "network_center_compare_snapshots_v1",
      {
        p_building_id: buildingId,
        p_from_snapshot_id: fromRevisionId,
        p_to_snapshot_id: toRevisionId,
      },
      parseNetworkCenterDiff,
    );
    // hermes-parity:end w2c-network-center
  }

  async executeAction(
    buildingId: string,
    request: NetworkActionRequest,
    actor: NetworkActor,
    idempotencyKey?: string,
    expectedRouterId?: string,
  ): Promise<NetworkJob> {
    const { building, router } = await this.requireWritableRouter(buildingId, expectedRouterId);
    if (building.settings?.changesPaused) {
      throw new NetworkCenterRepositoryError("Tòa nhà đang tạm dừng thay đổi.", { code: "CHANGES_PAUSED" });
    }
    if (request.type === "cycle_access_port") {
      const raw = building.interfaces.find(item => item.id === request.fields.interfaceId);
      const port = raw && mapInterface(raw);
      if (!port || !isAccessPort(port) || port.status !== "up") {
        throw new NetworkCenterRepositoryError("Cổng không còn sẵn sàng để tắt/bật. Tải lại trạng thái trước khi tiếp tục.", { code: "PORT_CHANGED" });
      }
    }
    const rpcName = "network_center_execute_action_v1";
    const args = {
        p_device_id: router.id,
        p_action_type: actionName(request.type),
        p_reason: request.reason,
        p_parameters: request.fields,
        p_confirmation: request.confirmation ?? null,
        p_request_id: requestId(idempotencyKey),
    };
    let response: NetworkCenterRpcResult;
    try {
      response = await this.rpc(rpcName, args);
    } catch {
      throw new NetworkCenterRepositoryError(unknownResultMessage(rpcName), {
        rpcName,
      });
    }
    if (response.error) {
      const duplicate = duplicateDetails(response.error);
      if (duplicate) {
        return this.readSubmittedCommand(buildingId, duplicate.commandId);
      }
      throw new NetworkCenterRepositoryError(denialMessage(rpcName, response.error), {
        rpcName,
        code: response.error.code,
      });
    }
    let result;
    try {
      result = parseNetworkCenterExecuteResult(response.data);
      const target = result.target.buildingId;
      if (typeof target !== "string" || target.toLowerCase() !== buildingId.trim().toLowerCase()) {
        throw new Error("Command target mismatch");
      }
    } catch {
      throw new NetworkCenterRepositoryError(invalidResultMessage(rpcName), {
        rpcName,
      });
    }
    try {
      const job = await this.readSubmittedCommand(buildingId, result.commandId);
      // Chỉ dùng lại một lần đọc đã xác minh. Lệnh trùng, mất phản hồi hay
      // P0002 vẫn phải đối chiếu ngay khi hộp thao tác chuyển sang theo dõi.
      return { ...job, commandReadAt: Date.now() };
    } catch (error) {
      if (error instanceof NetworkCenterRepositoryError && error.code === "P0002") {
        return mapNetworkCenterExecuteResult({
          buildingId: building.buildingId,
          buildingName: building.buildingName,
          router: { identity: router.identity?.trim() || "MikroTik" },
        }, result, actor);
      }
      throw error;
    }
  }

  private async readSubmittedCommand(buildingId: string, commandId: string) {
    try {
      return await this.getCommand(buildingId, { commandId });
    } catch (error) {
      // Đã có mã lệnh kể cả khi không đọc được trạng thái. Không để lỗi đọc
      // xóa khóa chống gửi trùng của thao tác trước đó.
      throw new NetworkCenterRepositoryError("Đã có mã lệnh nhưng chưa đọc được trạng thái. Bấm Làm mới để kiểm tra lại.", {
        rpcName: "network_center_get_command_v1",
        code: error instanceof NetworkCenterRepositoryError ? error.code : undefined,
        commandId,
      });
    }
  }

  async getCommand(
    buildingId: string,
    lookup: { commandId?: string | null; requestId?: string | null },
    signal?: AbortSignal,
  ): Promise<NetworkJob> {
    const normalizedBuildingId = buildingId.trim().toLowerCase();
    const commandId = lookup.commandId?.trim().toLowerCase() || null;
    const exactRequestId = lookup.requestId?.trim().toLowerCase() || null;
    if (!UUID_PATTERN.test(normalizedBuildingId)
      || Boolean(commandId) === Boolean(exactRequestId)
      || (commandId !== null && !UUID_PATTERN.test(commandId))
      || (exactRequestId !== null && !UUID_PATTERN.test(exactRequestId))) {
      throw new NetworkCenterRepositoryError("Thông tin yêu cầu chưa hợp lệ. Tải lại trạng thái thiết bị để tiếp tục.");
    }
    const command = await this.call(
      "network_center_get_command_v1",
      {
        p_building_id: normalizedBuildingId,
        p_command_id: commandId,
        p_request_id: exactRequestId,
      },
      parseNetworkCenterCommand,
      signal,
    );
    const target = command.target.buildingId;
    if (typeof target !== "string" || target.toLowerCase() !== normalizedBuildingId
      || (commandId && command.id.toLowerCase() !== commandId)
      || (exactRequestId && command.requestId != null && command.requestId.toLowerCase() !== exactRequestId)) {
      throw new NetworkCenterRepositoryError(invalidResultMessage("network_center_get_command_v1"), {
        rpcName: "network_center_get_command_v1", code: "COMMAND_MISMATCH",
      });
    }
    return mapNetworkCenterCommand(command);
  }

  async updateSettings(
    buildingId: string,
    settings: Partial<NetworkSettings>,
    _actor: NetworkActor,
    idempotencyKey?: string,
    expectedVersion?: number,
  ): Promise<void> {
    if (!Number.isInteger(expectedVersion) || (expectedVersion ?? 0) < 1) {
      throw new NetworkCenterRepositoryError("Thông tin yêu cầu chưa hợp lệ. Tải lại cài đặt trước khi lưu.");
    }
    await this.call(
      "network_center_update_settings_v1",
      {
        p_building_id: buildingId,
        p_settings: settings,
        p_expected_version: expectedVersion,
        p_request_id: requestId(idempotencyKey),
      },
      parseNetworkCenterSettingsResult,
    );
  }

  async fetchFleetDetails(buildingIds: string[], signal: AbortSignal) {
    const ids = buildingIds.map(id => id.trim().toLowerCase());
    if (!ids.length || ids.length > NETWORK_CENTER_FLEET_BATCH_SIZE || new Set(ids).size !== ids.length) {
      throw new NetworkCenterRepositoryError("Danh sách tòa nhà không hợp lệ.");
    }
    return this.call("network_center_fleet_details_v1", { p_building_ids: ids },
      value => parseNetworkFleetDetails(value, ids), signal);
  }

  async fetchBuildingDto(buildingId: string, signal?: AbortSignal): Promise<NetworkCenterBuildingDto> {
    const normalizedBuildingId = buildingId.trim().toLowerCase();
    // hermes-parity:begin w2c-network-center — Hermes gọi thẳng RPC này (hermes_w2c_read_v1: network_building/ports/backups)
    const detail = await this.call(
      "network_center_get_building_v1",
      { p_building_id: normalizedBuildingId },
      parseNetworkCenterBuilding,
      signal,
    );
    // hermes-parity:end w2c-network-center
    if (detail.buildingId.toLowerCase() !== normalizedBuildingId) {
      throw new NetworkCenterRepositoryError("Dữ liệu mạng không khớp tòa nhà đang chọn.");
    }
    return detail;
  }

  private async requireWritableRouter(buildingId: string, expectedRouterId?: string) {
    // get_building kiểm tra quyền theo tòa. Luôn đọc mới trước khi ghi, rồi
    // đối chiếu thiết bị đang hiển thị mà không phải đọc lại toàn bộ danh sách.
    let building: NetworkCenterBuildingDto;
    try {
      building = await this.fetchBuildingDto(buildingId);
    } catch (error) {
      if (error instanceof NetworkCenterRepositoryError && error.code) throw error;
      throw new NetworkCenterRepositoryError("Chưa kiểm tra được thiết bị nên chưa gửi yêu cầu. Hãy tải lại và thử lại.", {
        rpcName: "network_center_get_building_v1", code: "PREFLIGHT_UNAVAILABLE",
      });
    }
    const router = building.router;
    if (building.rolloutState !== "EXECUTE") {
      throw new NetworkCenterRepositoryError("Tòa nhà chưa cho phép thực thi thay đổi.", { code: "42501" });
    }
    if (!router?.id || !["ONLINE", "OFFLINE"].includes(router.lifecycleStatus)) {
      throw new NetworkCenterRepositoryError("MikroTik chưa được kết nối để thực thi thao tác", { code: "ROUTER_UNAVAILABLE" });
    }
    if (expectedRouterId && router.id.toLowerCase() !== expectedRouterId.toLowerCase()) {
      throw new NetworkCenterRepositoryError("Router đã thay đổi. Tải lại và kiểm tra thiết bị trước khi tiếp tục.", { code: "ROUTER_CHANGED" });
    }
    return { building, router };
  }

  private async call<T>(
    rpcName: string,
    args: Record<string, unknown> | undefined,
    parse: (value: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    let response: NetworkCenterRpcResult;
    try {
      checkAbort(signal);
      response = await this.rpc(rpcName, args, signal);
      checkAbort(signal);
    } catch {
      checkAbort(signal);
      throw new NetworkCenterRepositoryError(unknownResultMessage(rpcName), {
        rpcName,
      });
    }
    if (response.error) {
      throw new NetworkCenterRepositoryError(denialMessage(rpcName, response.error), {
        rpcName,
        code: response.error.code,
      });
    }
    if (response.data === null || response.data === undefined) {
      throw new NetworkCenterRepositoryError(invalidResultMessage(rpcName), {
        rpcName,
      });
    }
    try {
      return parse(response.data);
    } catch {
      throw new NetworkCenterRepositoryError(invalidResultMessage(rpcName), {
        rpcName,
      });
    }
  }
}

export const supabaseNetworkCenterRepository = new SupabaseNetworkCenterRepository();
