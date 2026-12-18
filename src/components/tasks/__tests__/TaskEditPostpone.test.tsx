// @vitest-environment jsdom
// Đợt 2a — Dời việc: công tắc tắt / máy chủ chưa có hàm ⇒ ô hạn như cũ; bật ⇒ ô hạn chỉ đọc + nút Dời (người nhận) /
// Đổi hạn (chủ). Màn Dời: chọn ngày + lý do; việc gấp, đủ lần, máy chủ từ chối, PT409.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationContext } from "@/contexts/OrganizationContext";
import type { JobWithRelations } from "@/types/jobs";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  save: vi.fn(),
  owner: false,
  postpone: true as boolean,
  settingsMissing: false,
  facts: {} as Record<string, unknown>,
  factsReads: 0,
  answer: null as null | { data: unknown; error: unknown },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc, from: h.from } }));
vi.mock("@/hooks/useBuildings", () => ({ useBuildings: () => ({ data: [] }) }));
vi.mock("@/hooks/useRooms", () => ({ useRooms: () => ({ data: [] }) }));
vi.mock("@/hooks/useJobTypes", () => ({ useJobTypes: () => ({ data: [] }) }));
vi.mock("@/hooks/useJobs", () => ({
  useProfiles: () => ({ data: [] }),
  useUpdateJob: () => ({ mutateAsync: h.save, isPending: false }),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "nguoi-gia" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/staff-day/useStaffViewer", () => ({ useStaffViewer: () => ({ isOwner: h.owner }) }));
vi.mock("@/lib/storage", () => ({ uploadFile: vi.fn(), deleteFile: vi.fn() }));
vi.mock("@/components/ui/storage-image", () => ({ StorageImage: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import TaskEditDialog from "@/components/tasks/TaskEditDialog";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const JOB = "00000000-0000-4000-8000-0000000000bb";
const job: JobWithRelations = {
  id: JOB, code: "CV-GIA", title: "Việc thử nghiệm", description: null, building_id: null, room_id: null,
  job_type_id: null, priority: "NORMAL", assignee_id: "nguoi-gia", assignee_name: "Người giả", deadline: "2026-12-18T10:00:00.000Z",
  status: "IN_PROGRESS", attachments: null, completion_time: null, completion_description: null,
  created_at: "2026-12-17T01:00:00Z", buildings: null, rooms: null, job_types: null, profiles: null,
};

function chain(result: () => unknown, count = false) {
  const self: Record<string, unknown> = {};
  for (const k of ["select", "eq", "limit"]) self[k] = () => self;
  self.maybeSingle = () => {
    if (count) h.factsReads += 1;
    return Promise.resolve(result());
  };
  self.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad);
  return self;
}

let client: QueryClient;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T03:00:00.000Z")); // Thứ Sáu 18/12, 10:00 giờ VN
  vi.clearAllMocks();
  h.owner = false;
  h.postpone = true;
  h.settingsMissing = false;
  h.factsReads = 0;
  h.answer = null;
  h.facts = {
    id: JOB, status: "IN_PROGRESS", updated_at: "2026-12-18T01:00:00.000Z", priority: "NORMAL",
    deadline: "2026-12-18T10:00:00.000Z", postpone_count: 0, source_kind: "OWNER", assignee_id: "nguoi-gia",
    job_type: null, pending: [],
  };
  h.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "get_org_work_settings_v1")
      return h.settingsMissing
        ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } }
        : { data: { organization_id: ORG, settings: { flags: { postpone: h.postpone }, postpone_max: 3, postpone_window_days: 5 } }, error: null };
    if (h.answer) return h.answer;
    if (fn === "postpone_job_v1")
      return {
        data: {
          status: "APPLIED", change_id: "doi-1", job_id: JOB, deadline: `${args.p_to}T10:00:00.000Z`,
          postpone_count: 1, postpone_max: 3, updated_at: "2026-12-18T03:01:00.000Z",
        },
        error: null,
      };
    if (fn === "set_job_deadline_owner_v1")
      return { data: { job_id: JOB, changed: true, deadline: args.p_deadline, updated_at: "2026-12-18T03:02:00Z" }, error: null };
    return { data: null, error: { code: "PGRST202", message: "missing" } };
  });
  h.from.mockImplementation((table: string) =>
    table === "jobs" ? chain(() => ({ data: h.facts, error: null }), true) : chain(() => ({ data: [], error: null })),
  );
  h.save.mockResolvedValue({});
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
});

