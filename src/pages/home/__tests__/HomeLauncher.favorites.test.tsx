// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const io = vi.hoisted(() => ({
  email: "a@b.c",
  perms: {} as Record<string, Record<string, boolean>>,
  permsLoading: false,
  prefs: { data: {} as Record<string, unknown> | undefined, isError: false, isLoading: false, fetchStatus: "idle" },
  refetch: vi.fn(),
  save: vi.fn(),
  // Mỗi phần tử = một lệnh lưu còn dang dở; true = đang nằm chờ mạng.
  pendingSaves: [] as boolean[],
  notify: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "u1", email: io.email } }) }));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => ({ data: { full_name: "Nguyễn Văn A" } }) }));
vi.mock("@/hooks/useDashboard", () => ({ useDashboardStats: () => ({ data: undefined }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: io.perms, isLoading: io.permsLoading }) }));
vi.mock("@/hooks/useIsAdmin", () => ({ useIsSuperAdmin: () => ({ data: false, isError: false, isLoading: false, isPending: false }) }));
vi.mock("@/hooks/usePrefetchHeavyPages", () => ({ usePrefetchHeavyPages: () => undefined }));
vi.mock("@/lib/prefetchIntent", () => ({ prefetchOnIntent: vi.fn() }));
vi.mock("@/lib/appSplash", () => ({ hideAppSplash: vi.fn() }));
vi.mock("@/components/pwa/InstallHint", () => ({ default: () => null }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("@/hooks/useNotifications", () => ({ useUnreadNotificationsCount: () => ({ data: 0 }) }));
vi.mock("@/hooks/useUiPreferences", () => ({
  useUiPreferences: () => ({ ...io.prefs, refetch: io.refetch }),
  useSetUiPreference: () => ({ mutateAsync: io.save }),
  usePendingUiPreferenceSaves: () => io.pendingSaves,
}));
vi.mock("@/lib/actionFeedback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/actionFeedback")>()),
  notifyActionError: io.notify,
}));

import HomeLauncher from "@/pages/home/HomeLauncher";
import { LAUNCHER_SECTIONS } from "@/pages/home/launcherTiles";

/** Cấp đúng cặp (module, action) mà từng ô đòi — như một người xem được mọi ô không dành riêng superadmin. */
const grantAll = (except: string[] = []) => {
  const perms: Record<string, Record<string, boolean>> = {};
  for (const section of LAUNCHER_SECTIONS) {
    for (const tile of section.items) {
      if (!tile.module || except.includes(tile.id)) continue;
      (perms[tile.module] ??= {})[tile.action ?? "view"] = true;
    }
  }
  return perms;
};

const MAC_DINH = ["Hôm nay", "Thu tiền", "Hoá đơn", "Ghi chỉ số", "Hợp đồng", "Căn hộ", "Khách hàng", "Thu chi"];

const cay = () => <MemoryRouter><HomeLauncher /></MemoryRouter>;
const renderLauncher = () => render(cay());
const dai = () => screen.getByRole("region", { name: "Mục hay dùng" });
const tenO = () => within(dai()).queryAllByRole("link").map((a) => a.textContent);
// Tấm chọn nạp riêng khi bấm «Sửa» nên phải chờ nó hiện. Hạn chờ rộng: máy
// chạy nhiều bộ test song song thì lượt vẽ đầu của tấm có thể quá 1 giây.
const choTam = () => screen.findByRole("dialog", { name: "Mục hay dùng" }, { timeout: 10_000 });
const moTam = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Sửa mục hay dùng" }));
  return choTam();
};

