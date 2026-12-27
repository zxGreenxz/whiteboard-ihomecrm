// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query";

type StatusCallback = (status: string, err?: Error) => void;
type Kenh = {
  topic: string;
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  cb?: StatusCallback;
};

const harness = vi.hoisted(() => {
  const channels: Kenh[] = [];
  const nhatKy: string[] = [];
  return {
    socket: { daNoi: false, dangNoi: false },
    channels,
    nhatKy,
    channelFactory: vi.fn((topic: string) => {
      nhatKy.push(`mở ${topic}`);
      const channel: Kenh = {
        topic,
        on: vi.fn(() => channel),
        subscribe: vi.fn((cb: StatusCallback) => {
          channel.cb = cb;
          return channel;
        }),
      };
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn((channel: Kenh) => {
      nhatKy.push(`gỡ ${channel.topic}`);
      return Promise.resolve("ok");
    }),
    disconnect: vi.fn(() => {
      nhatKy.push("đóng socket");
      return Promise.resolve("ok");
    }),
    setAuth: vi.fn(() => {
      nhatKy.push("lấy token");
      return Promise.resolve();
    }),
    connect: vi.fn(() => {
      nhatKy.push("mở socket");
    }),
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: harness.channelFactory,
    removeChannel: harness.removeChannel,
    realtime: {
      disconnect: harness.disconnect,
      setAuth: harness.setAuth,
      connect: harness.connect,
      isConnected: () => harness.socket.daNoi,
      isConnecting: () => harness.socket.dangNoi,
    },
  },
}));

import { subscribeResilient } from "@/lib/realtime/subscribeResilient";
import { __resetChannelHealthForTest, getRealtimeHealth } from "@/lib/realtime/channelHealth";
import { createHubInvalidationCollector } from "@/lib/realtime/hubCollector";
import { QueryCacheTheoTab } from "@/lib/realtime/queryCacheTheoTab";
import { AN_QUA_LAU_MS, CHO_SAN_SANG_MS, __resetTabNghiForTest, khiDuocXem } from "@/lib/realtime/tabNghi";
import { SYNC_ENTRIES } from "@/hooks/realtime";

const cuoi = () => harness.channels[harness.channels.length - 1];
const SAN_SANG = { extension: "postgres_changes", status: "ok", message: "Subscribed to PostgreSQL" };
function sanSang(channel: Kenh) {
  channel.cb!("SUBSCRIBED");
  const call = channel.on.mock.calls.find((args: unknown[]) => args[0] === "system");
  (call![2] as (payload: unknown) => void)(SAN_SANG);
}
function hienThi(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}
const chay = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
function mo(id: string, onResync = vi.fn()) {
  const stop = subscribeResilient({ id, topic: id, bind: (c) => c, onResync });
  sanSang(cuoi());
  return { stop, onResync };
}

describe("tab không ai nhìn thì nghỉ", () => {
  const don: Array<() => void> = [];
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T01:00:00Z"));
    harness.channels.length = 0;
    harness.nhatKy.length = 0;
    Object.assign(harness.socket, { daNoi: false, dangNoi: false });
    vi.clearAllMocks();
    __resetChannelHealthForTest();
    __resetTabNghiForTest();
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    hienThi("visible");
  });
  afterEach(() => {
    for (const f of don.splice(0)) f();
    onlineManager.setOnline(true);
    __resetTabNghiForTest();
    hienThi("visible");
    warn.mockRestore();
    vi.useRealTimers();
  });

  it("ẩn đủ 10 phút: đóng socket, rời mọi kênh, store sức khoẻ trống nên không có dải cảnh báo", async () => {
    const hub = mo("hub");
    const notif = mo("notif");
    don.push(hub.stop, notif.stop);
    const cu = [...harness.channels];
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS - 1);
    expect(harness.disconnect).not.toHaveBeenCalled();
    await chay(1);
    expect(harness.nhatKy.slice(2)).toEqual(["đóng socket", "gỡ hub", "gỡ notif"]);
    // Callback muộn của kênh vừa rời không được tính là rớt và không dựng lại kênh.
    for (const channel of cu) channel.cb!("CLOSED");
    await chay(60 * 60_000);
    expect(getRealtimeHealth()).toMatchObject({ channels: {}, interruptedSince: null });
    expect(harness.channels).toHaveLength(2);
    expect(hub.onResync).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("hiện lại sau khi nghỉ: lấy token mới, mở kênh mới, đợi sẵn sàng rồi bắt kịp mỗi kênh đúng một lượt", async () => {
    const hub = mo("hub");
    const notif = mo("notif");
    don.push(hub.stop, notif.stop);
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS + 60_000);
    harness.nhatKy.length = 0;
    hienThi("visible");
    await chay();
    expect(harness.nhatKy).toEqual(["lấy token", "mở hub:r1", "mở notif:r1"]);
    expect(getRealtimeHealth().state).toBe("connecting");
    expect(hub.onResync).not.toHaveBeenCalled();
    await chay(1_500);
    sanSang(harness.channels[2]);
    sanSang(harness.channels[3]);
    expect(getRealtimeHealth().state).toBe("connected");
    await chay(60_000);
    expect(hub.onResync).toHaveBeenCalledTimes(1);
    expect(notif.onResync).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("socket cũ còn đang đóng thì chưa mở kênh mới; kênh mở chậm hơn giờ chờ thì tải bằng HTTP trước", async () => {
    let dongXong!: (kq: "ok") => void;
    harness.disconnect.mockImplementationOnce(() => new Promise((r) => { dongXong = r; }));
    const hub = mo("hub");
    don.push(hub.stop);
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS);
    hienThi("visible");
    await chay(CHO_SAN_SANG_MS - 1);
    expect(harness.channels).toHaveLength(1);
    expect(hub.onResync).not.toHaveBeenCalled();
    await chay(1);
    expect(hub.onResync).toHaveBeenCalledTimes(1);
    dongXong("ok");
    await chay(10_000);
    expect(harness.channels).toHaveLength(2);
    sanSang(cuoi());
    await chay(60_000);
    expect(hub.onResync).toHaveBeenCalledTimes(2);
  });

  it("iPhone treo JS ở nền: hẹn giờ chưa chạy mà đã quá 10 phút thì ngắt rồi nối lại ngay lúc hiện", async () => {
    const hub = mo("hub");
    don.push(hub.stop);
    hienThi("hidden");
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
    hienThi("visible");
    await chay();
    expect(harness.nhatKy.slice(1)).toEqual(["đóng socket", "gỡ hub", "lấy token", "mở hub:r1"]);
    sanSang(cuoi());
    await chay(60_000);
    expect(hub.onResync).toHaveBeenCalledTimes(1);
  });

  it("vừa hiện đã ẩn lại trong lúc nối: vẫn nghỉ, không mở kênh cho tới lần hiện sau", async () => {
    let coToken!: () => void;
    const hub = mo("hub");
    don.push(hub.stop);
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS);
    harness.setAuth.mockImplementationOnce(() => new Promise((r) => { coToken = r; }));
    hienThi("visible");
    await chay();
    hienThi("hidden");
    coToken();
    await chay(60_000);
    expect(harness.channels).toHaveLength(1);
    expect(hub.onResync).not.toHaveBeenCalled();
    hienThi("visible");
    await chay();
    expect(harness.channels).toHaveLength(2);
    sanSang(cuoi());
    await chay(60_000);
    expect(hub.onResync).toHaveBeenCalledTimes(1);
  });

  it("đăng xuất lúc đang ngắt: dọn sạch, hiện lại không mở kênh của tài khoản cũ", async () => {
    const hub = mo("hub-user-a");
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS);
    hub.stop();
    harness.nhatKy.length = 0;
    hienThi("visible");
    await chay(60_000);
    expect(harness.nhatKy).toEqual([]);
    expect(hub.onResync).not.toHaveBeenCalled();
    expect(getRealtimeHealth().channels).toEqual({});
  });

  it("đổi tài khoản lúc đang ngắt: kênh của tài khoản mới đợi tab hiện rồi mới nối, kênh cũ không quay lại", async () => {
    const a = mo("hub-user-a");
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS);
    a.stop();
    const onResync = vi.fn();
    don.push(subscribeResilient({ id: "hub", topic: "hub-user-b", bind: (c) => c, onResync }));
    await chay(60_000);
    expect(harness.channels).toHaveLength(1);
    harness.nhatKy.length = 0;
    hienThi("visible");
    await chay();
    expect(harness.nhatKy).toEqual(["lấy token", "mở hub-user-b:r1"]);
    sanSang(cuoi());
    await chay(60_000);
    expect(onResync).toHaveBeenCalledTimes(1);
    expect(a.onResync).not.toHaveBeenCalled();
  });

  it("đang dựng lại kênh dở thì nghỉ: lần dựng dở không mở thêm kênh", async () => {
    let goXong!: (kq: string) => void;
    const hub = mo("hub");
    don.push(hub.stop);
    hienThi("hidden");
    await chay(AN_QUA_LAU_MS - 1_000);
    harness.removeChannel.mockImplementationOnce(() => new Promise((r) => { goXong = r; }));
    cuoi().cb!("CLOSED");
    await chay(1_000);
    goXong("ok");
    await chay(60_000);
    expect(harness.channels).toHaveLength(1);
  });

  describe("đếm lượt tải thật của query đang mở", () => {
    const KEY = ["invoices", "dang-mo"];
    const invoices = SYNC_ENTRIES.find((entry) => entry.table === "invoices")!;
    function moManHinh(staleTime = 60_000) {
      let lan = 0;
      const qc = new QueryClient({ queryCache: new QueryCacheTheoTab() });
      qc.mount();
      const bo = new QueryObserver(qc, {
        queryKey: KEY,
        staleTime,
        queryFn: () => new Promise<number>((r) => setTimeout(() => r((lan += 1)), 200)),
      }).subscribe(() => undefined);
      const collector = createHubInvalidationCollector(qc);
      don.push(() => { bo(); collector.dispose(); qc.unmount(); qc.clear(); });
      return { qc, collector, lan: () => lan };
    }
    const suKien = (c: ReturnType<typeof moManHinh>["collector"]) => c.enqueue(invoices, Date.now());

    it("20 thay đổi tới lúc ẩn: không tải lần nào; hiện lại (chưa đủ 60 giây) tải đúng một lượt", async () => {
      const m = moManHinh();
      await chay(200);
      expect(m.lan()).toBe(1);
      hienThi("hidden");
      for (let i = 0; i < 20; i += 1) {
        suKien(m.collector);
        await chay(2_000);
      }
      expect(m.lan()).toBe(1);
      hienThi("visible");
      await chay(30_000);
      expect(m.lan()).toBe(2);
    });

    it("tab đang xem vẫn tải sau 800 ms như trước", async () => {
      const m = moManHinh();
      await chay(200);
      suKien(m.collector);
      await chay(1_000);
      expect(m.lan()).toBe(2);
    });

    it("có mạng lại lúc ẩn: tab ẩn không tải, hiện lại tải một lượt", async () => {
      const m = moManHinh(1_000);
      await chay(5_000);
      expect(m.lan()).toBe(1);
      hienThi("hidden");
      onlineManager.setOnline(false);
      await chay(1_000);
      onlineManager.setOnline(true);
      await chay(30_000);
      expect(m.lan()).toBe(1);
      hienThi("visible");
      await chay(30_000);
      expect(m.lan()).toBe(2);
    });

    it("nghỉ xong hiện lại: thay đổi lúc ẩn, có mạng lại và lượt bắt kịp gộp thành một lượt tải", async () => {
      const m = moManHinh(1_000);
      const stop = subscribeResilient({
        id: "hub",
        topic: "hub",
        bind: (c) => c,
        onResync: () => {
          m.collector.cancel();
          void m.qc.invalidateQueries({ queryKey: KEY });
        },
      });
      don.push(stop);
      sanSang(cuoi());
      await chay(5_000);
      hienThi("hidden");
      suKien(m.collector);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await chay(AN_QUA_LAU_MS);
      expect(m.lan()).toBe(1);
      hienThi("visible");
      await chay(1_500);
      expect(m.lan()).toBe(1);
      sanSang(cuoi());
      await chay(30_000);
      expect(m.lan()).toBe(2);
    });

    describe("tab đang xem, mạng rớt rồi có lại", () => {
      const matMang = () => {
        window.dispatchEvent(new Event("offline"));
        cuoi().cb!("CHANNEL_ERROR");
      };
      /**
       * Chrome chạy listener của window theo thứ tự gắn (kể cả listener capture) và chạy hết microtask
       * sau mỗi listener. React Query gắn trước nên lượt của nó đã chạy khi tới lượt tabNghi.
       */
      const coMang = async () => {
        onlineManager.setOnline(true);
        for (let i = 0; i < 50; i += 1) await Promise.resolve();
        window.dispatchEvent(new Event("online"));
      };
      function moHub(m: ReturnType<typeof moManHinh>) {
        const onResync = vi.fn(() => {
          m.collector.cancel();
          void m.qc.invalidateQueries({ queryKey: KEY });
        });
        don.push(subscribeResilient({ id: "hub", topic: "hub", bind: (c) => c, onResync }));
        sanSang(cuoi());
        return onResync;
      }

      it("kênh rớt theo: đợi kênh nhận được sự kiện rồi tải đúng một lượt", async () => {
        const m = moManHinh(1_000);
        const onResync = moHub(m);
        await chay(60_000);
        matMang();
        await chay(20_000);
        expect(m.lan()).toBe(1);
        await coMang();
        await chay(700);
        expect(m.lan()).toBe(1);
        // Dải cảnh báo chỉ tắt khi kênh nối lại thật.
        expect(getRealtimeHealth().state).toBe("interrupted");
        sanSang(cuoi());
        expect(getRealtimeHealth().state).toBe("connected");
        await chay(60_000);
        expect(onResync).toHaveBeenCalledTimes(1);
        expect(m.lan()).toBe(2);
      });

      it("chớp mạng mà kênh vẫn sống: tải ngay một lượt, lượt của kênh và của React Query nhập làm một", async () => {
        const m = moManHinh(1_000);
        moHub(m);
        await chay(60_000);
        window.dispatchEvent(new Event("offline"));
        await chay(1_000);
        await coMang();
        await chay(300);
        expect(m.lan()).toBe(2);
        await chay(60_000);
        expect(m.lan()).toBe(2);
      });

      it("kênh mãi chưa nối: hết giờ chờ thì tải bằng HTTP, nối được sau đó bù thêm một lượt", async () => {
        const m = moManHinh(1_000);
        moHub(m);
        await chay(60_000);
        matMang();
        await chay(20_000);
        await coMang();
        await chay(CHO_SAN_SANG_MS + 200);
        expect(m.lan()).toBe(2);
        await chay(30_000);
        expect(m.lan()).toBe(2);
        sanSang(cuoi());
        await chay(60_000);
        expect(m.lan()).toBe(3);
      });

      it("mạng chập chờn liên tục: hai lượt tải cách nhau ít nhất 10 giây", async () => {
        const m = moManHinh();
        const onResync = moHub(m);
        const luc: number[] = [];
        onResync.mockImplementation(() => { luc.push(Date.now()); });
        for (let i = 0; i < 10; i += 1) {
          matMang();
          await chay(1_000);
          await coMang();
          await chay(1_000);
          sanSang(cuoi());
          await chay(1_000);
        }
        await chay(60_000);
        expect(luc.length).toBeGreaterThan(1);
        for (let i = 1; i < luc.length; i += 1) expect(luc[i] - luc[i - 1]).toBeGreaterThanOrEqual(10_000);
      });

      it("mạng chập chờn mỗi 3 giây mà kênh chưa nối được: vẫn có lượt tải, không bị lùi hạn mãi", async () => {
        const m = moManHinh();
        const onResync = moHub(m);
        await chay(60_000);
        matMang();
        for (let i = 0; i < 20; i += 1) {
          await coMang();
          await chay(2_900);
          window.dispatchEvent(new Event("offline"));
          await chay(100);
        }
        expect(onResync.mock.calls.length).toBeGreaterThanOrEqual(4);
      });

      it("bấm Lưu lúc mất mạng, lệnh gửi lâu: danh sách vẫn tải ngay khi có mạng, không đợi lệnh gửi xong", async () => {
        // Cho tabNghi gắn listener trước React Query: lượt tải phải chạy được ở cả hai thứ tự.
        khiDuocXem(() => undefined);
        const m = moManHinh(1_000);
        moHub(m);
        await chay(60_000);
        window.dispatchEvent(new Event("offline"));
        const gui = vi.fn(() => new Promise<string>((r) => setTimeout(() => r("ok"), 30_000)));
        void m.qc.getMutationCache().build(m.qc, { mutationFn: gui }).execute(undefined);
        await chay(1_000);
        expect(gui).not.toHaveBeenCalled();
        window.dispatchEvent(new Event("online"));
        await chay(300);
        expect(gui).toHaveBeenCalledTimes(1);
        expect(m.lan()).toBe(2);
      });

      it("server từ chối postgres_changes: có mạng lại thì tải luôn, không đợi tín hiệu sẽ không tới", async () => {
        const m = moManHinh();
        const onResync = moHub(m);
        await chay(60_000);
        const call = cuoi().on.mock.calls.find((args: unknown[]) => args[0] === "system");
        (call![2] as (payload: unknown) => void)({ ...SAN_SANG, status: "error" });
        await coMang();
        expect(onResync).toHaveBeenCalledTimes(1);
      });

      it("nối lại: lấy token trước rồi mới đóng và mở socket; socket đang nối hoặc còn sống thì không cắt", async () => {
        don.push(mo("hub").stop);
        cuoi().cb!("CHANNEL_ERROR");
        for (const trangThai of ["dangNoi", "daNoi"] as const) {
          harness.socket[trangThai] = true;
          await coMang();
          await chay();
          harness.socket[trangThai] = false;
        }
        expect(harness.disconnect).not.toHaveBeenCalled();
        harness.nhatKy.length = 0;
        await coMang();
        await chay();
        expect(harness.nhatKy).toEqual(["lấy token", "đóng socket", "mở socket"]);
      });

      it("tab ẩn: có mạng lại không nối, không tải, kể cả màn chưa có dữ liệu; ẩn đúng lúc lấy token cũng vậy", async () => {
        const m = moManHinh();
        const onResync = moHub(m);
        await chay(60_000);
        matMang();
        const hong = vi.fn(() => Promise.reject(new Error("mạng")));
        const bo = new QueryObserver(m.qc, { queryKey: ["invoices", "hong"], queryFn: hong, retry: false, networkMode: "always", refetchOnReconnect: true });
        don.push(bo.subscribe(() => undefined));
        await chay(1_000);
        expect(hong).toHaveBeenCalledTimes(1);
        hienThi("hidden");
        await coMang();
        await chay(30_000);
        expect(harness.setAuth).not.toHaveBeenCalled();
        expect(onResync).not.toHaveBeenCalled();
        expect(hong).toHaveBeenCalledTimes(1);

        hienThi("visible");
        window.dispatchEvent(new Event("offline"));
        let coToken = () => undefined as void;
        harness.setAuth.mockImplementationOnce(() => new Promise<void>((r) => { coToken = r; }));
        await coMang();
        hienThi("hidden");
        coToken();
        await chay(1_000);
        expect(harness.disconnect).not.toHaveBeenCalled();
      });

      it("đăng xuất đúng lúc đang nối lại: không mở lại socket", async () => {
        const hub = mo("hub");
        cuoi().cb!("CHANNEL_ERROR");
        let dongXong = () => undefined as void;
        harness.disconnect.mockImplementationOnce(() => new Promise<string>((r) => { dongXong = () => r("ok"); }));
        await coMang();
        await chay();
        expect(harness.disconnect).toHaveBeenCalledTimes(1);
        hub.stop();
        dongXong();
        await chay(60_000);
        expect(harness.connect).not.toHaveBeenCalled();
        expect(hub.onResync).not.toHaveBeenCalled();
      });

      it("màn mở lúc mất mạng chưa có dữ liệu: có mạng là tải ngay, không đợi kênh", async () => {
        const m = moManHinh();
        moHub(m);
        await chay(60_000);
        matMang();
        const moiMo = vi.fn(() => Promise.resolve("xong"));
        don.push(new QueryObserver(m.qc, { queryKey: ["invoices", "moi-mo"], queryFn: moiMo }).subscribe(() => undefined));
        await chay(5_000);
        expect(moiMo).not.toHaveBeenCalled();
        await coMang();
        await chay();
        expect(moiMo).toHaveBeenCalledTimes(1);
        expect(m.lan()).toBe(1);
      });

      it("mở máy khi chưa có mạng: hết giờ chờ chưa tải gì, có mạng và kênh nối xong mới tải một lượt", async () => {
        const m = moManHinh(1_000);
        const onResync = moHub(m);
        await chay(5_000);
        hienThi("hidden");
        matMang();
        await chay(5 * 60_000);
        hienThi("visible");
        await chay(CHO_SAN_SANG_MS + 1_000);
        expect(onResync).not.toHaveBeenCalled();
        expect(getRealtimeHealth().state).toBe("interrupted");
        await coMang();
        await chay(700);
        sanSang(cuoi());
        await chay(60_000);
        expect(onResync).toHaveBeenCalledTimes(1);
        expect(m.lan()).toBe(2);
      });
    });

    it("ảnh đang gửi lúc tab ẩn rồi nghỉ: lệnh gửi không bị huỷ, không bị gửi lại", async () => {
      const m = moManHinh();
      don.push(mo("hub").stop);
      await chay(200);
      const gui = vi.fn(() => new Promise<string>((r) => setTimeout(() => r("ok"), AN_QUA_LAU_MS + 60_000)));
      const xong = vi.fn();
      void m.qc.getMutationCache().build(m.qc, { mutationFn: gui }).execute(undefined).then(xong);
      hienThi("hidden");
      await chay(AN_QUA_LAU_MS);
      expect(harness.disconnect).toHaveBeenCalledTimes(1);
      await chay(60_000);
      expect(xong).toHaveBeenCalledWith("ok");
      hienThi("visible");
      await chay(1_000);
      expect(gui).toHaveBeenCalledTimes(1);
    });
  });

  it("việc giữ lúc kênh đang nối lại được nhả ngay khi kênh sẵn sàng, hoặc khi hết giờ chờ", async () => {
    const hub = mo("hub");
    don.push(hub.stop);
    for (const xong of [() => sanSang(cuoi()), () => vi.advanceTimersByTime(CHO_SAN_SANG_MS)]) {
      hienThi("hidden");
      cuoi().cb!("CHANNEL_ERROR");
      hienThi("visible");
      const viec = vi.fn();
      expect(khiDuocXem(viec)).not.toBeNull();
      await chay(1_000);
      expect(viec).not.toHaveBeenCalled();
      xong();
      expect(viec).toHaveBeenCalledTimes(1);
      sanSang(cuoi());
      await chay(60_000);
    }
  });

  it("một việc đang giữ ném lỗi thì các việc còn lại vẫn chạy", () => {
    const sau = vi.fn();
    hienThi("hidden");
    khiDuocXem(() => { throw new Error("hỏng"); });
    khiDuocXem(sau);
    hienThi("visible");
    expect(sau).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("khiDuocXem: việc bị giữ thì huỷ được, việc `sau` chạy cuối", () => {
    const thuTu: string[] = [];
    hienThi("hidden");
    khiDuocXem(() => thuTu.push("focus"), { sau: true });
    khiDuocXem(() => thuTu.push("hub"));
    khiDuocXem(() => thuTu.push("bỏ"))!();
    hienThi("visible");
    expect(thuTu).toEqual(["hub", "focus"]);
    expect(khiDuocXem(() => thuTu.push("ngay"))).toBeNull();
    expect(thuTu).toEqual(["hub", "focus", "ngay"]);
  });
});
