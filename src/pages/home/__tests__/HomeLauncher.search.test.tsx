// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import type { HomeSearchGroup, useHomeSearch } from "@/hooks/useHomeSearch";

// Ô «Tìm phòng, khách, hoá đơn…» của trang chủ di động: ô nhập thật + bảng kết quả + trạng thái
// trong lịch sử điều hướng. Dữ liệu (useHomeSearch) là giả — luật dữ liệu có test riêng ở hooks/__tests__.
const io = vi.hoisted(() => ({
  perms: {} as Record<string, unknown>,
  permsLoading: false,
  search: (_text: string, _query: string): unknown => null,
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "u1", email: "a@b.c" } }) }));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => ({ data: { full_name: "Nguyễn Văn A" } }) }));
vi.mock("@/hooks/useDashboard", () => ({ useDashboardStats: () => ({ data: undefined }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: io.perms, isLoading: io.permsLoading }) }));
vi.mock("@/hooks/useIsCompanyOwner", () => ({ useIsCompanyOwner: () => ({ data: false }) }));
vi.mock("@/hooks/useIsAdmin", () => ({ useIsSuperAdmin: () => ({ data: false, isError: false, isLoading: false, isPending: false }) }));
vi.mock("@/hooks/usePrefetchHeavyPages", () => ({ usePrefetchHeavyPages: () => undefined }));
vi.mock("@/lib/prefetchIntent", () => ({ prefetchOnIntent: vi.fn() }));
vi.mock("@/lib/appSplash", () => ({ hideAppSplash: vi.fn() }));
vi.mock("@/components/pwa/InstallHint", () => ({ default: () => null }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("@/hooks/useNotifications", () => ({ useUnreadNotificationsCount: () => ({ data: 0 }) }));
vi.mock("@/hooks/useHomeSearch", () => ({ useHomeSearch: (text: string, query: string) => io.search(text, query) }));

vi.mock("@/hooks/useUiPreferences", () => ({
  useUiPreferences: () => ({ data: {}, isError: false, isLoading: false, refetch: vi.fn() }),
  useSetUiPreference: () => ({ mutateAsync: vi.fn() }),
  usePendingUiPreferenceSaves: () => [],
}));

import HomeLauncher from "@/pages/home/HomeLauncher";

type HomeSearchResult = ReturnType<typeof useHomeSearch>;
const ALL = { rooms: { view: true }, customers: { view: true }, invoices: { view: true } };

function group<Row>(over: Partial<HomeSearchGroup<Row>> = {}): HomeSearchGroup<Row> {
  return { allowed: true, status: "idle", rows: [], total: 0, retry: () => undefined, ...over };
}

function result(over: Partial<HomeSearchResult> = {}): HomeSearchResult {
  return {
    permissionsLoading: false,
    permissionsError: false,
    retryPermissions: () => undefined,
    rooms: group(),
    customers: group(),
    invoices: group(),
    ...over,
  };
}

// Dòng dữ liệu chỉ mang các trường mà bảng kết quả đọc.
const ROOM_ROW = { id: "r1", name: "101", building: { id: "b1", name: "Toà A", code: "A" } };
const CUSTOMER_ROW = {
  id: "c1",
  full_name: "Trần Thị B",
  phone: "0901234567",
  status_v2: "RENTING",
  current_building_name: "44TL",
  current_room_name: "101",
};
const INVOICE_ROW = {
  id: "i1",
  invoice_number: "INV-2611-00042",
  status: "OVERDUE",
  billing_month: "2026-11",
  total_amount: 4_400_000,
  building: { id: "b1", name: "44TL" },
  room: { id: "r1", name: "101" },
  contract: { id: "k1", contract_number: null, contract_customers: [{ id: "cc1", is_representative: true, customer: { id: "c1", full_name: "Trần Thị B", phone: null } }] },
};

const found = () =>
  result({
    rooms: group({ status: "ready", rows: [ROOM_ROW], total: 9 }),
    customers: group({ status: "ready", rows: [CUSTOMER_ROW], total: 1 }),
    invoices: group({ status: "ready", rows: [INVOICE_ROW], total: 1 }),
  } as unknown as Partial<HomeSearchResult>);

const Probe = () => {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="url">{location.pathname + location.search}</span>
      <span data-testid="state">{JSON.stringify(location.state)}</span>
      <button type="button" onClick={() => navigate(-1)}>probe-back</button>
    </>
  );
};

type Entry = string | { pathname: string; search?: string; state?: unknown };

/** Mục cuối của `entries` là mục đang đứng; các mục trước là lịch sử phía sau nó. */
const renderAt = (...entries: Entry[]) =>
  render(
    <MemoryRouter initialEntries={entries.length > 0 ? entries : ["/"]} initialIndex={Math.max(0, entries.length - 1)}>
      <Probe />
      <Routes>
        <Route path="/" element={<HomeLauncher />} />
        <Route path="*" element={<p>trang đích</p>} />
      </Routes>
    </MemoryRouter>,
  );

const url = () => screen.getByTestId("url").textContent;
const box = () => screen.getByRole("searchbox", { name: "Tìm phòng, khách, hoá đơn" }) as HTMLInputElement;
const body = (container: HTMLElement) => container.querySelector(".home-body") as HTMLElement;

const typeIn = (value: string) => {
  act(() => box().focus());
  fireEvent.change(box(), { target: { value } });
};

describe("HomeLauncher — tìm kiếm trên điện thoại", () => {
  afterEach(cleanup);
  beforeEach(() => {
    io.perms = ALL;
    io.permsLoading = false;
    io.search = (text) => text.trim() === "" ? result() : found();
  });

  it("chạm và gõ 101 giữ focus, mở đúng phòng và quay lại được mà không ghi từ khoá lên URL", async () => {
    const { container } = renderAt({ pathname: "/", search: "?from=app", state: { original: true } });
    const input = box();
    expect(input.placeholder).toBe("Tìm phòng, khách, hoá đơn…");
    typeIn("101");
    const room = await screen.findByRole("link", { name: "Toà A - 101" }, { timeout: 5000 });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("101");
    expect(body(container).hidden).toBe(true);
    expect(url()).toBe("/?from=app");
    expect(room.getAttribute("href")).toBe("/apartments/r1");
    expect(container.querySelector(".hs-row")).toBe(room);
    expect(screen.getByRole("link", { name: /0901234567/ }).getAttribute("href")).toBe("/customers/c1");
    expect(screen.getByRole("link", { name: /Quá hạn/ }).getAttribute("href")).toBe("/invoices/i1");
    fireEvent.click(room);
    expect(url()).toBe("/apartments/r1");
    fireEvent.click(screen.getByText("probe-back"));
    await waitFor(() => expect(box().value).toBe("101"));
    expect(screen.getByTestId("state").textContent).toContain('"original":true');
    expect(url()).toBe("/?from=app");
    fireEvent.click(screen.getByText("probe-back"));
    expect(body(container).hidden).toBe(false);
    expect(box().value).toBe("");
    expect(url()).toBe("/?from=app");
  });

  it.each(["Hùng", "hung", "Minh Hung"])("gõ %s ưu tiên nhóm Khách và giữ thứ tự khớp từ máy chủ", async (term) => {
    const rows = ["Lê Minh Hùng", "Trần Hùng Vũ"].map((full_name, n) => ({
      ...CUSTOMER_ROW, id: "name-" + n, full_name,
    }));
    io.search = () => ({ ...found(), customers: group({ status: "ready", rows, total: 8 }) }) as HomeSearchResult;
    renderAt();
    typeIn(term);
    const first = await screen.findByRole("link", { name: /Lê Minh Hùng/ });
    const links = screen.getAllByRole("link").filter(link => link.closest(".hs-panel"));
    expect(links[0]).toBe(first);
    expect(links[1].getAttribute("href")).toBe("/customers/name-1");
    expect(links[2].getAttribute("href")).toBe("/apartments/r1");
    expect(screen.getByText(/Còn 6 khách khác/)).toBeTruthy();
    fireEvent.click(first);
    expect(url()).toBe("/customers/name-0");
    fireEvent.click(screen.getByText("probe-back"));
    await waitFor(() => expect(box().value).toBe(term));
  });

  it("bấm xoá vẫn gõ tiếp được, Escape đóng và trả lại mục Hay dùng", async () => {
    const { container } = renderAt();
    typeIn("lan");
    fireEvent.click(screen.getByRole("button", { name: "Xoá chữ đang tìm" }));
    expect(box().value).toBe("");
    expect(document.activeElement).toBe(box());
    expect(await screen.findByText("Gõ để tìm phòng, khách và hoá đơn")).toBeTruthy();
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(body(container).hidden).toBe(false);
    expect(screen.getByRole("region", { name: "Mục hay dùng" })).toBeTruthy();
  });

  it("Huỷ hai lần liền chỉ trở về trang chủ, lần mở tiếp theo không còn từ khoá cũ", async () => {
    const { container } = renderAt("/before", "/");
    typeIn("101");
    const cancel = screen.getByRole("button", { name: "Huỷ" });
    act(() => { cancel.click(); cancel.click(); });
    expect(url()).toBe("/");
    expect(body(container).hidden).toBe(false);
    act(() => box().focus());
    expect(box().value).toBe("");
    expect(await screen.findByText("Gõ để tìm phòng, khách và hoá đơn")).toBeTruthy();
  });

  it("gõ mã hoá đơn hiện đúng mã và Enter hạ bàn phím, giữ kết quả", async () => {
    renderAt();
    typeIn("INV-2611");
    expect(await screen.findByText(/INV-2611-00042/)).toBeTruthy();
    fireEvent.submit(screen.getByRole("search"));
    expect(document.activeElement).not.toBe(box());
    expect(box().value).toBe("INV-2611");
    expect(screen.getByRole("link", { name: /Quá hạn/ })).toBeTruthy();
  });

  it("một nhóm hỏng: hiện lỗi có nút «Thử lại», nhóm khác vẫn hiện, không báo «không tìm thấy»", async () => {
    const retry = vi.fn();
    io.search = () =>
      result({
        rooms: group({ status: "ready", rows: [ROOM_ROW], total: 1 }),
        customers: group({ status: "error", retry }),
        invoices: group({ status: "loading" }),
      } as unknown as Partial<HomeSearchResult>);
    renderAt(); typeIn("lan");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Chưa tải được danh sách khách.");
    fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: /Toà A - 101/ })).toBeTruthy();
    expect(screen.queryByText(/Không tìm thấy/)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Đang tìm…");
  });

  it("mọi nhóm đều hỏng: chỉ có lỗi, tuyệt đối không có câu «không tìm thấy»", async () => {
    io.search = () =>
      result({
        rooms: group({ status: "error" }),
        customers: group({ status: "error" }),
        invoices: group({ status: "error" }),
      });
    renderAt(); typeIn("lan");
    expect(await screen.findAllByRole("alert")).toHaveLength(3);
    expect(screen.queryByText(/Không tìm thấy/)).toBeNull();
  });

  it("không có kết quả: nêu đúng nhóm đã tìm và nhóm chưa tìm tới", async () => {
    io.search = () => result({ rooms: group({ status: "ready" }) });
    renderAt(); typeIn("12");
    expect(await screen.findByText("Không tìm thấy phòng nào khớp «12».")).toBeTruthy();
    expect(screen.getByText("Chưa tìm khách và hoá đơn với chuỗi này.")).toBeTruthy();
  });

  it("chuỗi chưa đủ để tìm nhóm nào: nói là CHƯA tìm, không nói «không tìm thấy»", async () => {
    io.search = () => result({ rooms: group({ allowed: false }) });
    renderAt(); typeIn("9");
    expect(await screen.findByText("Chưa tìm khách và hoá đơn với «9». Gõ thêm chữ hoặc số.")).toBeTruthy();
    expect(screen.queryByText(/Không tìm thấy/)).toBeNull();
  });

  it("bảng quyền hỏng: báo lỗi có nút thử lại thay vì kết quả rỗng", async () => {
    const retryPermissions = vi.fn();
    io.search = () =>
      result({
        permissionsError: true,
        retryPermissions,
        rooms: group({ allowed: false }),
        customers: group({ allowed: false }),
        invoices: group({ allowed: false }),
      });
    renderAt(); typeIn("lan");
    expect((await screen.findByRole("alert")).textContent).toContain("Chưa tải được quyền của bạn");
    fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(retryPermissions).toHaveBeenCalledTimes(1);
  });

  it("không vào được trang nào trong ba trang đích: ẩn ô tìm; đang chờ bảng quyền thì vẫn hiện", () => {
    io.perms = { notifications: { view: true } };
    const first = renderAt();
    expect(screen.queryByRole("searchbox")).toBeNull();
    first.unmount();

    io.perms = { customers: { view: true } };
    const second = renderAt();
    expect(box()).toBeTruthy();
    second.unmount();

    io.perms = {};
    io.permsLoading = true;
    renderAt();
    expect(box()).toBeTruthy();
  });
});
