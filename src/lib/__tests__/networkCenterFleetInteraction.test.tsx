// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FleetTable } from "@/components/network-center/FleetTable";
import { IncidentRail } from "@/components/network-center/IncidentRail";
import { TooltipProvider } from "@/components/ui/tooltip";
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
