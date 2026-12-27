// @vitest-environment jsdom
// Hộp chờ quyết của chủ (D1C): khối «Cần bạn xem» chỉ chủ thấy và ẩn khi rỗng; màn việc đang giữ nhóm theo người nghỉ,
// ba nút gửi đúng thao tác + updated_at đang xem, Đóng bắt lý do, việc chưa có người nhận không có nút hoãn.
// Lọc Hôm nay: việc đang giữ và việc «kiểm tra nhà» máy sinh không thành thẻ. Schema / nhóm / câu lỗi dùng module thật.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  queue: {} as Record<string, unknown>,
  handle: vi.fn(),
  owner: true,
  postpone: false,
}));

vi.mock("@/hooks/staff-day/useJobRules", () => ({
  useWorkSwitches: () => ({ postpone: m.postpone }),
  useOwnerPostponeQueue: () => ({}),
}));
vi.mock("@/hooks/staff-day/useOwnerReviewQueue", () => ({
  useOwnerReviewQueue: (enabled: boolean) => (enabled ? m.queue : { ...m.queue, data: undefined }),
  useHandleHeldJob: () => ({ mutate: m.handle, isPending: false, variables: undefined }),
}));
vi.mock("@/hooks/staff-day/useStaffViewer", () => ({
  useStaffViewer: () => ({ isOwner: m.owner }),
}));

import HeldJobsPage from "../HeldJobsPage";
import { OwnerReviewCard } from "@/components/staff-day/OwnerReviewCard";
import { hiddenFromDay } from "@/hooks/staff-day/useDayWork";
import { groupHeldJobs, heldJobErrorMessage, ownerReviewQueueSchema, type HeldJob } from "@/lib/heldJobs";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(100);
const MGR_A = id(1);
const B1 = id(21);

const job = (n: number, patch: Partial<HeldJob>): HeldJob => ({
  job_id: id(200 + n),
  code: "JOB-" + n,
  title: "Việc " + n,
  held_reason: "LEAVE",
  held_at: "2026-12-23T00:15:00+07:00",
  deadline: "2026-12-23T16:59:59+07:00",
  original_deadline: "2026-12-23T16:59:59+07:00",
  updated_at: `2026-12-23T00:15:0${n}.123456+07:00`,
  priority: "NORMAL",
  source_kind: "MANUAL",
  source_type: null,
  assignee_id: MGR_A,
  assignee_name: "Quản lý A",
  building_id: B1,
  building_name: "Toà A1",
  room_name: null,
  job_type_name: "Sửa chữa",
  system_key: null,
  leave_day: "2026-12-23",
  return_day: "2026-12-24",
  ...patch,
});
const jobs = [
  job(1, { title: "Sửa máy lạnh", priority: "URGENT", room_name: "302" }),
  job(2, { title: "Kiểm tra nhà Toà A1", source_kind: "SYSTEM", source_type: "INSPECTION_DUE", system_key: "kiem_tra_nha", job_type_name: "Kiểm tra nhà" }),
  job(3, { title: "Kiểm tra nhà Toà mới", held_reason: "UNASSIGNED", assignee_id: null, assignee_name: null, source_kind: "SYSTEM", system_key: "kiem_tra_nha", return_day: null, leave_day: "2026-12-19" }),
];
const loaded = (value: unknown) => ({
  data: value, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: vi.fn(), dataUpdatedAt: 1,
});
const page = (path = "/my-day/nghi-phep") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <HeldJobsPage />
    </MemoryRouter>,
  );

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  m.owner = true;
  m.postpone = false;
  m.queue = loaded({ organization_id: ORG, version: 1, today: "2026-12-23", held_jobs: jobs, later_key: [] });
});

describe("dữ liệu hộp chờ quyết", () => {
  it("schema nhận khoá mới của đợt sau; nhóm LEAVE theo người trước, chưa có người nhận cuối", () => {
    const parsed = ownerReviewQueueSchema.parse({ organization_id: ORG, version: 1, today: "2026-12-23", held_jobs: jobs, later_key: [1] });
    const groups = groupHeldJobs(parsed.held_jobs);
    expect(groups.map((g) => [g.kind, g.jobs.length, g.urgent, g.returnDay])).toEqual([
      ["LEAVE", 2, 1, "2026-12-24"],
      ["UNASSIGNED", 1, 0, null],
    ]);
  });

  it("câu lỗi PT409 / 42501 / thiếu lý do", () => {
    expect(heldJobErrorMessage({ code: "PT409" }, "x")).toMatch(/vừa được xử lý ở nơi khác/);
    expect(heldJobErrorMessage({ code: "42501" }, "x")).toMatch(/Chỉ chủ công ty/);
    expect(heldJobErrorMessage({ code: "22023", hint: "held_job_note_required" }, "x")).toMatch(/Ghi lý do/);
  });

  it("Hôm nay: việc đang giữ và việc kiểm tra nhà máy sinh không thành thẻ (trừ chủ xem chính mình); việc tay vẫn hiện", () => {
    const auto = { held_reason: null, source_kind: "SYSTEM", sys_type: { system_key: "kiem_tra_nha" } };
    expect(hiddenFromDay({ held_reason: "LEAVE", source_kind: "MANUAL", sys_type: null }, true)).toBe(true);
    expect(hiddenFromDay(auto, false)).toBe(true);
    expect(hiddenFromDay(auto, true)).toBe(false);
    expect(hiddenFromDay({ held_reason: null, source_kind: "SYSTEM", sys_type: { system_key: "don_phong" } }, false)).toBe(false);
    expect(hiddenFromDay({ held_reason: null, source_kind: "MANUAL", sys_type: null }, false)).toBe(false);
    // Nơi chưa áp migration: không có cột ⇒ không ẩn gì.
    expect(hiddenFromDay({ id: "x" }, false)).toBe(false);
    // Việc chủ đóng / máy đóng: COMPLETED nhưng không phải việc nhân viên làm xong (S2) — ẩn cả ở Hôm nay của chủ.
    for (const reason of ["OWNER_CLOSED", "SOURCE_GONE"]) {
      expect(hiddenFromDay({ held_reason: null, source_kind: "MANUAL", system_close_reason: reason, sys_type: null }, true)).toBe(true);
    }
    expect(hiddenFromDay({ held_reason: null, source_kind: "MANUAL", system_close_reason: null, sys_type: null }, true)).toBe(false);
  });
});

