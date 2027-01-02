// @vitest-environment jsdom
// Chạy tabNghi + subscribeResilient với THƯ VIỆN realtime thật (supabase-js, phoenix), chỉ giả
// WebSocket. Test dùng client giả không thấy được listener visibilitychange của chính phoenix.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DO_TRE = vi.hoisted(() => ({ mo: 200, sanSang: 1_500 }));
const MANG = vi.hoisted(() => ({ mat: false }));

const { supabase, sockets } = vi.hoisted(() => {
  const sockets: Array<{ readyState: number; topics: string[]; rot: () => void }> = [];
  return { supabase: {} as Record<string, unknown>, sockets };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase }));

import { createClient } from "@supabase/supabase-js";
import { subscribeResilient } from "@/lib/realtime/subscribeResilient";
import { __resetChannelHealthForTest, getRealtimeHealth } from "@/lib/realtime/channelHealth";
import { AN_QUA_LAU_MS, __resetTabNghiForTest } from "@/lib/realtime/tabNghi";

type TinNhan = [string | null, string | null, string, string, Record<string, unknown>];

/** Server Realtime tối thiểu: nhận join/leave, trả `system` ok sau DO_TRE.sanSang. */
class WebSocketGia {
  static readonly CONNECTING = 0;
  readyState = 0;
  bufferedAmount = 0;
  topics: string[] = [];
  onopen?: (e: unknown) => void;
  onclose?: (e: unknown) => void;
  onerror?: (e: unknown) => void;
  onmessage?: (e: { data: string }) => void;
  constructor() {
    sockets.push(this);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (MANG.mat) {
        this.rot();
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    }, DO_TRE.mo);
  }
  send(raw: string) {
    const [jr, ref, topic, ev, payload] = JSON.parse(raw) as TinNhan;
    const tra = (response: unknown) => this.tin([jr, ref, topic, "phx_reply", { status: "ok", response }]);
    if (ev !== "phx_join") {
      setTimeout(() => tra({}), 20);
      return;
    }
    this.topics.push(topic);
    const { config } = payload as { config: { postgres_changes?: object[] } };
    const bindings = (config.postgres_changes ?? []).map((b, i) => ({ ...b, id: i + 1 }));
    setTimeout(() => tra({ postgres_changes: bindings }), 50);
    setTimeout(() => this.tin([jr, null, topic, "system", {
      extension: "postgres_changes", status: "ok", message: "Subscribed to PostgreSQL", channel: topic,
    }]), 50 + DO_TRE.sanSang);
  }
  private tin(m: TinNhan) {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) });
  }
  /** Đứt đường truyền: trình duyệt báo đóng với mã 1006. */
  rot() {
    this.readyState = 3;
    this.onclose?.({ type: "close", code: 1006 });
  }
  close() {
    if (this.readyState >= 2) return;
    const dangMo = this.readyState === 1;
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      this.onclose?.({ type: "close", code: dangMo ? 1000 : 1006 });
    }, 20);
  }
}

const chay = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/**
 * Trình duyệt chạy hết microtask sau MỖI listener; dispatchEvent từ mã thì không. Tách hai chặng
 * document → window để phoenix (gắn ở window) chạy sau microtask của tabNghi, như trình duyệt thật.
 */
async function hienThi(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
  for (let i = 0; i < 200; i += 1) await Promise.resolve();
  window.dispatchEvent(new Event("visibilitychange"));
}

