// @vitest-environment jsdom
// Hoàn thành việc tại toà đến hạn FULL: phải chọn «Kiểm tra FULL luôn» hay «Để sau» rồi mới bấm xong được. Toà lấy từ bản việc
// đọc lại lúc mở, hạn lấy từ tuyến của chính người bấm; mạng chậm thì cho qua, không giữ việc.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationContext } from "@/contexts/OrganizationContext";
import { addDays, dayTitle, vnDateOf } from "@/lib/staffDay";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  complete: vi.fn(),
  facts: {} as Record<string, unknown>,
  route: (() => Promise.resolve([])) as () => Promise<unknown>,
  sessions: [] as Record<string, unknown>[],
  finish: null as unknown,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc, from: h.from } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "nguoi-gia" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useJobs", () => ({ useCompleteJob: () => ({ mutateAsync: h.complete }) }));
vi.mock("@/components/tasks/JobCaptureCamera", () => ({
  default: ({ open, onOpenChange, onCaptured }: { open: boolean; onOpenChange: (v: boolean) => void; onCaptured: (v: unknown, stored: unknown) => void }) =>
    open ? (
      <button
        onClick={() => {
          onCaptured(
            { file: new File(["x"], "anh.jpg"), lat: 10.5, lng: 106.5, distanceM: 3, status: "ok", address: null, capturedAt: "2026-12-18T02:00:00.000Z" },
            { path: "nguoi-gia/jobs/viec/anh.jpg", url: "https://kho.gia/anh.jpg" },
          );
          onOpenChange(false);
        }}
      >
        Dùng ảnh thử
      </button>
    ) : null,
}));
vi.mock("@/components/ui/storage-image", () => ({ StorageImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ""} /> }));
vi.mock("@/lib/salaryBonusNotify", () => ({ awardAndNotifyJobBonus: () => Promise.resolve() }));
vi.mock("@/hooks/useV5TickFromJob", () => ({ v5TickFromJob: () => Promise.resolve() }));
vi.mock("@/components/materials/MaterialUsageSection", () => ({ default: () => null }));
vi.mock("@/components/inspections/InspectionRunner", () => ({
  default: ({ buildingId, buildingName, type, onOpenChange }: { buildingId: string; buildingName: string; type: string; onOpenChange: (v: boolean) => void }) => (
    <div role="dialog" aria-label={`${type} ${buildingName} ${buildingId}`}>
      <button onClick={() => onOpenChange(false)}>Đóng kiểm tra</button>
    </div>
  ),
}));

import TaskCompleteDialog from "@/components/tasks/TaskCompleteDialog";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const JOB = "00000000-0000-4000-8000-0000000000bb";
const TOA = "00000000-0000-4000-8000-0000000000c1";
const TOA_KHAC = "00000000-0000-4000-8000-0000000000c2";
const job = { id: JOB, title: "Thay bóng đèn", code: "CV-GIA", attachments: [], buildings: null, building_id: TOA } as never;

const today = vnDateOf();
/** Một dòng tuyến như máy chủ trả hôm nay (hoặc ngày `on`). */
const row = (building_id: string, building_name: string, priority_label: string, days: number | null, on = today) => ({
  building_id, building_name, priority_label, latitude: 10.5, longitude: 106.5,
  priority_bucket: { mandatory_full: 0, checked_today: 4 }[priority_label] ?? 3,
  days_since_full: days, last_full_date: days === null ? null : addDays(on, -days), full_interval_days: 3,
  checked_today: priority_label === "checked_today",
});
const DUE = row(TOA, "Toà Một", "mandatory_full", 3);

function chain(result: unknown) {
  const self: Record<string, unknown> = {};
  for (const k of ["select", "eq", "in", "order", "limit"]) self[k] = () => self;
  self.maybeSingle = () => Promise.resolve(result);
  self.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
  return self;
}
const facts = (over: Record<string, unknown> = {}, type: Record<string, unknown> = {}) => ({
  id: JOB, status: "IN_PROGRESS", updated_at: "2026-12-18T01:00:00.000Z", priority: "NORMAL", deadline: null, postpone_count: 0,
  source_kind: "SYSTEM", assignee_id: "nguoi-gia", building_id: TOA, pending: [],
  job_type: { system_key: "sua_chua", steps: [], photo_required: false, on_site: true, ...type },
  ...over,
});

