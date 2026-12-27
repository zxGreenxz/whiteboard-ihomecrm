// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CameraAlertSettingsPage, type CameraAlertPageController } from "@/components/network-center/camera-alerts/CameraAlertSettingsPage";
import { cameraAlertQueryKey, useCameraAlertDeliveries } from "@/hooks/network-center/useCameraAlerts";
import * as alertForm from "@/lib/network-center/cameraAlertForm";
import type {
  CameraAlertDelivery, CameraAlertRepository, CameraAlertSettingsView,
} from "@/lib/network-center/cameraContracts";
import { DEMO_CAMERA_ALERT_TYPES } from "@/lib/network-center/cameraDemo";
import { networkCenterQueryKeys } from "@/lib/network-center/queryKeys";
import { subscribeNetworkCenterRealtime } from "@/lib/network-center/realtimeSync";
import { NETWORK_CENTER_REFRESH_MS, NETWORK_CENTER_REFRESH_OFFSET_MS } from "@/lib/network-center/refreshPolicy";
import { NetworkCenterRepositoryError } from "@/lib/network-center/supabaseRepository";

// Không bao giờ gọi Supabase thật (worktree có .env trỏ production).
vi.mock("@/lib/realtime/subscribeResilient", () => ({ subscribeResilient: () => () => undefined }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn(async () => ({ data: null, error: { code: "TEST", message: "blocked" } })) } }));

const org = "a0000000-0000-4000-8000-000000000001";
const building = "b0000000-0000-4000-8000-000000000001";
const account = "c0000000-0000-4000-8000-0000000000a1";
const otherAccount = "c0000000-0000-4000-8000-0000000000a2";
const group = "c0000000-0000-4000-8000-0000000000b1";
const newGroup = "c0000000-0000-4000-8000-0000000000b2";

function settingsView(overrides: Partial<CameraAlertSettingsView> = {}, settings: Partial<CameraAlertSettingsView["settings"]> = {}): CameraAlertSettingsView {
  return {
    organizationId: org, exists: true, canEdit: true,
    settings: {
      enabled: true, mode: "SHADOW", zaloAccountId: account, zaloConversationId: group,
      types: structuredClone(DEMO_CAMERA_ALERT_TYPES), nightStart: "22:00", nightEnd: "07:00", digestAt: "08:00",
      dailyZaloCap: 6, pushEnabled: false, liveSince: null, updatedBy: null, updatedAt: "2026-11-24T03:00:00Z", version: 3,
      ...settings,
    },
    zalo: {
      account: { id: account, name: "Nick Văn phòng", kind: "personal", status: "connected" },
      conversation: { id: group, name: "Nhóm kỹ thuật", threadType: "group", accountId: account },
      warning: null,
    },
    today: { date: "2026-11-25", zaloSent: 2, shadowWouldSend: 5, cap: 6 },
    defaults: structuredClone(DEMO_CAMERA_ALERT_TYPES),
    ...overrides,
  };
}

function delivery(overrides: Partial<CameraAlertDelivery> = {}): CameraAlertDelivery {
  return {
    id: "d1000000-0000-4000-8000-000000000001", createdAt: "2026-11-25T01:00:00Z", kind: "OPENED", channel: "ZALO",
    status: "SHADOW", storedStatus: "SHADOW", shadow: true, reason: "WOULD_QUEUE",
    body: "⚠ TOÀ A: Kênh 3 \"Hầm 2\" mất hình 15 phút (từ 07:50).\nXem: CRM › Trung tâm mạng › Camera",
    buildingIds: [building], recipients: null, pendingRelease: false, releasedAt: null, sentAt: null,
    zaloJobId: null, jobStatus: null, jobError: null, ...overrides,
  };
}

type Mocked = { [K in keyof CameraAlertRepository]: ReturnType<typeof vi.fn<CameraAlertRepository[K]>> };
function repositoryMock(view = settingsView()): Mocked {
  return {
    getSettings: vi.fn<CameraAlertRepository["getSettings"]>(async () => structuredClone(view)),
    saveSettings: vi.fn<CameraAlertRepository["saveSettings"]>(async (_org, version, patch) => {
      const next = settingsView({}, { ...view.settings, version: version + 1 });
      if (patch.dailyZaloCap !== undefined) next.settings.dailyZaloCap = patch.dailyZaloCap;
      if (patch.mode) next.settings.mode = patch.mode;
      return next;
    }),
    listZaloGroups: vi.fn<CameraAlertRepository["listZaloGroups"]>(async (_org, search) => ({
      items: [
        { id: group, name: "Nhóm kỹ thuật", accountId: account, accountName: "Nick Văn phòng", lastMessageAt: "2026-11-24T10:00:00Z" },
        { id: newGroup, name: "Web nội bộ", accountId: account, accountName: "Nick Văn phòng", lastMessageAt: null },
        { id: "c0000000-0000-4000-8000-0000000000b3", name: "Nhóm khác nick", accountId: otherAccount, accountName: "Nick Kho", lastMessageAt: null },
      ].filter((item) => !search || item.name.toLowerCase().includes(search.toLowerCase())),
    })),
    setChannelMute: vi.fn<CameraAlertRepository["setChannelMute"]>(),
    clearChannelMute: vi.fn<CameraAlertRepository["clearChannelMute"]>(),
    listBuildingMutes: vi.fn<CameraAlertRepository["listBuildingMutes"]>(),
    listDeliveries: vi.fn<CameraAlertRepository["listDeliveries"]>(async () => ({ items: [delivery()], hasMore: false })),
    sendTest: vi.fn<CameraAlertRepository["sendTest"]>(async () => ({ deliveryId: "d1000000-0000-4000-8000-000000000009", status: "QUEUED", reason: null })),
    listIncidents: vi.fn<CameraAlertRepository["listIncidents"]>(),
    acknowledgeIncident: vi.fn<CameraAlertRepository["acknowledgeIncident"]>(),
  };
}

const controller: CameraAlertPageController = {
  actor: { id: "user-a", label: "Người kiểm thử" } as CameraAlertPageController["actor"],
  canView: true, mode: "production", isDemo: false,
  physicalBuildings: [{ id: building, name: "Toà A", organizationId: org }],
};

