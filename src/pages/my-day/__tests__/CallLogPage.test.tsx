// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { addDays, vnDateOf } from "@/lib/staffDay";

// Không để test chạm Supabase thật: file .env của worktree trỏ production.
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

type Query = {
  data: unknown; status: "pending" | "error" | "success"; fetchStatus: "fetching" | "paused" | "idle";
  isLoading: boolean; isError: boolean; error: unknown; dataUpdatedAt: number; refetch: () => unknown;
};
const ok = (data: unknown): Query => ({
  data, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, dataUpdatedAt: Date.now(), refetch: () => undefined,
});
const loading = (): Query => ({
  data: undefined, status: "pending", fetchStatus: "fetching", isLoading: true, isError: false, error: null, dataUpdatedAt: 0, refetch: () => undefined,
});
const failed = (error: unknown): Query => ({
  data: undefined, status: "error", fetchStatus: "idle", isLoading: false, isError: true, error, dataUpdatedAt: 0, refetch: () => undefined,
});

const hooks = vi.hoisted(() => ({
  team: null as unknown,
  single: null as unknown,
  settings: null as unknown,
  settingsCalls: [] as boolean[],
  callsArgs: [] as unknown[][],
  mutateAsync: vi.fn(),
}));
vi.mock("@/hooks/staff-call-log/useStaffCallLog", () => ({
  useStaffCallLogs: (range: unknown, userId: string | null, enabled = true) => {
    hooks.callsArgs.push([range, userId, enabled]);
    return userId ? hooks.single : hooks.team;
  },
  useCallLogSettings: (enabled: boolean) => {
    hooks.settingsCalls.push(enabled);
    return hooks.settings;
  },
  useSetCallLogEnabled: () => ({ mutateAsync: hooks.mutateAsync, isPending: false }),
}));

import CallLogPage from "../CallLogPage";

const counts = (over: Record<string, number> = {}) => ({
  incoming: 0, outgoing: 0, missed: 0, rejected: 0, blocked: 0, voicemail: 0, answered_elsewhere: 0, other: 0, total: 0, ...over,
});
const staffA = {
  id: "u-a", name: "Quản lý A", role_title: "Quản lý", paired: true, call_log: "on", app_version: "1.2.0",
  last_seen_at: new Date().toISOString(), counts: counts({ incoming: 3, missed: 2, rejected: 1, outgoing: 4, total: 10 }), talk_seconds: 3900,
};
const staffB = { ...staffA, id: "u-b", name: "Quản lý B", call_log: "denied", counts: counts(), talk_seconds: 0 };
const today = vnDateOf(new Date());
const teamDoc = (over: Record<string, unknown> = {}) => ({
  as_of: new Date().toISOString(), scope: "team", organization_id: "org", enabled: true, can_manage: true,
  range: { from: today, to: today, tz: "Asia/Ho_Chi_Minh" },
  members: [staffA, staffB],
  calls: [
    { id: 2, user_id: "u-a", started_at: new Date().toISOString(), type: "missed", duration_sec: 0, number: "0901 234 567" },
    { id: 1, user_id: "u-b", started_at: new Date().toISOString(), type: "incoming", duration_sec: 125, number: null },
  ],
  limit: 2000, truncated: false, ...over,
});
const selfDoc = (over: Record<string, unknown> = {}) => teamDoc({
  scope: "self", can_manage: false, members: [staffA],
  calls: [{ id: 5, user_id: "u-a", started_at: new Date().toISOString(), type: "outgoing", duration_sec: 61, number: "0901234567" }],
  ...over,
});

const show = () => render(<MemoryRouter initialEntries={["/my-day/cuoc-goi"]}><CallLogPage /></MemoryRouter>);

beforeEach(() => {
  hooks.team = ok(teamDoc());
  hooks.single = ok(undefined);
  hooks.settings = ok({ organization_id: "org", enabled: false, configured: false, updated_at: null, updated_by: null });
  hooks.settingsCalls.length = 0;
  hooks.callsArgs.length = 0;
  hooks.mutateAsync.mockReset();
  hooks.mutateAsync.mockResolvedValue({ organization_id: "org", enabled: true, changed: true, updated_at: null });
});
afterEach(cleanup);

