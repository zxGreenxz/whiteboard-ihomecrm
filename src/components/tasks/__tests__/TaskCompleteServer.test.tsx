// @vitest-environment jsdom
// Đợt 2a — Xong theo ảnh: công tắc tắt / máy chủ chưa có hàm ⇒ y như cũ; bật ⇒ chụp đủ ảnh từng bước rồi complete_job_v1,
// vẫn cộng thưởng rồi ngày công đúng thứ tự cũ; PT409 và câu từ chối của máy chủ hiện cho người dùng.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationContext } from "@/contexts/OrganizationContext";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  complete: vi.fn(),
  bonus: vi.fn(),
  tick: vi.fn(),
  settings: { flags: { postpone: true }, postpone_max: 3, postpone_window_days: 5 } as Record<string, unknown>,
  settingsError: null as unknown,
  probeError: null as unknown,
  facts: {} as Record<string, unknown>,
  factsReads: 0,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc, from: h.from } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "nguoi-gia" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useJobs", () => ({ useCompleteJob: () => ({ mutateAsync: h.complete }) }));
vi.mock("@/components/tasks/JobCaptureCamera", () => ({
  default: ({ open, onCaptured, pathForPhoto }: {
    open: boolean; pathForPhoto: (uid: string) => string; onCaptured: (v: unknown, stored: unknown) => void;
  }) =>
    open ? (
      <button
        onClick={() =>
          onCaptured({
            file: new File(["x"], "anh.jpg"),
            lat: 10.5,
            lng: 106.5,
            distanceM: 3,
            status: "ok",
            address: null,
            capturedAt: "2026-12-18T02:00:00.000Z",
          }, { path: pathForPhoto("nguoi-gia"), url: "https://kho.gia/anh.jpg" })
        }
      >
        Dùng ảnh thử
      </button>
    ) : null,
}));
vi.mock("@/components/ui/storage-image", () => ({
  StorageImage: ({ value, alt }: { value: string; alt?: string }) => <img alt={alt ?? ""} src={value} />,
}));
vi.mock("@/lib/salaryBonusNotify", () => ({ awardAndNotifyJobBonus: h.bonus }));
vi.mock("@/hooks/useV5TickFromJob", () => ({ v5TickFromJob: h.tick }));
vi.mock("@/components/materials/MaterialUsageSection", () => ({ default: () => null }));

import TaskCompleteDialog from "@/components/tasks/TaskCompleteDialog";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const JOB = "00000000-0000-4000-8000-0000000000bb";
const job = { id: JOB, title: "Việc thử nghiệm", code: "CV-GIA", attachments: [], buildings: null } as never;
const STEPS = [
  { key: "truoc", label: "Ảnh trước khi làm", photos_min: 1 },
  { key: "sau", label: "Ảnh sau khi làm", photos_min: 1 },
];

function chain(result: unknown) {
  const self: Record<string, unknown> = {};
  for (const k of ["select", "eq", "limit"]) self[k] = () => self;
  self.maybeSingle = () => {
    h.factsReads += 1;
    return Promise.resolve(result);
  };
  self.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
  return self;
}

let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  h.factsReads = 0;
  h.settings = { flags: { postpone: true }, postpone_max: 3, postpone_window_days: 5 };
  h.settingsError = null;
  h.probeError = null;
  h.facts = {
    id: JOB, status: "IN_PROGRESS", updated_at: "2026-12-18T01:00:00.000Z", priority: "NORMAL",
    deadline: "2026-12-18T10:00:00.000Z", postpone_count: 0, source_kind: "SYSTEM", assignee_id: "nguoi-gia",
    job_type: { system_key: "decor", steps: STEPS, photo_required: true }, pending: [],
  };
  h.rpc.mockImplementation(async (fn: string) => {
    if (fn === "get_org_work_settings_v1")
      return h.settingsError ? { data: null, error: h.settingsError } : { data: { organization_id: ORG, settings: h.settings }, error: null };
    if (fn === "complete_job_v1")
      return { data: { job_id: JOB, status: "COMPLETED", updated_at: "2026-12-18T02:01:00.000Z" }, error: null };
    return { data: { enabled: true, radius_m: 70 }, error: null };
  });
  h.from.mockImplementation((table: string) =>
    table === "jobs" ? chain({ data: h.facts, error: null }) : chain({ data: [], error: h.probeError }),
  );
  h.complete.mockResolvedValue({});
  h.bonus.mockResolvedValue(undefined);
  h.tick.mockResolvedValue(undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => {
  cleanup();
  client.clear();
});