let client: QueryClient;
function Wrapper({ children }: PropsWithChildren) {
  return <MemoryRouter><QueryClientProvider client={client}>{children}</QueryClientProvider></MemoryRouter>;
}
function renderPage(repository: Mocked | undefined, overrides: Partial<CameraAlertPageController> = {}) {
  return render(
    <CameraAlertSettingsPage controller={{ ...controller, ...overrides }} organizationId={org} organizationName="Công ty DEMO" repository={repository as CameraAlertRepository | undefined} />,
    { wrapper: Wrapper },
  );
}
const typeRow = (label: string) => screen.getByRole("group", { name: label });
const openSelect = (combobox: HTMLElement) => fireEvent.keyDown(combobox, { key: "ArrowDown" });
const pickOption = (name: string) => fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" });
const retryButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Thử lại" });
const testButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Gửi tin thử" });
const transientError = () => new NetworkCenterRepositoryError("x", { code: "57014" });
const denied = () => new NetworkCenterRepositoryError("x", { code: "42501" });
const settingsKey = [...cameraAlertQueryKey({ actorId: controller.actor.id, organizationId: org, mode: controller.mode }), "settings"];
function changedDestination(): CameraAlertSettingsView {
  return settingsView({ zalo: {
    ...settingsView().zalo,
    conversation: { id: newGroup, name: "Web nội bộ", threadType: "group", accountId: account },
  } }, { version: 4, zaloConversationId: newGroup });
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 60_000 } } });
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function startRefresh(actorId = controller.actor.id) {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-25T02:00:00Z") + NETWORK_CENTER_REFRESH_OFFSET_MS);
  return subscribeNetworkCenterRealtime({
    actorId,
    queryClient: client,
    getContext: () => ({
      selectedBuildingId: "",
      fleetKey: networkCenterQueryKeys.fleet(actorId, [org]),
      organizationIdOf: () => org,
    }),
  });
}
const advance = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

describe("Cảnh báo camera theo lịch của Trung tâm mạng", () => {
  it("chưa lưu cài đặt thì báo chuông mặc định và cảnh báo trước khi lưu lần đầu ở chế độ tắt", async () => {
    const repository = repositoryMock(settingsView({
      exists: false, zalo: { account: null, conversation: null, warning: "NOT_CONFIGURED" },
    }, { enabled: false, version: 0, zaloAccountId: null, zaloConversationId: null }));
    renderPage(repository);
    expect(await screen.findByText("Chuông CRM mặc định")).toBeTruthy();
    expect(screen.getByText(/Mặc định không gửi Zalo/)).toBeTruthy();
    expect(screen.getByText(/Nếu lưu khi tắt hoặc chạy thử/)).toBeTruthy();
    expect(screen.getByText(/Cảnh báo router không gửi qua Zalo/)).toBeTruthy();
    expect(screen.queryByText("Đang tắt")).toBeNull();
    fireEvent.change(screen.getByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    expect(screen.getByText(/Lưu thay đổi này sẽ ngừng chuông camera mặc định/)).toBeTruthy();
    expect(repository.saveSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText("Đang tắt")).toBeTruthy();
    expect(repository.saveSettings).toHaveBeenCalledWith(org, 0, { dailyZaloCap: 5 });
    expect(repository.sendTest).not.toHaveBeenCalled();
    expect(screen.queryByText("Chuông CRM mặc định")).toBeNull();
    expect(screen.getByText(/Router được giám sát có chuông CRM riêng/)).toBeTruthy();
  });

  it("cấu hình chạy thử không nhận chuông camera mặc định", async () => {
    renderPage(repositoryMock());
    const status = await screen.findByText("Trạng thái hiện tại", { exact: false });
    expect(status.textContent).toContain("Chạy thử (không gửi)");
    expect(screen.queryByText("Chuông CRM mặc định")).toBeNull();
    expect(screen.getByText(/Router được giám sát có chuông CRM riêng/)).toBeTruthy();
  });

  it("mỗi 30 phút cập nhật lượt gửi và nhật ký một lần, giữ bản nháp khi nhóm nhận đã đổi", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    const input = await screen.findByLabelText<HTMLInputElement>("Ngưỡng (phút): Kênh camera mất hình");
    await screen.findByText("Chạy thử");
    fireEvent.change(input, { target: { value: "19" } });
    const stop = startRefresh();
    const next = changedDestination();
    next.today.zaloSent = 4;
    repository.getSettings.mockResolvedValue(next);
    repository.listDeliveries.mockResolvedValue({ items: [delivery({ body: "Tin mới ở mốc kế tiếp" })], hasMore: false });
    await advance(NETWORK_CENTER_REFRESH_MS - 1);
    expect(repository.getSettings).toHaveBeenCalledTimes(1);
    expect(repository.listDeliveries).toHaveBeenCalledTimes(1);
    await advance(50);
    expect(repository.getSettings).toHaveBeenCalledTimes(2);
    expect(repository.listDeliveries).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Hôm nay đã gửi/).textContent).toContain("4/6");
    expect(screen.getByText("Tin mới ở mốc kế tiếp")).toBeTruthy();
    expect(screen.getByText(/Có người vừa sửa cài đặt này/)).toBeTruthy();
    expect(screen.getByText("Nhóm kỹ thuật")).toBeTruthy();
    expect(screen.getByLabelText("Ngưỡng (phút): Kênh camera mất hình")).toBe(input);
    expect(input.value).toBe("19");
    expect(testButton().disabled).toBe(true);
    expect(repository.listZaloGroups).not.toHaveBeenCalled();
    expect(repository.sendTest).not.toHaveBeenCalled();
    stop();
  });

  it("nhật ký đã mở nhiều trang chỉ đọc lại một lần và bỏ các tin đã mất quyền", async () => {
    const repository = repositoryMock();
    const first = Array.from({ length: 50 }, (_, i) => delivery({ id: String(i), body: `Tin ${i}` }));
    repository.listDeliveries.mockResolvedValueOnce({ items: first, hasMore: true })
      .mockResolvedValueOnce({ items: [delivery({ body: "Tin cũ của tòa trước" })], hasMore: false });
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: "Xem tin cũ hơn" }));
    await screen.findByText("Tin cũ của tòa trước");
    const stop = startRefresh();
    repository.listDeliveries.mockResolvedValue({
      items: [...first, delivery({ body: "Tin mới được phép xem" })], hasMore: true,
    });
    await advance(NETWORK_CENTER_REFRESH_MS + 50);
    expect(repository.listDeliveries).toHaveBeenCalledTimes(3);
    expect(repository.listDeliveries).toHaveBeenLastCalledWith(org,
      { status: undefined, limit: 51, before: undefined }, expect.any(AbortSignal));
    expect(screen.queryByText("Tin cũ của tòa trước")).toBeNull();
    expect(screen.getByText("Tin mới được phép xem")).toBeTruthy();
    repository.listDeliveries.mockResolvedValueOnce({ items: [delivery({ id: "older", body: "Tin kế" })], hasMore: false });
    fireEvent.click(screen.getByRole("button", { name: "Xem tin cũ hơn" }));
    await advance(50);
    expect(screen.getByText("Tin kế")).toBeTruthy();
    expect(repository.listDeliveries).toHaveBeenCalledTimes(4);
    stop();
  });

  it("nhật ký dài vẫn chỉ làm mới tối đa 200 tin trong một yêu cầu", async () => {
    const repository = repositoryMock();
    const scope = { actorId: controller.actor.id, organizationId: org, mode: controller.mode, canView: true };
    const { result } = renderHook(() => {
      const { data, hasNextPage } = useCameraAlertDeliveries(scope, null, repository);
      return { data, hasNextPage };
    }, { wrapper: Wrapper });
    await waitFor(() => expect(result.current.data?.pages[0].items).toHaveLength(1));
    const stop = startRefresh();
    const key = [...cameraAlertQueryKey(scope), "deliveries", "ALL"];
    const pages = Array.from({ length: 5 }, (_, index) => ({
      items: Array.from({ length: 50 }, (_, i) => delivery({ id: `tin-${index}-${i}` })), hasMore: true,
    }));
    client.setQueryData(key, {
      pages,
      pageParams: pages.map((_, i) => i ? { createdAt: pages[i - 1].items[49].createdAt, id: pages[i - 1].items[49].id } : undefined),
    });
    await advance(50);
    expect(result.current.data?.pages).toHaveLength(5);
    repository.listDeliveries.mockResolvedValue({ items: pages.slice(0, 4).flatMap(page => page.items), hasMore: true });
    await advance(NETWORK_CENTER_REFRESH_MS + 50);
    expect(repository.listDeliveries).toHaveBeenCalledTimes(2);
    expect(repository.listDeliveries).toHaveBeenLastCalledWith(org,
      { status: undefined, limit: 200, before: undefined }, expect.any(AbortSignal));
    expect(result.current.data?.pages).toHaveLength(1);
    expect(result.current.data?.pages[0].items).toHaveLength(200);
    expect(result.current.hasNextPage).toBe(true);
    stop();
  });

  it("đổi tài khoản bỏ quyền sửa và dữ liệu cũ, lịch của tài khoản trước không đọc hộ", async () => {
    const repository = repositoryMock();
    const view = renderPage(repository);
    await screen.findByText("Chạy thử");
    const stop = startRefresh();
    const other = { ...controller, actor: { ...controller.actor, id: "user-b" } };
    repository.getSettings.mockResolvedValue(settingsView({ canEdit: false }));
    repository.listDeliveries.mockRejectedValue(denied());
    view.rerender(<CameraAlertSettingsPage controller={other} organizationId={org} repository={repository} />);
    await advance(50);
    await advance(50);
    expect(document.body.textContent).not.toContain("Hầm 2");
    expect(screen.getByLabelText<HTMLInputElement>("Tối đa tin Zalo mỗi ngày").disabled).toBe(true);
    await advance(NETWORK_CENTER_REFRESH_MS);
    expect(repository.getSettings).toHaveBeenCalledTimes(2);
    stop();
    const stopOther = startRefresh(other.actor.id);
    await advance(NETWORK_CENTER_REFRESH_MS + 50);
    expect(repository.getSettings).toHaveBeenCalledTimes(3);
    expect(repository.listDeliveries).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Bạn không có quyền xem nhật ký gửi/)).toBeTruthy();
    repository.listDeliveries.mockResolvedValueOnce({ items: [delivery({ body: "Tin của tài khoản mới" })], hasMore: false });
    fireEvent.click(retryButton());
    await advance(50);
    expect(screen.getByText("Tin của tài khoản mới")).toBeTruthy();
    stopOther();
  });
});