describe("chủ công ty", () => {
  it("thấy công tắc có giải thích, tình trạng từng máy và cuộc gọi của cả công ty", () => {
    show();
    expect(screen.getByRole("switch", { name: "Thu nhật ký cuộc gọi từ máy nhân viên" })).toBeTruthy();
    expect(screen.getByText(/Không ghi âm, không lấy tên trong danh bạ/)).toBeTruthy();
    expect(screen.getByText(/Zalo, Messenger/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "iHome Gateway 2.1.0" }).getAttribute("href"))
      .toBe("https://github.com/zxGreenxz/whiteboard-ihomecrm/releases/download/v2.1.0/ihome-gateway.apk");
    expect(hooks.settingsCalls).toContain(true);

    const status = screen.getByRole("table", { name: "Tình trạng máy từng người" });
    expect(within(status).getByText("Quản lý A")).toBeTruthy();
    expect(within(status).getByText("Đã bật trên máy")).toBeTruthy();
    expect(within(status).getByText("Máy chặn quyền")).toBeTruthy();
    expect(within(status).getByText("1 giờ 05 phút")).toBeTruthy();

    const list = screen.getByRole("table", { name: "Danh sách cuộc gọi" });
    const link = within(list).getByRole("link", { name: "0901 234 567" });
    expect(link.getAttribute("href")).toBe("tel:0901234567");
    expect(within(list).getByRole("button", { name: "Chép số 0901 234 567" })).toBeTruthy();
    expect(within(list).getByText("Nhỡ")).toBeTruthy();
    expect(within(list).getByText("Gọi đến · đã nghe")).toBeTruthy();
    expect(within(list).getByText("2:05")).toBeTruthy();
    expect(within(list).getByText("Số ẩn")).toBeTruthy();
    expect(within(list).getAllByText("Quản lý B").length).toBeGreaterThan(0);
    expect(screen.getByRole("combobox", { name: "Chọn nhân viên" })).toBeTruthy();
  });

  it("bật công tắc gửi đúng giá trị xuống máy chủ", async () => {
    show();
    fireEvent.click(screen.getByRole("switch", { name: "Thu nhật ký cuộc gọi từ máy nhân viên" }));
    await vi.waitFor(() => expect(hooks.mutateAsync).toHaveBeenCalledWith(true));
  });

  it("công tắc khoá khi chưa đọc được trạng thái", () => {
    hooks.settings = loading();
    show();
    expect((screen.getByRole("switch", { name: "Thu nhật ký cuộc gọi từ máy nhân viên" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("chưa có cuộc gọi thì báo trống, kèm lời nhắc máy chỉ gửi khi nhân viên bật", () => {
    hooks.team = ok(teamDoc({ calls: [] }));
    show();
    expect(screen.getByText(/Chưa có cuộc gọi nào trong khoảng này. Máy chỉ gửi khi nhân viên đã bật trên app./)).toBeTruthy();
  });

  it("vượt trần dòng thì nói rõ chỉ hiện một phần", () => {
    hooks.team = ok(teamDoc({ truncated: true }));
    show();
    expect(screen.getByRole("status").textContent).toContain("Chỉ hiện 2000 cuộc gần nhất");
  });

  it("đổi sang 7 ngày thì hỏi máy chủ đúng khoảng giờ Việt Nam", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "7 ngày" }));
    const last = hooks.callsArgs.at(-1);
    expect(last?.[0]).toEqual({ from: addDays(today, -6), to: today });
    expect(last?.[1]).toBeNull();
  });
});

describe("nhân viên", () => {
  it("không thấy công tắc, thấy cách bật trên máy và cuộc gọi của chính mình", () => {
    hooks.team = ok(selfDoc());
    show();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(hooks.settingsCalls).toEqual([]);
    expect(screen.getByText("Bật trên điện thoại của bạn")).toBeTruthy();
    expect(screen.getByRole("link", { name: "iHome Gateway 2.1.0" }).getAttribute("href"))
      .toBe("https://github.com/zxGreenxz/whiteboard-ihomecrm/releases/download/v2.1.0/ihome-gateway.apk");
    // Máy còn app «iHome Điểm danh» cũ thì cả hai app cùng nhận link ghép: thiếu hai câu này, nhân viên dễ ghép nhầm app cũ rồi gỡ nó.
    expect(screen.getByText(/Máy hỏi mở bằng app nào thì chọn iHome Gateway/)).toBeTruthy();
    expect(screen.getByText(/Khi thẻ «Điểm danh» đã ghi «Đã ghép máy», gỡ app «iHome Điểm danh» cũ/)).toBeTruthy();
    expect(screen.getByText("Đã bật trên máy")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Chọn nhân viên" })).toBeNull();
    expect(screen.queryByRole("table", { name: "Tình trạng máy từng người" })).toBeNull();
    const list = screen.getByRole("table", { name: "Danh sách cuộc gọi" });
    expect(within(list).getByText("Gọi đi")).toBeTruthy();
    expect(within(list).getByText("1:01")).toBeTruthy();
  });

  it("công ty chưa bật thì nói rõ, danh sách trống có lý do", () => {
    hooks.team = ok(selfDoc({ enabled: false, calls: [] }));
    show();
    expect(screen.getByText(/Công ty chưa bật thu nhật ký cuộc gọi/)).toBeTruthy();
    expect(screen.getByText(/Công ty đang tắt thu nhật ký cuộc gọi/)).toBeTruthy();
  });
});

describe("trạng thái tải", () => {
  it("đang tải thì chưa hiện công tắc hay danh sách", () => {
    hooks.team = loading();
    show();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("table", { name: "Danh sách cuộc gọi" })).toBeNull();
  });

  it("lỗi quyền được nói là thiếu quyền, không phải lỗi mạng chung chung", () => {
    hooks.team = failed({ code: "42501", message: "not_permitted" });
    show();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Chưa tải được nhật ký cuộc gọi");
    expect(alert.textContent).toContain("không có quyền");
  });

  it("lỗi khác thì cho tải lại", () => {
    hooks.team = failed({ code: "XX000", message: "boom" });
    show();
    expect(screen.getByRole("alert").textContent).toContain("Hãy tải lại");
    expect(screen.getByRole("button", { name: "Tải lại" })).toBeTruthy();
  });
});
