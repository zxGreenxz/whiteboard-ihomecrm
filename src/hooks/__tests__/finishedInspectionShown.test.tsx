// @vitest-environment jsdom
// Hoàn tất kiểm tra FULL: dòng toà đổi ngay sang «Đã ghé hôm nay», lượt hỏi lại vẫn chạy và là số cuối cùng.
// Máy chủ giả chụp dữ liệu LÚC BẮT ĐẦU đọc rồi mới trả sau `readMs`, nên dựng lại được lượt đọc cũ về muộn.
import type { ReactNode } from "react";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const server = vi.hoisted(() => ({
  missions: [] as Record<string, unknown>[], sessions: [] as Record<string, unknown>[], summary: {} as Record<string, unknown>,
  readMs: 850, writeMs: 75, reads: [] as string[], finish: (() => ({})) as (id: string) => unknown,
}));
const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
const read = async (name: string, take: () => unknown) => {
  server.reads.push(name);
  const data = structuredClone(take());
  await later(server.readMs);
  return { data, error: null };
};
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string, args: Row) => {
      if (fn === "get_my_day_summary") return read("summary", () => server.summary);
      if (fn === "v5_route_candidates_self") return read("missions", () => server.missions);
      if (fn === "start_inspection") return { data: server.sessions[0]?.start, error: null };
      if (fn === "complete_inspection") {
        const data = server.finish(args.p_session as string); // máy chủ ghi xong trước, kết quả về sau
        await later(server.writeMs);
        return data instanceof Error ? { data: null, error: data } : { data, error: null };
      }
      return { data: { enabled: true, radius_m: 70 }, error: null };
    },
    from: () => {
      const doc: Record<string, unknown> = { then: (done: (value: unknown) => unknown) => read("sessions", () => server.sessions).then(done) };
      for (const key of ["select", "eq", "in", "order"]) doc[key] = () => doc;
      return doc;
    },
  },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "toi" } }) }));
vi.mock("@/components/tasks/JobCaptureCamera", () => ({ default: () => null }));
vi.mock("@/lib/storage", () => ({ uploadFile: vi.fn() }));
vi.mock("@/lib/authSession", () => ({ getSessionUserId: async () => "toi" }));

import InspectionRunner from "@/components/inspections/InspectionRunner";
import { useCompleteInspection, useMyDaySummary, useMyMissions, useMyOpenInspections } from "../useMyDay";

// Báo cho màn ngay trong nhịp đang chạy (mặc định là setTimeout 0) để mốc giờ trong test đúng tới từng mili giây.
notifyManager.setScheduler(queueMicrotask);
afterAll(() => notifyManager.setScheduler((run) => setTimeout(run, 0)));