describe("Cài đặt cảnh báo camera — quyền", () => {
  it("đổi tài khoản cùng công ty không mang theo bản nháp hay quyền sửa", async () => {
    const repository = repositoryMock();
    const view = renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    repository.getSettings.mockResolvedValue(settingsView({ canEdit: false }, { dailyZaloCap: 12 }));
    view.rerender(<CameraAlertSettingsPage controller={{
      ...controller, actor: { ...controller.actor, id: "user-b" },
    }} organizationId={org} repository={repository} />);
    const input = await screen.findByLabelText<HTMLInputElement>("Tối đa tin Zalo mỗi ngày");
    expect(input.value).toBe("12");
    expect(input.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Lưu cài đặt" })).toBeNull();
    expect(repository.saveSettings).not.toHaveBeenCalled();
  });

  it("thu quyền sửa khi hộp xác nhận đang mở thì đóng hộp và khóa ngay", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("radio", { name: /Gửi thật/ }));
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    await screen.findByRole("alertdialog");
    repository.getSettings.mockResolvedValue(settingsView({ canEdit: false }));
    await client.invalidateQueries({ queryKey: ["network-center"] });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>("Tối đa tin Zalo mỗi ngày").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /Lưu cài đặt/ })).toBeNull();
    expect(repository.saveSettings).not.toHaveBeenCalled();
  });

  it("nhật ký bị thu quyền khi đang xem nguyên văn thì bỏ ngay dữ liệu đã lưu", async () => {
    const repository = repositoryMock();
    repository.listDeliveries.mockResolvedValueOnce({ items: [delivery()], hasMore: true });
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: /Xem nguyên văn/ }));
    await screen.findByRole("dialog");
    repository.listDeliveries.mockRejectedValueOnce(denied()).mockRejectedValueOnce(transientError());
    await client.invalidateQueries({ queryKey: ["network-center"] });
    await screen.findByText(/Bạn không có quyền xem nhật ký gửi/);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.textContent).not.toContain("Hầm 2");
    expect(document.querySelector(".nc-delivery-list")).toBeNull();
    fireEvent.click(retryButton());
    await screen.findByText(/Chưa tải .*nhật ký.* được/);
    expect(document.body.textContent).not.toContain("Hầm 2");
    expect(screen.queryByRole("button", { name: "Xem tin cũ hơn" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Lọc nhật ký theo trạng thái" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(retryButton());
    await screen.findByRole("button", { name: /Xem nguyên văn/ });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("danh sách nhóm bị từ chối thì không thể dùng nhóm từ bộ nhớ đệm", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: /Đổi nhóm/ }));
    const picker = await screen.findByRole("dialog");
    await within(picker).findByRole("radio", { name: /Nhóm kỹ thuật/ });
    repository.listZaloGroups.mockRejectedValueOnce(denied()).mockRejectedValueOnce(transientError());
    await client.invalidateQueries({ queryKey: ["network-center"] });
    await within(picker).findByRole("alert");
    expect(picker.textContent).not.toContain("Nhóm kỹ thuật");
    expect(within(picker).getByRole("button", { name: "Dùng nhóm này" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(retryButton());
    await within(picker).findByText(/Chưa tải danh sách nhóm Zalo được/);
    expect(picker.textContent).not.toContain("Nhóm kỹ thuật");
    expect(within(picker).getByRole("button", { name: "Dùng nhóm này" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(retryButton());
    await within(picker).findByRole("radio", { name: /Nhóm kỹ thuật/ });
    expect(within(picker).getByRole("button", { name: "Dùng nhóm này" }).hasAttribute("disabled")).toBe(false);
    expect(repository.saveSettings).not.toHaveBeenCalled();
  });

  it("thu quyền khi tìm nhóm rồi mở lại hộp chọn không hiện nhóm từ lần đọc trước", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: /Đổi nhóm/ }));
    const picker = await screen.findByRole("dialog");
    await within(picker).findByRole("radio", { name: /Nhóm kỹ thuật/ });
    repository.listZaloGroups.mockRejectedValueOnce(denied()).mockRejectedValueOnce(transientError());
    fireEvent.change(within(picker).getByLabelText("Tìm nhóm theo tên"), { target: { value: "web" } });
    await within(picker).findByRole("alert");
    fireEvent.click(within(picker).getByRole("button", { name: "Huỷ" }));
    fireEvent.click(screen.getByRole("button", { name: /Đổi nhóm/ }));
    const reopened = await screen.findByRole("dialog");
    expect(reopened.textContent).not.toContain("Nhóm kỹ thuật");
    await within(reopened).findByText(/Chưa tải danh sách nhóm Zalo được/);
    expect(within(reopened).getByRole("button", { name: "Dùng nhóm này" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(retryButton());
    await within(reopened).findByRole("radio", { name: /Nhóm kỹ thuật/ });
  });

  it("người chỉ xem thấy cài đặt nhưng mọi ô bị khoá, không có nút lưu và không đọc danh sách nhóm Zalo", async () => {
    const repository = repositoryMock(settingsView({ canEdit: false }));
    renderPage(repository);
    expect(await screen.findByText(/Chỉ chủ công ty hoặc superadmin sửa được/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Bật cảnh báo camera cho cả công ty" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("radio", { name: /Gửi thật/ }).hasAttribute("disabled")).toBe(true);
    expect(within(typeRow("Kênh camera mất hình")).getByLabelText("Ngưỡng (phút): Kênh camera mất hình").hasAttribute("disabled")).toBe(true);
    expect(screen.getByLabelText("Tối đa tin Zalo mỗi ngày").hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Đổi nhóm/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Gửi tin thử/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: /Lưu cài đặt/ })).toBeNull();
    expect(repository.listZaloGroups).not.toHaveBeenCalled();
    // Nhật ký vẫn đọc được.
    expect(await screen.findByText("Chạy thử")).toBeTruthy();
  });

  it("máy chủ từ chối quyền xem ⇒ câu giải thích, không dựng form", async () => {
    const repository = repositoryMock();
    repository.getSettings.mockRejectedValue(new NetworkCenterRepositoryError("x", { code: "42501" }));
    renderPage(repository);
    expect(await screen.findByText(/Bạn chưa có quyền xem cài đặt cảnh báo camera/)).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Cài đặt cảnh báo camera" })).toBeNull();
  });

  it("phiên hết hạn nói đúng là phiên hết hạn, không nói là thiếu quyền", async () => {
    const repository = repositoryMock();
    repository.getSettings.mockRejectedValue(new NetworkCenterRepositoryError("x", { code: "PGRST301" }));
    renderPage(repository);
    expect(await screen.findByText("Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.")).toBeTruthy();
    expect(screen.queryByText(/chưa có quyền/)).toBeNull();
  });

  it("bộ cảnh báo chưa triển khai ⇒ câu tiếng Việt và nút thử lại", async () => {
    const repository = repositoryMock();
    repository.getSettings.mockRejectedValueOnce(new NetworkCenterRepositoryError("Bộ cảnh báo camera chưa được triển khai trên hệ thống này.", { code: "PGRST202" }));
    renderPage(repository);
    expect(await screen.findByText("Bộ cảnh báo camera chưa được triển khai trên hệ thống này.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(await screen.findByRole("form", { name: "Cài đặt cảnh báo camera" })).toBeTruthy();
  });
});

describe("Cài đặt cảnh báo camera — lưu", () => {
  it("đổi trần tin không dựng lại các menu cách báo, bật tắt từng loại vẫn cập nhật ngay", async () => {
    const options = vi.spyOn(alertForm, "deliveryOptionsFor");
    try {
      renderPage(repositoryMock());
      const cap = await screen.findByLabelText("Tối đa tin Zalo mỗi ngày");
      const row = within(typeRow("Kênh camera mất hình"));
      const menu = row.getByRole("combobox");
      const toggle = row.getByRole("switch");
      expect(options).toHaveBeenCalledWith("CAMERA_CHANNEL_LOST");
      expect(menu.hasAttribute("disabled")).toBe(false);
      options.mockClear();
      fireEvent.change(cap, { target: { value: "9" } });
      expect(screen.getByText("Có thay đổi chưa lưu.")).toBeTruthy();
      expect(options).not.toHaveBeenCalled();
      fireEvent.click(toggle);
      expect(menu.hasAttribute("disabled")).toBe(true);
      expect(new Set(options.mock.calls.map(([code]) => code))).toEqual(new Set(["CAMERA_CHANNEL_LOST"]));
      fireEvent.click(screen.getByRole("button", { name: "Bỏ thay đổi" }));
      expect(menu.hasAttribute("disabled")).toBe(false);
      expect((cap as HTMLInputElement).value).toBe("6");
    } finally {
      options.mockRestore();
    }
  });

  it("đổi ngưỡng theo phút và trần tin ⇒ gửi đúng khoá đổi, ngưỡng đổi sang giây", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    const minutes = await screen.findByLabelText("Ngưỡng (phút): Kênh camera mất hình");
    expect((minutes as HTMLInputElement).value).toBe("15");
    fireEvent.change(minutes, { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "4" } });
    openSelect(within(typeRow("Đầu ghi trả lời lạ")).getByRole("combobox", { name: "Cách báo: Đầu ghi trả lời lạ" }));
    pickOption("Chỉ bản tin sáng");
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    await waitFor(() => expect(repository.saveSettings).toHaveBeenCalledTimes(1));
    expect(repository.saveSettings).toHaveBeenCalledWith(org, 3, {
      dailyZaloCap: 4,
      types: { CAMERA_CHANNEL_LOST: { threshold_seconds: 1200 }, CAMERA_RECORDER_UNKNOWN: { delivery: "DIGEST" } },
    });
    expect(await screen.findByText(/Đã lưu cài đặt lúc/)).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText("Tối đa tin Zalo mỗi ngày") as HTMLInputElement).value).toBe("4"));
  });

  it("chặn giá trị ngoài cận ngay trên form, không gọi máy chủ", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Ngưỡng (phút): Không gọi tới được đầu ghi"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Số lần rớt: Kênh chập chờn"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Ngưỡng (phút): Ổ cứng đầu ghi báo lỗi"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "21" } });
    fireEvent.change(screen.getByLabelText("Giờ đêm kết thúc (gửi tin dồn)"), { target: { value: "22:00" } });
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText("Từ 1 đến 1440 phút (24 giờ).")).toBeTruthy();
    expect(screen.getByText("Từ 2 đến 200 lần.")).toBeTruthy();
    expect(screen.getByText("Tối đa 20 tin mỗi ngày.")).toBeTruthy();
    expect(screen.getByText("Giờ kết thúc đêm phải khác giờ bắt đầu.")).toBeTruthy();
    // Ổ lỗi nhận 0 = báo ngay: không có lỗi ở dòng đó.
    expect(within(typeRow("Ổ cứng đầu ghi báo lỗi")).queryByText(/phút\./)).toBeNull();
    expect(repository.saveSettings).not.toHaveBeenCalled();
  });

  it("xung đột phiên bản ⇒ “Có người vừa sửa”, bấm Tải lại thì lấy bản mới", async () => {
    const repository = repositoryMock();
    repository.saveSettings.mockRejectedValueOnce(new NetworkCenterRepositoryError("Cài đặt cảnh báo camera vừa được người khác thay đổi. Tải lại rồi lưu lại.", { code: "PT409" }));
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText(/Có người vừa sửa cài đặt này/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("PT409");
    expect(testButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Bỏ thay đổi" }));
    expect(testButton().disabled).toBe(true);
    repository.getSettings.mockResolvedValue(settingsView({}, { version: 4, dailyZaloCap: 9 }));
    fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
    await waitFor(() => expect((screen.getByLabelText("Tối đa tin Zalo mỗi ngày") as HTMLInputElement).value).toBe("9"));
    expect(screen.queryByText(/Có người vừa sửa cài đặt này/)).toBeNull();
    expect(testButton().disabled).toBe(false);
  });

  it("lần nạp lại chạy nền lỗi thì GIỮ form và phần đang sửa, báo tại chỗ", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    repository.getSettings.mockRejectedValue(new NetworkCenterRepositoryError("x", { code: "57014" }));
    await client.invalidateQueries({ queryKey: ["network-center"] });
    expect(await screen.findByText(/Chưa tải lại được cài đặt mới nhất/)).toBeTruthy();
    expect((screen.getByLabelText("Tối đa tin Zalo mỗi ngày") as HTMLInputElement).value).toBe("5");
    expect(screen.getByRole("form", { name: "Cài đặt cảnh báo camera" })).toBeTruthy();
    expect(testButton().disabled).toBe(true);
  });

  it("lần nạp nền bị từ chối quyền ⇒ bỏ form cũ, nói đúng là không có quyền xem", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    repository.getSettings.mockRejectedValueOnce(denied()).mockRejectedValueOnce(transientError());
    await client.invalidateQueries({ queryKey: ["network-center"] });
    expect(await screen.findByText(/Bạn chưa có quyền xem cài đặt cảnh báo camera/)).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Cài đặt cảnh báo camera" })).toBeNull();
    expect(screen.queryByText("Chỉ chủ công ty hoặc superadmin sửa được.")).toBeNull();
    fireEvent.click(retryButton());
    await screen.findByText(/Chưa tải cài đặt cảnh báo camera được/);
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByRole("button", { name: "Gửi tin thử" })).toBeNull();
    expect(document.body.textContent).not.toContain("Nhóm kỹ thuật");
    repository.getSettings.mockResolvedValue(changedDestination());
    fireEvent.click(retryButton());
    await screen.findByText("Web nội bộ");
    expect(screen.queryByText(/Có người vừa sửa cài đặt này/)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Tối đa tin Zalo mỗi ngày").value).toBe("6");
  });

  it("phản hồi lưu đến sau khi mất quyền không mở lại cài đặt", async () => {
    const repository = repositoryMock();
    let finishSave!: (view: CameraAlertSettingsView) => void;
    repository.saveSettings.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu cài đặt" }));
    await waitFor(() => expect(repository.saveSettings).toHaveBeenCalledOnce());
    repository.getSettings.mockRejectedValue(denied());
    await client.invalidateQueries({ queryKey: settingsKey });
    await screen.findByText(/Bạn chưa có quyền xem cài đặt cảnh báo camera/);
    await act(async () => finishSave(settingsView({}, { version: 4, dailyZaloCap: 5 })));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(client.getQueryState(settingsKey)?.status).toBe("error");
    expect(screen.queryByRole("form")).toBeNull();
    expect(repository.getSettings).toHaveBeenCalledTimes(2);
  });

  it("có bản mới trên máy chủ khi đang sửa ⇒ giữ phần đang sửa và mời Tải lại; form sạch thì tự nhận bản mới", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    repository.getSettings.mockResolvedValue(settingsView({}, { version: 4, dailyZaloCap: 9 }));
    await client.invalidateQueries({ queryKey: ["network-center"] });
    expect(await screen.findByText(/Có người vừa sửa cài đặt này/)).toBeTruthy();
    expect((screen.getByLabelText("Tối đa tin Zalo mỗi ngày") as HTMLInputElement).value).toBe("5");
    fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
    await waitFor(() => expect((screen.getByLabelText("Tối đa tin Zalo mỗi ngày") as HTMLInputElement).value).toBe("9"));
    expect(screen.queryByText(/Có người vừa sửa cài đặt này/)).toBeNull();
    // Form sạch: bản mới vào thẳng, không cần bấm gì.
    repository.getSettings.mockResolvedValue(settingsView({}, { version: 5, dailyZaloCap: 11 }));
    await client.invalidateQueries({ queryKey: ["network-center"] });
    await waitFor(() => expect((screen.getByLabelText("Tối đa tin Zalo mỗi ngày") as HTMLInputElement).value).toBe("11"));
    expect(screen.queryByText(/Có người vừa sửa cài đặt này/)).toBeNull();
  });

  it("lỗi dữ liệu kỹ thuật từ máy chủ không lộ tên trường", async () => {
    const repository = repositoryMock();
    repository.saveSettings.mockRejectedValueOnce(new NetworkCenterRepositoryError("Giá trị cài đặt không hợp lệ: types.CAMERA_CHANNEL_LOST.threshold_seconds", { code: "22023" }));
    repository.saveSettings.mockRejectedValueOnce(new NetworkCenterRepositoryError("Nhóm Zalo không thuộc nick đã chọn của công ty", { code: "22023" }));
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText("Giá trị chưa hợp lệ. Kiểm tra lại các ô đã nhập.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/CAMERA_|threshold_seconds/);
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText("Nhóm Zalo không thuộc nick đã chọn của công ty")).toBeTruthy();
  });

  it("chuyển sang Gửi thật phải xác nhận, hộp xác nhận nói rõ sẽ gửi tin hiện trạng vào nhóm", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("radio", { name: /Gửi thật/ }));
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    const confirm = await screen.findByRole("alertdialog", { name: "Bật gửi thật?" });
    expect(confirm.textContent).toContain("MỘT tin “Hiện trạng camera lúc bật cảnh báo”");
    expect(confirm.textContent).toContain("“Nhóm kỹ thuật”");
    fireEvent.click(within(confirm).getByRole("button", { name: "Huỷ" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(repository.saveSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Bật gửi thật và lưu" }));
    await waitFor(() => expect(repository.saveSettings).toHaveBeenCalledWith(org, 3, { mode: "LIVE" }));
  });

  it("nick mất kết nối ⇒ hộp xác nhận nói rõ và không cho bật gửi thật", async () => {
    const repository = repositoryMock(settingsView({ zalo: { ...settingsView().zalo, warning: "ACCOUNT_DISCONNECTED" } }));
    renderPage(repository);
    fireEvent.click(await screen.findByRole("radio", { name: /Gửi thật/ }));
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    const confirm = await screen.findByRole("alertdialog", { name: "Bật gửi thật?" });
    expect(confirm.textContent).toContain("chưa bật gửi thật được");
    expect(within(confirm).getByRole("button", { name: "Bật gửi thật và lưu" }).hasAttribute("disabled")).toBe(true);
    expect(repository.saveSettings).not.toHaveBeenCalled();
  });

  it("Gửi thật khi chưa chọn nhóm ⇒ báo ngay trên form, không mở hộp xác nhận", async () => {
    const view = settingsView({ zalo: { account: null, conversation: null, warning: "NOT_CONFIGURED" } }, { zaloAccountId: null, zaloConversationId: null });
    const repository = repositoryMock(view);
    renderPage(repository);
    expect(await screen.findByText(/Chưa chọn nhóm Zalo nhận cảnh báo/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Gửi thật/ }));
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText("Chọn nhóm Zalo trước khi chuyển sang gửi thật.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(repository.saveSettings).not.toHaveBeenCalled();
  });
});

