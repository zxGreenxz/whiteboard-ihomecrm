// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ rpc: vi.fn(), actor: "00000000-0000-4000-8000-000000000001" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: h.actor } }) }));
vi.mock("@/lib/mobileRuntime", async (original) => ({
  ...(await original<typeof import("@/lib/mobileRuntime")>()),
  crmWebOrigin: () => "https://crm-test.example",
}));
vi.mock("@/lib/authSession", () => ({ getSessionUserId: async () => h.actor }));
vi.mock("@/lib/actionFeedback", () => ({ notifyActionError: vi.fn() }));
import NotificationMembers from "./NotificationMembers";
import { readMember } from "@/hooks/useNotificationMembers";
import { planChange, parseTime, windowWarning } from "@/lib/notifications/batch";
import { parseNotificationPreferences, NOTIFICATION_EVENT_KEYS } from "@/hooks/useNotificationSettings";
import { notificationGroups } from "@/lib/notifications/groups";

const row = (name: string, id: string) => ({
  user_id: h.actor.slice(0, -1) + id,
  name,
  organization_id: "org",
  preferences: Object.fromEntries(
    NOTIFICATION_EVENT_KEYS.map((key) => [
      key,
      { in_app: true, push: true, company_enabled: key !== "LEAVE", updated_at: null, cadence: "IMMEDIATE" },
    ]),
  ),
});
const one = row("Đức Tâm", "2");
const two = row("Mai", "3");
const roster = { actor_id: h.actor, organization_id: "org", members: [one, two] };
function mount(canEdit = true, staleTime = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  render(
    <QueryClientProvider client={client}>
      <NotificationMembers organizationId="org" canEdit={canEdit} />
    </QueryClientProvider>,
  );
}
beforeEach(() => h.rpc.mockReset().mockResolvedValue({ data: roster }));
afterEach(cleanup);
it("đọc danh sách và biên nhận 21 loại cũ, vẫn từ chối dữ liệu thiếu một phần", async () => {
  const old = row("Đức Tâm", "2");
  delete old.preferences.SALE_DEPOSIT_INBOX;
  delete old.preferences.BANK_INCOMING;
  const receipt = readMember(old, "org", old.user_id);
  expect(Object.keys(receipt.prefs)).toHaveLength(21);
  expect(receipt.prefs.BANK_INCOMING).toBeUndefined();
  h.rpc.mockResolvedValueOnce({ data: { ...roster, members: [old] } });
  mount();
  fireEvent.click(await screen.findByText(old.name));
  expect(screen.getAllByRole("switch").length).toBeGreaterThan(0);
  expect(screen.queryByText("Giấy cọc mới từ sale")).toBeNull();
  const incomplete = row("Mai", "3");
  delete incomplete.preferences.BANK_INCOMING;
  expect(() => readMember(incomplete, "org", incomplete.user_id)).toThrow();
  delete old.preferences.CAMERA;
  expect(() => readMember(old, "org", old.user_id)).toThrow();
});
it("lọc người thiếu thiết bị, sao chép liên kết chung và kiểm tra lại sau đăng ký", async () => {
  const deviceRoster = (active_devices: number) => ({ data: { ...roster, members: [{ ...one, active_devices }, { ...two, active_devices: 2 }] } });
  h.rpc.mockResolvedValueOnce(deviceRoster(0)).mockResolvedValueOnce(deviceRoster(1));
  mount();
  expect(await screen.findByText("2 thiết bị")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Chưa có thiết bị (1)" }));
  expect(screen.queryByText("Mai")).toBeNull();
  fireEvent.click(screen.getByText(one.name));
  fireEvent.click(screen.getByText("Sao chép liên kết bật thông báo", { selector: "button" }));
  expect(await screen.findByText("https://crm-test.example/account/notifications?tab=device")).toBeTruthy();
  fireEvent.click(screen.getByText("Kiểm tra lại thiết bị", { selector: "button" }));
  expect(await screen.findByText("1 thiết bị")).toBeTruthy();
  expect(screen.queryByText("Chưa có thiết bị nhận thông báo đẩy")).toBeNull();
  expect(screen.getByText("Mai")).toBeTruthy();
  expect(h.rpc).toHaveBeenCalledTimes(2);
});
it("mỗi loại thuộc đúng một nhóm, tìm không dấu, ẩn kênh không có và khoá loại bị công ty tắt", async () => {
  expect(notificationGroups.flatMap((g) => g.keys).sort()).toEqual([...NOTIFICATION_EVENT_KEYS].sort());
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
  expect(screen.getAllByRole("switch").every((el) => (el as HTMLButtonElement).disabled)).toBe(true);
  expect(screen.queryByText("Tắt tất cả")).toBeNull();
  expect(screen.queryByText("Gửi thử")).toBeNull();
  expect(h.rpc).toHaveBeenCalledTimes(1);
});
it("áp dụng nhóm một lần, kiểm tra người nhận và đồng bộ lại từng dòng", async () => {
  mount();
  fireEvent.click(await screen.findByText("Đức Tâm"));
  fireEvent.click(screen.getByRole("button", { name: "Thu gọn" }));
  expect(screen.queryAllByRole("switch")).toHaveLength(0);
  const prefs = {
    ...one.preferences,
    E5: { ...one.preferences.E5, push: false },
    E6: { ...one.preferences.E6, push: false },
  };
  h.rpc.mockResolvedValueOnce({ data: { ...one, actor_id: h.actor, preferences: prefs } });
  fireEvent.click(screen.getByRole("button", { name: "Chỉ trong app · Quỹ & bàn giao" }));
  await screen.findByText("Đã lưu");
  expect(h.rpc).toHaveBeenLastCalledWith("set_member_notification_preferences_v1", {
    p_user_id: one.user_id,
    p_organization_id: "org",
    p_expected: { E5: null, E6: null },
    p_prefs: { E5: { push: false }, E6: { push: false } },
  });
  fireEvent.click(screen.getByRole("button", { name: "Mở hết" }));
  const sw = () => screen.getByLabelText("Đẩy về máy · Chốt sổ quỹ").getAttribute("aria-checked");
  expect(sw()).toBe("false");
  fireEvent.click(screen.getByText("Mai"));
  expect(sw()).toBe("true");
});
it.each([{ data: { ...two, actor_id: h.actor } }, { error: { code: "PT409" } }])(
  "chặn tiếp tục khi sai người hoặc xung đột",
  async (result) => {
    mount();
    fireEvent.click(await screen.findByText("Đức Tâm"));
    h.rpc.mockResolvedValueOnce(result);
    const sw = () => screen.getByLabelText("Đẩy về máy · Chốt sổ quỹ") as HTMLButtonElement;
    fireEvent.click(sw());
    fireEvent.click(await screen.findByText("Đọc lại trạng thái"));
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect(h.rpc).toHaveBeenLastCalledWith("list_notification_members_v1", { p_organization_id: "org" });
  },
);

it("chỉ xem vẫn xem được bảng và lịch sử nhưng không gửi, sao chép hoặc sửa hàng loạt", async () => {
  mount(false);
  fireEvent.click(await screen.findByText("Đức Tâm"));
  expect(screen.queryByText("Gửi thử")).toBeNull();
  expect(screen.queryByText("Hàng loạt")).toBeNull();
  expect(screen.queryByText("Sao chép cho…")).toBeNull();
  fireEvent.click(screen.getByText("Tổng quan"));
  fireEvent.click(screen.getByLabelText("Đức Tâm · Quỹ & bàn giao · Bật hết"));
  expect(screen.queryByText("Tắt tất cả")).toBeNull();
});
it("mẫu chức vụ hiển thị hai người và chỉ ghi một lần khi xác nhận", async () => {
  mount();
  fireEvent.click(await screen.findByText("Hàng loạt"));
  fireEvent.click(screen.getByText("Mẫu chức vụ"));
  fireEvent.change(screen.getByLabelText("Mẫu theo chức vụ"), { target: { value: "Kế toán" } });
  fireEvent.click(screen.getByText("Chọn tất cả (2)"));
  fireEvent.click(screen.getByText("Xem trước (2)"));
  expect(h.rpc).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Xác nhận cho 2 thành viên")).toBeTruthy();
  h.rpc.mockResolvedValueOnce({ error: { code: "PT409" } });
  fireEvent.click(screen.getByText("Áp dụng"));
  await screen.findByText(/Chưa xác nhận được thay đổi/);
  const payload = h.rpc.mock.calls[1][1];
  expect(h.rpc.mock.calls[1][0]).toBe("set_notification_batch_v1");
  expect(payload.p_changes.map((r: { user_id: string }) => r.user_id)).toEqual([one.user_id, two.user_id]);
  expect(payload.p_changes[0].prefs.E4).toEqual({ push: false });
  expect(payload.p_changes[0].prefs.LEAVE).toBeUndefined();
  expect(payload.p_changes[0].prefs.E1).toBeUndefined();
  expect(h.rpc.mock.calls.filter(([name]) => name === "set_notification_batch_v1")).toHaveLength(1);
});
it("sao chép loại trừ người nguồn, giữ nguyên giờ khi chưa chọn sao chép giờ", async () => {
  const source = structuredClone(one);
  source.preferences.E2.push = false;
  h.rpc.mockResolvedValueOnce({ data: { ...roster, members: [source, two] } });
  mount();
  fireEvent.click(await screen.findByText("Đức Tâm"));
  fireEvent.click(screen.getByText("Sao chép cho…"));
  expect(screen.queryByRole("checkbox", { name: "Đức Tâm" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Mai" }));
  fireEvent.click(screen.getByText("Xem trước (1)"));
  const target = structuredClone(two);
  target.preferences.E2.push = false;
  h.rpc.mockResolvedValueOnce({ data: { ...roster, saved: [target] } });
  fireEvent.click(screen.getByText("Áp dụng"));
  await screen.findByText("Đã lưu cho 1 thành viên.");
  expect(h.rpc.mock.calls[1][1].p_changes).toEqual([
    { user_id: two.user_id, prefs: { E2: { push: false } }, expected: { E2: null }, windows: {} },
  ]);
});
it("gửi thử phải xác nhận, báo chưa có thiết bị và lọc lịch sử theo người", async () => {
  mount();
  fireEvent.click(await screen.findByText("Đức Tâm"));
  fireEvent.click(screen.getByText("Gửi thử"));
  expect(h.rpc).toHaveBeenCalledTimes(1);
  const item = {
    id: one.user_id,
    user_id: one.user_id,
    created_at: "2026-12-19T04:05:00Z",
    event: "ADMIN_TEST",
    inbox: "READ",
    push: "NO_DEVICE",
  };
  h.rpc.mockResolvedValueOnce({ data: { ...roster, ...item, push_state: "NO_DEVICE", quiet: false } });
  fireEvent.click(screen.getByText("Xác nhận gửi thử"));
  await screen.findByText("Người nhận chưa có thiết bị đang hoạt động.");
  h.rpc.mockResolvedValueOnce({ data: { ...roster, has_more: false, items: [item] } });
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Xem lịch sử"));
  await screen.findByText("Thông báo thử");
  expect(h.rpc.mock.calls.at(-1)?.[1].p_user_id).toBe(one.user_id);
  expect(await screen.findByText("Đã đọc", { selector: "span" })).toBeTruthy();
  expect(screen.getByText("Không có thiết bị", { selector: "span" })).toBeTruthy();
  h.rpc.mockResolvedValueOnce({ data: { ...roster, has_more: false, items: [{ ...item, event: "BONUS", push: "UNCONFIRMED" }] } });
  fireEvent.change(screen.getByLabelText("Lọc trạng thái"), { target: { value: "unconfirmed" } });
  expect(await screen.findByText("Chưa có biên nhận", { selector: "span" })).toBeTruthy();
  expect(h.rpc.mock.calls.at(-1)?.[1].p_filter).toBe("unconfirmed");
});

it("khung qua đêm và khoảng nằm trong giờ yên được phân biệt", () => {
  const quiet = { quiet_start: 21, quiet_end: 7, start_min: null, end_min: null, updated_at: null };
  expect(parseTime("23:59")).toBe(1439);
  expect(parseTime("24:00")).toBeNull();
  expect(windowWarning({ start_min: 22 * 60, end_min: 6 * 60 }, quiet, false)).toMatch(/giờ yên/);
  expect(windowWarning({ start_min: 7 * 60, end_min: 8 * 60 }, quiet, true)).toMatch(/08:00/);
  expect(windowWarning({ start_min: 8 * 60, end_min: 17 * 60 }, quiet, true)).toBe("");
});
it("giờ áp dụng cho một nhóm giữ nguyên các nhóm khác, không dùng phiên bản của người nguồn", () => {
  const win = { start_min: 480, end_min: 1080, updated_at: "2026-12-19T08:00:00Z", quiet_start: 21, quiet_end: 7 };
  const member = {
    id: one.user_id,
    name: one.name,
    ...parseNotificationPreferences(
      {
        ...one,
        preferences: { ...one.preferences, E4: { ...one.preferences.E4, push_window: win } },
      },
      "org",
      one.user_id,
    ),
  };
  expect(planChange(member, {}, undefined, { work: { start_min: 480, end_min: 1080 } })).toBeNull();
  expect(planChange(member, {}, undefined, { work: { start_min: null, end_min: null } })).toEqual({
    user_id: one.user_id,
    prefs: {},
    expected: {},
    windows: { work: { start_min: null, end_min: null, expected: win.updated_at } },
  });
});

it("sao chép kênh hiệu lực của nguồn, giữ lịch đích và kênh đẩy độc lập", () => {
  const source = { id: one.user_id, name: one.name, ...parseNotificationPreferences(one, "org", one.user_id) };
  const target = { id: two.user_id, name: two.name, ...parseNotificationPreferences(two, "org", two.user_id) };
  source.prefs.E1.cadence = "OFF";
  source.prefs.E2.cadence = "DIGEST";
  source.prefs.E3.in_app = false;
  source.prefs.E4.push = false;
  target.prefs.E4.cadence = "OFF";
  source.prefs.LIFECYCLE.in_app = false;
  const change = planChange(target, {}, source);
  expect(change?.prefs).toEqual({
    E1: { in_app: false, push: false },
    E2: { push: false },
    E3: { in_app: false, push: false },
    LIFECYCLE: { in_app: false },
  });
  expect(target.prefs.E4.cadence).toBe("OFF");
  target.prefs.E1.in_app = false;
  target.prefs.E1.push = false;
  expect(planChange(target, {}, source)?.prefs.E1).toBeUndefined();
});

it("làm mới từ trang sau tải lại trang đầu khi ứng dụng có cache 60 giây", async () => {
  mount(true, 60_000);
  const historyTab = await screen.findByText("Lịch sử");
  const item = {
    id: one.user_id,
    user_id: one.user_id,
    created_at: "2026-12-19T04:05:00Z",
    event: "E1",
    inbox: "PENDING",
    push: "QUEUED",
  };
  const page = { actor_id: h.actor, organization_id: "org", has_more: false };
  h.rpc
    .mockResolvedValueOnce({ data: { ...page, has_more: true, items: [item] } })
    .mockResolvedValueOnce({ data: { ...page, items: [{ ...item, event: "E2" }] } })
    .mockResolvedValueOnce({ data: { ...page, items: [{ ...item, event: "ADMIN_TEST" }] } });
  fireEvent.click(historyTab);
  fireEvent.click(await screen.findByText("Trang sau"));
  await screen.findByText("Phiếu của tôi được chi hoặc bị huỷ");
  fireEvent.click(screen.getByText("Làm mới"));
  expect(await screen.findByText("Thông báo thử", { selector: "span" })).toBeTruthy();
  expect(h.rpc.mock.calls.filter(([fn]) => fn === "notification_member_history_v1")).toHaveLength(3);
  expect(h.rpc.mock.calls.at(-1)?.[1]).not.toHaveProperty("p_before");
});
