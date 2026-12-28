// @vitest-environment jsdom
// Thẻ «Còn phải ghé hôm nay» của chủ: việc còn dở ở toà chưa đến hạn không được xếp vào «đã ghé».
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import StaffDayPage from "../StaffDayPage";

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: db.rpc } }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org" }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "owner" } }) }));
vi.mock("@/hooks/staff-day/useStaffViewer", () => ({ useStaffViewer: () => ({ canView: true, isOwner: true }) }));
vi.mock("@/components/staff-day/PersonPicker", () => ({ PersonPicker: () => null }));
vi.mock("@/components/staff-day/LeaveApprovalCard", () => ({ LeaveApprovalCard: () => null }));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => { cleanup(); client.clear(); });

const item = (name: string, priority_bucket: number, priority_label: string, days: number, over: Record<string, unknown> = {}) => ({
  building_id: name, building_name: name, priority_bucket, priority_label, days_since_full: days, days_since_touch: 0,
  full_interval_days: 3, touch_sla_days: 4, visited_today: true, latitude: null, longitude: null, ...over,
});

it("FULL đang dở và kiểm nhanh còn nợ nằm ở phần còn phải ghé, chỉ toà xong mới là đã ghé", async () => {
  const at = "2026-12-30T10:00:00+07:00";
  db.rpc.mockImplementation(async (fn: string) => ({ error: null, data: fn === "staff_day_route_v1"
    ? { as_of: at, items: [
      item("Toà bắt buộc", 0, "mandatory_full", 4),
      item("Toà dở", 3, "full_later", 1, { full_open: true }),
      item("Toà nợ", 3, "full_upcoming", 2, { quick_due: true }),
      item("Toà người khác FULL", 4, "checked_today", 0, { quick_due: true }),
      item("Toà xong", 4, "checked_today", 0),
      item("Toà để sau", 3, "full_later", 1, { visited_today: false }),
    ] }
    : { date: "2026-12-30", is_today: true, as_of: at, user: { id: "u", name: "Quản lý A" }, day: { status: "pending" },
      attend: { n_chuan: null, ticked_days: 0 }, pending_checks: [], open_jobs: { total: 0, items: [] }, recent_events: [] } }));
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/u"]}><Routes><Route path="/:userId" element={<StaffDayPage />} /></Routes></MemoryRouter>
  </QueryClientProvider>);

  const card = await screen.findByRole("region", { name: "Còn phải ghé hôm nay" });
  expect(within(card).getByText(/4\/5/)).toBeTruthy();
  const label = (name: string) => within(card).getByText(name).parentElement!.textContent;
  expect(label("Toà bắt buộc")).toContain("FULL quá hạn 1 ngày");
  expect(label("Toà dở")).toBe("Toà dở1 ngày chưa FULLFULL đang làm dở");
  expect(label("Toà nợ")).toBe("Toà nợ2 ngày chưa FULLKiểm nhanh sau thu tiền");
  expect(label("Toà người khác FULL")).toBe("Toà người khác FULLtoà đã FULL hôm nayKiểm nhanh sau thu tiền");
  expect(label("Toà xong")).toBe("Toà xongđã ghé");
  expect(within(card).queryByText("Toà để sau")).toBeNull();
});
