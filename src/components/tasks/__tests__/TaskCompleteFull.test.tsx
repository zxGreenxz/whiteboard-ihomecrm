// @vitest-environment jsdom
// Hoàn thành việc tại toà đến hạn FULL: phải chọn «Kiểm tra FULL luôn» hay «Để sau» rồi mới bấm xong được. Toà, hạn và phiên
// đang chạy đều đọc lại lúc mở phiếu, không quyết theo số cũ trong máy; mạng chậm thì cho qua, không giữ việc.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  /** null = đọc phiên bị lỗi. */
  sessions: [] as Record<string, unknown>[] | null,
  finish: null as unknown,
  /** Ảnh đang tải lên: máy ảnh chờ xong mới gọi lại, bằng hàm của lúc bấm gửi. */
  upload: undefined as Promise<void> | undefined,
  postpone: true,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc, from: h.from } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "nguoi-gia" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useJobs", () => ({ useCompleteJob: () => ({ mutateAsync: h.complete }) }));
vi.mock("@/components/tasks/JobCaptureCamera", () => ({
  default: ({ open, building, photoScope, onOpenChange, onCaptured }: {
    open: boolean; building?: { latitude?: number | null } | null; photoScope?: string; onOpenChange: (v: boolean) => void; onCaptured: (v: unknown, stored: unknown) => void;
  }) =>
    open ? (
      <button
        data-lat={building?.latitude ?? ""}
        data-scope={photoScope}
        onClick={async () => {
          await h.upload;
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
import { useFullQuestion } from "@/hooks/staff-day/useFullQuestion";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const JOB = "00000000-0000-4000-8000-0000000000bb";
const TOA = "00000000-0000-4000-8000-0000000000c1";
const TOA_KHAC = "00000000-0000-4000-8000-0000000000c2";
const job = {
  id: JOB, title: "Thay bóng đèn", code: "CV-GIA", attachments: [], building_id: TOA,
  buildings: { id: TOA, name: "Toà Một", latitude: 10.5, longitude: 106.5 },
} as never;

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
  h.upload = undefined;
  h.postpone = true;
  h.rpc.mockImplementation(async (fn: string) => {
    if (fn === "get_org_work_settings_v1")
      return { data: { organization_id: ORG, settings: { flags: { postpone: h.postpone }, postpone_max: 3, postpone_window_days: 5 } }, error: null };
    if (fn === "v5_route_candidates_self") return { data: await h.route(), error: null };
    if (fn === "complete_job_v1")
      return h.finish ? { data: null, error: h.finish } : { data: { job_id: JOB, status: "COMPLETED", updated_at: "2026-12-18T02:01:00.000Z" }, error: null };
    return { data: { enabled: true, radius_m: 70 }, error: null };
  });
  h.from.mockImplementation((table: string) => {
    if (table !== "inspection_sessions") return chain({ data: table === "jobs" ? h.facts : [], error: null });
    return chain(h.sessions ? { data: h.sessions, error: null } : { data: null, error: { message: "mất mạng" } });
  });
  // Như useCompleteJob: chỉ ghi khi việc vẫn ở đúng toà lúc mở máy ảnh, không thì báo toà mới.
  h.complete.mockImplementation(async (input: { building_id: string | null }) => {
    const { building_id } = h.facts;
    if (input.building_id !== building_id) throw Object.assign(new Error("chuyển toà"), { code: "JOB_MOVED", building_id });
  });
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
const phieu = (mo: boolean, target = job) => <TaskCompleteDialog open={mo} onOpenChange={onOpenChange} onSuccess={onSuccess} job={target} />;
const open = (target = job) => render(phieu(true, target), { wrapper: wrap });
const question = () => screen.findByRole("region", { name: "Kiểm tra FULL" });
const noQuestion = () => expect(screen.queryByRole("region", { name: "Kiểm tra FULL" })).toBeNull();
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const finished = () => screen.findByText("Đã hoàn thành công việc");
const reading = () => screen.queryByText("Đang xem hạn kiểm tra FULL của toà…");
/** Tuyến máy đã đọc trước khi mở phiếu, còn «mới» theo hạn nhớ 60 giây của app. */
const cacheRoute = (rows: unknown[], at = Date.now() - 1_000) => client.setQueryData(["v5-my-missions"], rows, { updatedAt: at });
/** Máy chủ chưa trả tuyến: mỗi lần app hỏi tuyến thêm một hàm trả lời riêng, để trả lời lần cũ sau lần mới. */
function holdRoutes() {
  const answers: ((rows: unknown[]) => Promise<void>)[] = [];
  h.route = () => new Promise((resolve) => { answers.push((rows) => act(async () => resolve(rows))); });
  return answers;
}
/** Như trên, trả lời lần hỏi mới nhất; app chưa kịp hỏi thì đợi. */
function holdRoute() {
  const answers = holdRoutes();
  return async (rows: unknown[]) => {
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    await answers.at(-1)!(rows);
  };
}
/** Câu trả lời tuyến đã về tới app, ở bất kỳ lượt hỏi nào. */
const routeArrived = () => waitFor(() =>
  expect(client.getQueriesData<unknown[]>({ queryKey: ["v5-my-missions"] }).some(([, rows]) => rows?.length)).toBe(true));
/** App đọc lại việc (đổi ở máy khác) và thấy nó ở toà `building_id`. */
const reread = async (building_id: string, over: Record<string, unknown> = {}) => {
  h.facts = facts({ building_id, ...over });
  await act(async () => { await client.invalidateQueries({ queryKey: ["job-rule-facts"] }); });
};
const completions = () => h.rpc.mock.calls.filter(([fn]) => fn === "complete_job_v1").length;
const camera = () => screen.getByText("Dùng ảnh thử");
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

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

  it("không đọc được phiên đang chạy: vẫn hỏi, và báo trước khi mở FULL", async () => {
    h.sessions = null;
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    open();
    await question();
    fireEvent.click(button("Kiểm tra FULL luôn"));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    await waitFor(() => expect(button("Bắt đầu kiểm tra FULL Toà Một").disabled).toBe(false));
    fireEvent.click(button("Bắt đầu kiểm tra FULL Toà Một"));
    expect(ask.mock.calls[0][0]).toContain("Chưa xem được bạn có đang FULL dở ở tòa khác hay không.");
    expect(screen.queryByRole("dialog", { name: /^FULL Toà Một/ })).toBeNull();
    fireEvent.click(button("Bắt đầu kiểm tra FULL Toà Một"));
    expect(await screen.findByRole("dialog", { name: /^FULL Toà Một/ })).toBeTruthy();
    ask.mockRestore();
  });

  it("phiếu trong danh sách chưa có toà nhưng chủ vừa gắn toà: mở lại thì đợi bản mới, rồi hỏi theo toà đó", async () => {
    const chuaToa = { ...(job as object), building_id: null } as never;
    h.facts = facts({ building_id: null });
    const { rerender } = open(chuaToa);
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    rerender(phieu(false, chuaToa));
    let answer = (_result: unknown) => {};
    const held = new Promise((resolve) => { answer = resolve; });
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) => (table === "jobs" ? chain(held) : read(table)));
    rerender(phieu(true, chuaToa));
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(true));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(reading()).toBeNull(); // chưa biết toà nào thì chưa nói đang xem hạn
    await act(async () => answer({ data: facts(), error: null }));
    expect((await question()).textContent).toContain("Toà Một đến hạn kiểm tra FULL hôm nay.");
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it.each([["đọc lại bị lỗi", true], ["chưa đọc lại xong", false]])(
    "sau khi xong việc, phiên đang mở %s: báo trước khi mở FULL, không tin bản đọc trước đó", async (_name, fails) => {
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      open();
      await question();
      fireEvent.click(button("Kiểm tra FULL luôn"));
      fireEvent.click(button("Xác nhận xong"));
      await finished();
      await waitFor(() => expect(button("Bắt đầu kiểm tra FULL Toà Một").disabled).toBe(false));
      const read = h.from.getMockImplementation()!;
      if (fails) h.sessions = null;
      else h.from.mockImplementation((table: string) => (table === "inspection_sessions" ? chain(new Promise(() => {})) : read(table)));
      await act(async () => {
        void client.invalidateQueries({ queryKey: ["v5-open-inspections"] });
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      fireEvent.click(button("Bắt đầu kiểm tra FULL Toà Một"));
      expect(ask.mock.calls[0]?.[0]).toContain("Chưa xem được bạn có đang FULL dở ở tòa khác hay không.");
      ask.mockRestore();
    });
});

describe("quay lại tab trong vòng 60 giây", () => {
  afterEach(() => focusManager.setFocused(undefined));
  const back = () => act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const full = (building_id: string, paused = false) =>
    ({ id: building_id, building_id, type: "FULL", status: "open", photos_count: 1, reqs: { full_paused: paused }, buildings: null });
  /** Tab kia đang FULL chính toà này; rồi sang FULL toà khác nên phiên ở đây tạm dừng. */
  const RUNNING = [full(TOA)], PAUSED = [full(TOA, true), full(TOA_KHAC)];
  const failing = async () => { throw new TypeError("Failed to fetch"); };

  it.each([["có bước", "SYSTEM", "Xác nhận xong"], ["chụp một ảnh", "OWNER", "Chụp ảnh & hoàn thành"]])(
    "việc %s, tab kia FULL toà này rồi sang FULL toà khác: quay lại lần sau vẫn phải chọn", async (_name, source_kind, send) => {
      h.facts = facts({ source_kind });
      open();
      await question();
      h.sessions = RUNNING;
      await back();
      await waitFor(() => expect(button(send).disabled).toBe(false));
      noQuestion();
      h.sessions = PAUSED;
      await back();
      await question();
      expect(button(send).disabled).toBe(true);
      fireEvent.click(button("Để sau"));
      expect(button(send).disabled).toBe(false);
    });

  it.each([["lúc đang xem lại ảnh", false], ["lúc ảnh đang tải lên", true]])(
    "máy ảnh mở khi đang FULL toà này, tab kia làm phiên đó tạm dừng %s: chưa chọn thì ảnh đó không hoàn thành được việc", async (_name, sending) => {
      h.facts = facts({ source_kind: "OWNER" });
      h.sessions = RUNNING;
      let uploaded = () => {};
      if (sending) h.upload = new Promise((resolve) => { uploaded = resolve; });
      open();
      await waitFor(() => expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false));
      noQuestion();
      fireEvent.click(button("Chụp ảnh & hoàn thành"));
      if (sending) fireEvent.click(camera());
      h.sessions = PAUSED;
      await back();
      await question();
      if (sending) await act(async () => uploaded());
      else fireEvent.click(camera());
      expect((await screen.findByRole("alert")).textContent).toContain("hãy chọn kiểm tra FULL luôn hay để sau, rồi chụp lại ảnh");
      expect(screen.queryByText("Ảnh đã tải lên")).toBeNull();
      expect(h.complete).not.toHaveBeenCalled();
      h.upload = undefined;
      fireEvent.click(button("Để sau"));
      fireEvent.click(button("Chụp ảnh & hoàn thành"));
      fireEvent.click(camera());
      await finished();
      expect(h.complete).toHaveBeenCalledOnce();
    });

  it("hạn FULL lùi ra xa rồi lại kéo gần: hỏi lại", async () => {
    open();
    await question();
    h.route = async () => [row(TOA, "Toà Một", "full_later", 1)];
    await back();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    noQuestion();
    h.route = async () => [DUE];
    await back();
    await question();
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it.each([["chưa về", false], ["bị lỗi", true]])(
    "đang FULL chính toà này, bản đọc lại %s: không hiện câu hỏi, không khoá nút", async (_name, fails) => {
      h.sessions = RUNNING;
      open();
      await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
      const read = h.from.getMockImplementation()!;
      const reads = () => h.from.mock.calls.filter(([table]) => table === "inspection_sessions").length;
      const before = reads();
      if (fails) h.sessions = null;
      else h.from.mockImplementation((table: string) => (table === "inspection_sessions" ? chain(new Promise(() => {})) : read(table)));
      await back();
      expect(reads()).toBe(before + 1);
      noQuestion();
      expect(button("Xác nhận xong").disabled).toBe(false);
    });

  it("lần đầu đọc hạn bị lỗi nên đã cho qua: đọc lại được cũng không khoá nữa", async () => {
    h.route = failing;
    open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    h.route = async () => [DUE];
    await back();
    await routeArrived();
    noQuestion();
    expect(button("Xác nhận xong").disabled).toBe(false);
  });

  it.each([
    ["đã cho qua vì không đọc được hạn, quay lại thì đọc được", false],
    ["đã chọn «Để sau» theo bản trong máy, quay lại thì tuyến đọc còn treo", true],
  ])("ảnh đang tải lên, %s: ảnh đó vẫn dùng được", async (_name, asked) => {
    h.facts = facts({ source_kind: "OWNER" });
    h.route = failing;
    if (asked) cacheRoute([DUE]);
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) => (table === "inspection_sessions" && !asked ? chain(new Promise(() => {})) : read(table)));
    let uploaded = () => {};
    h.upload = new Promise((resolve) => { uploaded = resolve; });
    open();
    if (asked) {
      await question();
      fireEvent.click(button("Để sau"));
    }
    await waitFor(() => expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    fireEvent.click(camera());
    if (asked) holdRoute();
    else h.route = async () => [row(TOA, "Toà Một", "full_upcoming", 2)];
    await back();
    if (!asked) await routeArrived();
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false);
    await act(async () => uploaded());
    await finished();
    expect(h.complete).toHaveBeenCalledOnce();
  });

  it("không đọc được tuyến nhưng máy còn bản của hôm nay: FULL toà này vừa tạm dừng thì hỏi lại", async () => {
    cacheRoute([DUE]);
    h.route = failing;
    h.sessions = RUNNING;
    open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    noQuestion();
    h.sessions = PAUSED;
    await back();
    await question();
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it("vừa mở FULL toà khác ở tab kia: hỏi trước khi tạm dừng phiên đó", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    open();
    await question();
    fireEvent.click(button("Kiểm tra FULL luôn"));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    await waitFor(() => expect(button("Bắt đầu kiểm tra FULL Toà Một").disabled).toBe(false));
    h.sessions = [{ id: "p", building_id: TOA_KHAC, type: "FULL", status: "open", photos_count: 1, reqs: null, buildings: { name: "Toà Hai" } }];
    await back();
    fireEvent.click(button("Bắt đầu kiểm tra FULL Toà Một"));
    expect(ask.mock.calls[0]?.[0]).toContain("tạm dừng FULL tại Toà Hai");
    ask.mockRestore();
  });

  it("toà vừa được FULL ở máy khác: thôi hỏi, bấm xong được", async () => {
    open();
    await question();
    h.route = async () => [row(TOA, "Toà Một", "checked_today", 0)];
    await back();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    noQuestion();
  });
});

describe("không hỏi", () => {
  it.each([
    ["toà chưa đến hạn", {}, {}, [row(TOA, "Toà Một", "full_later", 1)], []],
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
    h.route = async () => [row(TOA, "Toà Một", "full_later", 1), row(TOA_KHAC, "Toà Hai", "mandatory_full", 5)];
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

  it("chọn kiểm tra luôn rồi việc chuyển sang toà chưa đến hạn: xong việc không mời mở FULL toà nào", async () => {
    h.route = async () => [DUE, row(TOA_KHAC, "Toà Hai", "full_later", 1)];
    open();
    await question();
    fireEvent.click(button("Kiểm tra FULL luôn"));
    h.finish = { code: "PT409", message: "Việc vừa đổi ở nơi khác." };
    h.facts = facts({ building_id: TOA_KHAC, updated_at: "2026-12-18T01:30:00.000Z" });
    fireEvent.click(button("Xác nhận xong"));
    await waitFor(noQuestion);
    h.finish = null;
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
    expect(screen.queryByRole("button", { name: /Bắt đầu kiểm tra FULL/ })).toBeNull();
  });

  it.each([
    ["lúc ảnh đang tải lên, app chưa biết, toà mới đến hạn FULL", "", "mandatory_full"],
    ["lúc ảnh đang tải lên, app đã biết, toà mới chưa đến hạn", "tải", "full_later"],
    ["lúc đang xem lại ảnh, app đã biết, toà mới chưa đến hạn", "xem", "full_later"],
  ])("việc chuyển toà %s: chưa hoàn thành, chụp lại ở toà mới", async (_name, known, label) => {
    h.facts = facts({ source_kind: "OWNER" });
    h.route = async () => [DUE, { ...row(TOA_KHAC, "Toà Hai", label, 3), latitude: 20.5 }];
    let uploaded = () => {};
    h.upload = new Promise((resolve) => { uploaded = resolve; });
    open();
    await question();
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    expect(screen.getByText("Dùng ảnh thử").dataset).toMatchObject({ lat: "10.5", scope: `complete:${JOB}:${TOA}` });
    const move = async () => {
      h.facts = facts({ source_kind: "OWNER", building_id: TOA_KHAC });
      if (!known) return;
      await act(async () => { await client.invalidateQueries({ queryKey: ["job-rule-facts"] }); });
      // Màn hình đã vẽ lại theo toà mới rồi mới đi tiếp, để thử đúng ca «app đã biết».
      await waitFor(() => expect(screen.getByText("Dùng ảnh thử").dataset.lat).toBe("20.5"));
    };
    if (known === "xem") await move();
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    if (known !== "xem") await move();
    await act(async () => uploaded());
    expect((await screen.findByRole("alert")).textContent).toContain(known ? "việc vừa đổi tòa trong lúc chụp" : "việc vừa chuyển sang tòa khác");
    expect(screen.queryByText("Đã hoàn thành công việc")).toBeNull();
    expect(screen.queryByText("Ảnh đã tải lên")).toBeNull();

    h.upload = undefined;
    if (label === "mandatory_full") {
      expect((await question()).textContent).toContain("Toà Hai");
      expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
      fireEvent.click(button("Để sau"));
    } else noQuestion();
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    // Đo khoảng cách tới toà mới, và không lấy lại ảnh còn lưu của toà cũ.
    expect(screen.getByText("Dùng ảnh thử").dataset).toMatchObject({ lat: "20.5", scope: `complete:${JOB}:${TOA_KHAC}` });
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    await finished();
    // App đã biết thì không gửi ảnh của toà cũ nữa.
    expect(h.complete.mock.calls.map(([input]) => input.building_id)).toEqual(known ? [TOA_KHAC] : [TOA, TOA_KHAC]);
  });

  it.each([["đọc lại việc bị lỗi", true], ["đọc lại việc chưa về", false]])(
    "việc chuyển toà mà %s: theo toà máy chủ vừa báo, không kẹt nút", async (_name, fails) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      h.facts = facts({ source_kind: "OWNER" });
      h.route = async () => [DUE, { ...row(TOA_KHAC, "Toà Hai", "mandatory_full", 3), latitude: 20.5 }];
      open();
      await question();
      fireEvent.click(button("Để sau"));
      fireEvent.click(button("Chụp ảnh & hoàn thành"));
      h.facts = facts({ source_kind: "OWNER", building_id: TOA_KHAC });
      const read = h.from.getMockImplementation()!;
      h.from.mockImplementation((table: string) =>
        table === "jobs" ? chain(fails ? { data: null, error: { message: "mất mạng" } } : new Promise(() => {})) : read(table));
      fireEvent.click(camera());
      expect((await screen.findByRole("alert")).textContent).toContain("việc vừa chuyển sang tòa khác");
      expect(button("Huỷ").disabled).toBe(false);
      await later(4100);
      expect((await question()).textContent).toContain("Toà Hai");
      fireEvent.click(button("Để sau"));
      fireEvent.click(button("Chụp ảnh & hoàn thành"));
      expect(camera().dataset).toMatchObject({ lat: "20.5", scope: `complete:${JOB}:${TOA_KHAC}` });
      fireEvent.click(camera());
      await finished();
    });

  it("phiếu chưa có toà, chụp ảnh quá 4 giây rồi chủ mới gắn toà đến hạn: chưa hoàn thành, toà đó vẫn phải chọn", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({ source_kind: "OWNER", building_id: null });
    const answer = holdRoute();
    open({ ...(job as object), building_id: null, buildings: null } as never);
    await waitFor(() => expect(client.getQueryData(["job-rule-facts", JOB])).toBeTruthy());
    await waitFor(() => expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    // Khoá riêng cho việc không có toà, không trùng ảnh do bản cũ của app còn giữ.
    expect(camera().dataset.scope).toBe(`complete:${JOB}:none`);
    await later(4100);
    h.facts = facts({ source_kind: "OWNER" });
    fireEvent.click(camera());
    await waitFor(() => expect(reading()).toBeTruthy());
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
    await answer([DUE]);
    expect((await question()).textContent).toContain("Toà Một đến hạn kiểm tra FULL hôm nay.");
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    fireEvent.click(camera());
    await finished();
    expect(h.complete.mock.calls.map(([input]) => input.building_id)).toEqual([null, TOA]);
  });

  it("phiếu mở đã quá 4 giây, app đọc lại thấy việc vừa có toà: đợi hạn của toà đó, tối đa thêm 4 giây", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({ building_id: null });
    const answer = holdRoute();
    open({ ...(job as object), building_id: null } as never);
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    await later(4100);
    h.facts = facts();
    await act(async () => { await client.invalidateQueries({ queryKey: ["job-rule-facts"] }); });
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(true));
    await later(4000);
    expect(button("Xác nhận xong").disabled).toBe(false);
    await answer([DUE]);
    await routeArrived();
    noQuestion();
  });

  it("việc chuyển toà lúc tuyến đọc lần đầu còn treo: câu trả lời cũ về muộn không mở nút cho toà mới", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({ source_kind: "OWNER" });
    const answers = holdRoutes();
    open();
    await screen.findByRole("button", { name: "Chụp ảnh & hoàn thành" });
    await later(4100);
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    h.facts = facts({ source_kind: "OWNER", building_id: TOA_KHAC });
    fireEvent.click(camera());
    expect((await screen.findByRole("alert")).textContent).toContain("việc vừa chuyển sang tòa khác");
    await waitFor(() => expect(answers).toHaveLength(2));
    await answers[0]!([DUE]);
    await later(100);
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
    expect(button("Huỷ").disabled).toBe(false);
    await answers[1]!([DUE, row(TOA_KHAC, "Toà Hai", "full_upcoming", 2)]);
    expect((await question()).textContent).toContain("Toà Hai");
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    fireEvent.click(camera());
    await finished();
    expect(h.complete.mock.calls.map(([input]) => input.building_id)).toEqual([TOA, TOA_KHAC]);
  });

  it("việc chuyển toà lúc phiên đang mở đọc lần đầu còn treo: bản cũ báo toà mới đang FULL thì không tin, vẫn hỏi", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({ source_kind: "OWNER" });
    h.route = async () => [row(TOA, "Toà Một", "full_later", 1), row(TOA_KHAC, "Toà Hai", "mandatory_full", 3)];
    const answers: ((paused: boolean) => Promise<void>)[] = [];
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) => (table !== "inspection_sessions" ? read(table) : chain(new Promise((resolve) => {
      answers.push((paused) => act(async () => resolve({ error: null,
        data: [{ id: "p", building_id: TOA_KHAC, type: "FULL", status: "open", photos_count: 1, reqs: { full_paused: paused }, buildings: null }] })));
    }))));
    open();
    await waitFor(() => expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    h.facts = facts({ source_kind: "OWNER", building_id: TOA_KHAC });
    fireEvent.click(camera());
    await waitFor(() => expect(answers).toHaveLength(2));
    await answers[0]!(false);
    await later(100);
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
    await answers[1]!(true);
    expect((await question()).textContent).toContain("Toà Hai đến hạn kiểm tra FULL hôm nay.");
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
  });

  it("việc chuyển toà lúc đọc việc lần đầu còn treo: bản cũ về muộn không kéo việc về toà cũ", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.postpone = false;
    h.route = async () => [row(TOA, "Toà Một", "full_later", 1), { ...row(TOA_KHAC, "Toà Hai", "full_later", 1), latitude: 20.5 }];
    const answers: ((building_id: string) => Promise<void>)[] = [];
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) => (table !== "jobs" ? read(table) : chain(new Promise((resolve) => {
      answers.push((building_id) => act(async () => resolve({ data: facts({ building_id }), error: null })));
    }))));
    open();
    await screen.findByRole("button", { name: "Chụp ảnh & hoàn thành" });
    await later(4100);
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    h.facts = facts({ building_id: TOA_KHAC });
    fireEvent.click(camera());
    expect((await screen.findByRole("alert")).textContent).toContain("việc vừa chuyển sang tòa khác");
    await waitFor(() => expect(answers).toHaveLength(2));
    await answers[0]!(TOA);
    await later(4100);
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    expect(camera().dataset).toMatchObject({ lat: "20.5", scope: `complete:${JOB}:${TOA_KHAC}` });
    fireEvent.click(camera());
    await finished();
    expect(h.complete.mock.calls.map(([input]) => input.building_id)).toEqual([TOA, TOA_KHAC]);
  });

  it("việc sang toà khác rồi quay về: hỏi lại từ đầu, dù lần đầu đã cho qua vì mạng chậm", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    holdRoute();
    open();
    await waitFor(() => expect(client.getQueryData(["job-rule-facts", JOB])).toBeTruthy());
    await later(4100);
    expect(button("Xác nhận xong").disabled).toBe(false);
    h.route = async () => [DUE, row(TOA_KHAC, "Toà Hai", "mandatory_full", 3)];
    await reread(TOA_KHAC);
    await waitFor(async () => expect((await question()).textContent).toContain("Toà Hai"));
    fireEvent.click(button("Để sau"));
    expect(button("Xác nhận xong").disabled).toBe(false);
    await reread(TOA);
    await waitFor(async () => expect((await question()).textContent).toContain("Toà Một"));
    expect(button("Để sau").getAttribute("aria-pressed")).toBe("false");
    expect(button("Xác nhận xong").disabled).toBe(true);
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
  });

  it.each([["lúc đang xem lại ảnh", false], ["lúc ảnh đang tải lên", true]])(
    "máy ảnh còn mở, việc sang toà khác rồi quay về %s, hạn FULL vừa kéo gần: ảnh đó không hoàn thành được việc", async (_name, sending) => {
      h.facts = facts({ source_kind: "OWNER" });
      const khac = { ...row(TOA_KHAC, "Toà Hai", "full_later", 1), latitude: 20.5 };
      h.route = async () => [row(TOA, "Toà Một", "full_later", 1), khac];
      let uploaded = () => {};
      if (sending) h.upload = new Promise((resolve) => { uploaded = resolve; });
      open();
      await waitFor(() => expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false));
      noQuestion();
      fireEvent.click(button("Chụp ảnh & hoàn thành"));
      if (sending) fireEvent.click(camera());
      await reread(TOA_KHAC, { source_kind: "OWNER" });
      await waitFor(() => expect(camera().dataset.lat).toBe("20.5"));
      h.route = async () => [row(TOA, "Toà Một", "full_upcoming", 2), khac];
      await reread(TOA, { source_kind: "OWNER" });
      expect((await question()).textContent).toContain("Toà Một");
      expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
      if (sending) await act(async () => uploaded());
      else fireEvent.click(camera());
      expect((await screen.findByRole("alert")).textContent).toContain("việc vừa đổi tòa trong lúc chụp");
      expect(screen.queryByText("Ảnh đã tải lên")).toBeNull();
      expect(h.complete).not.toHaveBeenCalled();
      h.upload = undefined;
      expect(button("Chụp ảnh & hoàn thành").disabled).toBe(true);
      fireEvent.click(button("Để sau"));
      fireEvent.click(button("Chụp ảnh & hoàn thành"));
      fireEvent.click(camera());
      await finished();
      expect(h.complete.mock.calls.map(([input]) => input.building_id)).toEqual([TOA]);
    });

  it("việc có bước chụp bị chuyển toà lúc gửi: tuyến đọc trước đó chưa có toà mới thì không tính, chụp lại rồi vẫn phải chọn", async () => {
    h.facts = facts({}, { photo_required: true });
    h.route = async () => [];
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Chụp ảnh" }));
    fireEvent.click(camera());
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    h.finish = { code: "PT409", message: "Việc vừa đổi ở nơi khác." };
    h.facts = facts({ building_id: TOA_KHAC, updated_at: "2026-12-18T01:30:00.000Z" }, { photo_required: true });
    const answers = holdRoutes();
    fireEvent.click(button("Xác nhận xong"));
    expect((await screen.findByRole("alert")).textContent).toContain("Việc vừa chuyển sang tòa khác. Hãy chụp lại ảnh tại tòa mới.");
    await waitFor(() => expect(answers.length).toBeGreaterThan(1));
    for (const answer of answers.slice(0, -1)) await answer([]);
    h.finish = null;
    await waitFor(() => expect(button("Chụp ảnh").disabled).toBe(false));
    fireEvent.click(button("Chụp ảnh"));
    fireEvent.click(camera());
    await waitFor(() => expect(screen.getAllByText("1/1 ảnh")).toHaveLength(2));
    expect(button("Xác nhận xong").disabled).toBe(true);
    const rows = [row(TOA_KHAC, "Toà Hai", "full_upcoming", 2)];
    await answers.at(-1)!(rows);
    expect((await question()).textContent).toContain("Toà Hai");
    expect(button("Xác nhận xong").disabled).toBe(true);
    h.route = async () => rows;
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Xác nhận xong"));
    await finished();
  });

  it("đọc lại mà việc vẫn ở toà đó thì giữ lựa chọn, không hỏi lại", async () => {
    open();
    await question();
    fireEvent.click(button("Để sau"));
    await reread(TOA, { updated_at: "2026-12-18T01:30:00.000Z" });
    await act(async () => { await client.invalidateQueries({ queryKey: ["v5-my-missions"] }); });
    expect(button("Để sau").getAttribute("aria-pressed")).toBe("true");
    expect(button("Xác nhận xong").disabled).toBe(false);
  });

  it("việc có bước chụp chuyển toà lúc đang xem lại ảnh: ảnh đó không tính cho toà mới", async () => {
    h.facts = facts({}, { photo_required: true });
    h.route = async () => [];
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Chụp ảnh" }));
    const { lat, scope } = { ...camera().dataset };
    expect(lat).toBe("10.5");
    h.facts = facts({ building_id: TOA_KHAC, updated_at: "2026-12-18T01:30:00.000Z" }, { photo_required: true });
    await act(async () => { await client.invalidateQueries({ queryKey: ["job-rule-facts"] }); });
    await waitFor(() => expect(camera().dataset.lat).toBe(""));
    // Ảnh lưu tạm mang bản việc lúc mở máy ảnh: mở lại phiếu ở toà mới không nhận nhầm ảnh toà cũ.
    expect(camera().dataset.scope).toBe(scope);
    expect(JSON.parse(scope!)).toEqual(["step", JOB, TOA, "2026-12-18T01:00:00.000Z", null]);
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    expect((await screen.findByRole("alert")).textContent).toContain("Việc vừa chuyển sang tòa khác. Hãy chụp lại ảnh tại tòa mới.");
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it.each([["sang toà khác", TOA_KHAC, 0], ["chỉ đổi chỗ khác, vẫn toà đó", TOA, 1]])(
    "việc có bước chụp vừa đổi (%s): ảnh chụp ở toà cũ không dùng cho toà mới", async (_name, building_id, kept) => {
      h.facts = facts({}, { photo_required: true });
      h.route = async () => [row(TOA, "Toà Một", "full_later", 1), { ...row(TOA_KHAC, "Toà Hai", "full_later", 1), latitude: 20.5 }];
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Chụp ảnh" }));
      expect(screen.getByText("Dùng ảnh thử").dataset.lat).toBe("10.5");
      fireEvent.click(screen.getByText("Dùng ảnh thử"));
      await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
      h.finish = { code: "PT409", message: "Việc vừa đổi ở nơi khác." };
      h.facts = facts({ building_id, updated_at: "2026-12-18T01:30:00.000Z" }, { photo_required: true });
      fireEvent.click(button("Xác nhận xong"));
      await waitFor(() => expect(h.from.mock.calls.filter(([table]) => table === "jobs").length).toBeGreaterThan(1));
      await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(kept === 0));
      expect(screen.getAllByText(kept + "/1 ảnh")).toHaveLength(2);
      expect(screen.getByRole("alert").textContent).toContain(kept ? "Việc vừa đổi ở nơi khác." : "Việc vừa chuyển sang tòa khác. Hãy chụp lại ảnh tại tòa mới.");
      h.finish = null;
      if (!kept) {
        fireEvent.click(button("Chụp ảnh"));
        expect(screen.getByText("Dùng ảnh thử").dataset.lat).toBe("20.5");
        fireEvent.click(screen.getByText("Dùng ảnh thử"));
        await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
        expect(screen.queryByRole("alert")).toBeNull();
      }
      fireEvent.click(button("Xác nhận xong"));
      await finished();
      expect(h.rpc.mock.calls.filter(([fn]) => fn === "complete_job_v1").at(-1)![1].p_photos).toHaveLength(1);
    });

  it.each([
    ["đọc từ hôm qua", [row(TOA, "Toà Một", "full_later", 2, addDays(today, -1))], 86_400_000],
    ["vừa đọc hôm nay, báo chưa đến hạn", [row(TOA, "Toà Một", "full_later", 1)], 1_000],
    ["vừa đọc hôm nay, rỗng", [], 1_000],
    ["vừa đọc hôm nay, chỉ có toà chưa từng FULL", [row(TOA_KHAC, "Toà Hai", "mandatory_full", null)], 1_000],
  ])("tuyến trong máy %s: đợi bản mới rồi mới quyết", async (_name, rows, age) => {
    cacheRoute(rows, Date.now() - age);
    const answer = holdRoute();
    open();
    await screen.findByRole("button", { name: "Xác nhận xong" });
    await waitFor(() => expect(reading()).toBeTruthy());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(button("Xác nhận xong").disabled).toBe(true);
    await answer([DUE]);
    expect((await question()).textContent).toContain("hôm nay");
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it("đóng phiếu rồi mở lại ngay: đọc lại tuyến, không dùng bản vừa đọc", async () => {
    h.route = async () => [row(TOA, "Toà Một", "full_later", 1)];
    const { rerender } = open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    rerender(phieu(false));
    h.route = async () => [DUE];
    rerender(phieu(true));
    await question();
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it.each([["bị lỗi", true], ["chưa về sau 4 giây", false]])(
    "việc có bước đã sang toà khác mà danh sách còn ghi toà cũ, mở lại phiếu và đọc lại việc %s: hỏi theo bản sẽ gửi", async (_name, fails) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const version = "2026-12-18T01:30:00.000Z";
      h.facts = facts({ building_id: TOA_KHAC, updated_at: version });
      h.route = async () => [row(TOA, "Toà Một", "full_later", 1), row(TOA_KHAC, "Toà Hai", "full_upcoming", 2)];
      const { rerender } = open();
      expect((await question()).textContent).toContain("Toà Hai");
      rerender(phieu(false));
      const read = h.from.getMockImplementation()!;
      h.from.mockImplementation((table: string) =>
        table === "jobs" ? chain(fails ? { data: null, error: { message: "TypeError: Failed to fetch" } } : new Promise(() => {})) : read(table));
      rerender(phieu(true));
      await later(4100);
      expect((await question()).textContent).toContain("Toà Hai");
      expect(button("Xác nhận xong").disabled).toBe(true);
      h.from.mockImplementation(read); // mạng ổn lại lúc bấm xong
      fireEvent.click(button("Để sau"));
      fireEvent.click(button("Xác nhận xong"));
      await finished();
      expect(h.rpc.mock.calls.find(([fn]) => fn === "complete_job_v1")![1].p_expected_updated_at).toBe(version);
    });

  it("việc chụp một ảnh, bản còn trong máy cũ hơn danh sách và đọc lại bị lỗi: hỏi và gửi theo toà trên danh sách", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({ source_kind: "OWNER" });
    client.setQueryData(["job-rule-facts", JOB], facts({ source_kind: "OWNER", building_id: TOA_KHAC }), { updatedAt: Date.now() - 120_000 });
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) =>
      table === "jobs" ? chain({ data: null, error: { message: "TypeError: Failed to fetch" } }) : read(table));
    open();
    await later(4100);
    expect((await question()).textContent).toContain("Toà Một");
    fireEvent.click(button("Để sau"));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    fireEvent.click(camera());
    await finished();
    expect(h.complete.mock.calls.map(([input]) => input.building_id)).toEqual([TOA]);
  });

  it("vừa đổi toà hoặc vừa mở lại phiếu: nút khoá ngay từ khung hình đầu, không theo lựa chọn của lượt trước", async () => {
    h.route = async () => [DUE, row(TOA_KHAC, "Toà Hai", "mandatory_full", 3)];
    let frames: boolean[] = [];
    const { result, rerender } = renderHook(({ mo, building_id }) => {
      const question = useFullQuestion(job, mo, { data: facts({ building_id }) as never, dataUpdatedAt: Date.now(), errorUpdatedAt: 0, on: true, sent: true });
      frames.push(question.locked);
      return question;
    }, { wrapper: wrap, initialProps: { mo: true, building_id: TOA } });
    /** Vẽ lại phiếu rồi đợi câu hỏi của `ten`; trả về nút khoá hay mở ở từng khung hình cho tới lúc đó. */
    const until = async (props: { mo: boolean; building_id: string }, ten: string) => {
      frames = [];
      rerender(props);
      await waitFor(() => expect(result.current.ask?.mission.building_name).toBe(ten));
      return frames;
    };
    await waitFor(() => expect(result.current.ask).toBeTruthy());
    act(() => result.current.choose(false));
    expect(result.current.locked).toBe(false);
    expect(await until({ mo: true, building_id: TOA_KHAC }, "Toà Hai")).not.toContain(false);
    act(() => result.current.choose(false));
    rerender({ mo: false, building_id: TOA_KHAC });
    expect(await until({ mo: true, building_id: TOA_KHAC }, "Toà Hai")).not.toContain(false);
  });

  it.each([
    ["thật ra vừa tạm dừng", [{ id: "p", building_id: TOA, type: "FULL", status: "open", photos_count: 1, reqs: { full_paused: true }, buildings: null }]],
    ["mà đọc lại bị lỗi", null],
  ])("phiên trong máy báo đang FULL chính toà đó, %s: vẫn hỏi", async (_name, sessions) => {
    client.setQueryData(["v5-open-inspections", today, "nguoi-gia"],
      [{ id: "p", building_id: TOA, building_name: null, type: "FULL", status: "open", paused: false, photos_count: 1 }], { updatedAt: Date.now() - 1_000 });
    h.sessions = sessions;
    open();
    await question();
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it("phiếu mở đã quá 4 giây, việc làm từ xa vừa đổi thành làm tại toà mà chưa đọc được hạn: đợi rồi hỏi", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({}, { on_site: false });
    const answer = holdRoute();
    open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    await later(4100);
    noQuestion();
    await reread(TOA);
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(true));
    await answer([DUE]);
    await question();
    expect(button("Xác nhận xong").disabled).toBe(true);
  });

  it.each([
    ["đã cho qua vì mạng chậm", "", ""],
    ["đã chọn mà lần đọc phiên bị lỗi", "phiên", "Để sau"],
    ["đã chọn theo bản trong máy vì lần đọc tuyến bị lỗi", "tuyến", "Để sau"],
    ["đã chọn mà lần đọc phiên bị lỗi", "phiên", "Kiểm tra FULL luôn"],
  ])("%s, việc đổi sang làm từ xa rồi đổi lại trong lúc ảnh đang tải lên: ảnh đó vẫn dùng được (%s %s)", async (_name, failed, choice) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.facts = facts({ source_kind: "OWNER" });
    if (failed) cacheRoute([DUE]);
    else holdRoute();
    if (failed === "phiên") h.sessions = null;
    if (failed === "tuyến") h.route = async () => { throw new TypeError("Failed to fetch"); };
    let uploaded = () => {};
    h.upload = new Promise((resolve) => { uploaded = resolve; });
    open();
    await screen.findByRole("button", { name: "Chụp ảnh & hoàn thành" });
    if (failed) {
      await question();
      fireEvent.click(button(choice));
    } else await later(4100);
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    fireEvent.click(camera());
    await reread(TOA, { source_kind: "OWNER", job_type: { ...facts().job_type, on_site: false } });
    await later(4100);
    // Đổi lại rồi thì cả tuyến lẫn phiên đọc lại còn treo.
    holdRoute();
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) => (table === "inspection_sessions" ? chain(new Promise(() => {})) : read(table)));
    await reread(TOA, { source_kind: "OWNER" });
    await later(100);
    expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false);
    await act(async () => uploaded());
    await finished();
    expect(h.complete).toHaveBeenCalledOnce();
  });

  it("việc làm từ xa vừa đổi thành làm tại toà, lần đọc phiên trước đó bị lỗi: đợi đọc lại phiên, đang FULL chính toà đó thì không chớp câu hỏi", async () => {
    h.facts = facts({}, { on_site: false });
    h.route = async () => { throw new TypeError("Failed to fetch"); };
    h.sessions = null;
    open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    h.route = async () => [DUE];
    let answer = (_result: unknown) => {};
    const read = h.from.getMockImplementation()!;
    h.from.mockImplementation((table: string) => (table === "inspection_sessions" ? chain(new Promise((resolve) => { answer = resolve; })) : read(table)));
    await reread(TOA);
    await routeArrived();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    noQuestion();
    expect(button("Xác nhận xong").disabled).toBe(true);
    await act(async () => answer({ error: null, data: [{ id: "p", building_id: TOA, type: "FULL", status: "open", photos_count: 1, reqs: null, buildings: null }] }));
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    noQuestion();
  });

  it("việc làm từ xa mà lúc mở phiếu đọc hạn bị lỗi, bấm xong mới biết vừa đổi thành làm tại toà: đọc hạn lại rồi hỏi", async () => {
    h.facts = facts({}, { on_site: false });
    h.route = async () => { throw new TypeError("Failed to fetch"); };
    open();
    await waitFor(() => expect(button("Xác nhận xong").disabled).toBe(false));
    h.finish = { code: "PT409", message: "Việc vừa đổi ở nơi khác." };
    h.facts = facts({ updated_at: "2026-12-18T01:30:00.000Z" });
    const answer = holdRoute();
    fireEvent.click(button("Xác nhận xong"));
    await screen.findByText("Việc vừa đổi ở nơi khác.");
    await waitFor(() => expect(client.getQueryData<{ updated_at: string }>(["job-rule-facts", JOB])?.updated_at).toContain("01:30"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(button("Xác nhận xong").disabled).toBe(true);
    await answer([row(TOA, "Toà Một", "full_upcoming", 2)]);
    await question();
    expect(button("Xác nhận xong").disabled).toBe(true);
    expect(completions()).toBe(1);
  });

  it("máy ảnh đang mở, việc làm từ xa vừa đổi thành làm tại toà, lần đọc hạn trước đó bị lỗi: ảnh đó không hoàn thành được việc", async () => {
    h.facts = facts({ source_kind: "OWNER" }, { on_site: false });
    h.route = async () => { throw new TypeError("Failed to fetch"); };
    open();
    await waitFor(() => expect(button("Chụp ảnh & hoàn thành").disabled).toBe(false));
    fireEvent.click(button("Chụp ảnh & hoàn thành"));
    h.route = async () => [DUE];
    await reread(TOA, { source_kind: "OWNER" });
    await question();
    fireEvent.click(camera());
    expect((await screen.findByRole("alert")).textContent).toContain("hãy chọn kiểm tra FULL luôn hay để sau, rồi chụp lại ảnh");
    expect(h.complete).not.toHaveBeenCalled();
  });

  it("mạng chậm quá 4 giây thì cho xong, số liệu về sau không khoá lại", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answer = holdRoute();
    open();
    await screen.findByRole("button", { name: "Xác nhận xong" });
    expect(button("Xác nhận xong").disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(button("Xác nhận xong").disabled).toBe(false);
    await answer([DUE]);
    await routeArrived();
    noQuestion();
    expect(button("Xác nhận xong").disabled).toBe(false);
  });

  it.each([["hôm nay", 1_000, true], ["hôm qua", 86_400_000, false]])(
    "mạng chậm quá 4 giây mà máy có tuyến đọc %s: chỉ hỏi theo bản của hôm nay", async (_name, age, asks) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      cacheRoute([DUE], Date.now() - age);
      holdRoute();
      open();
      await screen.findByRole("button", { name: "Xác nhận xong" });
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(button("Xác nhận xong").disabled).toBe(asks);
      expect(!!screen.queryByRole("region", { name: "Kiểm tra FULL" })).toBe(asks);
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
