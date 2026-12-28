// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigationGroups } from "@/components/layout/Sidebar";
import MyDayPage from "../MyDayPage";

// Chỉ giả câu trả lời của máy chủ: đi qua đúng đường chọn màn theo vai của MyDayPage và DayBoard thật.
const role = vi.hoisted(() => ({ owner: false, superAdmin: false }));
const ORG = "aaaa0000-0000-4000-8000-000000000001";
const server = vi.hoisted(() => ({
  people: [] as { user_id: string; name: string; buildings: number; days: number }[],
  saved: [] as Record<string, unknown>[],
  error: null as { code: string } | null,
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => {
  const never = new Promise(() => {});
  const table: unknown = new Proxy(() => table, {
    get: (_target, key) => (key === "then" ? never.then.bind(never) : table),
    apply: () => table,
  });
  return {
    supabase: {
      from: () => table,
      channel: () => table,
      removeChannel: () => {},
      rpc: (name: string, args: Record<string, unknown>) => {
        if (name === "get_full_cycle_days_v1")
          return Promise.resolve({ error: null, data: { organization_id: args.p_org, default_days: 3, min_days: 1, max_days: 30, people: server.people } });
        if (name === "set_full_cycle_days_v1") {
          server.saved.push(args);
          if (server.error) return Promise.resolve({ data: null, error: server.error });
          server.people = server.people.map((p) => (p.user_id === args.p_user ? { ...p, days: args.p_days as number } : p));
          return Promise.resolve({ data: { user_id: args.p_user, days: args.p_days, moved: 2 }, error: null });
        }
        if (name === "is_company_owner_self_v1") return Promise.resolve({ data: role.owner, error: null });
        if (name === "is_super_admin") return Promise.resolve({ data: role.superAdmin, error: null });
        return never;
      },
    },
  };
});
vi.mock("@/contexts/OrganizationContext", async () => {
  const { createContext } = await import("react");
  const value = { selectedOrganizationId: "aaaa0000-0000-4000-8000-000000000001" };
  return { OrganizationContext: createContext(value), useOrganization: () => value };
});
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "me" } }), useLogout: () => ({}) }));
vi.mock("@/components/my-day/WorkAIEntry", () => ({ default: () => null }));

const show = (url = "/my-day") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/my-day" element={<MyDayPage />} />
          <Route path="/my-day/team" element={<h1>Màn cả đội</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const today = () => screen.findByRole("heading", { name: "Hôm nay" });

beforeEach(() => Object.assign(role, { owner: false, superAdmin: false }));
afterEach(async () => {
  cleanup();
  // Radix trả focus ở vòng hẹn giờ kế tiếp; chờ khi jsdom của tệp này còn sống.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

describe("Lối vào «Việc của quản lý»", () => {
  it.each([
    ["chủ công ty", { owner: true }, "/my-day"],
    ["chủ công ty ở tab Giao Nhận Việc", { owner: true }, "/my-day?giao=1"],
    ["super admin", { superAdmin: true }, "/my-day"],
  ])("%s mở được từ nút Cài đặt trong Hôm nay", async (_name, who, url) => {
    Object.assign(role, who);
    show(url);
    await today();
    expect(screen.queryByText("Việc của quản lý")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "Cài đặt" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Việc của quản lý/ }));
    expect(await screen.findByRole("heading", { name: "Màn cả đội" })).toBeTruthy();
  });

  it("nhân viên không thấy nút Cài đặt, vẫn thấy ngày công của mình", async () => {
    show();
    await today();
    expect(screen.queryByRole("button", { name: "Cài đặt" })).toBeNull();
    expect(screen.getByRole("button", { name: /công/i })).toBeTruthy();
  });

  it("thanh menu bên trái không còn mục riêng, vẫn còn Hôm nay", () => {
    const links = navigationGroups
      .flatMap((group) => group.items)
      .flatMap((item) => ("items" in item ? item.items : [item]))
      .map((item) => item.href);
    expect(links).toContain("/my-day");
    expect(links).not.toContain("/my-day/team");
  });
});

describe("«Thời hạn kiểm tra nhà» trong nút Cài đặt", () => {
  const [AN, BINH] = ["11111111-0000-4000-8000-000000000001", "11111111-0000-4000-8000-000000000002"];
  beforeEach(() => {
    Object.assign(server, {
      saved: [], error: null,
      people: [{ user_id: AN, name: "An", buildings: 9, days: 3 }, { user_id: BINH, name: "Bình", buildings: 8, days: 5 }],
    });
    vi.clearAllMocks();
  });
  const openMenu = async () => {
    show();
    await today();
    fireEvent.keyDown(screen.getByRole("button", { name: "Cài đặt" }), { key: "Enter" });
    await screen.findByRole("menuitem", { name: /Việc của quản lý/ });
  };
  const openSheet = async () => {
    Object.assign(role, { owner: true });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Thời hạn kiểm tra nhà/ }));
    return (await screen.findByLabelText("Số ngày của An")) as HTMLInputElement;
  };

  it("super admin không phải chủ công ty thì không thấy mục này", async () => {
    Object.assign(role, { superAdmin: true });
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: /Thời hạn kiểm tra nhà/ })).toBeNull();
  });

  it("đặt riêng cho một người: gửi đúng người, số mới và số đang xem; người kia giữ nguyên", async () => {
    const an = await openSheet();
    expect(an.value).toBe("3");
    expect(screen.queryByRole("button", { name: "Lưu" })).toBeNull();
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "Thêm một ngày cho An" }));
    expect(an.value).toBe("7");
    expect(screen.getByText("Đang là 3 ngày")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Lưu" })).toBeNull());
    expect(server.saved).toEqual([{ p_org: ORG, p_user: AN, p_days: 7, p_expected_days: 3 }]);
    expect(toast.success).toHaveBeenCalledWith("Đã đặt An: 7 ngày. 2 việc kiểm tra nhà đang mở đã theo hạn mới.");
    expect(an.value).toBe("7");
    expect((screen.getByLabelText("Số ngày của Bình") as HTMLInputElement).value).toBe("5");
  });

  it("chỉ lưu được từ 1 tới 30 ngày; bỏ thì về số cũ", async () => {
    const an = await openSheet();
    for (const [go, luu] of [["0", false], ["31", false], ["", false], ["30", true], ["1", true]] as const) {
      fireEvent.change(an, { target: { value: go } });
      expect((screen.getByRole("button", { name: "Lưu" }) as HTMLButtonElement).disabled, go).toBe(!luu);
      expect(!!screen.queryByText("Nhập từ 1 tới 30 ngày"), go).toBe(!luu);
    }
    expect((screen.getByRole("button", { name: "Bớt một ngày cho An" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Bỏ" }));
    expect(an.value).toBe("3");
    expect(server.saved).toEqual([]);
  });

  it("nơi khác vừa đổi: báo rõ, tải số mới và giữ số đang nhập", async () => {
    const an = await openSheet();
    fireEvent.change(an, { target: { value: "9" } });
    server.error = { code: "PT409" };
    server.people = server.people.map((p) => ({ ...p, days: 4 }));
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(await screen.findByText("Đang là 4 ngày")).toBeTruthy();
    expect(an.value).toBe("9");
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("vừa được đổi ở nơi khác"));
  });
});