describe("HomeLauncher — dải «Hay dùng»", () => {
  // Nạp sẵn mã tấm chọn: bài nào mở tấm đầu tiên cũng không phải gánh lượt tải module.
  beforeAll(async () => {
    await import("@/pages/home/FavoritesSheet");
  }, 60_000);
  afterEach(cleanup);
  beforeEach(() => {
    io.email = "a@b.c";
    io.perms = grantAll();
    io.permsLoading = false;
    io.prefs = { data: {}, isError: false, isLoading: false, fetchStatus: "idle" };
    io.refetch.mockReset();
    io.save.mockReset();
    io.save.mockResolvedValue({});
    io.pendingSaves = [];
    io.notify.mockReset();
  });

  it("chưa chọn lần nào: hiện bộ mặc định 2 hàng × 4 ô, đứng ngay SAU hai thẻ số liệu và trước lưới phân mục", () => {
    const { container } = renderLauncher();
    expect(tenO()).toEqual(MAC_DINH);
    const body = container.querySelector(".home-body");
    const con = Array.from(body?.children ?? []);
    const viTriDai = con.indexOf(dai());
    expect(viTriDai).toBe(con.findIndex((el) => el.classList.contains("hero")) + 1);
    expect(viTriDai).toBeLessThan(con.findIndex((el) => el.classList.contains("lsec")));
    // Đủ 8 ô thì không còn ô «Thêm».
    expect(screen.queryByRole("button", { name: "Thêm mục hay dùng" })).toBeNull();
  });

  it("nhân viên không có quyền nghiệp vụ vẫn mở và ghim được kho riêng", () => {
    io.perms = {};
    io.prefs.data = { home_favorites: ["personal-box"] };
    renderLauncher();
    const links = screen.getAllByRole("link", { name: "Lưu trữ" });
    expect(links.map(link => link.getAttribute("href"))).toEqual(["/luu-tru", "/luu-tru"]);
  });

  it("nick DEMO công khai không thấy kho riêng, kể cả đã ghim", () => {
    io.email = "demo.staff@username.ihomecrm.local";
    io.prefs.data = { home_favorites: ["personal-box"] };
    renderLauncher();
    expect(screen.queryByRole("link", { name: "Lưu trữ" })).toBeNull();
  });

  it("ô trên dải dẫn tới đúng trang như ô cùng tên ở lưới bên dưới", () => {
    renderLauncher();
    const trenDai = within(dai()).getByRole("link", { name: "Thu tiền" }).getAttribute("href");
    const moiNoi = screen.getAllByRole("link", { name: "Thu tiền" }).map((a) => a.getAttribute("href"));
    expect(moiNoi).toHaveLength(2);
    expect(new Set(moiNoi)).toEqual(new Set([trenDai]));
  });

  it("thiếu quyền một mục mặc định: mục đó không lộ ra, mục dự bị lấp chỗ", () => {
    io.perms = grantAll(["invoices"]);
    renderLauncher();
    expect(tenO()).not.toContain("Hoá đơn");
    expect(tenO()).toHaveLength(8);
    expect(tenO()).toContain("Thu chi");
    expect(tenO().filter(t => t === "Hôm nay")).toHaveLength(1);
  });

  it("đã lưu: đúng mục, đúng thứ tự; bỏ id lạ và mục mất quyền; còn chỗ thì có ô «Thêm»", () => {
    io.perms = grantAll(["invoices"]);
    io.prefs.data = { home_favorites: ["contracts", "ghost", "invoices", "my-day"] };
    renderLauncher();
    expect(tenO()).toEqual(["Hợp đồng", "Hôm nay"]);
    expect(screen.getByRole("button", { name: "Thêm mục hay dùng" })).toBeTruthy();
  });

  it("đã bỏ hết: dải không tự quay về mặc định, chỉ còn nút mời chọn", async () => {
    io.prefs.data = { home_favorites: [] };
    renderLauncher();
    expect(tenO()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Chọn mục hay dùng" }));
    expect(await choTam()).toBeTruthy();
    expect(screen.getByText(/Chưa chọn mục nào/)).toBeTruthy();
  });

  it("sửa rồi lưu: gửi đúng khoá và thứ tự mới, xong thì đóng tấm", async () => {
    const { container } = renderLauncher();
    const tam = await moTam();
    // Tấm nằm trong khung điện thoại để giữ màu và không tràn ra ngoài.
    expect(container.querySelector(".hl-app .fav-sheet")).not.toBeNull();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Thu tiền khỏi mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Thêm Sổ quỹ vào mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Đưa Sổ quỹ lên trước" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(io.save).toHaveBeenCalledTimes(1);
    expect(io.save).toHaveBeenCalledWith({
      key: "home_favorites",
      value: ["my-day", "invoices", "meters", "contracts", "rooms", "customers", "funds", "cashbook"],
    });
  });

  it("đủ 8 mục: khoá mọi nút «Thêm» và nói rõ lý do; bỏ một mục thì mở lại", async () => {
    renderLauncher();
    const tam = await moTam();
    const nutThem = () => within(tam).getAllByRole("button", { name: /^Thêm .+ vào mục hay dùng$/ }) as HTMLButtonElement[];
    expect(nutThem().length).toBeGreaterThan(0);
    expect(nutThem().every((b) => b.disabled)).toBe(true);
    expect(within(tam).getByText(/Đã đủ 8 mục/).closest('[role="status"]')).not.toBeNull();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Hôm nay khỏi mục hay dùng" }));
    expect(nutThem().every((b) => !b.disabled)).toBe(true);
    expect(within(tam).queryByText(/Đã đủ 8 mục/)).toBeNull();
    expect(within(tam).getByText("Đã chọn 7 trên 8 mục")).toBeTruthy();
  });

  it("mục đầu không lên được nữa, mục cuối không xuống được nữa", async () => {
    renderLauncher();
    const tam = await moTam();
    expect((within(tam).getByRole("button", { name: "Đưa Hôm nay lên trước" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(tam).getByRole("button", { name: "Đưa Thu chi xuống sau" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(tam).getByRole("button", { name: "Đưa Hôm nay xuống sau" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("máy chủ không nhận: báo ngay trong tấm, tấm không đóng, bản nháp còn nguyên", async () => {
    io.save.mockRejectedValue(new Error("mất mạng"));
    renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Thu tiền khỏi mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Lưu" }));
    expect((await within(tam).findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Mục hay dùng" })).toBeTruthy();
    expect(within(tam).queryByRole("button", { name: "Bỏ Thu tiền khỏi mục hay dùng" })).toBeNull();
    expect(within(tam).getByText("Đã chọn 7 trên 8 mục")).toBeTruthy();
  });

  it("không đổi gì mà bấm Lưu: đóng tấm, không ghi lên máy chủ", async () => {
    renderLauncher();
    fireEvent.click(within(await moTam()).getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(io.save).not.toHaveBeenCalled();
  });

  it("«Về mặc định» đưa bản nháp về bộ mặc định theo quyền rồi mới lưu", async () => {
    io.prefs.data = { home_favorites: ["contracts"] };
    renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Về mặc định" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(io.save).toHaveBeenCalledTimes(1));
    expect(io.save).toHaveBeenCalledWith({
      key: "home_favorites",
      value: ["my-day", "thu-tien", "invoices", "meters", "contracts", "rooms", "customers", "cashbook"],
    });
  });

  it("đóng tấm không lưu: không ghi gì, dải giữ nguyên", async () => {
    renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Thu tiền khỏi mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Đóng, không lưu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(io.save).not.toHaveBeenCalled();
    expect(tenO()).toEqual(MAC_DINH);
  });

  it("lưu lúc có mục đã chọn đang bị ẩn theo quyền: KHÔNG xoá mục ẩn, chỉ bỏ mục người dùng vừa bỏ", async () => {
    io.perms = grantAll(["invoices"]);
    io.prefs.data = { home_favorites: ["contracts", "o-ban-moi", "invoices", "my-day"] };
    renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Hôm nay khỏi mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(io.save).toHaveBeenCalledTimes(1));
    expect(io.save).toHaveBeenCalledWith({
      key: "home_favorites",
      value: ["contracts", "o-ban-moi", "invoices"],
    });
  });

  it("đang lưu mà mất mạng: nói rõ đang chờ mạng, tấm VẪN đóng được, đóng rồi dải còn nhắc chưa lưu", async () => {
    io.pendingSaves = [true];
    renderLauncher();
    const tam = await moTam();
    expect(within(tam).getByText(/Đang mất mạng nên chưa lưu được/)).toBeTruthy();
    expect((within(tam).getByRole("button", { name: "Đang lưu…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(tam).getByRole("button", { name: "Đóng" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(dai()).getByText(/Lựa chọn mới chưa lưu được vì đang mất mạng/)).toBeTruthy();
  });

  it("lưu hỏng SAU khi đã đóng tấm: báo bằng thông báo nổi vì tấm không còn để báo tại chỗ", async () => {
    let hong: (reason: Error) => void = () => undefined;
    io.save.mockImplementation(() => new Promise((_resolve, reject) => { hong = reject; }));
    const view = renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Thu tiền khỏi mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Lưu" }));
    // Lệnh lưu đang chạy: kho lệnh báo một lệnh dang dở, nút đóng mang tên «Đóng».
    io.pendingSaves = [false];
    view.rerender(cay());
    fireEvent.click(within(tam).getByRole("button", { name: "Đóng" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(io.notify).not.toHaveBeenCalled();
    io.pendingSaves = [];
    await act(async () => { hong(new Error("mất mạng")); });
    expect(io.notify).toHaveBeenCalledTimes(1);
    expect(io.notify.mock.calls[0]?.[1]).toBe("Chưa lưu được mục hay dùng");
  });

  it("lưu xong SAU khi đã đóng rồi mở lại tấm: không đóng nhầm tấm đang mở", async () => {
    let xong: (value: unknown) => void = () => undefined;
    io.save.mockImplementation(() => new Promise((resolve) => { xong = resolve; }));
    const view = renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Bỏ Thu tiền khỏi mục hay dùng" }));
    fireEvent.click(within(tam).getByRole("button", { name: "Lưu" }));
    io.pendingSaves = [false];
    view.rerender(cay());
    fireEvent.click(within(tam).getByRole("button", { name: "Đóng" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await moTam();
    await act(async () => { xong({}); });
    expect(screen.getByRole("dialog", { name: "Mục hay dùng" })).toBeTruthy();
    expect(io.notify).not.toHaveBeenCalled();
  });

  it("đóng tấm: tiêu điểm về lại nút vừa mở tấm, không rơi về đầu trang", async () => {
    renderLauncher();
    const tam = await moTam();
    fireEvent.click(within(tam).getByRole("button", { name: "Đóng, không lưu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sửa mục hay dùng" })));
  });

  it("tấm chọn không bày mục người dùng không được xem", async () => {
    io.perms = grantAll(["invoices"]);
    renderLauncher();
    const tam = await moTam();
    expect(within(tam).queryByText("Hoá đơn")).toBeNull();
    expect(within(tam).getByRole("button", { name: "Bỏ Thu chi khỏi mục hay dùng" })).toBeTruthy();
  });

  it("mạng rớt trước khi đọc xong lựa chọn: nói rõ đang tạm hiện bộ mặc định, KHÔNG cho sửa đè", () => {
    io.prefs = { data: undefined, isError: false, isLoading: false, fetchStatus: "paused" };
    renderLauncher();
    expect(tenO()).toEqual(MAC_DINH);
    expect(within(dai()).getByRole("status").textContent).toMatch(/Tạm hiện bộ mặc định/);
    expect(screen.queryByRole("button", { name: "Sửa mục hay dùng" })).toBeNull();
  });

  it("chưa đọc được lựa chọn: vẫn có bộ mặc định để bấm, báo lỗi kèm Thử lại, KHÔNG cho sửa đè", () => {
    io.prefs = { data: undefined, isError: true, isLoading: false, fetchStatus: "idle" };
    renderLauncher();
    expect(tenO()).toEqual(MAC_DINH);
    expect(within(dai()).getByRole("alert").textContent).toMatch(/Chưa tải được mục bạn đã chọn/);
    expect(screen.queryByRole("button", { name: "Sửa mục hay dùng" })).toBeNull();
    fireEvent.click(within(dai()).getByRole("button", { name: "Thử lại" }));
    expect(io.refetch).toHaveBeenCalledTimes(1);
  });

  it("đang nạp quyền hoặc lựa chọn: chưa vẽ ô nào trên dải (không nháy mặc định rồi đổi)", () => {
    io.prefs = { data: undefined, isError: false, isLoading: true, fetchStatus: "fetching" };
    const first = renderLauncher();
    expect(screen.queryByRole("region", { name: "Mục hay dùng" })).toBeNull();
    expect(first.container.querySelectorAll(".fav .sk-tile")).toHaveLength(8);
    first.unmount();
    io.prefs = { data: {}, isError: false, isLoading: false, fetchStatus: "idle" };
    io.permsLoading = true;
    const second = renderLauncher();
    expect(screen.queryByRole("region", { name: "Mục hay dùng" })).toBeNull();
    expect(second.container.querySelectorAll(".fav .sk-tile")).toHaveLength(8);
  });
});
