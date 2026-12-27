// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useNetworkCenter } from "@/hooks/network-center/useNetworkCenter";
import type { NetworkCenterBuildingDto, NetworkCenterFleetItemDto } from "@/lib/network-center/dto";
import { createIntentRegistry } from "@/lib/network-center/intentRegistry";
import { networkCenterQueryKeys } from "@/lib/network-center/queryKeys";
import {
  NETWORK_CENTER_REFRESH_MS as INTERVAL,
  NETWORK_CENTER_REFRESH_OFFSET_MS as OFFSET,
} from "@/lib/network-center/refreshPolicy";
import {
  type NetworkCenterRpcResult,
} from "@/lib/network-center/supabaseRepository";

// Giữ nguyên bộ nhớ đệm, observer, lịch tải và bộ chuyển dữ liệu thật.
// Chỉ đầu cuối RPC, phiên đăng nhập và kênh realtime là mô phỏng.
const fixture = vi.hoisted(() => ({
  user: { id: "actor-a" },
  buildings: [] as { id: string; name: string; organization_id: string }[],
  permissions: { network_center: { view: true as boolean | { org_wide: boolean; building_ids: string[] }, execute: { org_wide: false, building_ids: [] as string[] } } },
  handleRequest: vi.fn<(name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<NetworkCenterRpcResult>>(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: fixture.user }) }));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => ({ data: null }) }));
vi.mock("@/hooks/useBuildings", () => ({ useBuildings: () => ({ data: fixture.buildings }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: fixture.permissions }) }));
vi.mock("@/lib/network-center/runtime", async (original) => ({
  ...await original<typeof import("@/lib/network-center/runtime")>(),
  NETWORK_CENTER_RUNTIME_MODE: "production",
  NETWORK_CENTER_RUNTIME_ENABLED: true,
}));
vi.mock("@/lib/realtime/subscribeResilient", () => ({ subscribeResilient: () => () => undefined }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (name: string, args = {}) => ({
      abortSignal: (signal: AbortSignal) => fixture.handleRequest(name, args, signal),
      then: (resolve: (value: NetworkCenterRpcResult) => unknown, reject: (error: unknown) => unknown) =>
        fixture.handleRequest(name, args, new AbortController().signal).then(resolve, reject),
    }),
  },
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FLEET = "network_center_list_fleet_v1";
const BATCH = "network_center_fleet_details_v1";
const BUILDING = "network_center_get_building_v1";
const ARUBA = "network_center_list_aruba_v1";
const H196A = "network_center_list_h196a_v1";
const AUDIT = "network_center_list_audit_v1";
const CLIENTS = "network_center_list_clients_v1";
const COMMANDS = "network_center_list_commands_v1";
const COMMAND = "network_center_get_command_v1";
const EXECUTE = "network_center_execute_action_v1";
const reply = (data: unknown): NetworkCenterRpcResult => ({ data, error: null });
const denied = () => ({ data: null, error: { code: "42501", message: "private detail" } });
const calls = (name: string) => fixture.handleRequest.mock.calls.filter(([rpc]) => rpc === name);
const batchIds = () => calls(BATCH).map(([, args]) => args.p_building_ids as string[]);
const initialBatch = () => {
  expect(batchIds()).toEqual([rows.map(site => site.buildingId)]);
  expect(calls(BUILDING)).toHaveLength(0);
};
const fleetKey = networkCenterQueryKeys.fleet("actor-a", ["org-a"]);
const startClock = () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-10-21T08:00:00Z") + OFFSET);
};
const advance = (milliseconds: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(milliseconds);
});

function commandDto(status: string) {
  return {
    id: id(302), actionType: "FLUSH_DNS_CACHE", reason: "Thử", parameters: {},
    target: { buildingId: id(1) }, requestedBy: id(17), status,
    attemptCount: 1, result: null, rollback: null, reconciliationState: "NONE",
    createdAt: "2026-01-01T12:00:00Z", startedAt: null, finishedAt: null,
  };
}

function row(n: number): NetworkCenterFleetItemDto {
  return {
    buildingId: id(n), buildingName: `Tòa ${n}`, rolloutState: "EXECUTE", roomsCount: 10,
    routerId: id(100 + n), routerIdentity: "MT", routerModel: "MikroTik",
    targetFirmware: null, lifecycleStatus: "ONLINE", reachable: true, healthStatus: "HEALTHY",
    lastSeenAt: null, routerosVersion: "7.1", cpuPercent: 2, memoryUsedBytes: null,
    memoryTotalBytes: null, pppoeState: null, connectionCount: 3, arubaCount: 3, openIncidents: 0,
    activeClients: 5, lastBackupAt: null, uptimePercent: null, mttrSeconds: null, maintenanceActive: false,
  };
}

function detail(site: NetworkCenterFleetItemDto): NetworkCenterBuildingDto {
  return {
    buildingId: site.buildingId, buildingName: site.buildingName, roomsCount: site.roomsCount,
    rolloutState: site.rolloutState, router: site.routerId ? {
      id: site.routerId, identity: site.routerIdentity, model: site.routerModel, externalKey: "primary",
      firmware: site.routerosVersion, targetFirmware: site.targetFirmware ?? "7.2",
      lifecycleStatus: site.lifecycleStatus ?? "UNPROVISIONED",
      reachable: site.reachable, healthStatus: site.healthStatus, lastSeenAt: site.lastSeenAt,
      cpuPercent: site.cpuPercent, memoryUsedBytes: site.memoryUsedBytes, memoryTotalBytes: site.memoryTotalBytes,
      diskUsedBytes: null, diskTotalBytes: null,
      temperatureC: null, voltageV: null, pppoeState: null, connectionCount: 3,
    } : null,
    interfaces: [], incidents: [], maintenance: null, revisions: [],
    settings: {
      pollingSeconds: 60, backupHour: "03:00", alertSensitivity: "standard",
      dependencyGrouping: true, changesPaused: false, version: 1,
    },
  };
}

function devicePage(next: boolean, h196a: boolean) {
  const items = (next ? [3] : [1, 2]).map((n) => ({
    id: id(200 + n), name: `AP ${n}`, externalKey: `ap-${n}`, lifecycleStatus: "ONLINE",
    reachable: true, model: null, healthStatus: h196a ? "ONLINE" : "HEALTHY",
    address: null, lastSeenAt: null, bridgePort: null, arpStatus: null, bridgeAgeingSeconds: null,
    lastFrameAt: null, evidenceSources: null, healthReason: "ONLINE", absentPolls: 0,
  }));
  return reply({ items, total: 3, nextCursor: next ? null : { sortOrder: 2, id: id(202) } });
}

let rows: NetworkCenterFleetItemDto[];
let client: QueryClient;
async function read(name: string, args: Record<string, unknown>): Promise<NetworkCenterRpcResult> {
  if (name === FLEET) return reply({ items: rows });
  if (name === BATCH) return reply({ items: (args.p_building_ids as string[]).map(id => {
    const { revisions: _, settings: __, ...item } = detail(rows.find(site => site.buildingId === id)!);
    return item;
  }).reverse() });
  if (name === BUILDING) return reply(detail(rows.find((item) => item.buildingId === args.p_building_id)!));
  if (name === ARUBA || name === H196A) return devicePage(Boolean(args.p_after_id), name === H196A);
  if ([CLIENTS, COMMANDS, AUDIT].includes(name)) return reply({ items: [], nextCursor: null });
  throw new Error("Unexpected RPC");
}