describe("Cài đặt cảnh báo camera — nơi nhận Zalo", () => {
  it("kiểm tra nơi nhận ngay trước khi gửi thử kể cả khi trang chưa nhận sự kiện đổi nhóm", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    await screen.findByText("Nhóm kỹ thuật");
    repository.getSettings.mockResolvedValue(changedDestination());
    fireEvent.click(testButton());
    await screen.findByText("Web nội bộ");
    expect(repository.sendTest).not.toHaveBeenCalled();
    expect(await screen.findByText(/Chưa gửi tin thử/)).toBeTruthy();
    expect(repository.getSettings).toHaveBeenCalledTimes(2);
    fireEvent.click(testButton());
    await waitFor(() => expect(repository.sendTest).toHaveBeenCalledExactlyOnceWith(org));
  });

  it("không dùng đích cũ khi máy chủ không xác nhận được quyền ngay trước khi gửi thử", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    await screen.findByText("Nhóm kỹ thuật");
    repository.getSettings.mockRejectedValue(denied());
    fireEvent.click(testButton());
    await screen.findByText(/Bạn chưa có quyền xem cài đặt cảnh báo/);
    expect(repository.sendTest).not.toHaveBeenCalled();
    expect(repository.getSettings).toHaveBeenCalledTimes(2);
  });

  it("đang sửa ngưỡng thì máy chủ đổi nhóm ⇒ không gửi thử cho tới khi tải đúng nhóm", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    const threshold = await screen.findByLabelText<HTMLInputElement>("Ngưỡng (phút): Kênh camera mất hình");
    fireEvent.change(threshold, { target: { value: "19" } });
    expect(testButton().disabled).toBe(false);
    repository.getSettings.mockResolvedValue(changedDestination());
    await client.invalidateQueries({ queryKey: ["network-center"] });
    await screen.findByText(/Có người vừa sửa cài đặt này/);
    expect(threshold.value).toBe("19");
    expect(screen.getByText("Nhóm kỹ thuật")).toBeTruthy();
    expect(testButton().disabled).toBe(true);
    fireEvent.click(testButton());
    expect(repository.sendTest).not.toHaveBeenCalled();
    repository.getSettings.mockRejectedValueOnce(transientError());
    fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
    await screen.findByText(/Chưa tải lại được cài đặt mới nhất/);
    expect(threshold.value).toBe("19");
    expect(testButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
    await screen.findByText("Web nội bộ");
    await waitFor(() => expect(testButton().disabled).toBe(false));
    fireEvent.click(testButton());
    await waitFor(() => expect(repository.sendTest).toHaveBeenCalledExactlyOnceWith(org));
  });

  it("đích vừa đổi trong bộ nhớ truy vấn trước khi vẽ lại nút ⇒ handler cũng chặn tin thử", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.change(await screen.findByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "8" } });
    const button = testButton();
    await act(async () => {
      client.setQueryData(settingsKey, changedDestination());
      fireEvent.click(button);
    });
    expect(repository.sendTest).not.toHaveBeenCalled();
    await screen.findByText(/Có người vừa sửa cài đặt này/);
    await screen.findByText(/Chưa xác minh được nhóm Zalo nhận tin thử/);
    expect(testButton().disabled).toBe(true);
  });

  it("không gửi thử nếu nhóm trả về không thuộc nick đã lưu dù chưa có cảnh báo", async () => {
    const view = settingsView();
    view.zalo.conversation!.accountId = otherAccount;
    const repository = repositoryMock(view);
    renderPage(repository);
    await screen.findByText("Nhóm kỹ thuật");
    expect(testButton().disabled).toBe(true);
    fireEvent.click(testButton());
    expect(repository.sendTest).not.toHaveBeenCalled();
  });

  it("chọn nick rồi chọn nhóm theo tên; tin thử khoá tới khi lưu", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: /Đổi nhóm/ }));
    const dialog = await screen.findByRole("dialog", { name: "Chọn nhóm Zalo nhận cảnh báo" });
    await within(dialog).findByRole("radio", { name: /Nhóm kỹ thuật/ });
    // Chỉ nhóm của nick đang chọn.
    expect(within(dialog).queryByRole("radio", { name: /Nhóm khác nick/ })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Tìm nhóm theo tên"), { target: { value: "web" } });
    await waitFor(() => expect(repository.listZaloGroups).toHaveBeenCalledWith(org, "web", 200, expect.any(AbortSignal)));
    await waitFor(() => expect(within(dialog).queryByRole("radio", { name: /Nhóm kỹ thuật/ })).toBeNull());
    fireEvent.click(within(dialog).getByRole("radio", { name: /Web nội bộ/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Dùng nhóm này" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Web nội bộ")).toBeTruthy();
    expect(screen.getByText(/Đã chọn nhóm mới/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Gửi tin thử/ }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    await waitFor(() => expect(repository.saveSettings).toHaveBeenCalledWith(org, 3, { zaloConversationId: newGroup }));
  });

  it("đổi sang nick khác thì gửi cả nick lẫn nhóm", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: /Đổi nhóm/ }));
    const dialog = await screen.findByRole("dialog", { name: "Chọn nhóm Zalo nhận cảnh báo" });
    openSelect(await within(dialog).findByRole("combobox", { name: "Nick Zalo gửi tin" }));
    pickOption("Nick Kho");
    fireEvent.click(await within(dialog).findByRole("radio", { name: /Nhóm khác nick/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Dùng nhóm này" }));
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    await waitFor(() => expect(repository.saveSettings).toHaveBeenCalledWith(org, 3, {
      zaloAccountId: otherAccount, zaloConversationId: "c0000000-0000-4000-8000-0000000000b3",
    }));
  });

  it.each([
    ["ACCOUNT_DISCONNECTED", /Nick Zalo “Nick Văn phòng” đang mất kết nối/],
    ["GROUP_MISSING", /Nhóm Zalo đã chọn không còn/],
  ] as const)("cảnh báo nơi nhận %s", async (warning, text) => {
    renderPage(repositoryMock(settingsView({ zalo: { ...settingsView().zalo, warning } })));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(testButton().disabled).toBe(true);
  });

  it("gửi tin thử và báo kết quả bằng lời; bấm lại trong 1 phút thì nói không gửi thêm", async () => {
    const repository = repositoryMock();
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: /Gửi tin thử/ }));
    expect(await screen.findByText(/Đã xếp hàng tin thử/)).toBeTruthy();
    expect(repository.sendTest).toHaveBeenCalledWith(org);
    repository.sendTest.mockResolvedValueOnce({ deliveryId: "d1000000-0000-4000-8000-000000000009", status: "QUEUED", reused: true });
    fireEvent.click(screen.getByRole("button", { name: /Gửi tin thử/ }));
    expect(await screen.findByText(/không gửi thêm/)).toBeTruthy();
    repository.sendTest.mockRejectedValueOnce(new NetworkCenterRepositoryError("x", { code: "42501" }));
    fireEvent.click(screen.getByRole("button", { name: /Gửi tin thử/ }));
    expect(await screen.findByText("Chỉ chủ công ty hoặc superadmin sửa được.")).toBeTruthy();
  });

  it("hiện số tin đã gửi hôm nay so với trần và số tin chạy thử", async () => {
    renderPage(repositoryMock());
    const today = await screen.findByText(/Hôm nay đã gửi/);
    expect(today.textContent).toContain("2/6");
    expect(today.textContent).toContain("lẽ ra gửi 5 tin");
  });
});

