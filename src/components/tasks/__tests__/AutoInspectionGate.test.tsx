// @vitest-environment jsdom
// Việc «kiểm tra nhà» máy sinh không có nút Hoàn thành ở /tasks (review đợt 1, S3): bấm tay thì việc đóng mà không
// có lượt kiểm tra nào. Thay bằng câu giải thích và lối vào Hôm nay.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
// Vật tư của việc đọc qua react-query — ngoài phạm vi ca này.
vi.mock("../JobMaterials", () => ({ JobMaterials: () => null }));
const screenSize = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => screenSize.mobile }));
import TaskTable from "../TaskTable";
import TaskDetailDialog from "../TaskDetailDialog";
import {
  AUTO_INSPECTION_NOTE,
  isAutoInspectionJob,
  missingJobSourceColumns,
} from "@/lib/autoInspectionJob";
import type { JobWithRelations } from "@/types/jobs";

const base: JobWithRelations = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "CV-1",
  title: "Kiểm tra nhà",
  description: null,
  building_id: null,
  room_id: null,
  job_type_id: null,
  priority: "NORMAL",
  assignee_id: null,
  assignee_name: null,
  deadline: null,
  status: "IN_PROGRESS",
  attachments: null,
  completion_time: null,
  completion_description: null,
  created_at: "2026-12-18T01:00:00Z",
  buildings: null,
  rooms: null,
  job_types: { id: "t", name: "Kiểm tra nhà" },
  profiles: null,
};
const auto = {
  ...base,
  source_kind: "SYSTEM",
  sys_type: { system_key: "kiem_tra_nha" },
} as JobWithRelations;
const manual = {
  ...base,
  id: "00000000-0000-4000-8000-000000000002",
  source_kind: "MANUAL",
  sys_type: null,
} as JobWithRelations;
// Cùng loại kiem_tra_nha nhưng người tạo tay: vẫn bấm Hoàn thành như cũ.
const manualInspection = {
  ...base,
  id: "00000000-0000-4000-8000-000000000003",
  source_kind: "MANUAL",
  sys_type: { system_key: "kiem_tra_nha" },
} as JobWithRelations;

afterEach(() => {
  cleanup();
  screenSize.mobile = false;
});

describe("isAutoInspectionJob", () => {
  it("chỉ SYSTEM + kiem_tra_nha; thiếu cột (máy chủ chưa áp) là việc thường", () => {
    expect(isAutoInspectionJob(auto)).toBe(true);
    expect(isAutoInspectionJob(manual)).toBe(false);
    expect(isAutoInspectionJob(manualInspection)).toBe(false);
    expect(
      isAutoInspectionJob({
        ...base,
        source_kind: "SYSTEM",
        sys_type: { system_key: "ve_sinh" },
      }),
    ).toBe(false);
    expect(isAutoInspectionJob(base)).toBe(false);
    expect(isAutoInspectionJob(null)).toBe(false);
    expect(missingJobSourceColumns({ code: "42703" })).toBe(true);
    expect(missingJobSourceColumns({ code: "PGRST200" })).toBe(true);
    expect(missingJobSourceColumns({ code: "42501" })).toBe(false);
  });
});

describe("TaskTable", () => {
  it("việc máy sinh: không có nút Hoàn thành, có lối sang Hôm nay; việc tay giữ nút", () => {
    const onComplete = vi.fn();
    render(
      <MemoryRouter>
        <TaskTable
          data={[auto, manual, manualInspection]}
          isLoading={false}
          onViewDetail={vi.fn()}
          onComplete={onComplete}
          onEdit={vi.fn()}
          onAddNotes={vi.fn()}
          onDelete={vi.fn()}
          pagination={{
            page: 1,
            pageSize: 20,
            onPageChange: vi.fn(),
            onPageSizeChange: vi.fn(),
          }}
          totalCount={3}
        />
      </MemoryRouter>,
    );
    expect(screen.getAllByTitle("Hoàn thành")).toHaveLength(2);
    const link = screen.getByRole("link", { name: AUTO_INSPECTION_NOTE });
    expect(link.getAttribute("href")).toBe("/my-day");
    fireEvent.click(screen.getAllByTitle("Hoàn thành")[0]);
    expect(onComplete).toHaveBeenCalledWith(manual);
  });
});

describe("TaskDetailDialog", () => {
  const open = (job: JobWithRelations, gate: boolean) => {
    const onComplete = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TaskDetailDialog
            open
            onOpenChange={vi.fn()}
            job={job}
            gateAutoInspection={gate}
            onComplete={onComplete}
            onEdit={vi.fn()}
            onAddNotes={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return onComplete;
  };

  it.each([false, true])(
    "trang việc (điện thoại: %s): việc máy sinh thay nút bằng câu giải thích và lối vào lượt kiểm tra",
    (mobile) => {
      screenSize.mobile = mobile;
      open(auto, true);
      expect(screen.queryByRole("button", { name: "Hoàn thành" })).toBeNull();
      expect(screen.getByRole("note").textContent).toContain(
        AUTO_INSPECTION_NOTE,
      );
      expect(
        screen
          .getByRole("link", { name: "Mở lượt kiểm tra ở Hôm nay" })
          .getAttribute("href"),
      ).toBe("/my-day");
      expect(screen.getByRole("button", { name: "Sửa phiếu" })).toBeTruthy();
    },
  );

  it("điều khiển xem ảnh vẫn nằm trên lớp phóng to và chuyển được qua PDF", async () => {
    open({ ...manual, attachments: ["https://example.test/a.png", "https://example.test/b.PDF?key=1"] }, false);
    fireEvent.click(screen.getByAltText("Đính kèm"));
    const photo = screen.getByAltText("Đính kèm phóng lớn");
    fireEvent.doubleClick(photo.parentElement!);
    expect(photo.parentElement?.style.transform).toContain("scale(2.5)");
    for (const title of ["Đóng (Esc)", "Ảnh trước (←)", "Ảnh sau (→)"]) {
      expect(screen.getByTitle(title).classList.contains("z-10")).toBe(true);
    }
    fireEvent.click(screen.getByTitle("Ảnh sau (→)"));
    expect(screen.getByTitle("PDF đính kèm công việc").getAttribute("src")).toContain("b.PDF");
    fireEvent.click(screen.getByTitle("Ảnh trước (←)"));
    expect(screen.getByAltText("Đính kèm phóng lớn").parentElement?.style.transform).toContain("scale(1)");
    fireEvent.click(screen.getByTitle("Đóng (Esc)"));
    expect(screen.queryByAltText("Đính kèm phóng lớn")).toBeNull();
  });

  it("việc tay ở trang việc, và nơi không bật chặn (Hôm nay của chủ): giữ nút Hoàn thành", () => {
    const onComplete = open(manual, true);
    fireEvent.click(screen.getByRole("button", { name: "Hoàn thành" }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    cleanup();
    open(auto, false);
    expect(screen.getByRole("button", { name: "Hoàn thành" })).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
