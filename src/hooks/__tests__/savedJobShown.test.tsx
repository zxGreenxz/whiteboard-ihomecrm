// @vitest-environment jsdom
// Hoàn thành, sửa, ghi chú một việc: dòng đổi ngay từ kết quả máy chủ vừa trả, lượt hỏi lại vẫn chạy và là số cuối cùng.
// Máy chủ giả giữ bảng `jobs`; mỗi lượt đọc chụp dữ liệu LÚC BẮT ĐẦU rồi mới trả sau `readMs`, nên dựng lại được lượt đọc cũ về muộn.
import type { ReactNode } from "react";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const server = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[], readMs: 900, writeMs: 70, reads: [] as string[], failWrite: false, failRead: false,
  gio: 0, rpc: null as null | ((fn: string, args: Record<string, unknown>) => unknown),
}));
const later = <T,>(ms: number, value: T) => new Promise<T>((done) => setTimeout(() => done(value), ms));
const stamp = () => new Date(Date.parse("2026-12-23T03:00:00.000Z") + ++server.gio * 1000).toISOString().replace("Z", "+00:00");
const finish = (row: Row, patch: Row) => Object.assign(row, patch, { updated_at: stamp() },
  patch.status === "COMPLETED" && { completion_time: "2026-12-23T03:00:00.000000+00:00" });
/** Câu ghi chỉ trả cột của bảng `jobs`, không kèm tên lấy từ bảng khác. */
const columns = ({ rooms: _r, buildings: _b, job_types: _t, profiles: _p, sys_type: _s, ...row }: Row) => structuredClone(row);

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) => later(server.writeMs, null).then(() => server.rpc!(fn, args)),
    from: () => {
      const eq: [string, unknown][] = [];
      let cols = "", patch: Row | null = null;
      const match = (row: Row) => eq.every(([key, value]) => key === "organization_id" || row[key] === value);
      const doc = {
        select: (text?: string) => { cols = text ?? "*"; return doc; },
        update: (value: Row) => { patch = value; return doc; },
        eq: (key: string, value: unknown) => { eq.push([key, value]); return doc; },
        is: (key: string, value: unknown) => { eq.push([key, value]); return doc; },
        maybeSingle: async () => ({ data: structuredClone(server.rows.find(match)) ?? null, error: null }),
        or: () => doc, gte: () => doc, lt: () => doc, order: () => doc,
        range: async (from: number) => {
          const kind = cols.includes("exclude_from_salary") ? "month" : cols.includes("user_id") ? "day" : "list";
          server.reads.push(kind);
          // Chỉ trả cột mà câu lệnh có đọc; bảng đối soát không đọc `status` — như câu lệnh thật.
          const data = from > 0 ? [] : structuredClone(server.rows.filter(match)).map((row) => {
            if (kind !== "day") delete row.user_id;
            if (!cols.includes("updated_at")) delete row.updated_at;
            if (kind === "month") delete row.status;
            return row;
          });
          await later(server.readMs, null);
          return server.failRead ? { data: null, error: { message: "Failed to fetch" } } : { data, error: null, count: data.length };
        },
        single: async () => {
          if (server.failWrite) return later(server.writeMs, { data: null, error: { message: "Failed to fetch" } });
          await later(server.writeMs / 2, null);
          const row = server.rows.find(match);
          if (row) finish(row, patch!);
          return later(server.writeMs / 2, row
            ? { data: columns(row), error: null }
            : { data: null, error: { code: "PGRST116", message: "0 rows" } });
        },
      };
      return doc;
    },
  },
}));
vi.mock("@/contexts/OrganizationContext", async () => {
  const { createContext } = await import("react");
  return { OrganizationContext: createContext(null), useOrganization: () => ({ selectedOrganizationId: "org" }) };
});
vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ({ isSuccess: true, data: { tasks: { view: true } } }),
}));

import { useCompleteJob, useJobs, useUpdateJob } from "../useJobs";
import { useDayWork, useMonthJobs } from "../staff-day/useDayWork";
import { useCompleteJobV1 } from "../staff-day/useJobRules";
import { defaultTaskFilters, type TaskFilters } from "@/types/jobs";
import { workRows } from "@/lib/dayWork";

