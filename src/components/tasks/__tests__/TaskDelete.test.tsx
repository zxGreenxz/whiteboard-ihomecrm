// @vitest-environment jsdom
// Xoá việc ở trang việc (migration 20261227040306): việc đã xong không có nút xoá; hộp hỏi nêu tên việc và cho biết máy có
// giao lại không; máy chủ từ chối thì báo đúng lý do, mất mạng mới báo chưa rõ kết quả.
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const m = vi.hoisted(() => ({ mobile: true, reply: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock("../JobMaterials", () => ({ JobMaterials: () => null }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => m.mobile }));
vi.mock("sonner", () => ({ toast: { success: m.success, error: m.error } }));
vi.mock("@/integrations/supabase/client", () => {
  const chain = { delete: () => chain, eq: () => chain, select: () => chain, single: m.reply };
  return { supabase: { from: () => chain } };
});

import TaskDeleteDialog from "../TaskDeleteDialog";
import TaskDetailDialog from "../TaskDetailDialog";
import TaskTable from "../TaskTable";
import { useDeleteJob } from "@/hooks/useJobs";
import type { JobWithRelations } from "@/types/jobs";

const viec = (them: Record<string, unknown> = {}) =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    code: "CV-1",
    title: "Decor phòng · P1 · Toà thử",
    description: null,
    building_id: null,
    room_id: null,
    job_type_id: null,
    priority: "NORMAL",
    assignee_id: null,
    assignee_name: null,
    deadline: "2026-12-20T10:00:00Z",
    status: "IN_PROGRESS",
    attachments: null,
    completion_time: null,
    completion_description: null,
    created_at: "2026-12-18T01:00:00Z",
    buildings: null,
    rooms: null,
    job_types: null,
    profiles: null,
    source_kind: "OWNER",
    sys_type: null,
    ...them,
  }) as JobWithRelations;
const xong = viec({ id: "00000000-0000-4000-8000-000000000002", status: "COMPLETED", completion_time: "2026-12-20T09:00:00Z" });
const mayGiao = (key: string) => viec({ source_kind: "SYSTEM", sys_type: { system_key: key } });

const boc = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>{children}</MemoryRouter>
  </QueryClientProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  m.mobile = true;
});
afterEach(cleanup);

describe("nút xoá", () => {
  it("bảng việc trên máy tính: chỉ việc chưa xong có thùng rác, bấm thì mở đúng việc đó", () => {
    const onDelete = vi.fn();
    const quaHan = viec();
    render(
      <TaskTable
        data={[quaHan, xong]}
        isLoading={false}
        onViewDetail={vi.fn()}
        onComplete={vi.fn()}
        onEdit={vi.fn()}
        onAddNotes={vi.fn()}
        onDelete={onDelete}
        pagination={{ page: 1, pageSize: 20, onPageChange: vi.fn(), onPageSizeChange: vi.fn() }}
        totalCount={2}
      />,
      { wrapper: boc },
    );
    fireEvent.click(screen.getByTitle("Xoá"));
    expect(onDelete).toHaveBeenCalledWith(quaHan);
  });

  it.each([
    [viec(), 1],
    [xong, 0],
  ])("chi tiết việc trên điện thoại: việc chưa xong mới có «Xoá phiếu» (%#)", (job, so) => {
    render(
      <TaskDetailDialog open onOpenChange={vi.fn()} job={job} onComplete={vi.fn()} onEdit={vi.fn()} onAddNotes={vi.fn()} onDelete={vi.fn()} />,
      { wrapper: boc },
    );
    expect(screen.queryAllByRole("button", { name: "Xoá phiếu" })).toHaveLength(so);
  });
});

describe("hộp hỏi trước khi xoá", () => {
  const mo = (job: JobWithRelations) => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<TaskDeleteDialog job={job} onClose={onClose} onConfirm={onConfirm} />);
    return { onConfirm, onClose, chu: screen.getByRole("alertdialog").textContent ?? "" };
  };

  it("nêu tên việc và việc xoá không lấy lại được; việc người giao thì không nhắc tới máy", () => {
    const { chu, onConfirm, onClose } = mo(viec());
    expect(chu).toContain("Decor phòng · P1 · Toà thử");
    expect(chu).toContain("Xoá rồi không lấy lại được.");
    expect(chu).not.toContain("Máy");
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    expect(onClose).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each([
    ["decor", "Máy sẽ không giao lại việc này."],
    ["giu_cho", "Máy sẽ nhắc lại vào ngày làm việc sau nếu phòng vẫn đang giữ chỗ."],
    ["thu_no", "Máy sẽ nhắc lại vào ngày làm việc sau nếu vẫn còn nợ."],
    ["kiem_tra_nha", "Máy chỉ giao việc kiểm tra toà này trở lại sau lần kiểm tra đủ nhà kế tiếp."],
  ])("việc máy giao loại %s: nói rõ sau đó máy làm gì", (key, cau) => {
    const job = mayGiao(key);
    const { chu, onConfirm } = mo(job);
    expect(chu).toContain(cau);
    fireEvent.click(screen.getByRole("button", { name: "Xoá" }));
    expect(onConfirm).toHaveBeenCalledWith(job);
  });
});

describe("câu báo khi xoá hỏng", () => {
  const xoa = async (reply: () => Promise<unknown>) => {
    m.reply.mockImplementation(reply);
    const { result } = renderHook(useDeleteJob, { wrapper: boc });
    await act(async () => {
      await result.current.mutateAsync("00000000-0000-4000-8000-000000000001").catch(() => undefined);
    });
    expect(m.success).not.toHaveBeenCalled();
    return m.error.mock.calls[0];
  };

  it("máy chủ từ chối: nói không xoá được, kèm đúng câu của máy chủ", async () => {
    const message = "Việc máy giao hoặc chủ giao chỉ chủ mới xoá được.";
    expect(await xoa(async () => ({ data: null, error: { code: "P0001", hint: "job_rule:delete_assigned", message } }))).toEqual([
      "Không xoá được công việc",
      { description: message },
    ]);
  });

  it("mất mạng: mới nói chưa xác nhận được kết quả", async () => {
    const [title] = await xoa(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(title).toBe("Chưa xác nhận được kết quả thao tác");
  });
});