type Route = { building?: string; tab?: Parameters<typeof useNetworkCenter>[1]; visible?: ReadonlySet<string> | null };
function mount(route: Route) {
  return renderHook(({ building, tab, visible }: Route) => useNetworkCenter(building, tab, visible), {
    initialProps: route,
    wrapper: ({ children }: { children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });
  fixture.user = { id: "actor-a" };
  fixture.permissions = { network_center: { view: true, execute: { org_wide: false, building_ids: [id(1)] } } };
  rows = Array.from({ length: 12 }, (_, i) => row(i + 1));
  fixture.buildings = rows.map((item) => ({ id: item.buildingId, name: item.buildingName, organization_id: "org-a" }));
  fixture.handleRequest.mockReset().mockImplementation(read);
});
afterEach(() => {
  cleanup();
  client.clear();
  localStorage.clear();
  vi.useRealTimers();
});

describe("Trung tâm mạng với QueryClient thật", () => {
  it("24 tòa chỉ gọi danh sách và một lô chi tiết, không dùng bản gọn thay cấu hình khi vào tòa", async () => {
    rows = Array.from({ length: 24 }, (_, i) => row(i + 1));
    fixture.buildings = rows.map(site => ({ id: site.buildingId, name: site.buildingName, organization_id: "org-a" }));
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[23]?.router.firmwareComparable).toBe(true));
    expect(fixture.handleRequest.mock.calls.map(([name]) => name)).toEqual([FLEET, BATCH]);
    expect(calls(BATCH)[0][1].p_building_ids).toEqual(rows.map(site => site.buildingId));
    expect(result.current.fleet[5].router.id).toBe(id(106));
    expect(result.current.fleet[5].settings).toBeNull();
    rerender({ building: id(6), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.settings).toBeTruthy());
    expect(calls(BUILDING).map(([, args]) => args.p_building_id)).toEqual([id(6)]);
    rerender({});
    await waitFor(() => expect(result.current.fleet[5].router.firmwareComparable).toBe(true));
    expect(calls(BATCH)).toHaveLength(1);
  });

  it("mở nhiều tòa rồi làm mới bảng vẫn chỉ dùng một lô, bản gọn mới không hồi sinh quyền cũ", async () => {
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    for (const n of [1, 3, 6]) {
      rerender({ building: id(n), tab: "settings" });
      await waitFor(() => expect(result.current.selectedBuilding?.settings).toBeTruthy());
      rerender({});
      await waitFor(() => expect(result.current.fleet[11].router.firmwareComparable).toBe(true));
    }
    expect(calls(BATCH)).toHaveLength(1);
    const count = fixture.handleRequest.mock.calls.length;
    fixture.handleRequest.mockImplementation(async (name, args) => {
      const response = await read(name, args);
      if (name === BATCH) {
        const items = (response.data as { items: NetworkCenterBuildingDto[] }).items;
        items.find(site => site.buildingId === id(1))!.rolloutState = "OFF";
      }
      if (name === BUILDING) return reply({ ...detail(rows[0]), rolloutState: "OFF" });
      return response;
    });
    await act(async () => { await result.current.refreshAll(); });
    await waitFor(() => expect(result.current.availableBuildings[0].rolloutState).toBe("OFF"));
    expect(fixture.handleRequest.mock.calls.slice(count).map(([name]) => name).sort()).toEqual([BATCH, FLEET].sort());
    rerender({ building: id(1), tab: "settings" });
    expect(result.current.selectedBuilding?.rolloutState).not.toBe("EXECUTE");
    await waitFor(() => expect(result.current.selectedBuilding?.rolloutState).toBe("OFF"));
    expect(calls(BUILDING)).toHaveLength(4);
  });

  it("lô cũ về sau khi mất kết nối chỉ lấy lại đúng dòng thay đổi, không lật về trực tuyến", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const seen: string[] = [];
    fixture.handleRequest.mockImplementation(async (name, args) => {
      const response = await read(name, args);
      if (name === BATCH && calls(BATCH).length === 1) await gate;
      return response;
    });
    const { result } = mount({});
    await waitFor(() => expect(calls(BATCH)).toHaveLength(1));
    rows[2] = { ...rows[2], lifecycleStatus: "OFFLINE" };
    rows[6] = { ...rows[6], activeClients: 144 };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleet[2]?.health).toBe("offline"));
    release();
    await waitFor(() => {
      seen.push(result.current.fleet[2].health);
      expect(result.current.isRefreshing).toBe(false);
    });
    expect(seen).not.toContain("online");
    expect(result.current.fleet[2].health).toBe("offline");
    expect(batchIds().slice(1)).toEqual([[id(3)]]);
    expect(calls(BUILDING)).toHaveLength(0);
  });

  it("làm mới khi mọi tòa đổi CPU cùng lúc chỉ đọc một lô nếu kết quả đã khớp", async () => {
    rows = Array.from({ length: 24 }, (_, i) => row(i + 1));
    fixture.buildings = rows.map(site => ({ id: site.buildingId, name: site.buildingName, organization_id: "org-a" }));
    const { result } = mount({});
    await waitFor(() => expect(result.current.fleet[23]?.router.firmwareComparable).toBe(true));
    initialBatch();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      const response = await read(name, args);
      if (name === BATCH) await gate;
      return response;
    });
    rows = rows.map(site => ({ ...site, cpuPercent: 51, routerosVersion: "7.4" }));
    let refreshed!: Promise<void>;
    act(() => { refreshed = result.current.refreshAll(); });
    await waitFor(() => expect(result.current.fleetQuery.data?.[23].router.cpuPercent).toBe(51));
    release();
    await act(async () => { await refreshed; });
    await waitFor(() => expect(result.current.fleet[23].router.firmware).toBe("7.4"));
    expect(calls(BATCH)).toHaveLength(2);
    expect(calls(BUILDING)).toHaveLength(0);
  });

  it("lô cũ không được ghi đè phiên bản mới dù tòa vẫn trực tuyến", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      const response = await read(name, args);
      if (name === BATCH && calls(BATCH).length === 1) await gate;
      return response;
    });
    const { result } = mount({});
    await waitFor(() => expect(calls(BATCH)).toHaveLength(1));
    rows[2] = { ...rows[2], routerosVersion: "7.3" };
    rows[6] = { ...rows[6], activeClients: 144 };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleet[2]?.router.firmware).toBe("7.3"));
    release();
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.fleet[2].router.firmware).toBe("7.3");
    expect(batchIds().slice(1)).toEqual([[id(3)]]);
  });

  it.each(["overflow", "PGRST303"])("không dùng lại chi tiết cũ khi lô mới trả %s", async kind => {
    const { result, rerender } = mount({ building: id(1), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.settings).toBeTruthy());
    rerender({});
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING) return reply({ ...detail(rows[0]), rolloutState: "READ_ONLY" });
      if (name !== BATCH) return read(name, args);
      if (kind === "PGRST303") return { data: null, error: { code: kind, message: "no access" } };
      return reply({ items: rows.map(site => site.buildingId === id(1)
        ? { ...detail(site), overflow: { interfaces: true, incidents: false } } : detail(site)) });
    });
    await act(async () => { await result.current.refreshAll(); });
    await waitFor(() => expect(result.current.fleet[0]?.detailError).toBeTruthy());
    rerender({ building: id(1), tab: "settings" });
    expect(result.current.selectedBuilding?.rolloutState).not.toBe("EXECUTE");
    await waitFor(() => expect(result.current.selectedBuilding?.rolloutState).toBe("READ_ONLY"));
    expect(calls(BUILDING)).toHaveLength(2);
  });

  it("hết lỗi quyền trên bảng sau khi mở đầy đủ thành công", async () => {
    fixture.handleRequest.mockImplementation(async (name, args) => name === BATCH
      ? read(name, { p_building_ids: (args.p_building_ids as string[]).filter(site => site !== id(1)) })
      : read(name, args));
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[0]?.detailError).toContain("không có quyền"));
    rerender({ building: id(1), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.settings).toBeTruthy());
    rerender({});
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleet[0].detailError).toBeFalsy();
    expect(calls(BATCH)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it("không dùng quyền từ bảng khi chi tiết đang mở đã bị từ chối", async () => {
    fixture.handleRequest.mockImplementation(async (name, args) => name === BUILDING ? denied() : read(name, args));
    const { result } = mount({ building: id(1), tab: "settings" });
    await waitFor(() => expect(result.current.buildingQuery.isError).toBe(true));
    await expect(result.current.acknowledgeIncident(id(1), id(57))).rejects.toMatchObject({ code: "42501" });
    expect(calls("network_center_ack_incident_v1")).toHaveLength(0);
  });

  it("dòng thiếu quyền vẫn khóa ghi sau khi cuộn đi", async () => {
    fixture.handleRequest.mockImplementation(async (name, args) => name === BATCH
      ? read(name, { p_building_ids: (args.p_building_ids as string[]).filter(site => site !== id(1)) })
      : read(name, args));
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[0]?.detailError).toContain("không có quyền"));
    rerender({ visible: new Set([id(2), id(3)]) });
    await expect(result.current.acknowledgeIncident(id(1), id(57))).rejects.toMatchObject({ code: "42501" });
    expect(result.current.fleet[0]?.detailError).toContain("không có quyền");
    expect(calls("network_center_ack_incident_v1")).toHaveLength(0);
  });

  it("50 tòa chia theo thứ tự ưu tiên, mỗi lần tối đa 24 tòa", async () => {
    rows = Array.from({ length: 50 }, (_, i) => row(i + 1));
    fixture.buildings = rows.map(site => ({ id: site.buildingId, name: site.buildingName, organization_id: "org-a" }));
    rows[49].openIncidents = 2;
    rows[48].maintenanceActive = true;
    const { result } = mount({});
    await waitFor(() => expect(result.current.fleet[47]?.router.firmwareComparable).toBe(true));
    expect(batchIds().map(group => group.length)).toEqual([24, 24, 2]);
    expect(batchIds().flat()).toEqual([id(50), id(49), ...rows.slice(0, 48).map(site => site.buildingId)]);
    expect(calls(BUILDING)).toHaveLength(0);
  });

  it("cách ly dòng tràn giới hạn, không mở quyền từ dòng tốt trong cùng lô", async () => {
    fixture.handleRequest.mockImplementation(async (name, args) => name !== BATCH ? read(name, args)
      : reply({ items: [
          { ...detail(rows[0]), overflow: { interfaces: false, incidents: true } },
          { ...detail(rows[1]), rolloutState: "OFF" },
          detail(rows[2]),
        ] }));
    const { result } = mount({ visible: new Set([id(1), id(2), id(3)]) });
    await waitFor(() => expect(result.current.fleet[2]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleet[0].detailError).toContain("Không thể đọc đủ");
    expect(result.current.fleet[1].rolloutState).toBe("OFF");
    expect(result.current.availableBuildings[1].rolloutState).toBe("OFF");
    expect(calls(BUILDING)).toHaveLength(0);
    expect(calls(BATCH)).toHaveLength(1);
  });

  it.each([1, 99])("không ghép phản hồi lẫn tòa sai hoặc lặp mã %s", async wrong => {
    fixture.handleRequest.mockImplementation(async (name, args) => name !== BATCH ? read(name, args)
      : reply({ items: [detail(row(1)), detail(row(wrong))] }));
    const { result } = mount({ visible: new Set([id(1), id(2)]) });
    await waitFor(() => expect(result.current.fleet[0]?.detailError).toBeTruthy());
    expect(result.current.fleet[1].detailError).toBeTruthy();
    expect(result.current.fleet[0].router.firmwareComparable).toBe(false);
    expect(calls(BUILDING)).toHaveLength(0);
    expect(calls(BATCH)).toHaveLength(1);
  });

  it("không chia lô bị từ chối thành nhiều yêu cầu, không gọi lại tòa đã mất quyền", async () => {
    fixture.handleRequest.mockImplementation(async (name, args) => name === BATCH ? denied() : read(name, args));
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[1]?.detailError).toContain("không có quyền"));
    rerender({ visible: new Set([id(2)]) });
    expect(result.current.fleet[1]?.detailError).toContain("không có quyền");
    expect(calls(BATCH)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(0);
    expect(result.current.fleet[1].router.firmwareComparable).toBe(false);
  });

  it("bỏ dòng đã cuộn đi mà không hủy cả lô, hủy ngay khi không còn ai xem", async () => {
    rows = Array.from({ length: 50 }, (_, i) => row(i + 1));
    fixture.buildings = rows.map(site => ({ id: site.buildingId, name: site.buildingName, organization_id: "org-a" }));
    fixture.handleRequest.mockImplementation(async (name, args, signal) => {
      if (name !== BATCH) return read(name, args);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    });
    const { rerender } = mount({});
    await waitFor(() => expect(calls(BATCH)).toHaveLength(1));
    expect(calls(BATCH)[0][1].p_building_ids).toHaveLength(24);
    const shared = calls(BATCH)[0][2];
    rerender({ visible: new Set([id(2)]) });
    expect(shared.aborted).toBe(false);
    rerender({ tab: "camera-alerts" });
    await waitFor(() => expect(shared.aborted).toBe(true));
    expect(calls(BATCH)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(0);
  });

  it("tuổi mẫu và sao lưu tăng cục bộ, đúng mốc 30 phút mới đọc lại mỗi nguồn đang xem một lần", async () => {
    startClock();
    rows[0].lastSeenAt = new Date(Date.now() - 5_000).toISOString();
    rows[0].lastBackupAt = new Date(Date.now() - 31 * 3_600_000 + 30_000).toISOString();
    const { result } = mount({ building: id(1), tab: "overview" });
    await advance(50);
    await advance(50);
    expect(result.current.selectedBuilding).toMatchObject({
      router: { lastSeenLabel: "5 giây trước" }, backupAgeHours: 30, backupStatus: "fresh",
    });
    const sources = [FLEET, BUILDING, ARUBA, H196A, AUDIT];
    await advance(65_000);
    expect(result.current.selectedBuilding).toMatchObject({
      router: { lastSeenLabel: "1 phút trước" }, backupAgeHours: 31, backupStatus: "stale",
    });
    await advance(INTERVAL - 65_101);
    for (const name of sources) expect(calls(name), name).toHaveLength(1);
    await advance(50);
    for (const name of sources) expect(calls(name), name).toHaveLength(2);
    expect(fixture.handleRequest).toHaveBeenCalledTimes(10);
  });

  it("danh sách đứng yên tới lúc đổi tuổi sao lưu, không dựng lại mỗi phút hoặc đọc thêm RPC", async () => {
    startClock();
    rows[0].lastBackupAt = new Date(Date.now() - 31 * 3_600_000 + 10 * 60_000).toISOString();
    const { result } = mount({});
    await advance(50);
    await advance(500);
    const initial = result.current.fleet;
    expect(initial[0]).toMatchObject({ backupAgeHours: 30, backupStatus: "fresh" });
    await advance(9 * 60_000);
    expect(result.current.fleet).toBe(initial);
    await advance(60_000);
    expect(result.current.fleet[0]).toMatchObject({ backupAgeHours: 31, backupStatus: "stale" });
    expect(calls(FLEET)).toHaveLength(1);
    initialBatch();
  });

  it("12 tòa giữ nguyên chỉ cần thêm một lượt danh sách mỗi 30 phút", async () => {
    startClock();
    const { result } = mount({});
    await advance(50);
    await advance(500);
    expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true);
    initialBatch();
    await advance(INTERVAL);
    expect(calls(FLEET)).toHaveLength(2);
    initialBatch();
    await advance(INTERVAL);
    expect(calls(FLEET)).toHaveLength(3);
    initialBatch();
  });

  it("vào thẳng một tòa chỉ đọc danh sách gọn và chi tiết đúng tòa, mỗi mục tự tải dữ liệu cần", async () => {
    const { result, rerender } = mount({ building: id(1), tab: "cameras" });
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(1)));
    expect(fixture.handleRequest.mock.calls.map(([name]) => name)).toEqual([FLEET, BUILDING]);
    expect(calls(BUILDING)[0][1]).toEqual({ p_building_id: id(1) });
    expect(result.current.selectedBuilding?.router).toMatchObject({
      firmwareComparable: true, wanStatus: "unknown", downloadMbps: null, uploadMbps: null, memoryPercent: null,
    });
    for (const tab of ["interfaces", "incidents", "configuration", "backups", "settings"] as const) {
      rerender({ building: id(1), tab });
    }
    expect(fixture.handleRequest).toHaveBeenCalledTimes(2);
    rerender({ building: id(1), tab: "overview" });
    await waitFor(() => expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(2));
    expect(calls(AUDIT)[0][1].p_limit).toBe(5);
    expect(calls(ARUBA)).toHaveLength(1);
    expect(calls(H196A)).toHaveLength(1);
    expect(calls(CLIENTS)).toHaveLength(0);
    expect(calls(COMMANDS)).toHaveLength(0);
    rerender({ building: id(1), tab: "topology" });
    for (const tab of ["clients", "audit", "changes", "overview"] as const) {
      rerender({ building: id(1), tab });
      await waitFor(() => expect(result.current.tabQuery.isSuccess).toBe(true));
    }
    expect(calls(AUDIT).map(([, args]) => args.p_limit)).toEqual([5, 100]);
    expect(calls(CLIENTS)).toHaveLength(1);
    expect(calls(COMMANDS)).toHaveLength(1);
    expect(fixture.handleRequest).toHaveBeenCalledTimes(8);
  });

  it("mở thẳng tòa có quyền xem: đọc song song, chờ danh sách xác nhận trước khi hiển thị", async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === FLEET) await waiting;
      return read(name, args);
    });
    const { result } = mount({ building: id(1), tab: "settings" });
    await waitFor(() => expect(calls(BUILDING)).toHaveLength(1));
    expect(result.current.fleetQuery.isLoading).toBe(true);
    expect(result.current.selectedBuilding).toBeNull();
    release();
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(1)));
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it("không tải trước tòa ngoài quyền xem và ẩn tòa vừa bị gỡ quyền trong cache", async () => {
    const restricted = { network_center: {
      view: { org_wide: false, building_ids: [id(1)] },
      execute: { org_wide: false, building_ids: [id(1)] },
    } };
    fixture.permissions = restricted;
    const { result, rerender } = mount({ building: id(2), tab: "settings" });
    await waitFor(() => expect(result.current.fleetQuery.isSuccess).toBe(true));
    expect(result.current.availableBuildings.map(item => item.id)).toEqual([id(1)]);
    expect(calls(BUILDING)).toHaveLength(0);
    expect(result.current.selectedBuilding).toBeNull();
    rerender({ building: id(1), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(1)));
    fixture.permissions = { network_center: { ...restricted.network_center, view: { org_wide: false, building_ids: [id(2)] } } };
    rerender({ building: id(1), tab: "settings" });
    expect(result.current.selectedBuilding).toBeNull();
    expect(result.current.availableBuildings.map(item => item.id)).toEqual([id(2)]);
    expect(result.current.canExecuteBuilding(id(1))).toBe(false);
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it("hiện số tổng trước, bỏ tòa rỗng và chỉ báo lỗi dòng bị từ chối trong lô", async () => {
    rows[0] = { ...row(1), routerId: null, arubaCount: 0 };
    rows[1] = { ...row(2), openIncidents: 2 };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BATCH) {
        await gate;
        const ids = (args.p_building_ids as string[]).filter(key => key !== id(2));
        return read(name, { p_building_ids: ids });
      }
      return read(name, args);
    });
    const { result, rerender } = mount({});
    await waitFor(() => expect(calls(BATCH)).toHaveLength(1));
    expect(result.current.fleet).toHaveLength(12);
    expect(result.current.fleetCountsById.get(id(2))?.openIncidents).toBe(2);
    expect(result.current.loadingFleetDetailIds.size).toBe(11);
    expect(result.current.fleet[2].router.firmwareComparable).toBe(false);
    const options = result.current.availableBuildings;
    release();
    await waitFor(() => expect(result.current.isLoadingFleetDetails).toBe(false));
    expect(result.current.availableBuildings).toBe(options);
    expect(result.current.fleet[1].detailError).toContain("không có quyền");
    expect(result.current.fleet[1].detailError).not.toContain("private detail");
    expect(result.current.fleet[2].router.firmwareComparable).toBe(true);
    expect(batchIds()).toEqual([rows.slice(1).map(item => item.buildingId)]);
    expect(calls(BUILDING)).toHaveLength(0);
    rerender({ building: id(3), tab: "interfaces" });
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(3)));
    expect(calls(BUILDING)).toHaveLength(1);
    expect(calls(BUILDING)[0][1].p_building_id).toBe(id(3));
  });

  it("đường dẫn sai chỉ lấy danh sách gọn cho nút chuyển tòa, không đọc chi tiết sự cố", async () => {
    rows[0] = { ...row(1), openIncidents: 2 };
    const { result, rerender } = mount({ tab: "not-found" });
    await waitFor(() => expect(result.current.availableBuildings).toHaveLength(12));
    expect(calls(FLEET)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(0);
    expect(result.current.isLoadingFleetDetails).toBe(false);
    rerender({ building: "   ", tab: "overview", visible: new Set() });
    expect(result.current.selectedBuilding).toBeFalsy();
    expect(result.current.isLoadingFleetDetails).toBe(false);
    expect(calls(BUILDING)).toHaveLength(0);
    rerender({ visible: new Set([id(2)]) });
    expect(calls(BATCH)).toHaveLength(0);
    await waitFor(() => expect(batchIds()).toEqual([[id(1), id(2)]]));
    expect(calls(FLEET)).toHaveLength(1);
  });

  it("hủy cả lượt đang chạy và hàng đợi khi rời bảng để mở cài đặt camera", async () => {
    rows = Array.from({ length: 50 }, (_, i) => row(i + 1));
    fixture.buildings = rows.map(site => ({ id: site.buildingId, name: site.buildingName, organization_id: "org-a" }));
    fixture.handleRequest.mockImplementation(async (name, args, signal) => {
      if (name !== BATCH) return read(name, args);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    });
    const { rerender } = mount({});
    await waitFor(() => expect(calls(BATCH)).toHaveLength(1));
    rerender({ tab: "camera-alerts" });
    await waitFor(() => expect(calls(BATCH)[0][2].aborted).toBe(true));
    expect(calls(BATCH)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(0);
    expect(calls(FLEET)).toHaveLength(1);
  });

  it("tách cổng truy cập khỏi LAN và phân biệt số đo 0 với chưa có mẫu", async () => {
    const site = detail(rows[0]);
    site.router!.cpuPercent = null;
    site.router!.memoryUsedBytes = 0;
    site.router!.memoryTotalBytes = 100;
    site.interfaces = ["WAN", "LAN", "ACCESS", "MANAGEMENT", "UNKNOWN", "OTHER"].map((role, i) => ({
      id: id(300 + i), name: `ether${i + 1}`, key: `ether${i + 1}`, role,
      protected: false, enabled: true, linkState: i === 0 ? "UNKNOWN" : "UP",
      rxBps: 0, txBps: null, utilizationPercent: null, errors: null, discards: 0, queueDrops: null,
    }));
    fixture.handleRequest.mockImplementation(async (name, args) => name === BUILDING ? reply(site) : read(name, args));
    const { result } = mount({ building: id(1), tab: "interfaces" });
    await waitFor(() => expect(result.current.selectedBuilding?.interfaces).toHaveLength(6));
    const building = result.current.selectedBuilding!;
    expect(building.router).toMatchObject({
      wanStatus: "unknown", downloadMbps: 0, uploadMbps: null, cpuPercent: null, memoryPercent: 0,
    });
    expect(building.interfaces.map(port => port.role)).toEqual(["wan", "lan", "access", "management", "unknown", "unknown"]);
    expect(building.interfaces[0]).toMatchObject({
      status: "unknown", rxMbps: 0, txMbps: null, utilizationPercent: null, errors: null, discards: 0,
    });
  });

  it("quay về bảng không tự đọc lại tòa bị từ chối khi nhận vùng nhìn đầu tiên", async () => {
    rows[8].openIncidents = 1;
    fixture.handleRequest.mockImplementation(async (name, args) => name === BATCH
      ? read(name, { p_building_ids: (args.p_building_ids as string[]).filter(site => site !== id(9)) })
      : read(name, args));
    const { result, rerender } = mount({ visible: null });
    await waitFor(() => expect(result.current.fleet).toHaveLength(12));
    rerender({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.fleet[8]?.detailError).toContain("không có quyền"));
    rerender({ building: id(1), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.settings).toBeTruthy());
    rerender({ visible: null });
    expect(result.current.fleet[8]?.detailError).toContain("không có quyền");
    rerender({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(batchIds()).toEqual([[id(9), id(1)]]);
    expect(result.current.fleet[8]?.detailError).toContain("không có quyền");

    fixture.handleRequest.mockImplementation(read);
    await act(async () => { await result.current.refreshAll(); });
    await waitFor(() => expect(result.current.fleet[8]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleet[8]?.detailError).toBeFalsy();
    expect(batchIds().flat().filter(key => key === id(9))).toHaveLength(2);
  });

  it("không lặp yêu cầu đầy đủ bị từ chối của tòa ưu tiên khi bảng bắt đầu hiện", async () => {
    rows[8].maintenanceActive = true;
    fixture.handleRequest.mockImplementation(async (name, args) => name === BUILDING ? denied() : read(name, args));
    const { result, rerender } = mount({ building: id(9), tab: "settings" });
    await waitFor(() => expect(result.current.buildingQuery.isError).toBe(true));
    rerender({ visible: null });
    await waitFor(() => expect(result.current.fleet[8]?.detailError).toContain("không có quyền"));
    rerender({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleet[8]?.detailError).toContain("không có quyền");
    expect(calls(BUILDING)).toHaveLength(1);
    expect(batchIds()).toEqual([[id(1)]]);
  });

  it("giữ lượt đọc đang chạy khi cuộn thêm tòa khác vào tầm nhìn", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING) await gate;
      return read(name, args);
    });
    const { result, rerender } = mount({ visible: new Set([id(1)]) });
    await waitFor(() => expect(calls(BUILDING)).toHaveLength(1));
    const first = calls(BUILDING)[0][2];
    rerender({ visible: new Set([id(1), id(2), id(3)]) });
    try {
      await waitFor(() => expect(result.current.fleet[2]?.router.firmwareComparable).toBe(true));
      expect(first.aborted).toBe(false);
      expect(batchIds()).toEqual([[id(2), id(3)]]);
    } finally {
      release();
    }
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    expect(calls(BUILDING)).toHaveLength(1);
    expect(calls(BATCH)).toHaveLength(1);
  });

  it("mở bảng gom tòa đang mất cùng hàng đầu tiên vào một lượt", async () => {
    rows[8] = { ...rows[8], openIncidents: 1 };
    const { result, rerender } = mount({ visible: null });
    await waitFor(() => expect(result.current.fleet).toHaveLength(12));
    expect(result.current.loadingFleetDetailIds.has(id(9))).toBe(true);
    expect(calls(BUILDING)).toHaveLength(0);
    expect(calls(BATCH)).toHaveLength(0);
    rerender({ visible: new Set([id(2), id(4)]) });
    await waitFor(() => expect(result.current.fleet[8].router.firmwareComparable).toBe(true));
    expect(calls(BUILDING)).toHaveLength(0);
    expect(batchIds()).toEqual([[id(9), id(2), id(4)]]);
  });

  it("khi danh sách ở dưới màn hình vẫn đọc sự cố, không tải các tòa khác", async () => {
    rows[8] = { ...rows[8], openIncidents: 1 };
    const { result, rerender } = mount({ visible: null });
    await waitFor(() => expect(result.current.fleet).toHaveLength(12));
    rerender({ visible: new Set() });
    await waitFor(() => expect(result.current.fleet[8].router.firmwareComparable).toBe(true));
    expect(batchIds()).toEqual([[id(9)]]);
    expect(calls(BUILDING)).toHaveLength(0);
  });

  it("khi mọi tòa cùng mất vẫn đọc ngay, bỏ theo dõi vùng cuộn", async () => {
    rows = rows.map(site => ({ ...site, openIncidents: 1 }));
    const { result } = mount({ visible: null });
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    initialBatch();
    expect(result.current.needsFleetViewport).toBe(false);
  });

  it("chỉ đọc hàng trong tầm nhìn, vẫn luôn đọc tòa có sự cố và đang bảo trì", async () => {
    rows[0] = { ...row(1), routerId: null };
    rows[3] = { ...row(4), openIncidents: 2 };
    rows[4] = { ...row(5), maintenanceActive: true };
    const { result, rerender } = mount({ visible: new Set([id(1), id(2)]) });
    await waitFor(() => expect(result.current.fleet[4]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleet).toHaveLength(12);
    expect(batchIds()).toEqual([[id(4), id(5), id(2)]]);
    expect(result.current.isLoadingFleetDetails).toBe(false);
    expect(result.current.loadingFleetDetailIds.size).toBe(0);
    expect(result.current.deferredFleetDetailIds.size).toBe(8);
    expect(result.current.deferredFleetDetailIds.has(id(1))).toBe(false);
    expect(result.current.deferredFleetDetailIds.has(id(3))).toBe(true);
    rerender({ visible: new Set([id(1), id(2), id(3)]) });
    await waitFor(() => expect(result.current.fleet[2].router.firmwareComparable).toBe(true));
    expect(result.current.deferredFleetDetailIds.has(id(3))).toBe(false);
    expect(batchIds()).toEqual([[id(4), id(5), id(2)], [id(3)]]);
  });

  it("sau sự cố và bảo trì, đọc dòng người dùng đang xem trước các hàng đệm", async () => {
    rows[1] = { ...row(2), openIncidents: 2 };
    rows[2] = { ...row(3), maintenanceActive: true };
    const { result } = mount({ visible: new Set([id(6), id(5), id(7), id(4), id(8)]) });
    await waitFor(() => expect(result.current.fleet[7]?.router.firmwareComparable).toBe(true));
    expect(batchIds()).toEqual([[2, 3, 6, 5, 7, 4, 8].map(id)]);
  });

  it("ngừng tải các hàng đã lướt qua, vẫn giữ dữ liệu mới để bộ lọc không nhảy", async () => {
    const { result, rerender } = mount({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    const waiting: AbortSignal[] = [];
    fixture.handleRequest.mockImplementation(async (name, args, signal) => {
      if (name === BATCH) {
        waiting.push(signal);
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      }
      return read(name, args);
    });
    rerender({ visible: new Set(rows.slice(1, 11).map(item => item.buildingId)) });
    await waitFor(() => expect(waiting).toHaveLength(1));
    rerender({ visible: new Set([id(12)]) });
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    expect(waiting.every(signal => signal.aborted)).toBe(true);
    expect(calls(BUILDING)).toHaveLength(2);
    expect(batchIds()).toEqual([rows.slice(1, 11).map(item => item.buildingId)]);
    expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true);
    await act(async () => { await result.current.refreshAll(); });
    expect(calls(BUILDING).slice(2).map(([, args]) => args.p_building_id)).toEqual([id(12)]);
    rerender({ visible: new Set([id(1)]) });
    expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true);
    expect(calls(BUILDING)).toHaveLength(3);
  });

  it("mở tòa trong lúc đang tải chi tiết sẽ giữ đúng yêu cầu của tòa đó", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING) await gate;
      return read(name, args);
    });
    const { result, rerender } = mount({ visible: new Set([id(1)]) });
    await waitFor(() => expect(calls(BUILDING)).toHaveLength(1));
    rerender({ building: id(1), tab: "settings" });
    release();
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(1)));
    expect(calls(BUILDING).filter(([, args]) => args.p_building_id === id(1))).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it("làm mới khi ở Cài đặt không đánh dấu cũ các tòa khác khi quay ra", async () => {
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    rerender({ building: id(2), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(2)));
    await act(async () => { await result.current.refreshAll(); });
    expect(calls(BATCH)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(2);
    expect(calls(BUILDING).at(-1)?.[1].p_building_id).toBe(id(2));
    rerender({});
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(calls(BUILDING)).toHaveLength(2);
    expect(calls(BATCH)).toHaveLength(1);
    expect(calls(FLEET)).toHaveLength(2);
  });

  it("nhịp làm tươi chỉ đọc chi tiết tòa vừa có dữ liệu mới, không quét lại toàn bảng", async () => {
    const { result } = mount({});
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    initialBatch();
    rows[3] = { ...row(4), activeClients: 31 };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleet[3].activeClients).toBe(31));
    initialBatch();
    rows[3] = { ...row(4), lastSeenAt: "2026-09-18T00:01:00Z" };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(calls(BATCH)).toHaveLength(2));
    expect(batchIds()[1]).toEqual([id(4)]);
    expect(calls(BUILDING)).toHaveLength(0);
  });

  it("chỉ nạp lại tòa mất kết nối rồi phục hồi dù mẫu gần nhất vẫn báo khỏe", async () => {
    rows[3].lastSeenAt = "2026-09-18T00:01:00Z";
    const { result } = mount({});
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleet[3].health).toBe("online");
    for (const lifecycleStatus of ["OFFLINE", "ONLINE"]) {
      rows[3] = { ...rows[3], lifecycleStatus };
      await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
      const health = lifecycleStatus === "OFFLINE" ? "offline" : "online";
      await waitFor(() => expect(result.current.fleetQuery.data?.[3].health).toBe(health));
      await waitFor(() => expect(result.current.fleet[3]).toMatchObject({
        health, router: { lifecycleStatus, firmwareComparable: true },
      }));
      await waitFor(() => expect(result.current.isRefreshing).toBe(false));
      expect(batchIds().slice(1).flat())
        .toEqual(lifecycleStatus === "OFFLINE" ? [id(4)] : [id(4), id(4)]);
    }
  });

  it("hiện mất kết nối ngay khi danh sách về trước chi tiết", async () => {
    const { result } = mount({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING) await gate;
      return read(name, args);
    });
    rows[0] = { ...rows[0], lifecycleStatus: "OFFLINE" };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(calls(BUILDING)).toHaveLength(2));
    const pending = result.current.fleet[0];
    release();
    expect(pending).toMatchObject({ health: "offline", router: { lifecycleStatus: "OFFLINE" } });
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(calls(BUILDING)).toHaveLength(2);
  });

  it("mất riêng quyền xem tòa cùng công ty thì ẩn ngay cả bản gọn và chặn thao tác", async () => {
    const { result, rerender } = mount({});
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    initialBatch();
    expect(result.current.canExecuteBuilding(id(1))).toBe(true);
    fixture.buildings = fixture.buildings.filter(site => site.id !== id(1));
    rerender({});
    expect(result.current.fleet.some(site => site.buildingId === id(1))).toBe(false);
    expect(result.current.availableBuildings.some(site => site.id === id(1))).toBe(false);
    expect(result.current.canExecuteBuilding(id(1))).toBe(false);
    await expect(result.current.acknowledgeIncident(id(1), id(57))).rejects.toMatchObject({ code: "42501" });
    rerender({ building: id(1), tab: "settings" });
    expect(result.current.selectedBuilding).toBeNull();
    expect(calls(BUILDING)).toHaveLength(0);
    expect(calls(BATCH)).toHaveLength(1);
  });

  it("danh sách về sau lô chỉ đồng bộ lại tòa còn lệch phiên bản đích", async () => {
    const { result } = mount({});
    await waitFor(() => expect(result.current.fleet[2]?.router.firmwareComparable).toBe(true));
    initialBatch();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === FLEET) await gate;
      return read(name, args);
    });
    rows[1] = { ...rows[1], cpuPercent: 51 };
    let refreshed!: Promise<void>;
    act(() => { refreshed = result.current.refreshAll(); });
    await waitFor(() => expect(result.current.fleet[1].router.cpuPercent).toBe(51));
    rows[2] = { ...rows[2], targetFirmware: "7.4" };
    release();
    await act(async () => { await refreshed; });
    await waitFor(() => expect(result.current.fleet[2].router.targetFirmware).toBe("7.4"));
    expect(batchIds().slice(2)).toEqual([[id(3)]]);
  });

  it("làm mới song song không đọc lặp chi tiết đã về trước danh sách", async () => {
    const { result } = mount({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === FLEET) await gate;
      return read(name, args);
    });
    rows[0] = { ...rows[0], lifecycleStatus: "OFFLINE" };
    let refreshed!: Promise<void>;
    act(() => { refreshed = result.current.refreshAll(); });
    await waitFor(() => expect(result.current.fleet[0].health).toBe("offline"));
    release();
    await act(async () => { await refreshed; });
    await waitFor(() => expect(result.current.fleetQuery.data?.[0].health).toBe("offline"));
    expect(calls(BUILDING)).toHaveLength(2);
  });

  it.each([
    ["lifecycle", { lifecycleStatus: "OFFLINE" }, "offline"],
    ["reachable", { reachable: false }, "offline"],
    ["health", { healthStatus: "WARNING" }, "degraded"],
  ] as const)("tự đồng bộ khi chi tiết song song trả mẫu cũ có %s khác danh sách", async (_name, change, expected) => {
    const { result } = mount({ visible: new Set([id(1)]) });
    await waitFor(() => expect(result.current.fleet[0]?.router.firmwareComparable).toBe(true));
    const old = detail(rows[0]);
    rows[0] = { ...rows[0], ...change };
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING && calls(BUILDING).length === 2) return reply(old);
      return read(name, args);
    });
    await act(async () => { await result.current.refreshAll(); });
    await waitFor(() => expect(result.current.fleetQuery.data?.[0].health).toBe(expected));
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleet[0].health).toBe(expected));
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    expect(calls(BUILDING).map(([, args]) => args.p_building_id)).toEqual([id(1), id(1), id(1)]);
  });

  it("chỉ nạp lại các dòng đổi tình trạng, tên hoặc firmware và bỏ qua khác biệt giữa hai nguồn", async () => {
    // Chi tiết ưu tiên identity_name của thiết bị, danh sách dùng display_name.
    rows[0] = { ...rows[0], routerIdentity: "Tên khai báo", routerModel: null, routerosVersion: null };
    fixture.handleRequest.mockImplementation(async (name, args) => {
      const response = await read(name, args);
      if (name === BATCH) {
        const site = (response.data as { items: NetworkCenterBuildingDto[] }).items.find(item => item.buildingId === id(1));
        if (site?.router) site.router.identity = "Tên từ thiết bị";
      }
      return response;
    });
    const { result } = mount({});
    await waitFor(() => expect(result.current.fleet[11]?.router.firmwareComparable).toBe(true));
    rows[1] = { ...rows[1], healthStatus: "WARNING" };
    rows[2] = { ...rows[2], buildingName: "Tên tòa mới" };
    rows[3] = { ...rows[3], routerIdentity: "Router mới" };
    rows[4] = { ...rows[4], routerosVersion: "7.3" };
    rows[5] = { ...rows[5], targetFirmware: "7.4" };
    rows[6] = { ...rows[6], routerModel: "RB5009" };
    rows[7] = { ...rows[7], reachable: false };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleet[7].health).toBe("offline"));
    await waitFor(() => expect(result.current.fleet[6].router.model).toBe("RB5009"));
    expect(result.current.fleet[0].router.identity).toBe("Tên từ thiết bị");
    expect(result.current.fleet[1].health).toBe("degraded");
    expect(result.current.fleet[2].buildingName).toBe("Tên tòa mới");
    expect(result.current.fleet[3].router.identity).toBe("Router mới");
    expect(result.current.fleet[4].router.firmware).toBe("7.3");
    expect(result.current.fleet[5].router.targetFirmware).toBe("7.4");
    rows[8] = { ...rows[8], activeClients: 15 };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleet[8].activeClients).toBe(15));
    expect(batchIds().slice(1)).toEqual([[2, 3, 4, 5, 6, 7, 8].map(id)]);
  });

  it("đánh dấu dòng đã đổi ngoài màn hình khi mở tòa khác, chỉ đọc lại lúc cuộn vào", async () => {
    const { result, rerender } = mount({ visible: new Set([id(1), id(2), id(3)]) });
    await waitFor(() => expect(result.current.fleet[2]?.router.firmwareComparable).toBe(true));
    rerender({ building: id(2), tab: "settings" });
    rows[0] = { ...rows[0], routerIdentity: "Tên mới", routerosVersion: "7.3" };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.fleetQuery.data?.[0].router.identity).toBe("Tên mới"));
    rerender({ visible: new Set([id(2)]) });
    expect(result.current.fleet[0].router.identity).toBe("Tên mới");
    expect(result.current.deferredFleetDetailIds.has(id(1))).toBe(true);
    expect(result.current.deferredFleetDetailIds.has(id(3))).toBe(false);
    expect(calls(BUILDING)).toHaveLength(1);
    expect(batchIds()).toEqual([[1, 2, 3].map(id)]);
    rerender({ visible: new Set([id(1), id(2)]) });
    await waitFor(() => expect(result.current.fleet[0].router.firmwareComparable).toBe(true));
    expect(result.current.fleet[0].router.firmware).toBe("7.3");
    expect(calls(BUILDING)).toHaveLength(1);
    expect(batchIds()).toEqual([[1, 2, 3].map(id), [id(1)]]);
  });

  it("không tính router đã vô hiệu hóa hoặc đang thiết lập là trực tuyến", async () => {
    rows[0].lifecycleStatus = "DISABLED";
    rows[1].lifecycleStatus = "PROVISIONING";
    const { result } = mount({ visible: new Set([id(1), id(2)]) });
    await waitFor(() => expect(result.current.fleet[1]?.router.firmwareComparable).toBe(true));
    expect(result.current.fleetQuery.data?.slice(0, 2).map(site => site.health)).toEqual(["offline", "offline"]);
    expect(result.current.fleet.slice(0, 2).map(site => site.health)).toEqual(["offline", "offline"]);
  });

  it("không tải tòa ngoài danh sách và bỏ ngay dữ liệu cũ khi mất phạm vi", async () => {
    const { result, rerender } = mount({ building: id(333), tab: "overview" });
    await waitFor(() => expect(result.current.fleetQuery.isSuccess).toBe(true));
    expect(result.current.selectedBuilding).toBeNull();
    expect(fixture.handleRequest).toHaveBeenCalledTimes(1);
    rerender({ building: id(1), tab: "interfaces" });
    await waitFor(() => expect(result.current.selectedBuilding).not.toBeNull());
    rows[0] = { ...row(1), rolloutState: "READ_ONLY" };
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.selectedBuilding?.rolloutState).toBe("READ_ONLY"));
    expect(result.current.availableBuildings[0].rolloutState).toBe("READ_ONLY");
    rows = rows.slice(1);
    await act(async () => client.invalidateQueries({ queryKey: fleetKey }));
    await waitFor(() => expect(result.current.selectedBuilding).toBeNull());
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it("quyền thực thi tại tòa A không mở nút hay gửi thao tác ghi tại tòa B", async () => {
    const { result, rerender } = mount({ building: id(2), tab: "incidents" });
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(2)));
    const site = result.current;
    expect(site.canExecuteBuilding(id(1))).toBe(true);
    expect(site.canExecuteBuilding(id(2)), "Không thể thực thi tại tòa B khi chỉ có quyền tại A").toBe(false);
    expect(site.canExecute).toBe(false);
    const mutations = [
      () => site.acknowledgeIncident(id(2), id(10)),
      () => site.createMaintenance(id(2), { durationMinutes: 30, reason: "Bảo trì" }),
      () => site.cancelMaintenance(id(2), id(11)),
      () => site.captureConfiguration(id(2), "Ảnh cấu hình"),
      () => site.executeAction(id(2), { type: "flush_dns_cache", reason: "Thử", fields: {} }),
      () => site.updateSettings(id(2), { pollingSeconds: 90 }, 1),
    ];
    for (const send of mutations) await expect(send()).rejects.toMatchObject({ code: "42501" });
    expect(fixture.handleRequest).toHaveBeenCalledTimes(2);
    rerender({ building: id(1), tab: "settings" });
    await waitFor(() => expect(result.current.selectedBuilding?.buildingId).toBe(id(1)));
    expect(result.current.canExecute).toBe(true);
    rerender({});
    expect(result.current.canExecute).toBe(true);
    expect(result.current.canExecuteBuilding(id(2))).toBe(false);
  });

  it("không biến trang cuối thành tổng thiết bị trực tuyến, về được trang đầu", async () => {
    const { result } = mount({ building: id(1), tab: "topology" });
    await waitFor(() => expect(result.current.hasNextH196aPage).toBe(true));
    expect(result.current.selectedBuilding).toMatchObject({ arubaTotal: 3, h196aTotal: 3 });
    await act(async () => {
      await Promise.all([result.current.loadMoreAruba(), result.current.loadMoreH196a()]);
    });
    await waitFor(() => expect(result.current.isFirstPageH196a).toBe(false));
    expect(result.current.isFirstPageAruba).toBe(false);
    expect(result.current.selectedBuilding).toMatchObject({
      arubaTotal: 3, arubaOnline: null, h196aTotal: 3, h196aOnline: null,
    });
    expect(result.current.selectedBuilding?.h196aNodes.map((item) => item.name)).toEqual(["AP 3"]);
    await act(async () => {
      await Promise.all([result.current.firstPageAruba(), result.current.firstPageH196a()]);
    });
    await waitFor(() => expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(2));
    expect(result.current.isFirstPageAruba).toBe(true);
    expect(result.current.isFirstPageH196a).toBe(true);
    expect(calls(ARUBA).map(([, args]) => args.p_after_id)).toEqual([null, id(202), null]);
    expect(calls(H196A).map(([, args]) => args.p_after_id)).toEqual([null, id(202), null]);
  });

  it("trở lại mục vừa bị từ chối không tự gửi lại, Thử lại khôi phục đúng mục", async () => {
    fixture.handleRequest.mockImplementation(async (name, args) =>
      name === CLIENTS ? denied() : read(name, args));
    const { result, rerender } = mount({ building: id(1), tab: "clients" });
    await waitFor(() => expect(result.current.tabQuery.isError).toBe(true));
    rerender({ building: id(1), tab: "interfaces" });
    expect(result.current.tabQuery.isError).toBe(false);
    rerender({ building: id(1), tab: "clients" });
    expect(calls(CLIENTS)).toHaveLength(1);
    expect(result.current.tabQuery.isError).toBe(true);
    fixture.handleRequest.mockImplementation(read);
    await act(async () => { await result.current.tabQuery.refetch(); });
    await waitFor(() => expect(result.current.tabQuery.isSuccess).toBe(true));
    expect(calls(CLIENTS)).toHaveLength(2);
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it("xóa trang thiết bị khi tải tiếp bị từ chối, giữ ẩn đến khi đọc lại trang đầu thành công", async () => {
    const { result } = mount({ building: id(1), tab: "topology" });
    await waitFor(() => expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(2));
    expect(result.current.arubaNodes).toHaveLength(2);
    fixture.handleRequest.mockImplementation(async (name, args) =>
      name === ARUBA || name === H196A ? denied() : read(name, args));
    await act(async () => {
      await Promise.all([result.current.loadMoreAruba(), result.current.loadMoreH196a()]);
    });
    await waitFor(() => expect(result.current.h196aPageError).toBeTruthy());
    expect(result.current.arubaPageError).toBeTruthy();
    expect(result.current.arubaNodes).toEqual([]);
    expect(result.current.selectedBuilding).toMatchObject({
      arubaNodes: [], arubaOnline: null, h196aNodes: [], h196aOnline: null,
    });
    expect(result.current.selectedBuilding?.h196aTotal).toBeUndefined();
    expect(result.current.hasNextArubaPage).toBe(false);
    expect(result.current.hasNextH196aPage).toBe(false);
    expect(client.getQueryData(networkCenterQueryKeys.aruba("actor-a", "org-a", id(1)))).toBeUndefined();
    expect(client.getQueryData(networkCenterQueryKeys.h196a("actor-a", "org-a", id(1)))).toBeUndefined();
    fixture.handleRequest.mockImplementation(async () => { throw new Error("offline"); });
    await act(async () => { await Promise.all([result.current.retryAruba(), result.current.retryH196a()]); });
    await waitFor(() => expect(result.current.h196aPageError).toBeTruthy());
    expect(result.current.arubaNodes).toEqual([]);
    expect(result.current.selectedBuilding?.h196aNodes).toEqual([]);
    fixture.handleRequest.mockImplementation(read);
    await act(async () => { await Promise.all([result.current.retryAruba(), result.current.retryH196a()]); });
    await waitFor(() => expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(2));
    expect(result.current.arubaNodes).toHaveLength(2);
    for (const name of [ARUBA, H196A]) {
      expect(calls(name).map(([, args]) => args.p_after_id)).toEqual([null, id(202), null, null]);
    }
  });

  it("giữ nguyên trang thiết bị và con trỏ khi tải tiếp chỉ lỗi mạng", async () => {
    const { result } = mount({ building: id(1), tab: "topology" });
    await waitFor(() => expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(2));
    fixture.handleRequest.mockImplementation(async () => { throw new Error("offline"); });
    await act(async () => {
      await Promise.all([result.current.loadMoreAruba(), result.current.loadMoreH196a()]);
    });
    await waitFor(() => expect(result.current.h196aPageError).toBeTruthy());
    expect(result.current.arubaNodes).toHaveLength(2);
    expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(2);
    fixture.handleRequest.mockImplementation(read);
    await act(async () => { await Promise.all([result.current.retryAruba(), result.current.retryH196a()]); });
    await waitFor(() => expect(result.current.selectedBuilding?.h196aNodes).toHaveLength(1));
    expect(result.current.arubaNodes).toHaveLength(1);
    for (const name of [ARUBA, H196A]) {
      expect(calls(name).map(([, args]) => args.p_after_id)).toEqual([null, id(202), id(202)]);
    }
  });

  it("giữ hoạt động gần đây khi lỗi mạng, xóa cả hai bản nhật ký khi mất quyền", async () => {
    const auditResponse = (reason: string) => reply({ items: [{
      id: id(300), at: "2026-09-18T00:01:00Z", actorType: "USER", actorId: id(17), workerId: null,
      action: "HEALTH_CHECK", targetType: "BUILDING", targetId: id(1), target: {}, reason,
      validation: {}, result: {}, outcome: "SUCCEEDED", commandId: null,
    }], nextCursor: null });
    fixture.handleRequest.mockImplementation(async (name, args) =>
      name === AUDIT ? auditResponse("Bản trước") : read(name, args));
    const { result, rerender } = mount({ building: id(1), tab: "audit" });
    await waitFor(() => expect(result.current.selectedBuilding?.audit[0]?.detail).toBe("Bản trước"));
    rerender({ building: id(1), tab: "overview" });
    await waitFor(() => expect(result.current.selectedBuilding?.audit[0]?.detail).toBe("Bản trước"));
    fixture.handleRequest.mockImplementation(async () => { throw new Error("offline"); });
    await act(async () => { await result.current.tabQuery.refetch(); });
    await waitFor(() => expect(result.current.tabQuery.isError).toBe(true));
    expect(result.current.selectedBuilding?.audit[0]?.detail).toBe("Bản trước");
    fixture.handleRequest.mockImplementation(async () => denied());
    await act(async () => { await result.current.tabQuery.refetch(); });
    await waitFor(() => expect(result.current.tabQuery.error).toMatchObject({ code: "42501" }));
    expect(result.current.selectedBuilding?.audit).toEqual([]);
    for (const tab of ["audit", "overview"]) {
      expect(client.getQueryData([...networkCenterQueryKeys.building("actor-a", "org-a", id(1)), "tab", tab]))
        .toBeUndefined();
    }
    fixture.handleRequest.mockImplementation(async () => { throw new Error("offline"); });
    await act(async () => { await result.current.tabQuery.refetch(); });
    expect(result.current.selectedBuilding?.audit).toEqual([]);
    fixture.handleRequest.mockImplementation(async () => auditResponse("Đã cấp lại quyền"));
    await act(async () => { await result.current.tabQuery.refetch(); });
    await waitFor(() => expect(result.current.selectedBuilding?.audit[0]?.detail).toBe("Đã cấp lại quyền"));
  });

  it("không đọc trước danh sách thiết bị hay chi tiết khi màn hình chưa hiện", async () => {
    const first = mount({ tab: "not-found" });
    await waitFor(() => expect(first.result.current.fleet).toHaveLength(12));
    first.unmount();
    fixture.handleRequest.mockClear();

    const pending = new Promise<never>(() => {});
    function Waiting({ route }: { route: Route }): never {
      useNetworkCenter(route.building, route.tab, route.visible);
      throw pending;
    }
    for (const route of [{ visible: new Set([id(1), id(2)]) }, { building: id(1), tab: "clients" }] as Route[]) {
      const screen = render(
        <QueryClientProvider client={client}>
          <Suspense fallback={<span>Đang chuyển mục</span>}><Waiting route={route} /></Suspense>
        </QueryClientProvider>,
      );
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText("Đang chuyển mục")).toBeTruthy();
      expect(fixture.handleRequest).not.toHaveBeenCalled();
      screen.unmount();
    }
  });

  it("không gửi lại danh sách vừa hủy khi lướt nhanh, vẫn đọc ngay khi mở tòa khác", async () => {
    fixture.handleRequest.mockImplementation(async (name, args, signal) => {
      if (name === CLIENTS && calls(CLIENTS).length === 1) {
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      return read(name, args);
    });
    const { result, rerender } = mount({ building: id(1), tab: "clients" });
    await waitFor(() => expect(calls(CLIENTS)).toHaveLength(1));
    rerender({ building: id(1), tab: "interfaces" });
    await waitFor(() => expect(calls(CLIENTS)[0][2].aborted).toBe(true));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    rerender({ building: id(1), tab: "clients" });
    await advance(65);
    rerender({ building: id(1), tab: "interfaces" });
    await advance(160);
    expect(calls(CLIENTS)).toHaveLength(1);

    rerender({ building: id(1), tab: "clients" });
    await advance(200);
    expect(calls(CLIENTS)).toHaveLength(2);
    expect(result.current.tabQuery.isSuccess).toBe(true);
    rerender({ building: id(2), tab: "clients" });
    await advance(10);
    expect(calls(CLIENTS).map(([, args]) => args.p_building_id)).toEqual([id(1), id(1), id(2)]);
    expect(result.current.tabQuery.isSuccess).toBe(true);
  });

  it.each(["đang gửi", "chờ chọn mục"])("mất quyền xem hủy cả danh sách %s của cùng tòa", async (phase) => {
    fixture.handleRequest.mockImplementation(async (name, args, signal) => {
      if (name === CLIENTS) {
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      return read(name, args);
    });
    const route = { building: id(1), tab: "clients" } as const;
    const { result, rerender } = mount(route);
    await waitFor(() => expect(calls(CLIENTS)).toHaveLength(1));
    if (phase === "chờ chọn mục") {
      rerender({ building: id(1), tab: "interfaces" });
      await waitFor(() => expect(calls(CLIENTS)[0][2].aborted).toBe(true));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      rerender(route);
      await advance(65);
    }
    fixture.permissions = { network_center: {
      view: { org_wide: false, building_ids: [id(2)] },
      execute: { org_wide: false, building_ids: [] },
    } };
    rerender(route);
    if (phase === "chờ chọn mục") await advance(160);
    expect(calls(CLIENTS)).toHaveLength(1);
    expect(calls(CLIENTS)[0][2].aborted).toBe(true);
    expect(result.current.tabQuery.isFetching).toBe(false);
    expect(result.current.tabQuery.data).toBeUndefined();
    expect(result.current.selectedBuilding).toBeNull();
  });

  it("lỗi danh sách không làm sập tòa, chuyển mục hủy yêu cầu cũ và không lộ tab khác", async () => {
    fixture.handleRequest.mockImplementation(async (name, args, signal) => {
      if (name === CLIENTS) return denied();
      if (name === AUDIT) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      return read(name, args);
    });
    const { result, rerender } = mount({ building: id(1), tab: "clients" });
    await waitFor(() => expect(result.current.tabQuery.isError).toBe(true));
    expect(result.current.selectedBuilding?.buildingId).toBe(id(1));
    expect(result.current.buildingQuery.isSuccess).toBe(true);
    rerender({ building: id(1), tab: "audit" });
    await waitFor(() => expect(result.current.tabQuery.isLoading).toBe(true));
    rerender({ building: id(1), tab: "interfaces" });
    await waitFor(() => expect(calls(AUDIT)[0][2].aborted).toBe(true));
    expect(result.current.tabQuery.isError).toBe(false);
    expect(calls(CLIENTS)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(1);
  });

  it.each(["new", "duplicate", "fallback", "timeout"] as const)(
    "chỉ tái dùng lần đọc xác nhận lệnh mới, giữ đối chiếu ngay khi có ngoại lệ (%s)",
    async (scenario) => {
      startClock();
      fixture.handleRequest.mockImplementation(async (name, args) => {
        if (name === EXECUTE) {
          if (scenario === "timeout") throw new Error("timeout");
          if (scenario === "duplicate") return {
            data: null, error: {
              code: "P0001",
              details: JSON.stringify({ code: "NETWORK_CENTER_DUPLICATE_INTENT", commandId: id(302) }),
            },
          };
          return reply({
            commandId: id(302), status: "QUEUED", actionType: "FLUSH_DNS_CACHE",
            reason: "Thử", parameters: {}, target: { buildingId: id(1) },
          });
        }
        if (name === COMMAND) {
          if (scenario === "timeout" || (scenario === "fallback" && calls(COMMAND).length === 1)) {
            return { data: null, error: { code: "P0002" } };
          }
          return reply(commandDto("QUEUED"));
        }
        return read(name, args);
      });
      const { result } = mount({ building: id(1), tab: "configuration" });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      await act(async () => {
        const exec = result.current.executeAction(id(1), { type: "flush_dns_cache", reason: "Thử", fields: {} });
        if (scenario === "timeout") await expect(exec).rejects.toThrow();
        else await exec;
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(calls(EXECUTE)).toHaveLength(1);
      if (scenario === "timeout") {
        expect(result.current.activeActionIntent?.status).toBe("SUBMISSION_UNKNOWN");
        expect(calls(COMMAND).map(([, args]) => args.p_request_id)).toEqual([calls(EXECUTE)[0][1].p_request_id]);
        return;
      }
      expect(result.current.selectedBuilding?.jobs[0]?.status).toBe("queued");
      const immediate = scenario === "new" ? 1 : 2;
      expect(calls(COMMAND).map(([, args]) => args.p_command_id)).toEqual(Array(immediate).fill(id(302)));
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(calls(COMMAND)).toHaveLength(immediate + 1);
      expect(calls(EXECUTE)).toHaveLength(1);
    },
  );

  it("xác minh đúng router trước khi sao lưu hoặc chạy lệnh mà không quét lại cả danh sách", async () => {
    const { result } = mount({ building: id(1), tab: "configuration" });
    await waitFor(() => expect(result.current.selectedBuilding?.router.id).toBe(id(101)));
    const changed = detail(rows[0]);
    changed.router!.id = id(102);
    fixture.handleRequest.mockImplementation(async (name, args) => name === BUILDING ? reply(changed) : read(name, args));
    await act(async () => {
      await expect(result.current.captureConfiguration(id(1), "Ảnh cấu hình")).rejects.toMatchObject({ code: "ROUTER_CHANGED" });
      await expect(result.current.executeAction(id(1), {
        type: "flush_dns_cache", reason: "Kiểm tra đổi thiết bị", fields: {},
      })).rejects.toMatchObject({ code: "ROUTER_CHANGED" });
    });
    expect(calls(FLEET)).toHaveLength(1);
    expect(calls(BUILDING)).toHaveLength(3);
    expect(calls(EXECUTE)).toHaveLength(0);
    expect(calls("network_center_request_snapshot_v1")).toHaveLength(0);
    expect(calls(COMMAND)).toHaveLength(0);
  });

  it.each(["READ_ONLY", "OFF", "PAUSED", "LAN", "PROTECTED", "UNKNOWN", "DOWN"] as const)(
    "không gửi yêu cầu bật tắt cổng khi trạng thái vừa đổi thành %s", async scenario => {
      const site = detail(rows[0]);
      const port = {
        id: id(420), name: "ether3", key: "ether3", role: "ACCESS", protected: false, enabled: true, linkState: "UP",
        rxBps: 0, txBps: 0, utilizationPercent: null, errors: null, discards: 0, queueDrops: null,
      };
      site.interfaces = [port];
      fixture.handleRequest.mockImplementation(async (name, args) => name === BUILDING ? reply(site) : read(name, args));
      const { result } = mount({ building: id(1), tab: "interfaces" });
      await waitFor(() => expect(result.current.selectedBuilding?.interfaces[0]?.role).toBe("access"));
      if (scenario === "OFF" || scenario === "READ_ONLY") site.rolloutState = scenario;
      else if (scenario === "PAUSED") site.settings!.changesPaused = true;
      else if (scenario === "LAN") port.role = "LAN";
      else if (scenario === "PROTECTED") port.protected = true;
      else port.linkState = scenario;
      await act(async () => {
        await expect(result.current.executeAction(id(1), {
          type: "cycle_access_port", reason: "Kiểm tra cổng", confirmation: "MT",
          fields: { interfaceId: port.id, durationSeconds: 10 },
        })).rejects.toMatchObject({
          code: scenario === "OFF" || scenario === "READ_ONLY" ? "42501" : scenario === "PAUSED" ? "CHANGES_PAUSED" : "PORT_CHANGED",
        });
      });
      expect(calls(BUILDING)).toHaveLength(2);
      expect(calls(EXECUTE)).toHaveLength(0);
    },
  );

  it("mất kết nối trước khi gửi không để lại thao tác đang chờ", async () => {
    const { result } = mount({ building: id(1), tab: "configuration" });
    await waitFor(() => expect(result.current.selectedBuilding?.router.id).toBe(id(101)));
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING) throw new Error("offline");
      if (name === COMMAND) return { data: null, error: { code: "P0002" } };
      return read(name, args);
    });
    await act(async () => {
      await expect(result.current.executeAction(id(1), {
        type: "flush_dns_cache", reason: "Kiểm tra trước khi gửi", fields: {},
      })).rejects.toThrow();
    });
    expect(result.current.activeActionIntent).toBeNull();
    expect(calls(EXECUTE)).toHaveLength(0);
    expect(calls(COMMAND)).toHaveLength(0);
  });

  it.each(["denied", "duplicate", "other-command", "other-building"] as const)(
    "đã có mã lệnh thì giữ khóa và chỉ đối chiếu đúng lệnh khi đọc lỗi (%s)",
    async (scenario) => {
      const { result } = mount({ building: id(1), tab: "configuration" });
      await waitFor(() => expect(result.current.selectedBuilding?.router.id).toBe(id(101)));
      let restored = false;
      fixture.handleRequest.mockImplementation(async (name, args) => {
        if (name === EXECUTE) return scenario === "duplicate" ? { data: null, error: {
          code: "P0001", details: JSON.stringify({ code: "NETWORK_CENTER_DUPLICATE_INTENT", commandId: id(302) }),
        } } : reply({
          commandId: id(302), status: "QUEUED", actionType: "FLUSH_DNS_CACHE",
          reason: "Thử", parameters: {}, target: { buildingId: id(1) },
        });
        if (name === COMMAND) {
          if (restored) return reply(commandDto("SUCCEEDED"));
          if (scenario === "other-command") return reply({ ...commandDto("SUCCEEDED"), id: id(303) });
          if (scenario === "other-building") return reply({ ...commandDto("SUCCEEDED"), target: { buildingId: id(2) } });
          return denied();
        }
        return read(name, args);
      });
      await act(async () => {
        await expect(result.current.executeAction(id(1), {
          type: "flush_dns_cache", reason: "Thử", fields: {},
        })).rejects.toThrow();
      });
      expect(result.current.activeActionIntent?.commandId).toBe(id(302));
      expect(result.current.selectedBuilding?.jobs).toHaveLength(0);
      expect(calls(EXECUTE)).toHaveLength(1);
      await waitFor(() => expect(calls(COMMAND)).toHaveLength(2));
      restored = true;
      await act(async () => { await result.current.refreshAll(); });
      await waitFor(() => expect(result.current.selectedBuilding?.jobs[0]?.status).toBe("success"));
      expect(result.current.activeActionIntent).toBeNull();
      expect(calls(EXECUTE)).toHaveLength(1);
      expect(calls(COMMAND).map(([, args]) => args.p_command_id)).toEqual([id(302), id(302), id(302)]);
    },
  );

  it("tải lại khi đang gửi chỉ mở thử lại cùng mã khi chưa tìm thấy kết quả", async () => {
    const registry = createIntentRegistry(() => id(301));
    const intent = registry.begin({
      actorId: "actor-a", organizationId: "org-a", buildingId: id(1), deviceId: id(101),
      actionType: "flush_dns_cache", reason: "Thử", parameters: {},
    });
    registry.observe(intent.id, "SUBMITTING");
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === COMMAND) return { data: null, error: { code: "P0002" } };
      return read(name, args);
    });
    const { result } = mount({ building: id(1), tab: "configuration" });
    await waitFor(() => expect(result.current.activeActionIntent?.status).toBe("SUBMISSION_UNKNOWN"));
    expect(calls(COMMAND).map(([, args]) => args.p_request_id)).toEqual([id(301)]);
    expect(calls(EXECUTE)).toHaveLength(0);
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === BUILDING) return denied();
      return read(name, args);
    });
    await act(async () => {
      await expect(result.current.executeAction(id(1), {
        type: "flush_dns_cache", reason: "Thử", fields: {},
      })).rejects.toThrow();
    });
    expect(result.current.activeActionIntent).toMatchObject({ id: id(301), status: "SUBMISSION_UNKNOWN" });
    expect(calls(EXECUTE)).toHaveLength(0);
  });

  it("lần thử lại hợp lệ giữ nguyên mã yêu cầu và không gửi hai lần khi bấm liên tiếp", async () => {
    const registry = createIntentRegistry(() => id(301));
    const request = { type: "flush_dns_cache", reason: "Kiểm tra DNS", fields: {} } as const;
    const intent = registry.begin({
      actorId: "actor-a", organizationId: "org-a", buildingId: id(1), deviceId: id(101),
      actionType: request.type, reason: request.reason, parameters: request.fields,
    });
    registry.observe(intent.id, "SUBMISSION_UNKNOWN");
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name === COMMAND) return args.p_command_id ? reply(commandDto("QUEUED")) : { data: null, error: { code: "P0002" } };
      if (name === EXECUTE) return reply({
        commandId: id(302), status: "QUEUED", actionType: "FLUSH_DNS_CACHE", reason: request.reason,
        parameters: {}, target: { buildingId: id(1) },
      });
      return read(name, args);
    });
    const { result } = mount({ building: id(1), tab: "configuration" });
    await waitFor(() => expect(result.current.activeActionIntent?.status).toBe("SUBMISSION_UNKNOWN"));
    await waitFor(() => expect(result.current.selectedBuilding?.router.id).toBe(id(101)));
    const submit = result.current.executeAction;
    await act(async () => {
      const accepted = submit(id(1), request);
      await expect(submit(id(1), request)).rejects.toMatchObject({ code: "INTENT_CHANGED" });
      await expect(accepted).resolves.toMatchObject({ id: id(302), status: "queued" });
    });
    expect(calls(EXECUTE).map(([, args]) => args.p_request_id)).toEqual([intent.id]);
    expect(registry.list()).toMatchObject([{ id: intent.id, commandId: id(302), status: "QUEUED" }]);
  });

  it.each(["resolved", "accepted", "different"] as const)(
    "không tạo mã mới nếu lần thử lại không còn đúng yêu cầu đang chờ (%s)", async (scenario) => {
      const registry = createIntentRegistry(() => id(301));
      const intent = registry.begin({
        actorId: "actor-a", organizationId: "org-a", buildingId: id(1), deviceId: id(101),
        actionType: "flush_dns_cache", reason: "Kiểm tra DNS", parameters: {},
      });
      registry.observe(intent.id, "SUBMISSION_UNKNOWN");
      fixture.handleRequest.mockImplementation(async (name, args) => {
        if (name === COMMAND) return { data: null, error: { code: "P0002" } };
        if (name === EXECUTE) return denied();
        return read(name, args);
      });
      const { result } = mount({ building: id(1), tab: "configuration" });
      await waitFor(() => expect(result.current.activeActionIntent?.status).toBe("SUBMISSION_UNKNOWN"));
      await waitFor(() => expect(result.current.selectedBuilding?.router.id).toBe(id(101)));
      // Mô phỏng tab khác cập nhật bộ nhớ trước khi sự kiện storage được xử lý.
      if (scenario === "resolved") registry.observe(intent.id, "SUCCEEDED");
      if (scenario === "accepted") registry.attachCommand(intent.id, id(302), "QUEUED");
      await act(async () => {
        await expect(result.current.executeAction(id(1), {
          type: "flush_dns_cache", reason: scenario === "different" ? "Lý do mới" : "Kiểm tra DNS", fields: {},
        })).rejects.toMatchObject({ code: "INTENT_CHANGED" });
      });
      expect(calls(EXECUTE)).toHaveLength(0);
      expect(registry.list().map(item => item.id)).toEqual(scenario === "resolved" ? [] : [intent.id]);
    },
  );

  it("theo dõi đúng lệnh đang chạy, dừng hỏi khi xong và giữ kết quả cho hộp thao tác", async () => {
    startClock();
    const registry = createIntentRegistry(() => id(301));
    const intent = registry.begin({
      actorId: "actor-a", organizationId: "org-a", buildingId: id(1), deviceId: id(101),
      actionType: "flush_dns_cache", reason: "Thử", parameters: {},
    });
    registry.attachCommand(intent.id, id(302), "RUNNING");
    let done = false;
    fixture.handleRequest.mockImplementation(async (name, args) => {
      if (name !== COMMAND) return read(name, args);
      return reply(commandDto(done ? "SUCCEEDED" : "RUNNING"));
    });
    const { result } = mount({ building: id(1), tab: "configuration" });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(result.current.selectedBuilding?.jobs[0].status).toBe("running");
    done = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(result.current.activeActionIntent).toBeNull();
    expect(result.current.selectedBuilding?.jobs[0].status).toBe("success");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(calls(COMMAND).map(([, args]) => args.p_command_id)).toEqual([id(302), id(302)]);
    expect(registry.list()).toEqual([]);
  });
});