let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  h.facts = facts();
  h.route = async () => [DUE];
  h.sessions = [];
  h.finish = null;
  h.rpc.mockImplementation(async (fn: string) => {
    if (fn === "get_org_work_settings_v1")
      return { data: { organization_id: ORG, settings: { flags: { postpone: true }, postpone_max: 3, postpone_window_days: 5 } }, error: null };
    if (fn === "v5_route_candidates_self") return { data: await h.route(), error: null };
    if (fn === "complete_job_v1")
      return h.finish ? { data: null, error: h.finish } : { data: { job_id: JOB, status: "COMPLETED", updated_at: "2026-12-18T02:01:00.000Z" }, error: null };
    return { data: { enabled: true, radius_m: 70 }, error: null };
  });
  h.from.mockImplementation((table: string) =>
    chain({ data: table === "jobs" ? h.facts : table === "inspection_sessions" ? h.sessions : [], error: null }));
  h.complete.mockResolvedValue({});
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  client.clear();
});

const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <OrganizationContext.Provider value={{ selectedOrganizationId: ORG } as never}>{children}</OrganizationContext.Provider>
  </QueryClientProvider>
);
const onOpenChange = vi.fn();
const onSuccess = vi.fn();
const open = (target = job) => render(<TaskCompleteDialog open onOpenChange={onOpenChange} onSuccess={onSuccess} job={target} />, { wrapper: wrap });
const question = () => screen.findByRole("region", { name: "Kiểm tra FULL" });
const noQuestion = () => expect(screen.queryByRole("region", { name: "Kiểm tra FULL" })).toBeNull();
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const finished = () => screen.findByText("Đã hoàn thành công việc");
const completions = () => h.rpc.mock.calls.filter(([fn]) => fn === "complete_job_v1").length;