describe("tab nghỉ với thư viện realtime thật", () => {
  const don: Array<() => void> = [];
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T01:00:00Z"));
    sockets.length = 0;
    MANG.mat = false;
    __resetChannelHealthForTest();
    __resetTabNghiForTest();
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await hienThi("visible");
    const client = createClient("https://abc.test", "khoa-gia", {
      accessToken: () => Promise.resolve("token-gia"),
      realtime: { transport: WebSocketGia as never },
    });
    Object.assign(supabase, {
      channel: client.channel.bind(client),
      removeChannel: client.removeChannel.bind(client),
      getChannels: client.getChannels.bind(client),
      realtime: client.realtime,
    });
  });
  afterEach(async () => {
    for (const f of don.splice(0)) f();
    await chay(1_000);
    __resetTabNghiForTest();
    warn.mockRestore();
    vi.useRealTimers();
  });

  function moKenh(id: string) {
    const onResync = vi.fn();
    don.push(subscribeResilient({
      id,
      topic: id,
      bind: (c) => c.on("postgres_changes", { event: "*", schema: "public", table: id }, () => undefined),
      onResync,
    }));
    return onResync;
  }

  it.each([
    ["mạng nhanh", 200, 1_500],
    ["mạng chậm", 1_200, 1_800],
  ])("ẩn quá 10 phút rồi hiện lại (%s): một socket, mỗi kênh vào một lần, tải một lượt, không cảnh báo", async (_ten, moMs, sanSangMs) => {
    Object.assign(DO_TRE, { mo: moMs, sanSang: sanSangMs });
    const hub = moKenh("hub");
    const notif = moKenh("notif");
    await chay(5_000);
    expect(getRealtimeHealth().state).toBe("connected");
    expect(sockets).toHaveLength(1);

    await hienThi("hidden");
    await chay(AN_QUA_LAU_MS + 1_000);
    expect(sockets[0].readyState).toBe(3);
    expect((supabase.getChannels as () => unknown[])()).toHaveLength(0);
    // Nghỉ thêm nhiều giờ: không tự nối lại.
    await chay(3 * 60 * 60_000);
    expect(sockets).toHaveLength(1);

    await hienThi("visible");
    await chay(60_000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].topics).toEqual(["realtime:hub:r1", "realtime:notif:r1"]);
    expect(hub).toHaveBeenCalledTimes(1);
    expect(notif).toHaveBeenCalledTimes(1);
    expect(getRealtimeHealth().state).toBe("connected");
    expect(warn).not.toHaveBeenCalled();
  });

  it("Broadcast giữ nguyên topic khi vào lại ngay và sau khi tab nghỉ, bắt kịp ngay lúc join", async () => {
    Object.assign(DO_TRE, { mo: 200, sanSang: 1_500 });
    const onResync = vi.fn();
    const open = () => subscribeResilient({
      id: "box", topic: "box-u1", broadcastOnly: true, resyncOnFirstReady: true,
      bind: (c) => c.on("broadcast", { event: "changed" }, vi.fn()), onResync,
    });
    const stop = open();
    await chay(500);
    expect(onResync).toHaveBeenCalledTimes(1);
    stop();
    don.push(open());
    await chay(500);
    expect(sockets[0].topics).toEqual(["realtime:box-u1", "realtime:box-u1"]);
    expect(onResync).toHaveBeenCalledTimes(2);

    await hienThi("hidden");
    await chay(AN_QUA_LAU_MS + 1_000);
    await hienThi("visible");
    await chay(500);
    expect(sockets.at(-1)!.topics).toEqual(["realtime:box-u1"]);
    expect(onResync).toHaveBeenCalledTimes(3);
    await chay(15_000);
    expect(onResync).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
  });

  function matMang() {
    MANG.mat = true;
    sockets.at(-1)!.rot();
  }

  it("tab đang xem rớt mạng 20 giây: có mạng là nối lại ngay, không đợi nhịp thử lại, mỗi kênh tải một lượt", async () => {
    Object.assign(DO_TRE, { mo: 200, sanSang: 500 });
    const hub = moKenh("hub");
    const notif = moKenh("notif");
    await chay(5_000);
    matMang();
    await chay(20_000);
    expect(getRealtimeHealth().state).toBe("interrupted");
    const daThu = sockets.length;

    MANG.mat = false;
    window.dispatchEvent(new Event("online"));
    await chay(1_000);
    expect(getRealtimeHealth().state).toBe("connected");
    expect(hub).toHaveBeenCalledTimes(1);
    expect(notif).toHaveBeenCalledTimes(1);
    await chay(120_000);
    expect(sockets).toHaveLength(daThu + 1);
    expect(hub).toHaveBeenCalledTimes(1);
    expect(notif).toHaveBeenCalledTimes(1);
  });

  it("có mạng đúng lúc thư viện đang tự nối: không cắt lượt đó, không mở thêm socket", async () => {
    Object.assign(DO_TRE, { mo: 400, sanSang: 500 });
    const hub = moKenh("hub");
    await chay(5_000);
    matMang();
    MANG.mat = false;
    await chay(1_100);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].readyState).toBe(0);
    window.dispatchEvent(new Event("online"));
    await chay(60_000);
    expect(sockets).toHaveLength(2);
    expect(hub).toHaveBeenCalledTimes(1);
  });

  it("trình duyệt báo có mạng nhưng vẫn chưa nối được: thư viện vẫn tự thử lại tới khi nối xong", async () => {
    Object.assign(DO_TRE, { mo: 200, sanSang: 500 });
    const hub = moKenh("hub");
    await chay(5_000);
    matMang();
    await chay(20_000);
    window.dispatchEvent(new Event("online"));
    await chay(5_000);
    expect(hub).toHaveBeenCalledTimes(1);
    MANG.mat = false;
    await chay(30_000);
    expect(getRealtimeHealth().state).toBe("connected");
    expect(hub).toHaveBeenCalledTimes(2);
  });
});