const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <OrganizationContext.Provider value={{ selectedOrganizationId: ORG } as never}>{children}</OrganizationContext.Provider>
  </QueryClientProvider>
);
const open = () => render(<TaskCompleteDialog open onOpenChange={vi.fn()} onSuccess={vi.fn()} job={job} />, { wrapper: wrap });
const calledRpc = (fn: string) => h.rpc.mock.calls.some((c) => c[0] === fn);

async function oldPathWorks() {
  fireEvent.click(await screen.findByText("Chụp ảnh & hoàn thành"));
  fireEvent.click(screen.getByText("Dùng ảnh thử"));
  await waitFor(() => expect(h.complete).toHaveBeenCalledOnce());
  await waitFor(() => expect(h.tick).toHaveBeenCalledOnce());
  expect(h.bonus).toHaveBeenCalledOnce();
  expect(calledRpc("complete_job_v1")).toBe(false);
}

describe("công tắc tắt hoặc máy chủ chưa sẵn sàng ⇒ như cũ", () => {
  it("mở được PDF cũ và thử lại ảnh lỗi mà không hoàn thành công việc", async () => {
    h.settings = { flags: { postpone: false } };
    const pdf = "https://example.test/kiem-tra.PDF?download=1";
    const image = "https://example.test/anh.png";
    const withFiles = { id: JOB, title: "Việc thử", code: "CV-QA", attachments: [pdf, image] } as never;
    render(<TaskCompleteDialog open job={withFiles} onOpenChange={vi.fn()} onSuccess={vi.fn()} />, { wrapper: wrap });
    const link = await screen.findByRole("link", { name: "Mở PDF" });
    expect(link.getAttribute("href")).toBe(pdf);
    expect(link.querySelector("img")).toBeNull();
    fireEvent.error(screen.getByAltText("Ảnh công việc"));
    fireEvent.click(screen.getByRole("button", { name: /Không mở được tệp/ }));
    expect((await screen.findByAltText("Ảnh công việc")).getAttribute("src")).toBe(image);
    expect(h.complete).not.toHaveBeenCalled();
  });

  it("công tắc tắt: không đọc việc, không gọi complete_job_v1", async () => {
    h.settings = { flags: { postpone: false } };
    open();
    await oldPathWorks();
    expect(h.factsReads).toBe(0);
  });

  it("máy chủ chưa có hàm đọc cài đặt (PGRST202)", async () => {
    h.settingsError = { code: "PGRST202", message: "Could not find the function" };
    open();
    await oldPathWorks();
  });

  it("công tắc bật nhưng chưa áp migration đợt 2a (thiếu bảng job_photos)", async () => {
    h.probeError = { code: "42P01", message: "relation does not exist" };
    open();
    await oldPathWorks();
    expect(h.factsReads).toBe(0);
  });

  it("công tắc bật, việc tự tạo không chia bước: vẫn đường cũ", async () => {
    h.facts = { ...h.facts, source_kind: "SELF", job_type: null };
    open();
    await oldPathWorks();
    expect(h.factsReads).toBe(1);
  });
});

