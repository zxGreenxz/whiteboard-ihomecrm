// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Ticket } from "@/lib/dayWork";
import DayJob from "./DayJob";

const options = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => options.mobile }));
vi.mock("@/hooks/useSignedUrl", () => ({ useSignedUrl: () => null }));
vi.mock("@/components/tasks/JobMaterials", () => ({ JobMaterials: () => <button>Vật tư</button> }));
vi.mock("@/components/tasks/TaskCompleteDialog", () => ({ default: () => <div>Chốt phiếu</div> }));
vi.mock("@/components/tasks/TaskEditDialog", () => ({ default: () => null }));
vi.mock("@/components/tasks/TaskNotesDialog", () => ({ default: () => null }));

const job: Ticket = {
  id: "01", user_id: "owner", assignee_id: "joey", assignee_name: null,
  title: "Thay vòi nước", code: "CV1", deadline: null, priority: "NORMAL",
  completion_time: null, description: null, created_at: "2026-12-17T00:00:00Z",
  status: "IN_PROGRESS", building_id: null, room_id: null, job_type_id: null,
  attachments: null, completion_description: null, buildings: null, rooms: null,
  job_types: null, profiles: null,
};
afterEach(cleanup);
for (const mobile of [true, false]) {
  it("xem phiếu quản lý không được chốt thay hoặc sửa vật tư · " + (mobile ? "điện thoại" : "máy tính"), () => {
    options.mobile = mobile;
    const props = {job, close: vi.fn(), refresh: vi.fn()};
    const view = render(<DayJob {...props} readOnly complete />);
    expect(screen.getByText(job.title)).toBeTruthy();
    expect(screen.queryByText(/Hoàn thành|Sửa phiếu|Vật tư|Chốt phiếu/)).toBeNull();
    view.unmount();
    render(<DayJob {...props} readOnly={false} complete={false} />);
    expect(screen.getByText("Hoàn thành")).toBeTruthy();
    expect(screen.getByText("Vật tư")).toBeTruthy();
  });
}
