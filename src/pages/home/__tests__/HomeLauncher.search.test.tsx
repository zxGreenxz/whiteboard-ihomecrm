// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import type { HomeSearchGroup, HomeSearchResult } from "@/hooks/useHomeSearch";

// Ô «Tìm phòng, khách, hoá đơn…» của trang chủ di động: ô nhập thật + bảng kết quả + trạng thái
// trên URL. Dữ liệu (useHomeSearch) là giả — luật dữ liệu có test riêng ở hooks/__tests__.
const io = vi.hoisted(() => ({
  perms: {} as Record<string, unknown>,
  permsLoading: false,
  search: (_text: string, _query: string): unknown => null,
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "u1", email: "a@b.c" } }) }));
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
vi.mock("@/hooks/useHomeSearch", () => ({ useHomeSearch: (text: string, query: string) => io.search(text, query) }));

import HomeLauncher from "@/pages/home/HomeLauncher";

const ALL = { rooms: { view: true }, customers: { view: true }, invoices: { view: true } };

function group<Row>(over: Partial<HomeSearchGroup<Row>> = {}): HomeSearchGroup<Row> {
  return { allowed: true, status: "idle", rows: [], total: 0, refreshing: false, retry: () => undefined, ...over };
}

function result(over: Partial<HomeSearchResult> = {}): HomeSearchResult {
  return {
    permissionsLoading: false,
    permissionsError: false,
    retryPermissions: () => undefined,
    rooms: group(),
    customers: group(),
    invoices: group(),
    sampleRoom: { roomName: "101", buildingName: "44TL" },
    ...over,
  };
}

// Dòng dữ liệu chỉ mang các trường mà bảng kết quả đọc.
const ROOM_ROW = {
  room: { id: "r1", name: "101", building: { id: "b1", name: "44TL", code: "44" } },
  tier: 0,
  status: "OCCUPIED",
  tenantName: "Trần Thị B",
  rentPrice: 3_800_000,
};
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