describe("Cài đặt cảnh báo camera — nhật ký gửi", () => {
  it("lỗi mạng khi tải thêm giữ trang đã đọc, thu quyền ở lần tải thêm kế tiếp thì không", async () => {
    const repository = repositoryMock();
    repository.listDeliveries.mockResolvedValueOnce({ items: [delivery()], hasMore: true })
      .mockRejectedValueOnce(transientError()).mockRejectedValueOnce(denied()).mockRejectedValueOnce(transientError());
    renderPage(repository);
    fireEvent.click(await screen.findByRole("button", { name: "Xem tin cũ hơn" }));
    await screen.findByText(/Chưa tải thêm nhật ký được/);
    expect(document.body.textContent).toContain("Hầm 2");
    fireEvent.click(screen.getByRole("button", { name: "Xem tin cũ hơn" }));
    await screen.findByText(/Bạn không có quyền xem nhật ký gửi/);
    expect(document.body.textContent).not.toContain("Hầm 2");
    fireEvent.click(retryButton());
    await screen.findByText(/Chưa tải nhật ký gửi được/);
    expect(document.body.textContent).not.toContain("Hầm 2");
    expect(repository.listDeliveries).toHaveBeenLastCalledWith(org, expect.objectContaining({ before: undefined }), expect.any(AbortSignal));
  });

  it("nhãn tiếng Việt cho trạng thái, xem nguyên văn, lọc và trang cũ hơn theo con trỏ", async () => {
    const repository = repositoryMock();
    repository.listDeliveries.mockImplementation(async (_org, query = {}) => {
      if (query.status === "FAILED") return { items: [delivery({ id: "d1000000-0000-4000-8000-000000000005", status: "FAILED", storedStatus: "QUEUED", shadow: false, reason: null, jobStatus: "failed", jobError: "SEND_TIMEOUT" })], hasMore: false };
      if (query.before) return { items: [delivery({ id: "d1000000-0000-4000-8000-000000000004", status: "DEFERRED", shadow: false, reason: "NIGHT", kind: "OPENED" })], hasMore: false };
      return {
        items: [
          delivery(),
          delivery({ id: "d1000000-0000-4000-8000-000000000002", status: "SUPPRESSED", shadow: false, reason: "REPEAT_24H" }),
          delivery({ id: "d1000000-0000-4000-8000-000000000003", kind: "DIGEST", channel: "IN_APP", status: "SENT", shadow: false, reason: null, recipients: 3, buildingIds: [] }),
        ],
        hasMore: true,
      };
    });
    renderPage(repository);
    const log = await screen.findByRole("list", { name: "Các tin đã ghi sổ" });
    await waitFor(() => expect(within(log).getAllByRole("listitem")).toHaveLength(3));
    expect(log.textContent).toContain("Chạy thử");
    expect(log.textContent).toContain("Lẽ ra gửi vào nhóm Zalo.");
    expect(log.textContent).toContain("Bỏ qua vì trùng 24 giờ");
    expect(log.textContent).toContain("Đã gửi");
    expect(log.textContent).toContain("Bản tin sáng · Chuông CRM");
    expect(log.textContent).toContain("Đã báo chuông cho 3 người.");
    expect(log.textContent).toContain("Toà: Toà A");
    expect(document.body.textContent).not.toMatch(/WOULD_QUEUE|REPEAT_24H|SHADOW|CAMERA_/);

    fireEvent.click(screen.getByRole("button", { name: "Xem tin cũ hơn" }));
    await waitFor(() => expect(within(log).getAllByRole("listitem")).toHaveLength(4));
    expect(repository.listDeliveries).toHaveBeenLastCalledWith(org, { status: undefined, limit: 50, before: { createdAt: "2026-11-25T01:00:00Z", id: "d1000000-0000-4000-8000-000000000003" } }, expect.any(AbortSignal));
    expect(log.textContent).toContain("Dồn bản tin");

    fireEvent.click(within(log).getAllByRole("button", { name: /Xem nguyên văn/ })[0]!);
    const message = await screen.findByRole("dialog");
    expect(within(message).getByLabelText("Nguyên văn tin").textContent).toBe("⚠ TOÀ A: Kênh 3 \"Hầm 2\" mất hình 15 phút (từ 07:50).\nXem: CRM › Trung tâm mạng › Camera");
    expect(message.textContent).toContain("25/11 08:00");
    fireEvent.click(within(message).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    openSelect(screen.getByRole("combobox", { name: "Lọc nhật ký theo trạng thái" }));
    pickOption("Lỗi gửi");
    await waitFor(() => expect(repository.listDeliveries).toHaveBeenLastCalledWith(org, { status: "FAILED", limit: 50, before: undefined }, expect.any(AbortSignal)));
    const failed = await within(await screen.findByRole("list", { name: "Các tin đã ghi sổ" })).findByText("Lỗi gửi");
    expect(failed.className).toContain("nc-status-bad");
    expect(screen.getByText("Máy gửi Zalo báo lỗi.")).toBeTruthy();
    // Mã lỗi của máy gửi không lên màn hình, kể cả trong hộp nguyên văn.
    fireEvent.click(within(screen.getByRole("list", { name: "Các tin đã ghi sổ" })).getByRole("button", { name: /Xem nguyên văn/ }));
    const failedDialog = await screen.findByRole("dialog");
    expect(failedDialog.textContent).toContain("Máy gửi Zalo báo lỗi.");
    expect(document.body.textContent).not.toContain("SEND_TIMEOUT");
  });

  it("nhật ký rỗng và lỗi đọc nói rõ, không trả rỗng che lỗi", async () => {
    const repository = repositoryMock();
    repository.listDeliveries.mockRejectedValueOnce(new NetworkCenterRepositoryError("x", { code: "57014" }));
    renderPage(repository);
    expect(await screen.findByText("Chưa tải nhật ký gửi được. Kiểm tra mạng rồi thử lại.")).toBeTruthy();
    expect(screen.queryByText("Chưa có tin nào trong 7 ngày qua.")).toBeNull();
    repository.listDeliveries.mockResolvedValue({ items: [], hasMore: false });
    fireEvent.click(within(screen.getByRole("region", { name: "Nhật ký gửi" })).getByRole("button", { name: "Thử lại" }));
    expect(await screen.findByText("Chưa có tin nào trong 7 ngày qua.")).toBeTruthy();
  });
});

describe("Cài đặt cảnh báo camera — DEMO", () => {
  it("chạy trên kho mô phỏng trong bộ nhớ: lưu được và nói rõ không gửi thật", async () => {
    renderPage(undefined, { mode: "demo", isDemo: true });
    expect(await screen.findByText(/Dữ liệu mô phỏng: lưu và gửi tin thử chỉ chạy trong bộ nhớ trình duyệt/)).toBeTruthy();
    expect(screen.getByText("Nhóm kỹ thuật DEMO")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Tối đa tin Zalo mỗi ngày"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: /Lưu cài đặt/ }));
    expect(await screen.findByText(/Đã lưu cài đặt lúc/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Gửi tin thử/ }));
    expect(await screen.findByText("Dữ liệu mô phỏng: không gửi tin thật.")).toBeTruthy();
  });
});
