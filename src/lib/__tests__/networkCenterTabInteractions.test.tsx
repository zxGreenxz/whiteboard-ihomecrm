// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ConfigDiffDialog } from "@/components/network-center/ConfigDiffDialog";
import { NetworkActionDialog } from "@/components/network-center/NetworkActionDialog";
import { AuditTab } from "@/components/network-center/tabs/AuditTab";
import { ChangesTab } from "@/components/network-center/tabs/ChangesTab";
import { ClientsTab } from "@/components/network-center/tabs/ClientsTab";
import { IncidentsTab } from "@/components/network-center/tabs/IncidentsTab";
import { OverviewTab } from "@/components/network-center/tabs/OverviewTab";
import { SettingsTab } from "@/components/network-center/tabs/SettingsTab";
import { TopologyTab } from "@/components/network-center/tabs/TopologyTab";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { ConfigDiff, NetworkBuilding, NetworkJob } from "@/lib/network-center/contracts";
import { DemoNetworkCenterRepository } from "@/lib/network-center/demoRepository";
import type { NetworkActionIntent } from "@/lib/network-center/intentRegistry";

beforeAll(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(cleanup);

const repository = new DemoNetworkCenterRepository([{ id: "a", name: "Tòa A" }]);
const job = repository.executeAction("a", {
  type: "flush_dns_cache", fields: {}, reason: "Kiểm tra DNS",
}, { id: "tester", label: "Người kiểm tra" });
const site = repository.getBuilding("a")!;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const controller = (overrides: Record<string, unknown> = {}) => ({
  isDemo: false, canExecute: true, executeDisabledMessage: "", ...overrides,
} as unknown as NetworkCenterController);

function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, finish };
}