describe("HomeLauncher — ô tìm phòng, khách, hoá đơn", () => {
  afterEach(cleanup);
  beforeEach(() => {
    io.perms = ALL;
    io.permsLoading = false;
    io.search = (text) => (text.trim() === "" ? result() : found());
  });

  it("là ô nhập thật; chạm vào thì mở màn tìm, URL mang ?q=, thân trang chủ ẩn và hiện lời gợi ý", async () => {
    const { container } = renderAt();
    expect(url()).toBe("/");
    expect(body(container).hidden).toBe(false);
    expect(screen.queryByRole("button", { name: "Huỷ" })).toBeNull();

    fireEvent.focus(box());
    await waitFor(() => expect(url()).toBe("/?q="));
    expect(body(container).hidden).toBe(true);
    expect(screen.getByRole("button", { name: "Huỷ" })).toBeTruthy();
    expect(await screen.findByText("Gõ để tìm phòng, khách và hoá đơn")).toBeTruthy();
    // Ví dụ lấy từ phòng thật của công ty đang chọn.
    expect(screen.getByText(/«44TL 101»/)).toBeTruthy();
  });

  it("gõ chữ: ba nhóm kết quả dẫn đúng trang đích; ngừng gõ thì URL mang chuỗi đã gõ", async () => {
    renderAt();
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: "101" } });

    const room = await screen.findByRole("link", { name: /44TL - 101.*Đang thuê/ });
    expect(room.getAttribute("href")).toBe("/apartments?room=r1");
    expect(room.textContent).toContain("Trần Thị B · 3.8tr₫/tháng");
    expect(screen.getByText("Còn 8 phòng khác — gõ thêm số phòng hoặc tên toà để lọc")).toBeTruthy();

    const customer = screen.getByRole("link", { name: /Trần Thị B.*0901234567 · 44TL - 101/ });
    expect(customer.getAttribute("href")).toBe("/customers/c1");

    const invoice = screen.getByRole("link", { name: /Kỳ 11\/2026.*Quá hạn/ });
    expect(invoice.getAttribute("href")).toBe("/invoices/i1");
    expect(invoice.textContent).toContain("4.4tr₫");
    // Chuỗi gõ không nằm trong số hoá đơn ⇒ dòng phụ hiện tên khách.
    expect(invoice.textContent).toContain("Kỳ 11/2026 · Trần Thị B");

    await waitFor(() => expect(url()).toBe("/?q=101"), { timeout: 2000 });
  });

  it("gõ một phần số hoá đơn: dòng hoá đơn hiện số hoá đơn thay cho tên khách", async () => {
    renderAt("/?q=2611-00042");
    const invoice = await screen.findByRole("link", { name: /Kỳ 11\/2026/ });
    expect(invoice.textContent).toContain("Kỳ 11/2026 · INV-2611-00042");
  });

  it("«Huỷ» đóng màn tìm, xoá chữ và về đúng trang chủ", async () => {
    const { container } = renderAt();
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: "101" } });
    await waitFor(() => expect(url()).toBe("/?q=101"), { timeout: 2000 });

    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    await waitFor(() => expect(url()).toBe("/"));
    expect(box().value).toBe("");
    expect(body(container).hidden).toBe(false);
    expect(screen.queryByRole("link", { name: /44TL - 101/ })).toBeNull();
  });

  it("nút Back của máy (lùi lịch sử) đóng màn tìm chứ không rời trang chủ", async () => {
    const { container } = renderAt();
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: "101" } });
    await waitFor(() => expect(url()).toBe("/?q=101"), { timeout: 2000 });

    fireEvent.click(screen.getByRole("button", { name: "probe-back" }));
    await waitFor(() => expect(url()).toBe("/"));
    expect(box().value).toBe("");
    expect(body(container).hidden).toBe(false);

    // Mở lại được sau khi đóng bằng Back.
    fireEvent.focus(box());
    await waitFor(() => expect(url()).toBe("/?q="));
  });

  it("«Huỷ» bấm hai lần liền chỉ lùi MỘT bước: không rời trang chủ về trang trước đó", async () => {
    renderAt("/trang-truoc", "/");
    fireEvent.focus(box());
    await waitFor(() => expect(url()).toBe("/?q="));
    const cancel = screen.getByRole("button", { name: "Huỷ" });
    // Hai cú bấm trong cùng một nhịp, trước khi router kịp render vị trí mới.
    act(() => {
      cancel.click();
      cancel.click();
    });
    await waitFor(() => expect(url()).toBe("/"));
    expect(screen.queryByText("trang đích")).toBeNull();
    expect(box()).toBeTruthy();
  });

  it("mở và gõ không làm mất dữ liệu sẵn có trong state của mục lịch sử", async () => {
    renderAt({ pathname: "/", state: { tuDau: "thong-bao" } });
    fireEvent.focus(box());
    await waitFor(() => expect(url()).toBe("/?q="));
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "null")).toMatchObject({ tuDau: "thong-bao" });
    fireEvent.change(box(), { target: { value: "101" } });
    await waitFor(() => expect(url()).toBe("/?q=101"), { timeout: 2000 });
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "null")).toMatchObject({ tuDau: "thong-bao" });
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    await waitFor(() => expect(url()).toBe("/"));
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "null")).toEqual({ tuDau: "thong-bao" });
  });

  it("bấm kết quả ngay khi vừa gõ (chưa hết thời gian chờ): quay lại vẫn còn nguyên chuỗi và kết quả", async () => {
    renderAt();
    fireEvent.focus(box());
    // Đợi bảng kết quả nạp xong để cú gõ và cú bấm dưới đây liền nhau, không có nhịp chờ nào ở giữa.
    await screen.findByText("Gõ để tìm phòng, khách và hoá đơn");
    fireEvent.change(box(), { target: { value: "101" } });
    // Chuỗi CHƯA được chép lên URL (chưa hết 350 ms) — đúng tình huống cần kiểm.
    expect(url()).toBe("/?q=");
    fireEvent.click(screen.getByRole("link", { name: /44TL - 101.*Đang thuê/ }));
    await waitFor(() => expect(url()).toBe("/apartments?room=r1"));
    expect(screen.getByText("trang đích")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "probe-back" }));
    await waitFor(() => expect(url()).toBe("/?q=101"));
    expect(box().value).toBe("101");
    expect(await screen.findByRole("link", { name: /44TL - 101.*Đang thuê/ })).toBeTruthy();
  });

  it("mở thẳng /?q=… (tải lại trang): màn tìm mở sẵn; «Huỷ» về trang chủ dù không có gì để lùi", async () => {
    renderAt("/?q=lan");
    expect(box().value).toBe("lan");
    expect(await screen.findByRole("link", { name: /0901234567/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    await waitFor(() => expect(url()).toBe("/"));
    expect(box().value).toBe("");
  });

  it("nút xoá chữ: xoá chuỗi nhưng vẫn ở màn tìm; Escape thì đóng", async () => {
    renderAt("/?q=lan");
    fireEvent.click(screen.getByRole("button", { name: "Xoá chữ đang tìm" }));
    expect(box().value).toBe("");
    expect(await screen.findByText("Gõ để tìm phòng, khách và hoá đơn")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Xoá chữ đang tìm" })).toBeNull();
    await waitFor(() => expect(url()).toBe("/?q="), { timeout: 2000 });

    fireEvent.keyDown(box(), { key: "Escape" });
    await waitFor(() => expect(url()).toBe("/"));
  });

  it("một nhóm hỏng: hiện lỗi có nút «Thử lại», nhóm khác vẫn hiện, không báo «không tìm thấy»", async () => {
    const retry = vi.fn();
    io.search = () =>
      result({
        rooms: group({ status: "ready", rows: [ROOM_ROW], total: 1 }),
        customers: group({ status: "error", retry }),
        invoices: group({ status: "loading" }),
      } as unknown as Partial<HomeSearchResult>);
    renderAt("/?q=lan");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Chưa tải được danh sách khách.");
    fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: /44TL - 101/ })).toBeTruthy();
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
    renderAt("/?q=lan");
    expect(await screen.findAllByRole("alert")).toHaveLength(3);
    expect(screen.queryByText(/Không tìm thấy/)).toBeNull();
  });

  it("không có kết quả: nêu đúng nhóm đã tìm và nhóm chưa tìm tới", async () => {
    io.search = () => result({ rooms: group({ status: "ready" }) });
    renderAt("/?q=12");
    expect(await screen.findByText("Không tìm thấy phòng nào khớp «12».")).toBeTruthy();
    expect(screen.getByText("Chưa tìm khách và hoá đơn với chuỗi này.")).toBeTruthy();
  });

  it("chuỗi chưa đủ để tìm nhóm nào: nói là CHƯA tìm, không nói «không tìm thấy»", async () => {
    io.search = () => result({ rooms: group({ allowed: false }) });
    renderAt("/?q=9");
    expect(await screen.findByText("Chưa tìm khách và hoá đơn với «9». Gõ thêm chữ hoặc số.")).toBeTruthy();
    expect(screen.queryByText(/Không tìm thấy/)).toBeNull();
  });

  it("kết quả của chuỗi trước đang chờ làm mới: danh sách được đánh dấu bận cho trình đọc màn hình", async () => {
    io.search = () =>
      result({
        customers: group({ status: "ready", rows: [CUSTOMER_ROW], total: 1, refreshing: true }),
      } as unknown as Partial<HomeSearchResult>);
    renderAt("/?q=lan");
    const row = await screen.findByRole("link", { name: /0901234567/ });
    const list = row.closest("ul") as HTMLElement;
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(list.className).toContain("is-stale");
    expect(screen.getByRole("status").textContent).toBe("Đang tìm…");
  });

  it("đang chờ kết quả của chuỗi mới: không vội báo «không tìm thấy»", async () => {
    io.search = () =>
      result({
        rooms: group({ status: "ready" }),
        customers: group({ status: "ready", refreshing: true }),
        invoices: group({ status: "ready", refreshing: true }),
      });
    renderAt("/?q=lan");
    expect(await screen.findByText("Đang tìm…", { selector: ".hs-more" })).toBeTruthy();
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
    renderAt("/?q=lan");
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
