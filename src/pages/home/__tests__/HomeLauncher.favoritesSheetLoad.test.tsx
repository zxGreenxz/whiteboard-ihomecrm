// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const io = vi.hoisted(() => ({ reload: vi.fn() }));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "u1", email: "a@b.c" } }) }));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => ({ data: { full_name: "Nguyễn Văn A" } }) }));
vi.mock("@/hooks/useDashboard", () => ({ useDashboardStats: () => ({ data: undefined }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: {}, isLoading: false }) }));
vi.mock("@/hooks/useIsCompanyOwner", () => ({ useIsCompanyOwner: () => ({ data: false }) }));
vi.mock("@/hooks/useIsAdmin", () => ({ useIsSuperAdmin: () => ({ data: false, isError: false, isLoading: false, isPending: false }) }));
vi.mock("@/hooks/usePrefetchHeavyPages", () => ({ usePrefetchHeavyPages: () => undefined }));
vi.mock("@/lib/prefetchIntent", () => ({ prefetchOnIntent: vi.fn() }));
vi.mock("@/lib/appSplash", () => ({ hideAppSplash: vi.fn() }));
vi.mock("@/components/pwa/InstallHint", () => ({ default: () => null }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("@/hooks/useNotifications", () => ({ useUnreadNotificationsCount: () => ({ data: 0 }) }));
vi.mock("@/hooks/useUiPreferences", () => ({
  useUiPreferences: () => ({ data: {}, isError: false, isLoading: false, fetchStatus: "idle", refetch: vi.fn() }),
  useSetUiPreference: () => ({ mutateAsync: vi.fn() }),
  usePendingUiPreferenceSaves: () => [],
}));
vi.mock("@/lib/chunkReload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chunkReload")>()),
  reloadBustingChunkCache: io.reload,
}));
// Mã tấm chọn không tải được: mất mạng, hoặc bản cũ đã bị gỡ sau một lần phát hành.
vi.mock("@/pages/home/FavoritesSheet", () => {
  throw new Error("mã tấm chọn không tải được");
});

import HomeLauncher from "@/pages/home/HomeLauncher";

describe("HomeLauncher — mã tấm chọn «Hay dùng» tải hỏng", () => {
  afterEach(cleanup);

  it("báo ngay trên dải, Trang chủ vẫn dùng được, nút «Tải lại» tải lại trang (bấm mở lần nữa là vô ích)", async () => {
    render(<MemoryRouter><HomeLauncher /></MemoryRouter>);
    const dai = screen.getByRole("region", { name: "Mục hay dùng" });
    const soO = within(dai).getAllByRole("link").length;
    fireEvent.click(screen.getByRole("button", { name: "Sửa mục hay dùng" }));

    const bao = await within(dai).findByRole("alert", {}, { timeout: 10_000 });
    expect(bao.textContent).toMatch(/Chưa mở được tấm chọn mục/);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Dải và các ô vẫn nguyên, không sập cả trang.
    expect(within(dai).getAllByRole("link")).toHaveLength(soO);
    expect(dai.getAttribute("aria-busy")).toBeNull();

    fireEvent.click(within(bao).getByRole("button", { name: "Tải lại" }));
    expect(io.reload).toHaveBeenCalledTimes(1);
  });
});
