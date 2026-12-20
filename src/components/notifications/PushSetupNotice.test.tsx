// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { PushSetupNotice } from "./PushSetupNotice";

const h = vi.hoisted(() => ({ id: "me", select: vi.fn(), actor: vi.fn(), eq: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: h.id } }) }));
vi.mock("@/lib/authSession", () => ({ getSessionUserId: h.actor }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  from: () => ({ select: h.select }),
} }));
afterEach(cleanup);

it("chỉ nhắc khi chính tài khoản đang đăng nhập có đúng 0 thiết bị hoạt động", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  h.actor.mockImplementation(async () => h.id);
  h.select.mockReturnValue({ eq: h.eq });
  h.eq.mockImplementation((column: string) => column === "user_id" ? { eq: h.eq } : { count: 0, error: null });
  const ui = () => <MemoryRouter><QueryClientProvider client={client}><PushSetupNotice /></QueryClientProvider></MemoryRouter>;
  const { rerender } = render(ui());
  const link = await screen.findByRole("link", { name: "Bật thông báo đẩy" });
  expect(link.getAttribute("href")).toBe("/account/notifications?tab=device");
  expect(h.select).toHaveBeenCalledWith("id", { count: "exact", head: true });
  expect(h.eq).toHaveBeenCalledWith("user_id", "me");
  expect(h.eq).toHaveBeenCalledWith("is_active", true);
  for (const [actor, count, error] of [["registered", 1, null], ["unknown", null, null], ["error", 0, new Error("offline")]] as const) {
    h.id = actor;
    h.eq.mockImplementation((column: string) => column === "user_id" ? { eq: h.eq } : { count, error });
    rerender(ui());
    expect(screen.queryByRole("link")).toBeNull();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole("link")).toBeNull();
  }
  expect(h.select).toHaveBeenCalledTimes(4);
});