describe("khối Cần bạn xem", () => {
  it("chủ thấy một dòng cho mỗi người nghỉ + dòng chưa có người nhận, có đường sang màn", () => {
    render(
      <MemoryRouter>
        <OwnerReviewCard isOwner />
      </MemoryRouter>,
    );
    const box = screen.getByRole("region", { name: "Cần bạn xem" });
    expect(within(box).getByText("3")).toBeTruthy();
    const leave = within(box).getByRole("link", { name: /2 việc phát sinh khi Quản lý A nghỉ phép/ });
    expect(leave.getAttribute("href")).toBe("/my-day/nghi-phep?nguoi=" + MGR_A);
    expect(within(leave).getByText("1 việc gấp · đang tạm hoãn")).toBeTruthy();
    expect(within(box).getByRole("link", { name: /1 việc chưa có người nhận/ }).getAttribute("href")).toBe(
      "/my-day/nghi-phep?nguoi=unassigned",
    );
  });

  it("không phải chủ, hoặc hộp rỗng ⇒ không hiện gì", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <OwnerReviewCard isOwner={false} />
      </MemoryRouter>,
    );
    expect(container.textContent).toBe("");
    m.queue = loaded({ organization_id: ORG, version: 1, today: "2026-12-23", held_jobs: [] });
    rerender(
      <MemoryRouter>
        <OwnerReviewCard isOwner />
      </MemoryRouter>,
    );
    expect(container.textContent).toBe("");
  });
});

describe("màn việc đang giữ", () => {
  it("một người: tiêu đề «… nghỉ phép», nhãn Máy giao / Gấp, ngày đi làm lại", () => {
    page("/my-day/nghi-phep?nguoi=" + MGR_A);
    expect(screen.getByRole("heading", { level: 1, name: "Quản lý A nghỉ phép" })).toBeTruthy();
    const list = screen.getByRole("region", { name: "Việc phát sinh trong ngày nghỉ của Quản lý A" });
    expect(within(list).getByText("Gấp")).toBeTruthy();
    expect(within(list).getByText("Máy giao")).toBeTruthy();
    expect(screen.queryByText("Kiểm tra nhà Toà mới")).toBeNull();
    expect(screen.getByText(/Quản lý A đi làm lại Thứ Năm 24\/12/)).toBeTruthy();
  });

  it("Đổi lại trong 5 giây hủy quyết định trước khi gửi", () => {
    m.postpone = true;
    const view = page();
    fireEvent.click(screen.getByRole("button", { name: "Tôi xử lý: Sửa máy lạnh" }));
    expect(m.handle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Đổi lại" }));
    view.unmount();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("Tôi xử lý / Hoãn lại gửi đúng thao tác và updated_at đang xem; xong thì hiện dòng kết quả", () => {
    m.handle.mockImplementation((args: { action: string }, opts?: { onSuccess?: (r: unknown) => void }) =>
      opts?.onSuccess?.({ return_day: args.action === "DEFER_TO_STAFF" ? "2026-12-24" : null }),
    );
    page();
    fireEvent.click(screen.getByRole("button", { name: "Tôi xử lý: Sửa máy lạnh" }));
    expect(m.handle).toHaveBeenLastCalledWith(
      { jobId: jobs[0].job_id, action: "TAKE", note: undefined, expectedUpdatedAt: jobs[0].updated_at },
      expect.anything(),
    );
    expect(screen.getByText(/Bạn nhận xử lý việc này/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hoãn lại cho Quản lý A: Kiểm tra nhà Toà A1" }));
    expect(m.handle).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobId: jobs[1].job_id, action: "DEFER_TO_STAFF", expectedUpdatedAt: jobs[1].updated_at }),
      expect.anything(),
    );
    expect(screen.getByText("Vào Hôm nay của Quản lý A ngày 24/12.")).toBeTruthy();
    expect(screen.getByText("còn 0 việc chờ bạn")).toBeTruthy();
  });

  it("Đóng bắt ghi lý do; việc chưa có người nhận không có nút hoãn", () => {
    page("/my-day/nghi-phep?nguoi=unassigned");
    expect(screen.getByRole("heading", { level: 1, name: "Việc chưa có người nhận" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Hoãn lại/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Đóng việc: Kiểm tra nhà Toà mới" }));
    const submit = screen.getByRole("button", { name: "Đóng việc" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Lý do đóng việc (bắt buộc)"), { target: { value: "  Toà đang sửa  " } });
    fireEvent.click(submit);
    expect(m.handle).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobId: jobs[2].job_id, action: "CLOSE", note: "  Toà đang sửa  " }),
      expect.anything(),
    );
  });

  it("không phải chủ ⇒ báo không có quyền, không gọi gì", () => {
    m.owner = false;
    page();
    expect(screen.getByText("Chỉ chủ công ty xem được việc đang giữ.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