const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <OrganizationContext.Provider value={{ selectedOrganizationId: ORG } as never}>{children}</OrganizationContext.Provider>
  </QueryClientProvider>
);
const success = vi.fn();
const openEdit = (j: JobWithRelations = job) =>
  render(<TaskEditDialog open job={j} onOpenChange={vi.fn()} onSuccess={success} />, { wrapper: wrap });
const rpcCall = (fn: string) => h.rpc.mock.calls.find((c) => c[0] === fn)?.[1] as Record<string, unknown> | undefined;

describe("công tắc tắt hoặc máy chủ chưa có hàm ⇒ ô hạn như cũ", () => {
  it.each([
    ["công tắc tắt", () => (h.postpone = false)],
    ["thiếu hàm đọc cài đặt", () => (h.settingsMissing = true)],
  ])("%s", async (_name, setup) => {
    setup();
    const { container } = openEdit({ ...job, deadline: "2026-12-18T16:59:59.999Z" });
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("get_org_work_settings_v1", { p_org: ORG }));
    expect(container.ownerDocument.querySelector('input[type="datetime-local"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Dời" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
    expect(h.save.mock.calls[0][0].patch).not.toHaveProperty("deadline");
    expect(rpcCall("postpone_job_v1")).toBeUndefined();
  });
});

it("tắt Dời, vẫn gửi hạn khi chọn giờ khác", async () => {
  h.postpone = false;
  const { container } = openEdit();
  const input = container.ownerDocument.querySelector('input[type="datetime-local"]')!;
  fireEvent.change(input, { target: { value: "2026-12-19T14:30" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
  expect(h.save.mock.calls[0][0].patch.deadline).toBe(new Date("2026-12-19T14:30").toISOString());
});

describe("công tắc bật", () => {
  it("ô hạn chỉ đọc, Lưu không gửi hạn", async () => {
    openEdit();
    expect(await screen.findByRole("button", { name: "Dời" })).toBeTruthy();
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
    expect(h.save.mock.calls[0][0].patch).not.toHaveProperty("deadline");
  });

  it("dời: chọn ngày + lý do ⇒ postpone_job_v1, báo đã dời", async () => {
    openEdit();
    fireEvent.click(await screen.findByRole("button", { name: "Dời" }));
    expect(await screen.findByText("Lần dời 1/3 · mỗi lần tối đa 5 ngày")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Dời việc" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect((screen.getByRole("radio", { name: /20\/12 \(ngày nghỉ\)/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /21\/12$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Chờ thợ" }));
    const go = screen.getByRole("button", { name: /^Dời đến .*21\/12$/ }) as HTMLButtonElement;
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    expect(await screen.findByText(/Đã dời đến .*21\/12/)).toBeTruthy();
    expect(rpcCall("postpone_job_v1")).toEqual({
      p_job: JOB, p_to: "2026-12-21", p_reason_group: "WAIT_WORKER", p_reason: "Chờ thợ",
      p_expected_updated_at: "2026-12-18T01:00:00.000Z",
    });
    fireEvent.click(screen.getByRole("button", { name: "Xong" }));
    expect(success).toHaveBeenCalled();
  });

  it("việc gấp: không cho dời, không có nút gửi", async () => {
    h.facts = { ...h.facts, priority: "URGENT" };
    openEdit();
    fireEvent.click(await screen.findByRole("button", { name: "Dời" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Việc gấp không dời được. Làm trong hôm nay.");
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("đã dời đủ 3 lần ⇒ Gửi chủ xem ⇒ chờ chủ quyết", async () => {
    h.facts = { ...h.facts, postpone_count: 3 };
    h.answer = {
      data: {
        status: "PENDING_OWNER", change_id: "doi-4", job_id: JOB, deadline: "2026-12-18T10:00:00.000Z",
        requested_deadline: "2026-12-19T10:00:00.000Z", postpone_count: 3, postpone_max: 3, updated_at: "2026-12-18T01:00:00.000Z",
      },
      error: null,
    };
    openEdit();
    fireEvent.click(await screen.findByRole("button", { name: "Dời" }));
    expect(await screen.findByText("Việc này đã dời đủ 3 lần. Muốn dời nữa phải chờ chủ quyết.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Gửi chủ xem" }));
    fireEvent.click(await screen.findByRole("radio", { name: /19\/12$/ }));
    fireEvent.change(screen.getByLabelText("Lý do (bắt buộc)"), { target: { value: "Khách đi vắng cả tuần" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi chủ xem" }));
    expect(await screen.findByText("Chờ chủ quyết")).toBeTruthy();
    expect(rpcCall("postpone_job_v1")?.p_reason_group).toBe("OTHER");
  });

  it("máy chủ từ chối ngày lễ: hiện nguyên câu, vẫn ở màn chọn", async () => {
    h.answer = { data: null, error: { code: "P0001", hint: "job_rule:postpone_not_workday", message: "Ngày 21/12 là Chủ nhật hoặc ngày lễ. Chọn ngày làm khác." } };
    openEdit();
    fireEvent.click(await screen.findByRole("button", { name: "Dời" }));
    fireEvent.click(await screen.findByRole("radio", { name: /21\/12$/ }));
    fireEvent.change(screen.getByLabelText("Lý do (bắt buộc)"), { target: { value: "Chờ chủ nhà" } });
    fireEvent.click(screen.getByRole("button", { name: /^Dời đến/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Ngày 21/12 là Chủ nhật hoặc ngày lễ. Chọn ngày làm khác.");
    expect(screen.getByRole("radiogroup")).toBeTruthy();
  });

  it("máy chủ từ chối hẳn (việc gấp do người khác vừa đổi): màn không dời được", async () => {
    h.answer = { data: null, error: { code: "P0001", hint: "job_rule:postpone_urgent", message: "Việc gấp không dời được. Làm trong hôm nay, hoặc gửi chủ xem để chủ đổi hạn." } };
    openEdit();
    fireEvent.click(await screen.findByRole("button", { name: "Dời" }));
    fireEvent.click(await screen.findByRole("radio", { name: /21\/12$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Chưa vào được phòng" }));
    fireEvent.click(screen.getByRole("button", { name: /^Dời đến/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Việc gấp không dời được. Làm trong hôm nay, hoặc gửi chủ xem");
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("PT409: báo câu máy chủ và đọc lại việc", async () => {
    h.answer = { data: null, error: { code: "PT409", hint: "job_rule:stale", message: "Việc này vừa đổi ở nơi khác. Tải lại rồi xem lại." } };
    openEdit();
    fireEvent.click(await screen.findByRole("button", { name: "Dời" }));
    fireEvent.click(await screen.findByRole("radio", { name: /21\/12$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Chờ vật tư" }));
    const before = h.factsReads;
    fireEvent.click(screen.getByRole("button", { name: /^Dời đến/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Việc này vừa đổi ở nơi khác");
    await waitFor(() => expect(h.factsReads).toBeGreaterThan(before));
  });

  it("chủ công ty: Đổi hạn bắt ghi lý do ⇒ set_job_deadline_owner_v1", async () => {
    h.owner = true;
    openEdit({ ...job, assignee_id: "nguoi-khac" });
    fireEvent.click(await screen.findByRole("button", { name: "Đổi hạn" }));
    expect(screen.queryByRole("button", { name: "Dời" })).toBeNull();
    const save = await screen.findByRole("button", { name: "Lưu hạn mới" });
    await waitFor(() => expect(h.factsReads).toBeGreaterThan(0));
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Lý do đổi hạn (bắt buộc)"), { target: { value: "Khách hẹn tuần sau" } });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(success).toHaveBeenCalled());
    expect(rpcCall("set_job_deadline_owner_v1")).toMatchObject({
      p_job: JOB, p_reason: "Khách hẹn tuần sau", p_expected_updated_at: "2026-12-18T01:00:00.000Z",
    });
  });
});