describe("Trung tâm mạng · danh sách và sơ đồ", () => {
  it("chỉ dựng một trang, giữ thứ tự, xem được toàn bộ và lùi trang khi danh sách thu ngắn", () => {
    const clients = Array.from({ length: 45 }, (_, i) => ({ ...site.clients[0], id: String(i), hostname: `Máy ${i + 1}` }));
    const draw = (rows: typeof clients) => <ClientsTab site={{ ...site, clients: rows }} isDemo={false} />;
    const { container, rerender } = render(draw(clients));
    const rows = () => container.querySelectorAll("tbody tr");
    const go = (name: string) => fireEvent.click(screen.getAllByRole("button", { name })[0]);
    expect(rows()).toHaveLength(20);
    go("Trang sau");
    expect(rows()[0].querySelector("th")?.textContent).toBe("Máy 21");
    go("Trang sau");
    expect(rows()).toHaveLength(5);
    rerender(draw(clients.slice(0, 22)));
    expect(rows()).toHaveLength(2);
    go("Trang trước");
    expect(rows()[0].querySelector("th")?.textContent).toBe("Máy 1");
    go("Xem tất cả");
    expect(rows()).toHaveLength(22);
    go("Chia trang");
    expect(rows()).toHaveLength(20);
  });

  it("không dựng trọn 100 nhật ký hoặc 500 giai đoạn khi vừa mở", () => {
    const jobs = Array.from({ length: 100 }, (_, i) => ({ ...job, id: String(i) }));
    const audit = Array.from({ length: 100 }, (_, i) => ({ ...site.audit[0], id: String(i) }));
    const { container, rerender } = render(<ChangesTab site={{ ...site, jobs }} />);
    expect(container.querySelectorAll(".nc-job-list > li")).toHaveLength(20);
    expect(container.querySelectorAll(".nc-stage-list > li")).toHaveLength(100);
    rerender(<AuditTab site={{ ...site, audit }} />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(20);
  });

  it("nạp, thử lại và về đầu độc lập cho từng loại, không báo mất kết nối khi thiếu uplink", () => {
    const firstPageAruba = vi.fn(async () => undefined);
    const firstPageH196a = vi.fn(async () => undefined);
    const loadMoreH196a = vi.fn(async () => undefined);
    const retryH196a = vi.fn(async () => undefined);
    const detail: NetworkBuilding = { ...site, interfaces: [], h196aTotal: 250, h196aNodes: [{
      id: "h1", name: "WiFi 101", status: "unknown", address: "—", bridgePort: null, healthReason: "",
      absentPolls: 0, lastSeenLabel: "Chưa đo",
    }] };
    const controls = { firstPageAruba, firstPageH196a, loadMoreH196a, retryH196a,
      isFirstPageAruba: false, isFirstPageH196a: false, hasNextH196aPage: true };
    const { rerender } = render(<TopologyTab site={detail} controller={controller(controls)} />);
    expect(screen.queryByText("DOWN")).toBeNull();
    expect(screen.getByText("Chưa đo được")).toBeTruthy();
    expect(screen.getByText(/H196A · Đang hiển thị 1 · Tổng 250/)).toBeTruthy();
    fireEvent.click(button("Về trang đầu Aruba"));
    fireEvent.click(button("Về trang đầu H196A"));
    fireEvent.click(button("Xem trang H196A tiếp theo"));
    expect(firstPageAruba).toHaveBeenCalledOnce();
    expect(firstPageH196a).toHaveBeenCalledOnce();
    expect(loadMoreH196a).toHaveBeenCalledOnce();
    rerender(<TopologyTab site={detail} controller={controller({ ...controls, h196aPageError: "Lỗi H196A" })} />);
    expect(screen.getByRole("alert").textContent).toBe("Lỗi H196A");
    fireEvent.click(button("Thử lại H196A"));
    expect(retryH196a).toHaveBeenCalledOnce();
  });

  it("tổng quan chỉ lấy số thiết bị, hiển thị lỗi hoạt động riêng và không kết luận nhật ký rỗng", () => {
    const refetch = vi.fn();
    const detail = { ...site, audit: [], get clients(): never { throw new Error("Không cần danh sách thiết bị"); } };
    const { rerender } = render(<OverviewTab site={detail} controller={controller({ tabQuery: { isLoading: true } })} />);
    expect(screen.getByRole("status").textContent).toContain("hoạt động gần đây");
    rerender(<OverviewTab site={detail} controller={controller({ tabQuery: { isError: true, error: new Error(), refetch } })} />);
    expect(screen.queryByText(/Chưa có hoạt động nào/)).toBeNull();
    fireEvent.click(button("Thử lại"));
    expect(refetch).toHaveBeenCalledOnce();
  });
});

describe("Trung tâm mạng · thay đổi trong khi đang thao tác", () => {
  it("giữ nháp cùng phiên bản, cảnh báo xung đột và chỉ dùng bản mới khi người dùng chọn", async () => {
    const updateSettings = vi.fn(async () => undefined);
    const draw = (version: number) => <SettingsTab site={{ ...site, settingsVersion: version, settings: {
      ...site.settings, pollingSeconds: version === 1 ? 60 : 120,
    } }} controller={controller({ updateSettings })} />;
    const { rerender } = render(draw(1));
    const input = screen.getByLabelText<HTMLInputElement>("Chu kỳ kiểm tra (giây)");
    fireEvent.change(input, { target: { value: "90" } });
    rerender(draw(1));
    expect(input.value).toBe("90");
    rerender(draw(2));
    expect(input.value).toBe("90");
    expect(button("Lưu cài đặt").disabled).toBe(true);
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.click(button("Bỏ nháp và xem bản mới"));
    expect(input.value).toBe("120");
    await act(async () => { fireEvent.click(button("Lưu cài đặt")); });
    expect(updateSettings).toHaveBeenCalledWith("a", expect.objectContaining({ pollingSeconds: 120 }), 2);
  });

  it("khoá mọi trường khi lưu, kể cả ngưỡng và hai công tắc, không gửi trùng", async () => {
    const request = pending<void>();
    const updateSettings = vi.fn(() => request.promise);
    render(<SettingsTab site={site} controller={controller({ updateSettings })} />);
    const save = button("Lưu cài đặt");
    fireEvent.click(save);
    fireEvent.click(save);
    expect(updateSettings).toHaveBeenCalledOnce();
    expect(screen.getByLabelText<HTMLSelectElement>("Ngưỡng cảnh báo").disabled).toBe(true);
    expect(screen.getAllByRole<HTMLButtonElement>("switch").every((toggle) => toggle.disabled)).toBe(true);
    await act(async () => request.finish());
    expect(save.disabled).toBe(false);
  });

  it("Esc đóng kết quả mô phỏng, không làm mất bản nháp hoặc ngắt lượt gửi", async () => {
    const request = pending<NetworkJob>();
    const execute = vi.fn(() => request.promise);
    const escape = () => fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    render(<NetworkActionDialog site={site} canExecute isDemo disabledReason="" onExecute={execute} />);
    fireEvent.click(button("Thao tác MikroTik"));
    const reason = screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác");
    fireEvent.change(reason, { target: { value: job.reason } });
    escape();
    expect(screen.getByLabelText("Lý do thao tác")).toBe(reason);
    expect(reason.value).toBe(job.reason);
    fireEvent.click(button("Kiểm tra và mô phỏng cục bộ"));
    escape();
    expect(button("Đang gửi…").disabled).toBe(true);
    await act(async () => request.finish(job));
    expect(screen.getByRole("dialog").textContent).toContain(job.result);
    escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("nhập thao tác tiếp theo xóa kết quả cũ và giữ lại nội dung khi nhấn Esc", async () => {
    render(<NetworkActionDialog site={site} canExecute isDemo disabledReason="" onExecute={async () => job} />);
    fireEvent.click(button("Thao tác MikroTik"));
    const reason = screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác");
    fireEvent.change(reason, { target: { value: job.reason } });
    await act(async () => { fireEvent.click(button("Kiểm tra và mô phỏng cục bộ")); });
    expect(screen.getByRole("dialog").textContent).toContain(job.result);
    fireEvent.change(reason, { target: { value: "Kiểm tra DNS lần tiếp theo" } });
    expect(screen.getByRole("dialog").textContent).not.toContain(job.result);
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("Kiểm tra DNS lần tiếp theo");
  });

  it("làm mới nền không đóng hộp, không thay nội dung MikroTik đang gõ", () => {
    const draw = (jobs: NetworkJob[]) => <NetworkActionDialog site={{ ...site, jobs }} canExecute disabledReason="" onExecute={vi.fn()} />;
    const { rerender } = render(draw([]));
    fireEvent.click(button("Thao tác MikroTik"));
    fireEvent.change(screen.getByLabelText("Lý do thao tác"), { target: { value: "Đang kiểm tra" } });
    rerender(draw([job]));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("Đang kiểm tra");
  });

  it("đóng đúng lần xếp hàng, khi mở theo dõi vẫn nhận trạng thái mà không gắn dấu thành công giả", () => {
    const intent: NetworkActionIntent = {
      id: "intent", commandId: job.id, semanticKey: "intent", status: "QUEUED", updatedAt: job.createdAt,
      target: { buildingId: "a", actorId: "tester", organizationId: "demo", deviceId: site.router.id!,
        actionType: job.action, parameters: {}, reason: job.reason },
    };
    const draw = (jobState: NetworkJob, current: NetworkActionIntent | null) => (
      <NetworkActionDialog site={{ ...site, jobs: [jobState] }} canExecute disabledReason="" persistedIntent={current} onExecute={vi.fn()} />
    );
    const waiting: NetworkJob = { ...job, status: "queued", stages: [{ ...job.stages[0], status: "pending" }] };
    const { rerender } = render(draw(job, null));
    fireEvent.click(button("Thao tác MikroTik"));
    rerender(draw(waiting, intent));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button("Thao tác MikroTik"));
    expect(button("Đang theo dõi yêu cầu hiện tại").disabled).toBe(true);
    expect(screen.getByRole("dialog").textContent).toContain("Đang chờ");
    expect(screen.getByRole("dialog").textContent).not.toContain("✓");
    rerender(draw({ ...waiting, status: "running" }, { ...intent, status: "RUNNING" }));
    expect(button("Đang theo dõi yêu cầu hiện tại").disabled).toBe(true);
    rerender(draw(job, null));
    expect(button("Kiểm tra và thực thi").disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Lý do thao tác"), { target: { value: "Lý do tiếp theo" } });
    rerender(draw({ ...job }, null));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("Lý do tiếp theo");
  });

  it.each(["success", "failed", "rolled_back"] as const)(
    "không dùng xác nhận cũ để gửi lệnh MikroTik mới khi lệnh trước đã %s",
    (status) => {
      const execute = vi.fn(async () => job);
      const waiting: NetworkJob = { ...job, action: "reboot_router", status: "queued", isStableIntent: true };
      const intent: NetworkActionIntent = {
        id: "intent", commandId: waiting.id, semanticKey: "intent", status: "QUEUED", updatedAt: waiting.createdAt,
        target: { buildingId: "a", actorId: "tester", organizationId: "demo", deviceId: site.router.id!,
          actionType: waiting.action, parameters: {}, reason: waiting.reason, confirmation: site.router.identity },
      };
      const draw = (current: NetworkActionIntent | null, command: NetworkJob) => (
        <NetworkActionDialog site={{ ...site, jobs: [command] }} canExecute disabledReason=""
          persistedIntent={current} onExecute={execute} />
      );
      const { rerender } = render(draw(intent, waiting));
      const following = status !== "success";
      if (following) {
        fireEvent.click(button("Thao tác MikroTik"));
        expect(button("Đang theo dõi yêu cầu hiện tại").disabled).toBe(true);
      }
      rerender(draw(null, { ...waiting, status, result: "Đã đối chiếu xong" }));
      if (!following) fireEvent.click(button("Thao tác MikroTik"));
      fireEvent.click(button("Kiểm tra và thực thi"));
      expect(execute).not.toHaveBeenCalled();
      expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("");
      if (following) {
        expect(screen.getByText("Đã đối chiếu xong")).toBeTruthy();
        expect(screen.getByLabelText<HTMLInputElement>(/Gõ chính xác/).value).toBe("");
        fireEvent.change(screen.getByLabelText("Lý do thao tác"), { target: { value: "Lý do hoàn toàn mới" } });
        fireEvent.click(button("Kiểm tra và thực thi"));
        expect(execute).not.toHaveBeenCalled();
      }
    },
  );

  it("đóng hộp thao tác và bỏ nội dung chưa gửi khi quyền bị thu hồi rồi cấp lại", () => {
    const draw = (canExecute: boolean) => <TooltipProvider>
      <NetworkActionDialog site={site} canExecute={canExecute} disabledReason="Chỉ đọc" onExecute={vi.fn()} />
    </TooltipProvider>;
    const { rerender } = render(draw(true));
    fireEvent.click(button("Thao tác MikroTik"));
    fireEvent.change(screen.getByLabelText("Lý do thao tác"), { target: { value: "Bản nháp trước khi chuyển quyền" } });
    rerender(draw(false));
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(draw(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button("Thao tác MikroTik"));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("");
  });

  it("chỉ dùng lại xác nhận cho chính lệnh chưa rõ kết quả, bỏ sau khi có mã kể cả khi chưa đọc được lịch sử", async () => {
    const execute = vi.fn(async () => { throw new Error("Mất kết nối"); });
    const unknown: NetworkActionIntent = {
      id: "intent", commandId: null, semanticKey: "intent", status: "SUBMISSION_UNKNOWN", updatedAt: job.createdAt,
      target: { buildingId: "a", actorId: "tester", organizationId: "demo", deviceId: site.router.id!,
        actionType: "reboot_router", parameters: {}, reason: job.reason, confirmation: site.router.identity },
    };
    const draw = (intent: NetworkActionIntent | null) => <NetworkActionDialog site={{ ...site, jobs: [] }}
      canExecute disabledReason="" persistedIntent={intent} onExecute={execute} />;
    const { rerender } = render(draw(unknown));
    fireEvent.click(button("Thao tác MikroTik"));
    await act(async () => { fireEvent.click(button("Thử gửi lại an toàn")); });
    expect(execute).toHaveBeenCalledWith({ type: "reboot_router", fields: {}, reason: job.reason, confirmation: site.router.identity });
    rerender(draw({ ...unknown, status: "QUEUED", commandId: job.id }));
    expect(button("Đang theo dõi yêu cầu hiện tại").disabled).toBe(true);
    rerender(draw(null));
    fireEvent.click(button("Kiểm tra và thực thi"));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("");
  });

  it.each(["SUBMISSION_UNKNOWN", "SUBMITTING"] as const)(
    "xóa xác nhận khi đối chiếu theo mã yêu cầu %s trả về ngay kết quả cuối",
    (status) => {
      const execute = vi.fn(async () => job);
      const waiting: NetworkActionIntent = {
        id: "pending", commandId: null, semanticKey: "intent", status, updatedAt: job.createdAt,
        target: { buildingId: "a", actorId: "tester", organizationId: "demo", deviceId: site.router.id!,
          actionType: "reboot_router", parameters: {}, reason: job.reason, confirmation: site.router.identity },
      };
      const done: NetworkJob = { ...job, action: "reboot_router", isStableIntent: true, status: "success" };
      const draw = (current: NetworkActionIntent | null) => <NetworkActionDialog site={{ ...site, jobs: current ? [] : [done] }}
        canExecute disabledReason="" persistedIntent={current} onExecute={execute} />;
      const { rerender } = render(draw(waiting));
      fireEvent.click(button("Thao tác MikroTik"));
      expect(screen.getByLabelText<HTMLInputElement>(/Gõ chính xác/).disabled).toBe(true);
      rerender(draw(null));
      fireEvent.click(button("Kiểm tra và thực thi"));
      expect(execute).not.toHaveBeenCalled();
      expect(screen.getByLabelText<HTMLInputElement>(/Gõ chính xác/).value).toBe("");
      expect(screen.getByLabelText<HTMLTextAreaElement>("Lý do thao tác").value).toBe("");
    },
  );

  it("phân biệt ngày gần nhất chưa đo được SLA với số 0 thật", () => {
    const draw = (value: number | null) => <IncidentsTab controller={controller()}
      site={{ ...site, uptimePercent: value, mttrMinutes: value }} />;
    const { rerender } = render(draw(null));
    const uptime = screen.getByText("SLA ngày gần nhất").closest("article")!;
    const recovery = screen.getByText("MTTR ngày gần nhất").closest("article")!;
    expect(uptime.querySelector("strong")?.textContent).toBe("—");
    expect(recovery.querySelector("strong")?.textContent).toBe("—");
    rerender(draw(0));
    expect(uptime.querySelector("strong")?.textContent).toBe("0%");
    expect(recovery.querySelector("strong")?.textContent).toBe("0 phút");
  });

  it("không lẫn lịch sắp tới hoặc đã hết hạn với cửa sổ bảo trì đang hoạt động", () => {
    const draw = (offset: number) => <IncidentsTab controller={controller()} site={{ ...site, maintenance: {
      id: "window", reason: "Bảo trì tủ điện", durationMinutes: 60,
      startsAt: new Date(Date.now() + offset).toISOString(), endsAt: new Date(Date.now() + offset + 3600000).toISOString(),
    } }} />;
    const { rerender } = render(draw(3600000));
    expect(screen.getByText("Đã lên lịch")).toBeTruthy();
    expect(screen.queryByText("Đang bảo trì")).toBeNull();
    rerender(draw(-60000));
    expect(screen.getByText("Đang bảo trì")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tạo bảo trì" })).toBeNull();
    rerender(draw(-7200000));
    expect(button("Tạo bảo trì")).toBeTruthy();
    expect(screen.queryByText("Đang bảo trì")).toBeNull();
  });

  it("không so sánh thiếu bản, không dùng phản hồi đã đóng cho lần so sánh sau", async () => {
    const request = pending<ConfigDiff>();
    const compare = vi.fn(() => request.promise);
    const draw = (revisions: typeof site.revisions) => <ConfigDiffDialog siteId="a" revisions={revisions} compare={compare} />;
    const { rerender } = render(draw(site.revisions.slice(0, 1)));
    expect(button("So sánh hai bản").disabled).toBe(true);
    rerender(draw(site.revisions));
    fireEvent.click(button("So sánh hai bản"));
    fireEvent.click(button("Hiện kết quả so sánh"));
    expect(compare).toHaveBeenCalledWith(site.revisions[1].id, site.revisions[0].id);
    fireEvent.click(button("Close"));
    fireEvent.click(button("So sánh hai bản"));
    await act(async () => request.finish({ fromRevisionId: site.revisions[1].id, toRevisionId: site.revisions[0].id,
      lines: [{ text: "Phản hồi cũ", kind: "context" }], changeCount: 1 }));
    expect(screen.queryByText("Phản hồi cũ")).toBeNull();
    expect(button("Hiện kết quả so sánh").disabled).toBe(false);
  });

  it("hiện từ dòng đầu của mỗi trang khi cuộn bản so sánh dài", async () => {
    const compare = async (fromRevisionId: string, toRevisionId: string): Promise<ConfigDiff> => ({
      fromRevisionId, toRevisionId, changeCount: 1,
      lines: Array.from({ length: 201 }, (_, index) => ({ text: `Dòng ${index + 1}`, kind: "context" })),
    });
    render(<ConfigDiffDialog siteId="a" revisions={site.revisions} compare={compare} />);
    fireEvent.click(button("So sánh hai bản"));
    fireEvent.click(button("Hiện kết quả so sánh"));
    const panel = await screen.findByLabelText("Kết quả so sánh cấu hình");
    panel.scrollTop = 800;
    fireEvent.click(screen.getAllByRole("button", { name: "Trang sau" })[0]);
    const next = screen.getByLabelText("Kết quả so sánh cấu hình");
    expect(next.querySelector("code")?.textContent).toBe("Dòng 101");
    expect(next.scrollTop).toBe(0);
  });
});
