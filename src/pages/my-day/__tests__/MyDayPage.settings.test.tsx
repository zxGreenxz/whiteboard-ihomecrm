// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigationGroups } from "@/components/layout/Sidebar";
import MyDayPage from "../MyDayPage";

// Chỉ giả câu trả lời của máy chủ: đi qua đúng đường chọn màn theo vai của MyDayPage và DayBoard thật.
const role = vi.hoisted(() => ({ owner: false, superAdmin: false }));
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
      rpc: (name: string) => {
        if (name === "is_company_owner_self_v1") return Promise.resolve({ data: role.owner, error: null });
        if (name === "is_super_admin") return Promise.resolve({ data: role.superAdmin, error: null });
        return never;
      },
    },
  };
});
vi.mock("@/contexts/OrganizationContext", async () => {
  const { createContext } = await import("react");
  const value = { selectedOrganizationId: "A" };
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
