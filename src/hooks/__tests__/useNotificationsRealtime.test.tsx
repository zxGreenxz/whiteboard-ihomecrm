// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import type { ReactNode } from "react";

type StatusCallback = (status: string, err?: Error) => void;
type ChangeCallback = (payload: unknown) => void;

const harness = vi.hoisted(() => {
  const channels: Array<{
    topic: string;
    bindings: Array<{ type: string; filter: Record<string, unknown>; cb: ChangeCallback }>;
    cb?: StatusCallback;
    system?: ChangeCallback;
  }> = [];
  return {
    channels,
    uid: "u1" as string | null,
    channelFactory: vi.fn((topic: string) => {
      const record = { topic, bindings: [] as Array<{ type: string; filter: Record<string, unknown>; cb: ChangeCallback }>, cb: undefined as StatusCallback | undefined, system: undefined as ChangeCallback | undefined };
      const channel = {
        on: vi.fn((type: string, filter: Record<string, unknown>, cb: ChangeCallback) => {
          // Listener `system` của subscribeResilient (RT-CLIENT-1) không phải binding dữ liệu.
          if (type === "system") { record.system = cb; return channel; }
          record.bindings.push({ type, filter, cb });
          return channel;
        }),
        subscribe: vi.fn((cb: StatusCallback) => {
          record.cb = cb;
          return channel;
        }),
      };
      channels.push(record);
      return channel;
    }),
    removeChannel: vi.fn(() => Promise.resolve("ok")),
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { channel: harness.channelFactory, removeChannel: harness.removeChannel },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: harness.uid ? { id: harness.uid } : null }) }));

import { useNotificationConnectionStatus, useNotificationsRealtime } from "@/hooks/useNotifications";
import { __resetChannelHealthForTest } from "@/lib/realtime/channelHealth";
import { __resetTabNghiForTest } from "@/lib/realtime/tabNghi";
import { GOM_THONG_BAO_MS } from "@/lib/notifications/realtimeSignal";
import { watchCameraBell } from "@/lib/notifications/cameraBell";
import { BANK_NOTICE_MS } from "@/lib/notifications/bankIncoming";

const last = () => harness.channels[harness.channels.length - 1]!;
const emit = (payload: unknown) => last().bindings[0]!.cb(payload);
function hienThi(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}
const dong = (over: Record<string, unknown> = {}) => ({ id: "n1", status: "PENDING", subject: "S", content: "C", push_state: null, ...over });

function setup() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => {
    useNotificationsRealtime();
    return useNotificationConnectionStatus();
  }, { wrapper });
  return { client, invalidate, hook };
}

const bankNotice = (over: Record<string, unknown> = {}) => dong({
  user_id: "u1", organization_id: "org1", channel: "IN_APP", type: "CUSTOM",
  metadata: { event: "BANK_INCOMING" }, created_at: "2026-12-27T15:30:00Z", ...over,
});

function page(client: QueryClient, org: string, actor: string, tab: string) {
  const queryFn = vi.fn(async () => 1);
  const observer = new QueryObserver(client, {
    queryKey: ["bank-reconcile-ledger", org, actor, 1, tab], queryFn, initialData: 0, staleTime: Infinity,
  });
  return { queryFn, stop: observer.subscribe(() => undefined) };
}