describe("toà đến hạn FULL", () => {
  it("chưa chọn thì chưa bấm xong được; chọn để sau thì xong như cũ", async () => {
    open();
    expect((await question()).textContent).toContain("Toà Một đến hạn kiểm tra FULL hôm nay.");
    expect(button("Xác nhận xong").disabled).toBe(true);
    fireEvent.click(button("Xác nhận xong"));
    expect(completions()).toBe(0);

    fireEvent.click(button("Để sau"));
    expect(button("Để sau").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    expect(completions()).toBe(1);
    expect(screen.queryByRole("button", { name: /Bắt đầu kiểm tra FULL/ })).toBeNull();
    fireEvent.click(button("Xong"));
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it("chọn kiểm tra luôn: xong việc thì mở đúng toà đó, đóng lượt kiểm tra mới rời phiếu", async () => {
    open();
    await question();
    fireEvent.click(button("Kiểm tra FULL luôn"));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    await waitFor(() => expect(button("Bắt đầu kiểm tra FULL Toà Một").disabled).toBe(false));
    fireEvent.click(button("Bắt đầu kiểm tra FULL Toà Một"));
    expect(await screen.findByRole("dialog", { name: "FULL Toà Một " + TOA })).toBeTruthy();
    expect(onSuccess).not.toHaveBeenCalled();
    fireEvent.click(button("Đóng kiểm tra"));
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("việc không có bước cũng bị giữ tới khi chọn", async () => {
    h.facts = facts({ source_kind: "OWNER" });
    open();
    await question();
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    await finished();
    expect(h.complete).toHaveBeenCalledOnce();
  });

  it("hạn là ngày làm kế tiếp thì hỏi kèm ngày; FULL đang tạm dừng ở toà đó vẫn hỏi", async () => {
    h.route = async () => [row(TOA, "Toà Một", "full_upcoming", 2)];
    h.sessions = [{ id: "p", building_id: TOA, type: "FULL", status: "open", photos_count: 1, reqs: { full_paused: true }, buildings: null }];
    open();
    expect((await question()).textContent).toContain("đến hạn kiểm tra FULL " + dayTitle(addDays(today, 1)));
  });

  it("đang FULL ở toà khác thì hỏi trước khi tạm dừng phiên đó", async () => {
    h.sessions = [{ id: "p", building_id: TOA_KHAC, type: "FULL", status: "open", photos_count: 1, reqs: null, buildings: { name: "Toà Hai" } }];
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    open();
    await question();
    fireEvent.click(button("Kiểm tra FULL luôn"));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    await waitFor(() => expect(button("Bắt đầu kiểm tra FULL Toà Một").disabled).toBe(false));
    fireEvent.click(button("Bắt đầu kiểm tra FULL Toà Một"));
    expect(ask.mock.calls[0][0]).toContain("tạm dừng FULL tại Toà Hai");
    expect(screen.queryByRole("dialog", { name: /^FULL Toà Một/ })).toBeNull();
    ask.mockRestore();
  });
});

describe("không hỏi", () => {
  it.each([
    ["toà chưa đến hạn", {}, {}, [row(TOA, "Toà Một", "fresh", 1)], []],
    ["toà đã FULL hôm nay", {}, {}, [row(TOA, "Toà Một", "checked_today", 0)], []],
    ["toà không thuộc tuyến của mình", {}, {}, [row(TOA_KHAC, "Toà Hai", "mandatory_full", 3)], []],
    ["việc làm từ xa", {}, { on_site: false }, [DUE], []],
    ["việc không gắn toà", { building_id: null }, {}, [DUE], []],
    ["đang FULL chính toà đó", {}, {}, [DUE], [{ id: "p", building_id: TOA, type: "FULL", status: "open", photos_count: 1, reqs: null, buildings: null }]],
  ])("%s", async (_name, over, type, rows, sessions) => {
    h.facts = facts(over, type);
    h.route = async () => rows;
    h.sessions = sessions;
    open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    noQuestion();
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    expect(screen.queryByRole("button", { name: /Bắt đầu kiểm tra FULL/ })).toBeNull();
  });
});

describe("số liệu đổi hoặc về chậm", () => {
  it("chủ vừa đổi toà của việc: hỏi theo toà mới, không theo toà trên phiếu cũ", async () => {
    h.facts = facts({ building_id: TOA_KHAC });
    h.route = async () => [row(TOA, "Toà Một", "fresh", 1), row(TOA_KHAC, "Toà Hai", "mandatory_full", 5)];
    open();
    expect((await question()).textContent).toContain("Toà Hai đã quá hạn kiểm tra FULL 2 ngày.");
  });

  it("đã chọn rồi mà bản đọc lại cho toà khác thì hỏi lại", async () => {
    h.route = async () => [DUE, row(TOA_KHAC, "Toà Hai", "mandatory_full", 3)];
    open();
    await question();
    fireEvent.click(button("Để sau"));
    h.finish = { code: "PT409", message: "Việc vừa đổi ở nơi khác." };
    h.facts = facts({ building_id: TOA_KHAC, updated_at: "2026-12-18T01:30:00.000Z" });
    fireEvent.click(button("Xác nhận xong"));
    await waitFor(async () => expect((await question()).textContent).toContain("Toà Hai"));
    expect(button("Để sau").getAttribute("aria-pressed")).toBe("false");
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it("tuyến trong máy là của hôm qua thì đợi bản mới rồi mới quyết", async () => {
    const yesterday = addDays(today, -1);
    client.setQueryData(["v5-my-missions"], [row(TOA, "Toà Một", "fresh", 2, yesterday)], { updatedAt: Date.now() - 120_000 });
    let answer = (_rows: unknown[]) => {};
    h.route = () => new Promise((resolve) => { answer = resolve; });
    open();
    await screen.findByRole("button", { name: "Xác nhận xong" });
    expect(screen.getByText("Đang xem hạn kiểm tra FULL của toà…")).toBeTruthy();
    expect(button("Xác nhận xong").disabled).toBe(true);
    await act(async () => answer([DUE]));
    expect((await question()).textContent).toContain("hôm nay");
  });

  it("mạng chậm quá 4 giây thì cho xong, số liệu về sau không khoá lại", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let answer = (_rows: unknown[]) => {};
    h.route = () => new Promise((resolve) => { answer = resolve; });
    open();
    await screen.findByRole("button", { name: "Xác nhận xong" });
    expect(button("Xác nhận xong").disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(button("Xác nhận xong").disabled).toBe(false);
    await act(async () => answer([DUE]));
    await waitFor(() => expect(client.getQueryData<unknown[]>(["v5-my-missions"])).toHaveLength(1));
    noQuestion();
    expect(button("Xác nhận xong").disabled).toBe(false);
  });

  it("toà vừa được FULL ở máy khác thì mở khoá ngay", async () => {
    open();
    await question();
    h.route = async () => [row(TOA, "Toà Một", "checked_today", 0)];
    await act(async () => { await client.invalidateQueries({ queryKey: ["v5-my-missions"] }); });
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    noQuestion();
  });
});
