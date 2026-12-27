// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FleetFilters } from "@/components/network-center/FleetFilters";
import { FleetTable } from "@/components/network-center/FleetTable";
import { IncidentRail } from "@/components/network-center/IncidentRail";
import { NetworkMetricStrip } from "@/components/network-center/NetworkMetricStrip";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { NetworkIncident } from "@/lib/network-center/contracts";
import { DemoNetworkCenterRepository } from "@/lib/network-center/demoRepository";

function sites() {
  return new DemoNetworkCenterRepository([
    { id: "a", name: "Toà A" },
    { id: "b", name: "Toà B" },
    { id: "c", name: "Toà C" },
  ]).listFleet();
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Bảng điều hành mạng", () => {
  it("xếp ưu tiên lần đầu mà không đảo nút từng đợt, vẫn hiện sự cố nghiêm trọng ngay", () => {
    vi.useFakeTimers();
    const [a, b] = sites();
    const normal: NetworkIncident = { ...a.incidents[0], title: "Cổng phụ", severity: "low" };
    const urgent: NetworkIncident = { ...b.incidents[0], title: "Đứt WAN", severity: "critical" };
    const rail = (items: NetworkIncident[], loading = true, total = 12) => (
      <MemoryRouter><TooltipProvider>
        <IncidentRail incidents={items} loading={loading} totalCount={total}
          buildingNames={new Map()} rolloutStates={new Map([["a", "EXECUTE"], ["b", "EXECUTE"]])}
          canExecuteBuilding={() => true} disabledReason="" onAcknowledge={vi.fn()} />
      </TooltipProvider></MemoryRouter>
    );
    const { rerender, unmount } = render(rail([]));
    expect(screen.getByText("12 sự cố")).toBeTruthy();
    rerender(rail([normal]));
    expect(screen.queryByText(normal.title)).toBeNull();
    rerender(rail([urgent, normal]));
    expect(screen.getByText(urgent.title)).toBeTruthy();
    expect(screen.getByText("1/12 sự cố · Đang tải")).toBeTruthy();
    expect(screen.queryByText(normal.title)).toBeNull();
    rerender(rail([urgent, normal], false));
    expect(screen.getByText(normal.title)).toBeTruthy();
    expect(screen.queryByText(/Đang tải/)).toBeNull();
    rerender(rail([normal]));
    expect(screen.getByText(normal.title)).toBeTruthy();
    unmount();
    const small = render(rail([], true, 2));
    small.rerender(rail([normal], true, 2));
    expect(screen.getByText(normal.title)).toBeTruthy();
  });

  it("không để tòa chậm chặn phần đã có hoặc bắt đầu đợi lại sau mỗi phản hồi", () => {
    vi.useFakeTimers();
    const incidents = sites().map(site => ({ ...site.incidents[0], severity: "medium" as const }));
    const rail = (count: number, partial = false) => (
      <MemoryRouter><TooltipProvider>
        <IncidentRail incidents={incidents.slice(0, count)} loading totalCount={30} partial={partial}
          buildingNames={new Map()} rolloutStates={new Map()} canExecuteBuilding={() => false}
          disabledReason="Chỉ xem" onAcknowledge={vi.fn()} />
      </TooltipProvider></MemoryRouter>
    );
    const { container, rerender, unmount } = render(rail(0));
    rerender(rail(1));
    act(() => vi.advanceTimersByTime(600));
    expect(container.querySelectorAll(".nc-incident-card")).toHaveLength(0);
    rerender(rail(2));
    act(() => vi.advanceTimersByTime(200));
    expect(container.querySelectorAll(".nc-incident-card")).toHaveLength(2);
    unmount();
    const failed = render(rail(0));
    failed.rerender(rail(1, true));
    expect(failed.container.querySelectorAll(".nc-incident-card")).toHaveLength(1);
  });

  it("giữ bộ lọc khi chi tiết về từng đợt, cập nhật đúng số đếm và thao tác mới", () => {
    const search = vi.fn(() => "Toà");
    const filters = { get search() { return search(); } };
    const onReset = vi.fn(), onChange = vi.fn(), changed = vi.fn();
    const controls = (total: number, select = onChange) => (
      <>
        <FleetFilters filters={filters} resultCount={total} totalCount={3} onChange={select} onReset={onReset} />
        <NetworkMetricStrip filters={filters} onChange={select}
          summary={{ online: total, degraded: 0, offline: 0, openIncidents: 0, staleBackups: 0, activeMaintenance: 0 }} />
      </>
    );
    const { rerender } = render(controls(3));
    search.mockClear();
    rerender(controls(3));
    expect(search).not.toHaveBeenCalled();
    rerender(controls(2));
    expect(screen.getByText("2", { selector: ".nc-filter-result strong" })).toBeTruthy();
    expect(screen.getByText("2", { selector: ".nc-kpi strong" })).toBeTruthy();
    rerender(controls(2, changed));
    fireEvent.click(screen.getByText("Hoạt động tốt"));
    expect(changed).toHaveBeenCalledWith({ search: "Toà", health: "online" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Đặt lại"));
    expect(onReset).toHaveBeenCalledOnce();
  });

  it("không dựng lại thẻ không đổi, vẫn dùng quyền và lệnh xác nhận mới nhất", async () => {
    const first = sites()[0].incidents[0];
    const title = vi.fn(() => first.title);
    const incident = { ...first, get title() { return title(); } };
    const previous = vi.fn(async () => {}), latest = vi.fn(async () => {});
    const rail = (ack: typeof previous, allowed = true, name = "Toà A") => (
      <MemoryRouter><TooltipProvider>
        <IncidentRail incidents={[incident]} totalCount={1}
          buildingNames={new Map([[incident.buildingId, name]])}
          rolloutStates={new Map([[incident.buildingId, "EXECUTE" as const]])}
          canExecuteBuilding={() => allowed} disabledReason="Chỉ xem" onAcknowledge={ack} />
      </TooltipProvider></MemoryRouter>
    );
    const { rerender } = render(rail(previous));
    title.mockClear();
    rerender(rail(latest));
    expect(title).not.toHaveBeenCalled();
    const confirm = () => screen.getByRole("button", { name: "Xác nhận" });
    await act(async () => { fireEvent.click(confirm()); });
    expect(latest).toHaveBeenCalledWith(incident.buildingId, incident.id);
    expect(previous).not.toHaveBeenCalled();
    rerender(rail(previous, false, "Toà A mới"));
    expect(screen.getByText("Toà A mới")).toBeTruthy();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    expect(previous).not.toHaveBeenCalled();
  });

  it("hiện ngay vùng đầu rồi chỉ báo vùng dừng khi cuộn nhanh", () => {
    vi.useFakeTimers();
    const showRows = vi.fn();
    const observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn();
    let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(handler: typeof notify) { notify = handler; }
      observe = observe;
      unobserve = unobserve;
      disconnect = disconnect;
    });
    const fleet = sites();
    const { container, unmount } = render(<MemoryRouter>
      <FleetTable fleet={fleet} deferred={new Set(["a", "b", "c"])} showRows={showRows} />
    </MemoryRouter>);
    const rows = container.querySelectorAll("tbody tr");
    expect(observe).toHaveBeenCalledTimes(3);
    act(() => notify(Array.from(rows, (target, i) => ({ target, isIntersecting: i === 1 }))));
    expect(showRows).toHaveBeenCalledWith(["b"]);
    act(() => notify([{ target: rows[1]!, isIntersecting: false }, { target: rows[0]!, isIntersecting: true }]));
    act(() => vi.advanceTimersByTime(80));
    act(() => notify([{ target: rows[0]!, isIntersecting: false }, { target: rows[2]!, isIntersecting: true }]));
    act(() => vi.advanceTimersByTime(80));
    expect(showRows).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(50));
    expect(showRows).toHaveBeenCalledTimes(2);
    expect(showRows).toHaveBeenLastCalledWith(["c"]);
    vi.spyOn(rows[0]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -90, 100, 40));
    vi.spyOn(rows[1]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, window.innerHeight / 2 - 20, 100, 40));
    vi.spyOn(rows[2]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, window.innerHeight - 40, 100, 40));
    act(() => notify([{ target: rows[0]!, isIntersecting: true }, { target: rows[1]!, isIntersecting: true }]));
    act(() => vi.advanceTimersByTime(120));
    expect(showRows).toHaveBeenLastCalledWith(["b", "c", "a"]);
    act(() => notify([{ target: rows[2]!, isIntersecting: false }]));
    expect(container.textContent).not.toContain("Mbps");
    unmount();
    act(() => vi.runOnlyPendingTimers());
    expect(showRows).toHaveBeenCalledTimes(3);
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("chỉ dựng một cách hiển thị, cập nhật khi xoay màn hình rồi gỡ theo dõi", () => {
    const listeners = new Set<() => void>();
    const query = {
      matches: true,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => query));
    const fleet = sites();
    const { container, unmount } = render(<MemoryRouter><FleetTable fleet={fleet} /></MemoryRouter>);
    expect(container.querySelectorAll(".nc-mobile-site")).toHaveLength(3);
    expect(container.querySelector("table")).toBeNull();
    act(() => {
      query.matches = false;
      listeners.forEach(fn => fn());
    });
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(container.querySelector(".nc-mobile-site")).toBeNull();
    unmount();
    expect(listeners.size).toBe(0);
  });

  it("dùng số sự cố đã biết và không hiện tốc độ giả lúc chờ hoặc lỗi WAN", () => {
    const fleet = sites().slice(0, 2);
    fleet[1].detailError = "Không tải được";
    const { container } = render(
      <MemoryRouter>
        <FleetTable fleet={fleet} loadingFleetDetailIds={new Set(["a"])}
          fleetCountsById={new Map(fleet.map(site => [site.buildingId, { openIncidents: 7, maintenanceActive: false }]))} />
      </MemoryRouter>,
    );
    expect(container.querySelectorAll(".nc-figure[data-alert=true]")).toHaveLength(2);
    expect(container.querySelector(".nc-figure[data-alert=true]")?.textContent).toBe("7");
    expect(container.textContent).not.toContain("Mbps");
    expect(container.querySelector(".nc-wan .ld-sk")).not.toBeNull();
  });

  it("giữ số 0 thật và không báo mất kết nối khi chưa có số đo", () => {
    const fleet = sites().slice(0, 2);
    const port = fleet[0].interfaces[0];
    port.status = "unknown";
    fleet[0].interfaces = [port];
    Object.assign(fleet[0].router, { wanStatus: "unknown", cpuPercent: null, memoryPercent: 0 });
    Object.assign(fleet[1].router, { wanStatus: "up", downloadMbps: 0, uploadMbps: null });
    const { container } = render(<MemoryRouter><FleetTable fleet={fleet} /></MemoryRouter>);
    const cells = container.querySelectorAll(".nc-wan");
    expect(cells[0].textContent).toBe("—");
    expect(cells[0].hasAttribute("data-down")).toBe(false);
    expect(cells[1].textContent).toBe("UP 0/— Mbps");
    expect(container.textContent).toContain("— / 0%");
    const label = container.querySelector(".nc-port-lights")?.getAttribute("aria-label");
    expect(label).toContain("Chưa rõ kết nối");
    expect(label).not.toContain("Không có kết nối");
  });

  it("giữ khóa riêng từng sự cố đến khi xong và chặn nút ngoài phạm vi tòa", async () => {
    const fleet = sites();
    const finish: (() => void)[] = [];
    const onAcknowledge = vi.fn(() => new Promise<void>(resolve => finish.push(resolve)));
    render(
      <MemoryRouter><TooltipProvider>
        <IncidentRail
          incidents={fleet.map(site => site.incidents[0])}
          totalCount={3}
          buildingNames={new Map(fleet.map(site => [site.buildingId, site.buildingName]))}
          rolloutStates={new Map(fleet.map(site => [site.buildingId, "EXECUTE" as const]))}
          canExecuteBuilding={id => id !== "c"}
          disabledReason="Chỉ xem"
          onAcknowledge={onAcknowledge}
        />
      </TooltipProvider></MemoryRouter>,
    );
    const [a, b, c] = screen.getAllByRole<HTMLButtonElement>("button", { name: "Xác nhận" });
    fireEvent.click(c);
    expect(onAcknowledge).not.toHaveBeenCalled();
    fireEvent.click(a);
    fireEvent.click(b);
    fireEvent.click(a);
    expect(onAcknowledge).toHaveBeenCalledTimes(2);
    await act(async () => finish[0]());
    expect(a.disabled).toBe(false);
    expect(b.disabled).toBe(true);
    await act(async () => finish[1]());
    expect(b.disabled).toBe(false);
  });
});