// Báo cho màn ngay trong nhịp đang chạy (mặc định là setTimeout 0) để mốc giờ trong test đúng tới từng mili giây.
notifyManager.setScheduler(queueMicrotask);
afterAll(() => notifyManager.setScheduler((run) => setTimeout(run, 0)));

const TODAY = "2026-12-23";
const job = (id: string, patch: Row = {}): Row => ({
  id, code: id, title: "Việc " + id, description: null, building_id: null, room_id: null, job_type_id: null,
  assignee_id: "toi", assignee_name: null, completion_description: null, created_at: "2026-12-22T01:00:00+00:00",
  deadline: null, completion_time: null, priority: "NORMAL", status: "IN_PROGRESS", attachments: null,
  rooms: null, job_types: null, buildings: null, profiles: null, user_id: "chu", updated_at: "2026-12-22T01:00:00+00:00",
  held_reason: null, source_kind: "MANUAL", postpone_count: 0, system_close_reason: null, sys_type: null, ...patch,
});
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const see = <T,>(hook: () => T) => renderHook(hook, { wrapper }).result;
// `{ ...query }` đọc hết các ô ngay lúc vẽ: React Query chỉ vẽ lại khi ô đã đọc đổi.
const list = (filters?: Partial<TaskFilters>) => see(() => ({ ...useJobs(filters && { ...defaultTaskFilters, ...filters }) }));
const day = (date: string) => see(() => ({ ...useDayWork("toi", "toi", date, TODAY, true).tickets }));
const status = (rows: unknown, id = "a") => (rows as Row[] | undefined)?.find((row) => row.id === id)?.status;
const done = (id: string) => ({ id, completion_captured_at: "2026-12-23T02:59:00Z", completion_attachments: ["anh.jpg"] });
/** complete_job_v1: chỉ trả vài cột của việc vừa xong. */
const serverDone = (_fn: string, args: Row) => {
  const row = finish(server.rows[0], { status: "COMPLETED" });
  return { data: { job_id: args.p_job, status: row.status, updated_at: row.updated_at, completion_time: row.completion_time, photos: 1 }, error: null };
};
const press = (run: () => Promise<unknown>) => { let result!: Promise<unknown>; act(() => { result = run().catch((e: unknown) => e); }); return result; };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-23T03:00:00Z") });
  Object.assign(server, { rows: [job("a"), job("b")], readMs: 900, writeMs: 70, reads: [], failWrite: false, failRead: false, gio: 0, rpc: null });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { cleanup(); client.clear(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("dòng việc vừa ghi hiện ngay", () => {
  it("đổi ngay khi máy chủ nhận, không chờ lượt hỏi lại; lượt hỏi lại vẫn chạy và là số cuối", async () => {
    const rows = list(), save = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    expect(status(rows.current.data)).toBe("IN_PROGRESS");
    void press(() => save.current.mutateAsync(done("a")));
    await tick(69);
    expect(status(rows.current.data)).toBe("IN_PROGRESS");
    await tick(1);
    expect(rows.current.data?.find((row) => row.id === "a")).toMatchObject({
      status: "COMPLETED", completion_time: "2026-12-23T03:00:00.000000+00:00", attachments: ["anh.jpg"], title: "Việc a", rooms: null,
    });
    expect(status(rows.current.data, "b")).toBe("IN_PROGRESS");
    expect(rows.current.isFetching).toBe(true);
    // Máy chủ đổi thêm trong lúc hỏi lại: số cuối cùng là của máy chủ, không phải bản chép ở máy.
    await tick(900);
    expect(server.reads).toEqual(["list", "list"]);
    expect(rows.current.isFetching).toBe(false);
    expect(rows.current.data?.find((row) => row.id === "a")).toMatchObject({ updated_at: server.rows[0].updated_at });
  });

  it("việc vừa chuyển toà thì không ghi hoàn thành và báo riêng để chụp lại; đã xong ở máy khác vẫn là lỗi cũ", async () => {
    server.rows = [job("a", { building_id: "t1" }), job("b")];
    const save = see(() => useCompleteJob({ silent: true }));
    const send = async (id: string, building_id?: string | null) => {
      const result = press(() => save.current.mutateAsync({ ...done(id), building_id }));
      await tick(1000);
      return result;
    };
    for (const [id, place, now] of [["a", "t2", "t1"], ["a", null, "t1"], ["b", "t1", null]] as const)
      expect(await send(id, place), `${id} ${place}`).toMatchObject({ code: "JOB_MOVED", building_id: now });
    expect(server.rows.map((row) => row.status)).toEqual(["IN_PROGRESS", "IN_PROGRESS"]);
    expect(await send("a", "t1")).toMatchObject({ id: "a", status: "COMPLETED" });
    expect(await send("b", null)).toMatchObject({ id: "b", status: "COMPLETED" });
    expect(await send("a", "t2")).toMatchObject({ code: "PGRST116" });
  });

  it("sửa tên, hạn, mức gấp, ghi chú: dòng đổi ngay ở mọi danh sách, tên toà giữ nguyên, không thêm cột lạ", async () => {
    const buildings = { id: "t1", name: "Toà 1", latitude: null, longitude: null };
    server.rows = [job("a", { building_id: "t1", buildings }), job("b")];
    const rows = list(), today = day(TODAY), save = see(() => useUpdateJob());
    await tick(900);
    const patch = {
      title: "Tên mới", building_id: "t1", priority: "URGENT" as const, deadline: "2026-12-23T05:00:00.000Z", completion_description: "Đã xem",
    };
    void press(() => save.current.mutateAsync({ id: "a", patch }));
    await tick(70);
    for (const data of [rows.current.data, today.current.data] as unknown as Row[][]) {
      expect(data.find((row) => row.id === "a")).toMatchObject({ ...patch, status: "IN_PROGRESS", buildings });
      expect(data.find((row) => row.id === "b")).toMatchObject({ title: "Việc b", priority: "NORMAL" });
    }
    expect(rows.current.data?.[0]).not.toHaveProperty("user_id");
    expect(rows.current.isFetching).toBe(true);
    await tick(900);
    expect(server.reads).toEqual(["list", "day", "list", "day"]);
  });

  it("đổi toà hoặc người nhận: máy chưa có tên mới nên giữ nguyên cả dòng cũ tới lượt hỏi lại", async () => {
    server.rows = [job("a", { building_id: "t1", buildings: { id: "t1", name: "Toà 1", latitude: null, longitude: null } })];
    const rows = list(), save = see(() => useUpdateJob());
    await tick(900);
    const before = rows.current.data;
    void press(() => save.current.mutateAsync({ id: "a", patch: { title: "Tên mới", building_id: "t2" } }));
    server.rows[0].buildings = { id: "t2", name: "Toà 2", latitude: null, longitude: null };
    await tick(70);
    expect(rows.current.data).toBe(before);
    expect(rows.current.isFetching).toBe(true);
    await tick(900);
    expect(rows.current.data?.[0]).toMatchObject({ title: "Tên mới", buildings: { name: "Toà 2" } });
  });

  it.each(["building_id", "room_id", "job_type_id", "assignee_id"])("đổi %s: giữ nguyên dòng cũ tới lượt hỏi lại", async (field) => {
    const rows = list(), save = see(() => useUpdateJob());
    await tick(900);
    const before = rows.current.data;
    void press(() => save.current.mutateAsync({ id: "a", patch: { title: "Tên mới", [field]: "moi" } }));
    await tick(70);
    expect(rows.current.data).toBe(before);
    await tick(900);
    expect(rows.current.data?.[0]).toMatchObject({ title: "Tên mới", [field]: "moi" });
  });

  it("lượt hỏi lại trả khác thì lấy theo máy chủ", async () => {
    const rows = list(), save = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    void press(() => save.current.mutateAsync(done("a")));
    await tick(35);
    server.rows.find((row) => row.id === "a")!.title = "Tên máy chủ sửa";
    server.rows.pop();
    await tick(35);
    server.rows.find((row) => row.id === "a")!.title = "Tên cuối";
    await tick(900);
    // Lượt hỏi lại bắt đầu ngay sau khi ghi nên mang tên lúc đó; danh sách chỉ còn dòng máy chủ trả.
    expect(rows.current.data?.map((row) => row.title)).toEqual(["Tên máy chủ sửa"]);
  });

  it("ghi hỏng thì không đổi gì và không hỏi lại", async () => {
    const rows = list(), today = day(TODAY), save = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    const before = [rows.current.data, today.current.data];
    server.failWrite = true;
    const result = press(() => save.current.mutateAsync(done("a")));
    await tick(2000);
    expect(await result).toMatchObject({ message: "Failed to fetch" });
    expect(rows.current.data).toBe(before[0]);
    expect(today.current.data).toBe(before[1]);
    expect(server.reads).toEqual(["list", "day"]);
  });

  it("hỏi lại hỏng thì dòng vừa ghi vẫn đúng, không quay về trạng thái cũ", async () => {
    const rows = list(), save = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    void press(() => save.current.mutateAsync(done("a")));
    server.failRead = true;
    await tick(2000);
    expect(rows.current.isError).toBe(true);
    expect(status(rows.current.data)).toBe("COMPLETED");
  });

  it("kết quả thiếu giờ xong thì không đoán, để lượt hỏi lại lo", async () => {
    const rows = list(), save = see(() => useCompleteJobV1());
    await tick(900);
    server.rpc = () => {
      finish(server.rows[0], { status: "COMPLETED" });
      return { data: { job_id: "a", status: "COMPLETED", updated_at: stamp(), completion_time: null }, error: null };
    };
    void press(() => save.current.mutateAsync({ jobId: "a", photos: [], lat: null, lng: null, expectedUpdatedAt: "x" }));
    await tick(70);
    expect(status(rows.current.data)).toBe("IN_PROGRESS");
    await tick(900);
    expect(status(rows.current.data)).toBe("COMPLETED");
  });
});

describe("lượt đọc cũ về muộn không đè dòng mới", () => {
  it("danh sách đang xem", async () => {
    server.readMs = 0;
    const rows = list(), save = see(() => useCompleteJob({ silent: true }));
    await tick(0);
    server.readMs = 500;
    act(() => { void rows.current.refetch(); }); // chụp dữ liệu cũ, về sau khi đã ghi xong
    void press(() => save.current.mutateAsync(done("a")));
    await tick(70);
    expect(status(rows.current.data)).toBe("COMPLETED");
    for (let i = 0; i < 6; i++) { await tick(100); expect(status(rows.current.data)).toBe("COMPLETED"); expect(rows.current.isError).toBe(false); }
  });

  it("danh sách không ai đang xem", async () => {
    server.readMs = 0;
    const page = renderHook(() => useJobs(), { wrapper }), save = see(() => useCompleteJob({ silent: true }));
    await tick(0);
    server.readMs = 500;
    act(() => { void page.result.current.refetch(); });
    page.unmount();
    void press(() => save.current.mutateAsync(done("a")));
    await tick(2000);
    const state = client.getQueryState(["jobs", undefined]);
    expect(status(state?.data)).toBe("COMPLETED");
    // Vẫn đánh dấu cũ: mở lại màn là hỏi máy chủ.
    expect(state).toMatchObject({ status: "success", isInvalidated: true });
    const again = list();
    expect(status(again.current.data)).toBe("COMPLETED");
    expect(again.current.isFetching).toBe(true);
  });

  it("lượt tải ĐẦU TIÊN đang chạy thì bỏ, tải lại từ đầu", async () => {
    const rows = list(), save = see(() => useCompleteJob({ silent: true }));
    await tick(100);
    void press(() => save.current.mutateAsync(done("a")));
    await tick(70 + 899);
    expect(rows.current.data).toBeUndefined();
    expect(rows.current.isError).toBe(false);
    await tick(1);
    expect(status(rows.current.data)).toBe("COMPLETED");
  });
});

describe("việc chuyển sang bộ lọc, ngày hoặc danh sách khác", () => {
  it("rời ngay danh sách đang lọc Đang làm; danh sách Hoàn thành nhận việc từ lượt hỏi lại", async () => {
    const open = list({ status: "IN_PROGRESS" }), closed = list({ status: "COMPLETED" }), all = list(defaultTaskFilters);
    const save = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    void press(() => save.current.mutateAsync(done("a")));
    await tick(70);
    expect(open.current.data?.map((row) => row.id)).toEqual(["b"]);
    expect(closed.current.data).toEqual([]);
    expect(status(all.current.data)).toBe("COMPLETED");
    await tick(900);
    expect(open.current.data?.map((row) => row.id)).toEqual(["b"]);
    expect(closed.current.data?.map((row) => row.id)).toEqual(["a"]);
  });

  it("hạ mức gấp: việc rời ngay danh sách đang lọc Gấp, ở lại danh sách chung", async () => {
    server.rows = [job("a", { priority: "URGENT" }), job("b", { priority: "URGENT" })];
    const urgent = list({ priority: "URGENT" }), all = list(defaultTaskFilters), save = see(() => useUpdateJob());
    await tick(900);
    void press(() => save.current.mutateAsync({ id: "a", patch: { priority: "LOW" } }));
    await tick(70);
    expect(urgent.current.data?.map((row) => row.id)).toEqual(["b"]);
    expect(all.current.data?.map((row) => row.priority)).toEqual(["LOW", "URGENT"]);
  });

  it("việc trễ hạn từ hôm qua: xong hôm nay thì cả hai ngày cùng biết, đúng ngày xong", async () => {
    server.rows = [job("a", { deadline: "2026-12-22T16:59:00+00:00" })];
    const today = day(TODAY), yesterday = day("2026-12-22"), save = see(() => useCompleteJobV1());
    await tick(900);
    server.rpc = serverDone;
    void press(() => save.current.mutateAsync({ jobId: "a", photos: [], lat: null, lng: null, expectedUpdatedAt: "x" }));
    await tick(70);
    const views = [today, yesterday].map((hook) => hook.current.data!);
    expect(views.map((rows) => status(rows))).toEqual(["COMPLETED", "COMPLETED"]);
    // Màn xếp việc theo hạn và ngày xong: bản sửa ở máy phải xếp y như bản hỏi lại.
    const shown = (date: string, rows: (typeof views)[number]) =>
      workRows(undefined, rows, "toi", date, TODAY, false).map((row) => [row.day, row.resultDay, row.finished]);
    const now = [shown(TODAY, views[0]), shown("2026-12-22", views[1])];
    expect(now).toEqual([[["2026-12-22", TODAY, true]], [["2026-12-22", TODAY, true]]]);
    await tick(900);
    expect([shown(TODAY, today.current.data!), shown("2026-12-22", yesterday.current.data!)]).toEqual(now);
  });

  it("bảng đối soát lương và kế hoạch lặp lại hằng ngày giữ nguyên từng dòng", async () => {
    server.rows.push(job("cu", { status: "COMPLETED", completion_time: "2026-12-20T03:00:00+00:00" }));
    // Bảng đối soát chỉ đọc việc đã xong; đặt sẵn đúng việc sắp ghi để chắc chắn không ai sửa giờ xong ở đó.
    const month = [{ id: "a", code: "a", title: "Việc a", created_at: "x", completion_time: "2026-12-01T03:00:00+00:00", assignee_id: "toi" }];
    client.setQueryData(["jobs", "month-check", "org", "toi", "2026-12", false], month);
    // Việc lặp lại: cùng mã kế hoạch ở mọi ngày. Trùng mã với phiếu cũng không được đụng.
    const plan = (date: string) => ({ today: TODAY, who: "toi", items: [{ id: "a", day: date, state: "open" }], rules: [{ id: "a" }] });
    const days = [TODAY, "2026-12-22"].map((date) => ["day-work", "org", "toi", "toi", date, TODAY]);
    days.forEach((key) => client.setQueryData(key, plan(key[4])));
    const before = days.map((key) => client.getQueryData(key));
    const rows = list(), save = see(() => useCompleteJobV1());
    await tick(900);
    server.rpc = serverDone;
    void press(() => save.current.mutateAsync({ jobId: "a", photos: [], lat: null, lng: null, expectedUpdatedAt: "x" }));
    await tick(70);
    expect(status(rows.current.data)).toBe("COMPLETED");
    expect(client.getQueryData(["jobs", "month-check", "org", "toi", "2026-12", false])).toBe(month);
    expect(client.getQueryState(["jobs", "month-check", "org", "toi", "2026-12", false])?.isInvalidated).toBe(true);
    days.forEach((key, i) => expect(client.getQueryData(key)).toBe(before[i]));
  });

  it("bảng đối soát đang mở vẫn được hỏi lại như cũ", async () => {
    const month = see(() => ({ ...useMonthJobs("org", "toi", "2026-12", false) })), save = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    expect(month.current.data).toEqual([]);
    void press(() => save.current.mutateAsync(done("a")));
    await tick(70);
    expect(month.current.isFetching).toBe(true);
    expect(server.reads).toEqual(["month", "month"]);
  });
});

describe("hai lần bấm liên tiếp", () => {
  it("hai việc khác nhau: dòng trước không bật lại khi việc sau ghi xong", async () => {
    const rows = list(), save = see(() => useCompleteJob({ silent: true })), second = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    void press(() => save.current.mutateAsync(done("a")));
    await tick(200); // lượt hỏi lại của việc a đang bay, chưa có việc b
    void press(() => second.current.mutateAsync(done("b")));
    for (let i = 0; i < 12; i++) {
      await tick(100);
      expect(status(rows.current.data, "a")).toBe("COMPLETED");
      if (i > 0) expect(status(rows.current.data, "b")).toBe("COMPLETED");
      expect(rows.current.isError).toBe(false);
    }
    expect(server.reads).toEqual(["list", "list", "list"]);
  });

  it("cùng một việc bấm hoàn thành hai lần: lần sau máy chủ từ chối, dòng giữ kết quả lần đầu", async () => {
    const rows = list(), one = see(() => useCompleteJob({ silent: true })), two = see(() => useCompleteJob({ silent: true }));
    await tick(900);
    void press(() => one.current.mutateAsync(done("a")));
    const again = press(() => two.current.mutateAsync({ ...done("a"), completion_attachments: ["khac.jpg"] }));
    await tick(70);
    expect(await again).toMatchObject({ code: "PGRST116" });
    expect(rows.current.data?.find((row) => row.id === "a")).toMatchObject({ status: "COMPLETED", attachments: ["anh.jpg"] });
  });

  it("hai kết quả về ngược thứ tự: giữ bản sửa sau cùng", async () => {
    // Hộp ghi chú đóng được khi đang lưu, nên một việc có thể có hai lần lưu cùng bay.
    const rows = list(), today = day(TODAY), one = see(() => useUpdateJob()), two = see(() => useUpdateJob());
    const notes = () => [rows, today].map((hook) => hook.current.data?.find((row) => row.id === "a")?.completion_description);
    const note = (text: string) => ({ id: "a", patch: { completion_description: text } });
    await tick(900);
    server.writeMs = 400;
    void press(() => one.current.mutateAsync(note("lần một"))); // máy chủ ghi lúc 200, trả lúc 400
    await tick(250);
    server.writeMs = 20;
    void press(() => two.current.mutateAsync(note("lần hai"))); // ghi lúc 260, trả lúc 270
    await tick(20);
    expect(notes()).toEqual(["lần hai", "lần hai"]);
    await tick(130);
    expect(notes()).toEqual(["lần hai", "lần hai"]);
    await tick(900);
    expect(notes()).toEqual(["lần hai", "lần hai"]);
  });

  it("kết quả lần một kẹt đường về, tới sau cả lượt tải lại của lần hai: không kéo danh sách về bản cũ", async () => {
    const rows = list(), today = day(TODAY), one = see(() => useUpdateJob()), two = see(() => useUpdateJob());
    const notes = () => [rows, today].map((hook) => hook.current.data?.find((row) => row.id === "a")?.completion_description);
    const note = (text: string) => ({ id: "a", patch: { completion_description: text } });
    await tick(900);
    server.writeMs = 4000;
    server.rows[0].completion_description = null;
    void press(() => one.current.mutateAsync(note("lần một"))); // máy chủ ghi lúc 2000, trả lúc 4000
    await tick(2100);
    server.writeMs = 20;
    void press(() => two.current.mutateAsync(note("lần hai")));
    await tick(1000); // lần hai xong, danh sách đã tải lại
    expect(notes()).toEqual(["lần hai", "lần hai"]);
    await tick(950); // kết quả lần một vừa về, lượt tải lại của nó chưa xong
    expect(notes()).toEqual(["lần hai", "lần hai"]);
  });
});