describe("kênh notif-<uid> (C1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T08:00:00Z"));
    harness.channels.length = 0;
    harness.uid = "u1";
    harness.channelFactory.mockClear();
    harness.removeChannel.mockClear();
    __resetChannelHealthForTest();
    __resetTabNghiForTest();
    hienThi("visible");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("bù đúng một lần khi Postgres thực sự sẵn sàng sau khi vào kênh", () => {
    const { invalidate } = setup();
    last().cb?.("SUBSCRIBED");
    expect(invalidate).not.toHaveBeenCalled();
    last().system?.({ extension: "postgres_changes", status: "ok" });
    last().system?.({ extension: "postgres_changes", status: "ok" });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("bù chuông tới khi lần tải đầu chưa trả về", async () => {
    const { client, invalidate } = setup();
    invalidate.mockRestore();
    let finish!: (rows: number) => void;
    const load = vi.fn().mockReturnValueOnce(new Promise<number>(resolve => { finish = resolve; })).mockResolvedValue(1);
    const queryKey = ["notifications", "u1", "org1"];
    const stop = new QueryObserver(client, { queryKey, queryFn: load }).subscribe(() => undefined);
    last().system?.({ extension: "postgres_changes", status: "ok" });
    finish(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.getQueryData(queryKey)).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
    stop();
  });

  it("chuông camera tải lại đúng tòa đang xem một lần sau khi gom", async () => {
    const { client } = setup();
    const refresh = vi.fn();
    const stop = watchCameraBell(client, { actorId: "u1", buildingId: "a", organizationId: "org1", refresh });
    const notice = bankNotice({ metadata: {
      v5: "network_link", kind: "OPENED", buildingId: "a", url: "/network-center/buildings/a?tab=cameras",
    } });
    for (let i = 0; i < 3; i++) emit({ eventType: "INSERT", new: notice });
    await vi.advanceTimersByTimeAsync(GOM_THONG_BAO_MS + 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it.each(["hiện lại", "nối lại"])("camera bù một lượt khi %s, kể cả chuông bị lỡ", async (cause) => {
    const { client } = setup();
    act(() => last().cb!("SUBSCRIBED"));
    act(() => last().system!({ extension: "postgres_changes", status: "ok" }));
    const refresh = vi.fn(), other = vi.fn(), closed = vi.fn();
    const view = { actorId: "u1", buildingId: "a", organizationId: "org1", refresh };
    const stop = watchCameraBell(client, view);
    const stopOther = watchCameraBell(client, { ...view, actorId: "u2", refresh: other });
    watchCameraBell(client, { ...view, refresh: closed })();
    if (cause === "hiện lại") {
      hienThi("hidden");
      emit({ eventType: "INSERT", new: bankNotice({ metadata: {
        v5: "network_link", kind: "OPENED", buildingId: "a", url: "/network-center/buildings/a?tab=cameras",
      } }) });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(refresh).not.toHaveBeenCalled();
      act(() => hienThi("visible"));
    } else {
      act(() => last().cb!("CHANNEL_ERROR", new Error("1006")));
      act(() => last().cb!("SUBSCRIBED"));
      act(() => last().system!({ extension: "postgres_changes", status: "ok" }));
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(refresh).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    stop();
    stopOther();
  });

  it("nghe MỌI sự kiện của đúng người (event '*', filter user_id) — không chỉ INSERT", () => {
    setup();
    expect(last().topic).toBe("notif-u1");
    expect(last().bindings).toHaveLength(1);
    expect(last().bindings[0]).toMatchObject({
      type: "postgres_changes",
      filter: { event: "*", schema: "public", table: "notifications", filter: "user_id=eq.u1" },
    });
  });

  it("máy khác đánh dấu đã đọc (UPDATE status) ⇒ làm mới; UPDATE cột drain ⇒ bỏ qua", () => {
    const { invalidate } = setup();
    act(() => emit({ eventType: "UPDATE", old: dong(), new: dong({ push_state: "SENDING" }) }));
    vi.advanceTimersByTime(GOM_THONG_BAO_MS * 4);
    expect(invalidate).not.toHaveBeenCalled();
    act(() => emit({ eventType: "UPDATE", old: dong(), new: dong({ status: "READ" }) }));
    vi.advanceTimersByTime(GOM_THONG_BAO_MS);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["notifications"] });
  });

  it("markAll ở máy khác (300 UPDATE liền nhau) chỉ gây một lần làm mới", () => {
    const { invalidate } = setup();
    act(() => {
      for (let i = 0; i < 300; i++) emit({ eventType: "UPDATE", old: dong({ id: `n${i}` }), new: dong({ id: `n${i}`, status: "READ" }) });
    });
    vi.advanceTimersByTime(GOM_THONG_BAO_MS);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("DELETE/INSERT làm mới", () => {
    const { invalidate } = setup();
    act(() => emit({ eventType: "DELETE", old: dong(), new: {} }));
    vi.advanceTimersByTime(GOM_THONG_BAO_MS);
    act(() => emit({ eventType: "INSERT", old: {}, new: dong() }));
    vi.advanceTimersByTime(GOM_THONG_BAO_MS);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("tiền vào: gom đúng trang, công ty và người nhận, kể cả khi chuông chỉ đổi giờ", async () => {
    const { client, invalidate } = setup();
    invalidate.mockRestore();
    const ledger = page(client, "org1", "u1", "incoming");
    const ignore = [page(client, "org2", "u1", "vouchers"), page(client, "org1", "u2", "incoming"),
      page(client, "org1", "u1", "labels"), page(client, "org1", "u1", "detail")];
    try {
      const old = bankNotice();
      const time = bankNotice({ created_at: "2026-12-27T15:31:00Z" });
      for (let i = 0; i < 5; i++) emit({ eventType: "INSERT", new: old });
      await vi.advanceTimersByTimeAsync(GOM_THONG_BAO_MS);
      expect(ledger.queryFn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(BANK_NOTICE_MS);
      expect(ledger.queryFn).toHaveBeenCalledOnce();
      emit({ eventType: "UPDATE", old, new: time });
      await vi.advanceTimersByTimeAsync(GOM_THONG_BAO_MS + BANK_NOTICE_MS);
      expect(ledger.queryFn).toHaveBeenCalledTimes(2);
      emit({ eventType: "UPDATE", old, new: bankNotice({ status: "READ" }) });
      emit({ eventType: "INSERT", new: bankNotice({ user_id: "u2" }) });
      emit({ eventType: "INSERT", new: bankNotice({ metadata: { event: "SALE_DEPOSIT_INBOX" } }) });
      await vi.advanceTimersByTimeAsync(GOM_THONG_BAO_MS + BANK_NOTICE_MS);
      expect(ledger.queryFn).toHaveBeenCalledTimes(2);
      for (const other of ignore) expect(other.queryFn).not.toHaveBeenCalled();
    } finally {
      ledger.stop();
      for (const other of ignore) other.stop();
    }
  });

  it("tiền vào: nối lại sau gián đoạn chỉ đọc lại trang đang mở", async () => {
    const { client, invalidate } = setup();
    invalidate.mockRestore();
    const ledger = page(client, "org1", "u1", "vouchers");
    const inactive = page(client, "org1", "u1", "incoming");
    inactive.stop();
    try {
      act(() => last().cb!("CHANNEL_ERROR", new Error("1006")));
      act(() => last().cb!("SUBSCRIBED"));
      await vi.advanceTimersByTimeAsync(BANK_NOTICE_MS);
      expect(ledger.queryFn).toHaveBeenCalledOnce();
      expect(inactive.queryFn).not.toHaveBeenCalled();
    } finally {
      ledger.stop();
    }
  });

  it("rớt kênh rồi nối lại ⇒ bắt kịp NGAY (không chờ gom); trạng thái chuông đọc từ channelHealth", () => {
    const { invalidate, hook } = setup();
    expect(hook.result.current).toBe("connecting");
    act(() => last().cb!("SUBSCRIBED"));
    expect(hook.result.current).toBe("connected");
    expect(invalidate).not.toHaveBeenCalled();
    act(() => last().cb!("CHANNEL_ERROR", new Error("1006")));
    expect(hook.result.current).toBe("interrupted");
    act(() => last().cb!("SUBSCRIBED"));
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(hook.result.current).toBe("connected");
  });

  it("tiền đến dồn: đọc bù cuối nhịp, không đọc lúc ẩn, đã đổi bộ lọc hoặc thoát tài khoản", async () => {
    const { client, invalidate, hook } = setup();
    invalidate.mockRestore();
    const ledger = page(client, "org1", "u1", "incoming");
    const alert = () => emit({ eventType: "INSERT", new: bankNotice() });
    alert();
    await vi.advanceTimersByTimeAsync(5_000);
    alert();
    await vi.advanceTimersByTimeAsync(5_000);
    alert();
    await vi.advanceTimersByTimeAsync(4_900);
    expect(ledger.queryFn).not.toHaveBeenCalled();
    act(() => hienThi("hidden"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ledger.queryFn).not.toHaveBeenCalled();
    act(() => hienThi("visible"));
    await vi.advanceTimersByTimeAsync(0);
    expect(ledger.queryFn).toHaveBeenCalledOnce();
    alert();
    await vi.advanceTimersByTimeAsync(GOM_THONG_BAO_MS);
    ledger.stop();
    const other = page(client, "org1", "u1", "vouchers");
    await vi.advanceTimersByTimeAsync(BANK_NOTICE_MS);
    expect(ledger.queryFn).toHaveBeenCalledOnce();
    expect(other.queryFn).not.toHaveBeenCalled();
    alert();
    await vi.advanceTimersByTimeAsync(GOM_THONG_BAO_MS);
    hook.unmount();
    await vi.advanceTimersByTimeAsync(BANK_NOTICE_MS);
    expect(other.queryFn).not.toHaveBeenCalled();
    other.stop();
  });

  it("tab ẩn: thông báo tới không tải lần nào; hiện lại tải đúng một lượt, kể cả kênh vừa rớt rồi nối lại", () => {
    const { invalidate } = setup();
    act(() => last().cb!("SUBSCRIBED"));
    hienThi("hidden");
    for (let i = 0; i < 5; i += 1) {
      act(() => emit({ eventType: "INSERT", old: {}, new: dong({ id: `n${i}` }) }));
      vi.advanceTimersByTime(5_000);
    }
    expect(invalidate).not.toHaveBeenCalled();
    act(() => hienThi("visible"));
    expect(invalidate).toHaveBeenCalledTimes(1);

    hienThi("hidden");
    act(() => emit({ eventType: "INSERT", old: {}, new: dong({ id: "n9" }) }));
    vi.advanceTimersByTime(20_000);
    act(() => last().cb!("CHANNEL_ERROR", new Error("1000")));
    act(() => last().cb!("SUBSCRIBED"));
    act(() => hienThi("visible"));
    vi.advanceTimersByTime(60_000);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("chưa đăng nhập: không mở kênh, chuông 'connecting'; tháo hook thì gỡ kênh và huỷ lần làm mới đang chờ", () => {
    harness.uid = null;
    const first = setup();
    expect(harness.channelFactory).not.toHaveBeenCalled();
    expect(first.hook.result.current).toBe("connecting");
    first.hook.unmount();
    harness.uid = "u1";
    const { invalidate, hook } = setup();
    act(() => emit({ eventType: "INSERT", new: dong(), old: {} }));
    hook.unmount();
    vi.advanceTimersByTime(GOM_THONG_BAO_MS * 4);
    expect(invalidate).not.toHaveBeenCalled();
    expect(harness.removeChannel).toHaveBeenCalledOnce();
  });
});
