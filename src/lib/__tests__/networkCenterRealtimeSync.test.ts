// @vitest-environment jsdom
// Kênh realtime Network Center (A7, 21/10/2026 — RT-OTHER-1/2/7).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StatusCallback = (status: string, err?: Error) => void;
type Handler = (payload: unknown) => void;

const harness = vi.hoisted(() => {
  const channels: Array<{
    topic: string;
    handlers: Map<string, Handler>;
    on: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
    cb?: StatusCallback;
    system?: Handler;
  }> = [];
  return {
    channels,
    channelFactory: vi.fn((topic: string) => {
      const channel = {
        topic,
        handlers: new Map<string, Handler>(),
        on: vi.fn((event: string, filter: { table: string }, handler: Handler) => {
          // Listener `system` của subscribeResilient (RT-CLIENT-1) không phải bảng.
          if (event === "system") {
            channel.system = handler;
            return channel;
          }
          channel.handlers.set(filter.table, handler);
          return channel;
        }),
        subscribe: vi.fn((cb: StatusCallback) => {
          channel.cb = cb;
          return channel;
        }),
        cb: undefined as StatusCallback | undefined,
        system: undefined as Handler | undefined,
      };
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(() => Promise.resolve("ok")),
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: harness.channelFactory, removeChannel: harness.removeChannel,
    realtime: { disconnect: async () => undefined, setAuth: async () => undefined },
  },
}));

import {
  subscribeNetworkCenterRealtime,
  type NetworkCenterRealtimeContext,
} from "@/lib/network-center/realtimeSync";
import { networkCenterQueryKeys } from "@/lib/network-center/queryKeys";
import {
  NETWORK_CENTER_REFRESH_MS as INTERVAL,
  NETWORK_CENTER_REFRESH_OFFSET_MS as OFFSET,
  networkCenterRefreshDelay,
  scheduleNetworkCenterRefresh,
} from "@/lib/network-center/refreshPolicy";
import { __resetChannelHealthForTest } from "@/lib/realtime/channelHealth";
import { __resetTabNghiForTest } from "@/lib/realtime/tabNghi";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

const FLEET = networkCenterQueryKeys.fleet("actor-a", ["org-a"]);
const HOUR = Date.parse("2026-10-21T08:00:00Z");
const query = (queryKey: readonly unknown[], active = false, error?: Error) => ({
  queryKey, isActive: () => active, state: { status: error ? "error" : "success", error },
});

describe("subscribeNetworkCenterRealtime", () => {
  let invalidateQueries: ReturnType<typeof vi.fn>;
  let context: NetworkCenterRealtimeContext;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(HOUR + OFFSET);
    harness.channels.length = 0;
    harness.channelFactory.mockClear();
    harness.removeChannel.mockClear();
    __resetChannelHealthForTest();
    setVisibility("visible");
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    invalidateQueries = vi.fn(async () => undefined);
    context = {
      selectedBuildingId: "building-a",
      fleetKey: FLEET,
      organizationIdOf: () => "org-a",
    };
  });

  afterEach(() => {
    __resetTabNghiForTest();
    warn.mockRestore();
    vi.useRealTimers();
  });

  function open() {
    return subscribeNetworkCenterRealtime({
      actorId: "actor-a",
      queryClient: { invalidateQueries } as never,
      getContext: () => context,
    });
  }
  const channel = () => harness.channels[harness.channels.length - 1];
  const fire = (table: string, payload: unknown = {}) => {
    const handler = channel().handlers.get(table);
    expect(handler, `không nghe ${table}`).toBeTypeOf("function");
    handler!(payload);
  };
  const candidates = [
    FLEET,
    networkCenterQueryKeys.fleet("actor-b", ["org-a"]),
    networkCenterQueryKeys.fleet("actor-a", ["org-b"]),
    ...["building-a", "building-b", "building-z"].flatMap(id => [
      networkCenterQueryKeys.building("actor-a", "org-a", id),
      networkCenterQueryKeys.aruba("actor-a", "org-a", id),
      networkCenterQueryKeys.h196a("actor-a", "org-a", id),
      networkCenterQueryKeys.building("actor-a", "org-b", id),
    ]),
  ];
  const keys = () => candidates.filter(queryKey =>
    invalidateQueries.mock.calls.some(([filter]) => filter.predicate(query(queryKey))),
  );

  it("mở MỘT kênh network-center-<actor>, nghe đúng 4 bảng — không có nhịp tim worker", () => {
    const stop = open();
    expect(harness.channelFactory).toHaveBeenCalledTimes(1);
    expect(channel().topic).toBe("network-center-actor-a");
    expect([...channel().handlers.keys()].sort()).toEqual([
      "network_command_events",
      "network_device_current",
      "network_incidents",
      "network_interface_current",
    ]);
    stop();
  });

  it("hẹn theo mốc phút 00 và 30 cộng độ lệch cố định của phiên, không trôi dần", () => {
    expect(OFFSET).toBeGreaterThanOrEqual(12_000);
    expect(OFFSET).toBeLessThan(30_000);
    expect(networkCenterRefreshDelay(HOUR)).toBe(OFFSET);
    expect(networkCenterRefreshDelay(HOUR + 15 * 60_000)).toBe(15 * 60_000 + OFFSET);
    expect(networkCenterRefreshDelay(HOUR + 30 * 60_000)).toBe(OFFSET);
    expect(networkCenterRefreshDelay(HOUR + OFFSET)).toBe(INTERVAL);
    expect(networkCenterRefreshDelay(HOUR + INTERVAL - 500)).toBe(500 + OFFSET);
  });

  it("tab ẩn nhiều mốc chỉ giữ một lượt chờ, hủy lịch không chạy bù", async () => {
    const refresh = vi.fn();
    const cancel = scheduleNetworkCenterRefresh(refresh);
    setVisibility("hidden");
    vi.advanceTimersByTime(INTERVAL * 3 + 30_000);
    expect(refresh).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(INTERVAL - 30_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    setVisibility("hidden");
    vi.advanceTimersByTime(INTERVAL);
    cancel();
    setVisibility("visible");
    vi.advanceTimersByTime(INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("không có sự kiện thì chỉ đọc mục đang xem cùng danh sách, phục hồi lỗi mạng", () => {
    const stop = open();
    vi.advanceTimersByTime(INTERVAL);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    const [filter, options] = invalidateQueries.mock.calls[0];
    expect(options).toEqual({ cancelRefetch: false });
    expect(filter.predicate(query(FLEET, true))).toBe(true);
    const key = networkCenterQueryKeys.building("actor-a", "org-a", "building-a");
    const other = networkCenterQueryKeys.building("actor-a", "org-a", "building-b");
    expect(filter.predicate(query(key, true))).toBe(true);
    expect(filter.predicate(query([...key, "tab", "clients"], true))).toBe(true);
    expect(filter.predicate(query([...key, "tab", "audit"]))).toBe(false);
    for (const section of ["camera", "camera-shares", "intent"]) {
      expect(filter.predicate(query([...key, section], true))).toBe(false);
    }
    expect(filter.predicate(query(other, true))).toBe(false);
    expect(filter.predicate(query([...other, "fleet-detail"], true))).toBe(false);
    expect(filter.predicate(query(other, true, new Error("offline")))).toBe(true);
    const networkError = Object.assign(new Error(), { name: "NetworkCenterRepositoryError", code: "" });
    expect(filter.predicate(query(other, true, networkError))).toBe(true);
    const timeout = Object.assign(new Error(), { name: "NetworkCenterRepositoryError", code: "57014" });
    expect(filter.predicate(query(key, true, timeout))).toBe(true);
    const denied = Object.assign(new Error(), { name: "NetworkCenterRepositoryError", code: "42501" });
    expect(filter.predicate(query(other, true, denied))).toBe(false);
    stop();
  });

  it("không hỏi lại dữ liệu bị từ chối kể cả khi có sự kiện hoặc nối lại", () => {
    const stop = open();
    channel().cb!("SUBSCRIBED");
    for (const table of ["network_incidents", "network_device_current"]) {
      fire(table, { new: { building_id: "building-a" } });
    }
    vi.advanceTimersByTime(INTERVAL);
    channel().cb!("CHANNEL_ERROR", new Error("socket"));
    channel().cb!("SUBSCRIBED");
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    const key = networkCenterQueryKeys.building("actor-a", "org-a", "building-a");
    const alert = ["network-center", "actor-a", "org-a", "camera-alerts", "production"];
    const denied = Object.assign(new Error(), { code: "42501" });
    const expired = Object.assign(new Error(), { code: "PGRST301" });
    for (const [filter] of invalidateQueries.mock.calls) {
      for (const target of [FLEET, key, [...key, "aruba"], [...key, "h196a"], [...key, "tab", "overview"],
        [...alert, "settings"], [...alert, "deliveries", "ALL"]]) {
        expect(filter.predicate(query(target, true, denied))).toBe(false);
        expect(filter.predicate(query(target, true, expired))).toBe(false);
        expect(filter.predicate(query(target, true))).toBe(true);
      }
      expect(filter.predicate(query([...alert, "settings"]))).toBe(false);
      expect(filter.predicate(query([...alert, "deliveries", "FAILED"]))).toBe(false);
      expect(filter.predicate(query([...alert, "zalo-groups", "ABC"], true))).toBe(false);
      expect(filter.predicate(query([...alert.slice(0, 4), "demo", "settings"], true))).toBe(false);
    }
    stop();
  });

  it("gom đủ cả sự kiện ngay sát mốc rồi làm mới đúng danh sách và tòa đã thay đổi", () => {
    const stop = open();
    fire("network_device_current", { new: { building_id: "BUILDING-B" } });
    vi.advanceTimersByTime(INTERVAL - 1);
    fire("network_interface_current", { new: { building_id: "building-b" } });
    expect(invalidateQueries).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(keys()).toEqual([
      FLEET,
      networkCenterQueryKeys.building("actor-a", "org-a", "building-b"),
      networkCenterQueryKeys.aruba("actor-a", "org-a", "building-b"),
      networkCenterQueryKeys.h196a("actor-a", "org-a", "building-b"),
    ]);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateQueries.mock.calls[0][0].queryKey).toEqual(networkCenterQueryKeys.user("actor-a"));
    stop();
  });

  it("40 event của 20 toà chỉ duyệt một lần, gồm cả Aruba và H196A", () => {
    const stop = open();
    const ids = Array.from({ length: 20 }, (_, i) => "building-" + i);
    for (const building_id of ids) {
      fire("network_device_current", { new: { building_id } });
      fire("network_interface_current", { new: { building_id } });
    }
    vi.advanceTimersByTime(INTERVAL);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    const filter = invalidateQueries.mock.calls[0][0];
    expect(filter.predicate(query(FLEET))).toBe(true);
    for (const id of ids) {
      for (const key of ["building", "aruba", "h196a"] as const) {
        expect(filter.predicate(query(networkCenterQueryKeys[key]("actor-a", "org-a", id)))).toBe(true);
      }
    }
    stop();
  });

  it.each([
    ["network_command_events", ["intent", "changes", "overview", "audit"]],
    ["network_incidents", ["overview", "audit"]],
    ["network_device_current", ["aruba", "h196a", "clients"]],
    ["network_interface_current", []],
  ] as const)("chỉ nạp lại nguồn liên quan đến %s", (table, included) => {
    const stop = open();
    fire(table, { new: { building_id: "building-a" } });
    vi.advanceTimersByTime(INTERVAL);
    const filter = invalidateQueries.mock.calls[0][0];
    const key = networkCenterQueryKeys.building("actor-a", "org-a", "building-a");
    const candidates = [
      ["intent", "cmd"], ["aruba"], ["h196a"], ["camera", "production", "snapshot"],
      ["tab", "changes"], ["tab", "overview"], ["tab", "audit"], ["tab", "clients"],
    ];
    expect(filter.predicate(query(key))).toBe(true);
    expect(filter.predicate(query([...key, "fleet-detail"]))).toBe(true);
    expect(filter.predicate(query([...networkCenterQueryKeys.building("actor-a", "org-b", "building-a"), "fleet-detail"]))).toBe(false);
    expect(filter.predicate(query([...networkCenterQueryKeys.building("actor-b", "org-a", "building-a"), "fleet-detail"]))).toBe(false);
    for (const tail of candidates) {
      const name = tail[0] === "tab" ? tail[1] : tail[0];
      expect(filter.predicate(query([...key, ...tail])), name)
        .toBe(included.some((item) => item === name));
      expect(filter.predicate(query([...networkCenterQueryKeys.building("actor-b", "org-a", "building-a"), ...tail]))).toBe(false);
    }
    stop();
  });

  it("đổi toà KHÔNG dựng lại kênh; sự kiện lệnh đọc toà đang chọn LÚC NHẬN", () => {
    const stop = open();
    context = { ...context, selectedBuildingId: "building-z" };
    fire("network_command_events", { new: { command_id: "cmd" } });
    vi.advanceTimersByTime(INTERVAL);
    expect(harness.channelFactory).toHaveBeenCalledTimes(1);
    expect(keys()).toContainEqual(networkCenterQueryKeys.building("actor-a", "org-a", "building-z"));
    stop();
  });

  it("ẩn 64 giây rồi hiện lại không nạp lại mọi tòa trước mốc", () => {
    const stop = open();
    channel().cb!("SUBSCRIBED");
    setVisibility("hidden");
    vi.advanceTimersByTime(64_000);
    setVisibility("visible");
    vi.advanceTimersByTime(5_000);
    expect(invalidateQueries).not.toHaveBeenCalled();
    stop();
  });

  it("ẩn đúng lúc đến mốc, hiện lại chỉ chạy một lần", () => {
    const stop = open();
    vi.advanceTimersByTime(INTERVAL - 20_000);
    setVisibility("hidden");
    fire("network_incidents", { new: { building_id: "building-a" } });
    vi.advanceTimersByTime(30_000);
    expect(invalidateQueries).not.toHaveBeenCalled();
    setVisibility("visible");
    vi.advanceTimersByTime(0);
    expect(keys()).toContainEqual(FLEET);
    const calls = invalidateQueries.mock.calls.length;
    expect(calls).toBe(1);
    vi.advanceTimersByTime(30_000);
    expect(invalidateQueries.mock.calls.length).toBe(calls);
    stop();
  });

  it("kênh đã nghỉ khi tab ẩn lâu, lần nối lại bù cả lịch đang chờ", async () => {
    const stop = open();
    channel().cb!("SUBSCRIBED");
    fire("network_incidents", { new: { building_id: "building-a" } });
    setVisibility("hidden");
    await vi.advanceTimersByTimeAsync(INTERVAL * 2 + 45_000);
    expect(invalidateQueries).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.channels).toHaveLength(2);
    channel().cb!("SUBSCRIBED");
    // Kênh đã mở, chờ postgres_changes xác nhận nhận được sự kiện.
    expect(invalidateQueries).not.toHaveBeenCalled();
    channel().system!({ extension: "postgres_changes", status: "ok" });
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    stop();
  });

  it("dọn kênh chỉ đánh dấu cũ các dữ liệu đang chờ, không gọi lại RPC", () => {
    const stop = open();
    fire("network_device_current", { new: { building_id: "building-a" } });
    stop();
    expect(keys()).toContainEqual(FLEET);
    expect(invalidateQueries.mock.calls[0][0].refetchType).toBe("none");
    vi.advanceTimersByTime(INTERVAL);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(harness.removeChannel).toHaveBeenCalledTimes(1);
  });

  it("khi nối lại chỉ bù một lượt cho dữ liệu mạng, camera dùng lịch riêng", () => {
    const stop = open();
    channel().cb!("SUBSCRIBED");
    fire("network_device_current", { new: { building_id: "building-a" } });
    channel().cb!("CHANNEL_ERROR", new Error("socket"));
    channel().cb!("SUBSCRIBED");
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateQueries.mock.calls[0][0]).toMatchObject({
      queryKey: networkCenterQueryKeys.user("actor-a"),
      refetchType: "active",
    });
    const filter = invalidateQueries.mock.calls[0][0];
    const key = networkCenterQueryKeys.building("actor-a", "org-a", "building-b");
    expect(filter.predicate(query(key, true))).toBe(true);
    for (const section of ["camera", "camera-shares"]) {
      expect(filter.predicate(query([...key, section], true))).toBe(false);
    }
    vi.advanceTimersByTime(INTERVAL - 1);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    stop();
  });
});
