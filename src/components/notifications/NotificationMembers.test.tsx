// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ rpc: vi.fn(), actor: "00000000-0000-4000-8000-000000000001" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: h.actor } }) }));
vi.mock("@/lib/authSession", () => ({ getSessionUserId: async () => h.actor }));
vi.mock("@/lib/actionFeedback", () => ({ notifyActionError: vi.fn() }));
import NotificationMembers from "./NotificationMembers";
import { NOTIFICATION_EVENT_KEYS } from "@/hooks/useNotificationSettings";
import { notificationGroups } from "@/lib/notifications/groups";

const row = (name: string, id: string) => ({
  user_id: h.actor.slice(0,-1) + id, name, organization_id: "org",
  preferences: Object.fromEntries(NOTIFICATION_EVENT_KEYS.map(key =>
    [key, { in_app: true, push: true, company_enabled: key !== "LEAVE", updated_at: null, cadence: "IMMEDIATE" }])),
});
const one = row("Đức Tâm","2");
const two = row("Mai","3");
const roster = { actor_id: h.actor, organization_id: "org", members: [one,two] };
function mount(canEdit = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><NotificationMembers organizationId="org" canEdit={canEdit} /></QueryClientProvider>);
}
beforeEach(() => h.rpc.mockReset().mockResolvedValue({ data: roster }));
afterEach(cleanup);
it("mỗi loại thuộc đúng một nhóm, tìm không dấu, ẩn kênh không có và khoá loại bị công ty tắt", async () => {
  expect(notificationGroups.flatMap(g => g.keys).sort()).toEqual([...NOTIFICATION_EVENT_KEYS].sort());
  mount();
  fireEvent.change(await screen.findByLabelText("Tìm thành viên"), { target: { value: "duc tam" } });
  expect(screen.queryByText("Mai")).toBeNull();
  fireEvent.click(screen.getByText("Đức Tâm"));
  fireEvent.change(screen.getByLabelText("Tìm loại thông báo"), { target: { value: "nghi phep" } });
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Công ty đã tắt loại này.")).toBeTruthy();
});
it("chỉ xem không thể gạt hay áp dụng nhanh", async () => {
  mount(false);
  fireEvent.click(await screen.findByText("Đức Tâm"));
  expect(screen.getAllByRole("switch").every(el => (el as HTMLButtonElement).disabled)).toBe(true);
  expect(screen.queryByText("Tắt tất cả")).toBeNull();
  expect(h.rpc).toHaveBeenCalledTimes(1);
});
it("áp dụng nhóm một lần, kiểm tra người nhận và đồng bộ lại từng dòng", async () => {
  mount();
  fireEvent.click(await screen.findByText("Đức Tâm"));
  fireEvent.click(screen.getByRole("button", { name: "Thu gọn" }));
  expect(screen.queryAllByRole("switch")).toHaveLength(0);
  const prefs = { ...one.preferences, E5: { ...one.preferences.E5, push: false }, E6: { ...one.preferences.E6, push: false } };
  h.rpc.mockResolvedValueOnce({ data: { ...one, actor_id: h.actor, preferences: prefs } });
  fireEvent.click(screen.getByRole("button", { name: "Chỉ trong app · Quỹ & bàn giao" }));
  await screen.findByText("Đã lưu");
  expect(h.rpc).toHaveBeenLastCalledWith("set_member_notification_preferences_v1", {
    p_user_id: one.user_id, p_organization_id: "org", p_expected: { E5: null, E6: null },
    p_prefs: { E5: { push: false }, E6: { push: false } },
  });
  fireEvent.click(screen.getByRole("button", { name: "Mở hết" }));
  const sw = () => screen.getByLabelText("Đẩy về máy · Chốt sổ quỹ").getAttribute("aria-checked");
  expect(sw()).toBe("false");
  fireEvent.click(screen.getByText("Mai"));
  expect(sw()).toBe("true");
});
it.each([{ data: { ...two, actor_id: h.actor } }, { error: { code: "PT409" } }])("chặn tiếp tục khi sai người hoặc xung đột", async result => {
  mount();
  fireEvent.click(await screen.findByText("Đức Tâm"));
  h.rpc.mockResolvedValueOnce(result);
  const sw = () => screen.getByLabelText("Đẩy về máy · Chốt sổ quỹ") as HTMLButtonElement;
  fireEvent.click(sw());
  fireEvent.click(await screen.findByText("Đọc lại trạng thái"));
  await waitFor(() => expect(sw().disabled).toBe(false));
  expect(sw().getAttribute("aria-checked")).toBe("true");
  expect(h.rpc).toHaveBeenLastCalledWith("list_notification_members_v1", { p_organization_id: "org" });
});
