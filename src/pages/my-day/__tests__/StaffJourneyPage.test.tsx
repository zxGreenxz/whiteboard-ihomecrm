// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import StaffJourneyPage from "../StaffJourneyPage";

const db = vi.hoisted(() => ({ rpc: vi.fn(), ids: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: db.rpc, from: () => ({ select: () => ({ in: db.ids }) }) },
}));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org" }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "owner" } }) }));
vi.mock("@/hooks/staff-day/useStaffViewer", () => ({ useStaffViewer: () => ({ canView: true, isOwner: true }) }));
vi.mock("@/hooks/useSignedUrl", () => ({
  useSignedUrl: (path: string) => path,
  useSignedUrlQuery: (path: string) => ({ data: path }),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => { cleanup(); client.clear(); vi.resetAllMocks(); });
const at = "2026-11-20T11:13:00+07:00";
const job = (id: string, count: number) => ({
  kind: "job_done", at, job_id: id, title: id, counted: true, photo_count: count, geofence_status: "ok", distance_m: 5,
});
const url = (name: string) => `https://example.test/storage/v1/object/public/job-attachments/${name}.jpg`;
function openJourney(events: unknown[]) {
  db.rpc.mockResolvedValue({ data: {
    user: { id: "u", name: "Quản lý" }, date: "2026-11-20", is_today: false,
    day: { status: "ticked" }, as_of: at, events,
  } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/u?ngay=2026-11-20"]}>
      <Routes><Route path="/:userId" element={<StaffJourneyPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>);
}

it("ghép ảnh theo mã việc và đường dẫn, không nhân đôi ảnh hoặc trộn việc cùng giờ", async () => {
  const files = [1, 2, 3, 4, 5].map(i => url(`room-${i}`));
  db.ids.mockResolvedValue({ data: [
    { id: "B", attachments: [url("old")], completion_attachments: null, job_photos: [], job_types: null },
    { id: "A", attachments: files, completion_attachments: files,
      job_types: { steps: [{ key: "k", label: "Bếp" }] },
      job_photos: [{ storage_path: "room-2.jpg", step_key: "k", geofence_status: "ok" }] },
  ] });
  openJourney([job("A", 5), job("B", 1), job("C", 0)]);
  const group = within(await screen.findByRole("group", { name: /«A»/ }));
  expect(db.ids.mock.calls).toEqual([["id", ["A", "B"]]]);
  expect(screen.getByText("5 ảnh · GPS khớp 5 m")).toBeTruthy();
  expect(group.getAllByRole("img")).toHaveLength(3);
  expect(group.getByRole("img", { name: "Bếp" }).getAttribute("src")).toBe(files[1]);
  expect(within(screen.getByRole("group", { name: /«B»/ })).getByRole("img").getAttribute("src")).toBe(url("old"));
  fireEvent.click(group.getByText("+2"));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("img").getAttribute("src")).toBe(files[3]);
  fireEvent.click(dialog.getByRole("button", { name: /Ảnh sau/ }));
  expect(dialog.getByRole("img").getAttribute("src")).toBe(files[4]);
});

it("giữ dòng thời gian và cho thử lại khi đọc ảnh lỗi, báo rõ nếu không thấy việc", async () => {
  db.ids.mockResolvedValueOnce({ error: new Error("offline") }).mockResolvedValueOnce({ data: [] });
  openJourney([job("A", 5), { kind: "session_photos", session_id: "s", at, photos: [{ path: url("inspect") }] }]);
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
  expect(await screen.findByText("Chưa xem được ảnh của việc này.")).toBeTruthy();
  expect(screen.getByText("5 ảnh · GPS khớp 5 m")).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("src")).toBe(url("inspect"));
});

it("không đọc bảng việc nếu ngày này không có ảnh công việc", async () => {
  openJourney([job("C", 0)]);
  expect(await screen.findByText("0 ảnh · GPS khớp 5 m")).toBeTruthy();
  expect(db.ids).not.toHaveBeenCalled();
});
