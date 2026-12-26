import { hashKey, type QueryClient } from "@tanstack/react-query";

import { networkCenterQueryKeys } from "@/lib/network-center/queryKeys";
import {
  NETWORK_CENTER_REALTIME_TABLES,
  type NetworkCenterRealtimeTable,
  resolveNetworkCenterRealtimeTarget,
} from "@/lib/network-center/runtime";
import { NETWORK_CENTER_REFRESH_MS, scheduleNetworkCenterRefresh } from "@/lib/network-center/refreshPolicy";
import { subscribeResilient } from "@/lib/realtime/subscribeResilient";

// Repository cũng bọc lỗi kết nối bằng NetworkCenterRepositoryError,
// thường không có mã. Không lặp lại lượt đọc bị từ chối theo lịch.
const TEMPORARY_ERRORS = new Set(["PGRST000", "PGRST001", "PGRST002", "PGRST003", "57014"]);
function canRecoverRead(error: Error | null) {
  const code = error && "code" in error ? error.code : null;
  return !code || (typeof code === "string" && TEMPORARY_ERRORS.has(code));
}

/** Thứ kênh cần đọc LÚC NHẢ — đổi theo màn mà không phải dựng lại kênh. */
export interface NetworkCenterRealtimeContext {
  /** Toà đang chọn, đã chuẩn hoá (rỗng = chưa chọn). */
  selectedBuildingId: string;
  fleetKey: readonly unknown[];
  organizationIdOf: (buildingId: string) => string;
}

export interface NetworkCenterRealtimeOptions {
  actorId: string;
  queryClient: QueryClient;
  getContext: () => NetworkCenterRealtimeContext;
}

/**
 * Một lịch cho danh sách và mục đang mở. Realtime chỉ ghi nhận bảng nào
 * thay đổi ở từng tòa. Không giữ payload, không hẹn lại theo mỗi sự kiện.
 * Đọc ngữ cảnh lúc làm mới để chuyển tòa vẫn giữ kênh và việc đang chờ.
 */
export function subscribeNetworkCenterRealtime(options: NetworkCenterRealtimeOptions): () => void {
  const { actorId, queryClient, getContext } = options;
  let invalidateFleet = false;
  const pending = new Map<string, Set<NetworkCenterRealtimeTable>>();

  const flush = (reason: "tick" | "recover" | "dispose") => {
    if (reason === "dispose" && !invalidateFleet) return;
    const context = getContext();
    const fleetHash = hashKey(context.fleetKey);
    const buildingHash = (id: string) =>
      hashKey(networkCenterQueryKeys.building(actorId, context.organizationIdOf(id), id));
    const selected = context.selectedBuildingId && buildingHash(context.selectedBuildingId);
    const targets = new Map<string, Set<NetworkCenterRealtimeTable>>();
    for (const [buildingId, tables] of pending) {
      targets.set(buildingHash(buildingId), tables);
    }
    invalidateFleet = false;
    pending.clear();
    void queryClient.invalidateQueries({
      queryKey: networkCenterQueryKeys.user(actorId),
      refetchType: reason === "dispose" ? "none" : "active",
      predicate: (query) => {
        const { queryKey } = query;
        // Một sự kiện mới hay việc nối lại kênh không cấp lại quyền.
        // Nút Thử lại và Làm mới chủ động vẫn hoạt động độc lập.
        if (query.state.status === "error" && !canRecoverRead(query.state.error)) return false;
        if (queryKey[2] === "fleet") return hashKey(queryKey) === fleetHash;
        if (queryKey[3] === "camera-alerts") {
          return reason !== "dispose" && queryKey[4] === "production" && query.isActive()
            && (queryKey[5] === "settings" || queryKey[5] === "deliveries");
        }
        if (queryKey[3] !== "building") return false;
        // Camera có lịch riêng. Nối lại sau mất kênh phải bù cả các
        // thay đổi không suy ra được từ danh sách (cổng WAN, ACK...).
        if (queryKey[5] === "camera" || queryKey[5] === "camera-shares") return false;
        if (reason === "recover") return true;
        const key = hashKey(queryKey.slice(0, 5));
        if (reason === "tick" && queryKey[5] !== "intent" && query.isActive()) {
          if (query.state.status === "error" || key === selected) return true;
        }
        const tables = targets.get(key);
        if (!tables) return false;
        if (queryKey.length === 5 || queryKey[5] === "fleet-detail") return true;
        const devices = tables.has("network_device_current");
        const commands = tables.has("network_command_events");
        if (queryKey[5] === "intent") return commands;
        if (queryKey[5] === "aruba" || queryKey[5] === "h196a") return devices;
        if (queryKey[5] !== "tab") return false;
        if (queryKey[6] === "clients") return devices;
        if (queryKey[6] === "changes") return commands;
        return (queryKey[6] === "overview" || queryKey[6] === "audit")
          && (commands || tables.has("network_incidents"));
      },
    }, { cancelRefetch: false }).catch(() => { /* lỗi refetch nằm ở state từng query */ });
  };

  const tick = () => flush("tick");
  let cancelSchedule = scheduleNetworkCenterRefresh(tick);

  const stop = subscribeResilient({
    id: "network-center",
    topic: `network-center-${actorId}`,
    label: "network-center",
    hiddenThresholdMs: NETWORK_CENTER_REFRESH_MS,
    bind: (channel) => {
      let ch = channel;
      for (const table of NETWORK_CENTER_REALTIME_TABLES) {
        ch = ch.on(
          "postgres_changes",
          { event: "*", schema: "public", table },
          (payload) => {
            const target = resolveNetworkCenterRealtimeTarget(
              table,
              payload,
              getContext().selectedBuildingId || undefined,
            );
            invalidateFleet ||= target.invalidateFleet;
            for (const buildingId of target.buildingIds) {
              const tables = pending.get(buildingId) ?? new Set<NetworkCenterRealtimeTable>();
              tables.add(table);
              pending.set(buildingId, tables);
            }
          },
        );
      }
      return ch;
    },
    onResync: () => {
      // Nối lại đã bù cả lượt còn chờ trong lúc tab bị ẩn.
      cancelSchedule();
      flush("recover");
      cancelSchedule = scheduleNetworkCenterRefresh(tick);
    },
  });

  return () => {
    cancelSchedule();
    stop();
    flush("dispose");
  };
}