const TODAY = "2026-12-23";
const mission = (id: string, patch: Row = {}) => ({
  building_id: id, building_name: "Toà " + id, cluster_id: null, latitude: null, longitude: null,
  last_touch_date: "2026-12-19", last_full_date: "2026-12-17", days_since_touch: 4, days_since_full: 6,
  vacant_rooms: 2, rooms_total: 8, expiring_contracts: 0, open_jobs: 1, score: 20, priority_bucket: 0, priority_label: "mandatory_full",
  touch_sla_days: 4, full_interval_days: 6, checked_today: false, last_full_by_name: "Người lần trước", color: "red",
  reason: "6 ngày chưa kiểm tra FULL · 4 ngày từ lần ghé gần nhất", ...patch,
});
const visited = (row: Row) => ({
  ...row, last_touch_date: TODAY, last_full_date: TODAY, days_since_touch: 0, days_since_full: 0, priority_bucket: 4,
  priority_label: "checked_today", checked_today: true, color: "green",
});
const session = (id: string, building: string, type = "FULL") => ({
  id, building_id: building, type, status: "open", photos_count: 7, reqs: {}, buildings: { name: "Toà " + building },
});
const summary = (patch: Row = {}) => ({
  today: { date: TODAY, status: "pending", tick_source: null },
  attend: { n_chuan: 26, day_rate: 1, ticked_days: 1, tam_tinh: 1, budget: 26 },
  streak: { current: 1, best: 1, breaks_no_leave: 0, shields_free_left: 0, shields_reserve_left: 0, banked: [], next: null },
  pending_checks: [], leave: { quota: 1, used: 0, left: 1 }, stage: "live", ...patch,
});
/** Máy chủ đóng phiên như complete_inspection: FULL đạt thì toà thành đã kiểm hôm nay. */
const pass = (id: string) => {
  const done = server.sessions.find((row) => row.id === id)!;
  server.sessions = server.sessions.filter((row) => row !== done);
  server.missions = server.missions.map((row) => row.building_id === done.building_id
    ? { ...visited(row), last_full_by_name: "Tôi", reason: "0 ngày chưa kiểm tra FULL" } : row);
  server.summary = summary({ today: { date: TODAY, status: "ticked", tick_source: "FULL" } });
  return { status: "passed", spawned_job_id: null, tick: null, dwell_total_seconds: 700 };
};

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
// `{ ...query }` đọc hết các ô ngay lúc vẽ: React Query chỉ vẽ lại khi ô đã đọc đổi.
const screenOf = () => renderHook(() => {
  const day = useMyDaySummary();
  return {
    day: { ...day }, missions: { ...useMyMissions() }, sessions: { ...useMyOpenInspections(day.data?.today.date, "toi") },
    done: useCompleteInspection(),
  };
}, { wrapper });
/** Phiên đang dở chỉ được hỏi sau khi bản ngày công cho biết hôm nay là ngày nào: hai nhịp đọc. */
const openPage = async () => { const page = screenOf().result; await tick(850); await tick(850); return page; };
const args = (id: string, building: string, patch: Row = {}) => ({
  sessionId: id, conditionNote: "OK", location: { state: "denied", fix: null } as never, buildingId: building, sessionDate: TODAY, ...patch,
});
const press = (run: () => Promise<unknown>) => { let result!: Promise<unknown>; act(() => { result = run().catch((e: unknown) => e); }); return result; };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-23T03:00:00Z") });
  Object.assign(server, {
    missions: [mission("A"), mission("B")], sessions: [session("s1", "A"), session("s2", "B")], summary: summary(),
    readMs: 850, writeMs: 75, reads: [], finish: pass,
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } } });
});
afterEach(() => { cleanup(); client.clear(); vi.useRealTimers(); });