describe("công tắc bật, việc máy giao có bước", () => {
  it("chụp đủ ảnh từng bước rồi gửi complete_job_v1; thưởng rồi ngày công", async () => {
    open();
    expect(await screen.findByText("Ảnh trước khi làm")).toBeTruthy();
    const done = screen.getByRole("button", { name: "Xác nhận xong" }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    expect(screen.getByText("Còn 2 ảnh nữa thì nút mới bấm được.")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Chụp ảnh" })[0]);
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    await screen.findByAltText("Ảnh Ảnh trước khi làm");
    fireEvent.click(screen.getByRole("button", { name: "Chụp ảnh" }));
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    await screen.findByAltText("Ảnh Ảnh sau khi làm");
    expect(done.disabled).toBe(false);
    fireEvent.click(done);
    await waitFor(() => expect(h.tick).toHaveBeenCalledOnce());
    const call = h.rpc.mock.calls.find((c) => c[0] === "complete_job_v1")![1] as Record<string, unknown>;
    expect(call.p_expected_updated_at).toBe("2026-12-18T01:00:00.000Z");
    const photos = call.p_photos as { path: string; step_key: string }[];
    expect(photos.map((p) => p.step_key)).toEqual(["truoc", "sau"]);
    for (const p of photos) expect(p.path).toMatch(new RegExp(`^nguoi-gia/jobs/${JOB}/[A-Za-z0-9._-]+$`));
    expect(h.complete).not.toHaveBeenCalled();
    expect(h.bonus).toHaveBeenCalledWith(JOB, { throwOnError: true });
    expect(h.bonus.mock.invocationCallOrder[0]).toBeLessThan(h.tick.mock.invocationCallOrder[0]);
    expect(await screen.findByText("Đã hoàn thành công việc")).toBeTruthy();
  });

  it.each(["có bước", "không chia bước"])("mất mạng lúc gửi hoàn thành (việc %s): câu báo được kéo vào tầm mắt, không cộng thưởng", async (kind) => {
    const lost = { message: "TypeError: Load failed", details: "", hint: "", code: "" };
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    const answer = h.rpc.getMockImplementation()!;
    h.rpc.mockImplementation(async (fn: string) => fn === "complete_job_v1" ? { data: null, error: lost } : answer(fn));
    h.complete.mockRejectedValue(lost);
    h.facts = kind === "có bước"
      ? { ...h.facts, job_type: { system_key: "bao_sale", steps: null, photo_required: false } }
      : { ...h.facts, source_kind: "SELF", job_type: null };
    open();
    if (kind === "có bước") fireEvent.click(await screen.findByRole("button", { name: "Xác nhận xong" }));
    else {
      fireEvent.click(await screen.findByText("Chụp ảnh & hoàn thành"));
      fireEvent.click(screen.getByText("Dùng ảnh thử"));
    }
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toMatch(/Chưa xác nhận/);
    expect(scroll.mock.contexts).toEqual([notice]);
    expect(h.bonus).not.toHaveBeenCalled();
    expect(h.tick).not.toHaveBeenCalled();
  });

  it("PT409: báo câu máy chủ và đọc lại việc, không cộng thưởng", async () => {
    h.facts = { ...h.facts, job_type: { system_key: "bao_sale", steps: null, photo_required: false } };
    h.rpc.mockImplementation(async (fn: string) => {
      if (fn === "get_org_work_settings_v1") return { data: { organization_id: ORG, settings: h.settings }, error: null };
      if (fn === "complete_job_v1")
        return { data: null, error: { code: "PT409", hint: "job_rule:stale", message: "Việc này vừa đổi ở nơi khác. Tải lại rồi xem lại." } };
      return { data: { enabled: true, radius_m: 70 }, error: null };
    });
    open();
    expect(await screen.findByText("Việc này chỉ cần bấm xác nhận, không cần ảnh.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xong" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Việc này vừa đổi ở nơi khác");
    await waitFor(() => expect(h.factsReads).toBeGreaterThanOrEqual(2));
    // Đọc lại xong vẫn giữ câu báo, không mất chỗ đang làm.
    expect(screen.getByRole("alert").textContent).toContain("Việc này vừa đổi ở nơi khác");
    expect(h.bonus).not.toHaveBeenCalled();
    expect(h.tick).not.toHaveBeenCalled();
  });

  it("máy chủ từ chối theo luật: hiện nguyên câu", async () => {
    h.facts = { ...h.facts, job_type: { system_key: null, steps: null, photo_required: null } };
    h.rpc.mockImplementation(async (fn: string) => {
      if (fn === "get_org_work_settings_v1") return { data: { organization_id: ORG, settings: h.settings }, error: null };
      if (fn === "complete_job_v1")
        return { data: null, error: { code: "22023", hint: "job_rule:photo_not_uploaded", message: "Chưa thấy ảnh trong kho. Đợi ảnh tải xong rồi bấm Xong lại." } };
      return { data: { enabled: true, radius_m: 70 }, error: null };
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Chụp ảnh" }));
    fireEvent.click(screen.getByText("Dùng ảnh thử"));
    await screen.findByAltText("Ảnh Ảnh bằng chứng");
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xong" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Chưa thấy ảnh trong kho. Đợi ảnh tải xong rồi bấm Xong lại.");
    expect(h.bonus).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Xác nhận xong" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
