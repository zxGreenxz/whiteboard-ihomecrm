import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetOrgScopedQueries } from "@/contexts/OrganizationContext";
import { readsBetweenBatches, startMoneyBatch, type MoneyBatch } from "../moneyBatch";

let client: QueryClient;
let stops: (() => void)[];
let batches: MoneyBatch[];
const start = () => { const batch = startMoneyBatch(client); batches.push(batch); return batch; };

/** Một query đang hiện trên màn, đọc trả về số lần đã đọc. */
function watch(key: string, options: { paused?: boolean; enabled?: boolean } = {}) {
  const read = vi.fn(async () => read.mock.calls.length);
  const observer = new QueryObserver(client, {
    queryKey: [key], queryFn: read, staleTime: 60_000, retry: false,
    enabled: (options.enabled ?? true) && (options.paused === false || readsBetweenBatches),
  });
  stops.push(observer.subscribe(() => undefined));
  return { read, observer };
}
const settle = () => vi.advanceTimersByTimeAsync(10);
/** Hub realtime và mutation đều làm mới bằng đúng lời gọi này. */
const changed = (...keys: string[]) => { for (const key of keys) void client.invalidateQueries({ queryKey: [key] }); };

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient(); stops = []; batches = [];
});
afterEach(() => {
  batches.forEach((batch) => void batch.end());
  stops.forEach((stop) => stop());
  client.clear();
  vi.useRealTimers();
});

describe("tải lại khi duyệt / chi cả loạt phiếu", () => {
  it("mỗi phiếu ghi xong không tải lại; xong cả loạt thì mỗi query tải đúng một lần", async () => {
    const list = watch("list"); const stats = watch("stats");
    await settle();
    const batch = start();
    for (let voucher = 0; voucher < 12; voucher += 1) {
      changed("list", "stats"); batch.progress(); await settle();
    }
    expect(list.read).toHaveBeenCalledTimes(1);
    expect(stats.read).toHaveBeenCalledTimes(1);
    changed("list", "stats"); batch.end(); await settle();
    expect(list.read).toHaveBeenCalledTimes(2);
    expect(stats.read).toHaveBeenCalledTimes(2);
    expect(list.observer.getCurrentResult().data).toBe(2);
  });

  it("ngoài lúc chạy loạt thì tải lại ngay như cũ", async () => {
    const list = watch("list");
    await settle();
    changed("list"); await settle();
    expect(list.read).toHaveBeenCalledTimes(2);
    start().end(); await settle();
    expect(list.read).toHaveBeenCalledTimes(2);
    changed("list"); await settle();
    expect(list.read).toHaveBeenCalledTimes(3);
  });

  it("query chưa có dữ liệu (đổi bộ lọc giữa loạt) vẫn đọc ngay; query bị tắt vẫn tắt", async () => {
    const batch = start();
    const other = watch("list-other"); const off = watch("off", { enabled: false });
    await settle();
    expect(other.read).toHaveBeenCalledTimes(1);
    changed("list-other", "off"); await settle();
    batch.end(); await settle();
    expect(other.read).toHaveBeenCalledTimes(2);
    expect(off.read).not.toHaveBeenCalled();
  });

  it("thay đổi của người khác trong lúc chạy không mất, query không đổi thì không hỏi lại", async () => {
    const list = watch("list"); const books = watch("books");
    await settle();
    const batch = start();
    changed("list"); await settle();
    batch.end(); await settle();
    expect(list.read).toHaveBeenCalledTimes(2);
    expect(books.read).toHaveBeenCalledTimes(1);
  });

  it("lượt đọc chậm bắt đầu trước loạt không được đè số cũ lên màn khi loạt xong", async () => {
    let inDatabase = 0; let delay = 5;
    const read = vi.fn(async () => { const seen = inDatabase; await new Promise((resolve) => setTimeout(resolve, delay)); return seen; });
    const observer = new QueryObserver(client, { queryKey: ["list"], queryFn: read, staleTime: 60_000, retry: false, enabled: readsBetweenBatches });
    stops.push(observer.subscribe(() => undefined));
    await settle();
    delay = 3_000; changed("list"); await settle(); delay = 5; // lượt chậm đang bay
    const batch = start();
    inDatabase = 5; changed("list"); void batch.end();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observer.getCurrentResult().data).toBe(5);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("đổi công ty giữa loạt: query bị xoá trắng được đọc lại khi loạt xong, không đứng im", async () => {
    const books = watch("accounts");
    await settle();
    const batch = start();
    resetOrgScopedQueries(client); await settle();
    void batch.end(); await settle();
    expect(books.observer.getCurrentResult()).toMatchObject({ status: "success", fetchStatus: "idle", data: 2 });
  });

  it("kết thúc loạt chờ tới khi màn có số mới, nhưng không chờ quá 5 giây", async () => {
    let delay = 5;
    const read = vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, delay)); return read.mock.calls.length; });
    const observer = new QueryObserver(client, { queryKey: ["list"], queryFn: read, staleTime: 60_000, retry: false, enabled: readsBetweenBatches });
    stops.push(observer.subscribe(() => undefined));
    await settle();
    const run = async (slow: number) => {
      delay = slow; const batch = start(); changed("list");
      let shown: unknown = "chưa xong"; void batch.end().then(() => { shown = observer.getCurrentResult().data; });
      return { shown: () => shown };
    };
    const quick = await run(1_000);
    await vi.advanceTimersByTimeAsync(900); expect(quick.shown()).toBe("chưa xong");
    await vi.advanceTimersByTimeAsync(200); expect(quick.shown()).toBe(2);
    const slow = await run(60_000);
    await vi.advanceTimersByTimeAsync(5_100); expect(slow.shown()).toBe(2);
  });

  it("lượt đang bay của query không giữ thì dùng luôn, không huỷ để hỏi lại", async () => {
    const free = watch("free", { paused: false });
    await settle();
    const batch = start();
    changed("free"); batch.end(); await settle();
    expect(free.read).toHaveBeenCalledTimes(2);
  });

  it("hai loạt chồng nhau: chờ loạt cuối; gọi kết thúc thừa không mở sớm loạt kia", async () => {
    const list = watch("list");
    await settle();
    const first = start(); const second = start();
    changed("list"); first.end(); first.end(); await settle();
    expect(list.read).toHaveBeenCalledTimes(1);
    second.end(); await settle();
    expect(list.read).toHaveBeenCalledTimes(2);
  });

  it("mạng treo quá 20 giây thì thôi giữ; còn phiếu xong đều thì vẫn giữ", async () => {
    const list = watch("list");
    await settle();
    const batch = start();
    changed("list");
    for (let i = 0; i < 4; i += 1) { await vi.advanceTimersByTimeAsync(15_000); batch.progress(); }
    expect(list.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_100);
    expect(list.read).toHaveBeenCalledTimes(2);
    batch.progress(); changed("list"); await settle();
    expect(list.read).toHaveBeenCalledTimes(3);
    batch.end(); await settle();
    expect(list.read).toHaveBeenCalledTimes(3);
  });
});