describe("toà vừa kiểm tra FULL xong", () => {
  it("đổi ngay khi máy chủ nhận; bản ngày công chỉ đổi từ lượt hỏi lại; lượt hỏi lại là số cuối", async () => {
    const page = await openPage();
    const before = page.current.day.data;
    void press(() => page.current.done.mutateAsync(args("s1", "A")));
    await tick(74);
    expect(page.current.missions.data).toEqual([mission("A"), mission("B")]);
    await tick(1);
    expect(page.current.missions.data).toEqual([{ ...visited(mission("A")), last_full_by_name: null, reason: "" }, mission("B")]);
    expect(page.current.sessions.data?.map((row) => row.id)).toEqual(["s2"]);
    expect(page.current.day.data).toBe(before);
    expect([page.current.day, page.current.missions, page.current.sessions].map((query) => query.isFetching)).toEqual([true, true, true]);
    await tick(850);
    expect(page.current.missions.data?.[0]).toMatchObject({ checked_today: true, last_full_by_name: "Tôi", reason: "0 ngày chưa kiểm tra FULL" });
    expect(page.current.day.data?.today.status).toBe("ticked");
    expect([...server.reads].sort()).toEqual(["missions", "missions", "sessions", "sessions", "summary", "summary"]);
  });

  it("ghi hỏng thì không đổi gì và không hỏi lại", async () => {
    const page = await openPage();
    const before = [page.current.missions.data, page.current.sessions.data];
    server.finish = () => new Error("Failed to fetch");
    const result = press(() => page.current.done.mutateAsync(args("s1", "A")));
    await tick(2000);
    expect(await result).toBeInstanceOf(Error);
    expect([page.current.missions.data, page.current.sessions.data]).toEqual(before);
    expect(server.reads).toHaveLength(3);
  });

  it("lượt đọc cũ về muộn không đè, hai toà xong liên tiếp thì toà trước không bật lại", async () => {
    const page = await openPage();
    act(() => { void page.current.missions.refetch(); void page.current.sessions.refetch(); }); // chụp lúc chưa toà nào xong
    void press(() => page.current.done.mutateAsync(args("s1", "A")));
    await tick(200); // lượt hỏi lại của toà A đang bay, chưa có toà B
    void press(() => page.current.done.mutateAsync(args("s2", "B")));
    for (let i = 0; i < 12; i++) {
      await tick(100);
      expect(page.current.missions.data?.map((row) => row.checked_today)).toEqual([true, true]);
      expect(page.current.sessions.data).toEqual([]);
      expect([page.current.missions.isError, page.current.sessions.isError]).toEqual([false, false]);
    }
  });

  it("rời màn lúc đang ghi: lượt đọc cũ về muộn cũng không đè bản đang giữ", async () => {
    const view = screenOf(), page = view.result;
    await tick(850);
    await tick(850);
    act(() => { void page.current.missions.refetch(); void page.current.sessions.refetch(); });
    void press(() => page.current.done.mutateAsync(args("s1", "A")));
    view.unmount();
    await tick(2000);
    expect(client.getQueryData<Row[]>(["v5-my-missions"])?.map((row) => row.checked_today)).toEqual([true, false]);
    expect(client.getQueryData<Row[]>(["v5-open-inspections", TODAY, "toi"])?.map((row) => row.id)).toEqual(["s2"]);
    // Vẫn đánh dấu cũ: mở lại màn là hỏi máy chủ.
    expect(client.getQueryState(["v5-my-missions"])).toMatchObject({ status: "success", isInvalidated: true });
  });

  it.each<[string, Row, Row, Row]>([
    ["kiểm tra nhanh", { status: "quick_done" }, {}, {}],
    ["mới ghi có mặt", { status: "presence", missing: ["Còn 2 ảnh nữa"] }, {}, {}],
    ["phiên hết hạn", { status: "expired" }, {}, {}],
    ["phiên của hôm qua hoàn tất sau nửa đêm", { status: "passed" }, { sessionDate: "2026-12-22" }, {}],
    ["toà còn nợ kiểm tra sau thu tiền", { status: "passed" }, {}, { pending_checks: [{ building_id: "A", building_name: "Toà A" }] }],
  ])("%s: không đoán, giữ dòng cũ tới lượt hỏi lại", async (_ten, result, call, day) => {
    server.summary = summary(day);
    const page = await openPage();
    const before = [page.current.missions.data, page.current.sessions.data];
    server.finish = () => result;
    void press(() => page.current.done.mutateAsync(args("s1", "A", call)));
    await tick(75);
    expect(page.current.missions.data).toBe(before[0]);
    expect(page.current.sessions.data).toBe(before[1]);
    expect(page.current.missions.isFetching).toBe(true);
  });

  it.each([
    ["hoàn tất phiên của hôm qua", TODAY],
    ["phiên của ngày mới, bản ngày công (nợ kiểm tra) còn của hôm qua", "2026-12-24"],
  ])("màn mở từ hôm qua, %s: không đoán", async (_ten, sessionDate) => {
    const page = await openPage();
    const before = page.current.missions.data;
    vi.setSystemTime(new Date("2026-12-23T17:10:00Z")); // 00:10 ngày 24 giờ Việt Nam
    void press(() => page.current.done.mutateAsync(args("s1", "A", { sessionDate })));
    await tick(75);
    expect(page.current.missions.data).toBe(before);
  });
});

it("bấm Hoàn tất trên phiếu kiểm tra: phiếu đưa đúng toà và ngày của phiên", async () => {
  vi.useRealTimers();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
  const start = {
    session_id: "s1", type: "FULL", status: "open", session_date: today, photos_count: 7, dwell_seconds: 700,
    checklist: [{ key: "pccc", label: "PCCC", required: true, done: true }], reqs: { rooms: 8, size_idx: 0, photos_min: 7, dwell_min_seconds: 600 },
  };
  Object.assign(server, { readMs: 0, writeMs: 0, summary: summary({ today: { date: today, status: "pending", tick_source: null } }) });
  server.sessions[0].start = start;
  const page = screenOf().result;
  await waitFor(() => expect(page.current.sessions.data).toHaveLength(2));
  render(<InspectionRunner open onOpenChange={() => {}} buildingId="A" buildingName="Toà A" type="FULL" />, { wrapper });
  server.readMs = 60_000; // lượt hỏi lại chưa kịp về
  fireEvent.click(await screen.findByRole("button", { name: "Hoàn tất" }));
  await waitFor(() => expect(page.current.missions.data?.[0]).toMatchObject({ building_id: "A", checked_today: true, last_full_date: today }));
  expect(page.current.sessions.data?.map((row) => row.id)).toEqual(["s2"]);
});
