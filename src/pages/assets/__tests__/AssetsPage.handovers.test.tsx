// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AssetsPage from "../AssetsPage";

const h = vi.hoisted(() => ({ buildingsAsked: vi.fn(), assetsAsked: vi.fn() }));
const query = (data: unknown) => ({ data, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: vi.fn() });
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org-a" }) }));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: { __superadmin: true } }) }));
vi.mock("@/hooks/usePersistedState", () => ({ usePersistedState: <T,>(_key: string, initial: T) => useState<T>(initial) }));
vi.mock("@/hooks/useAssetCatalog", () => ({ useAssetCatalog: () => query([]) }));
vi.mock("@/hooks/useBuildings", () => ({
  useBuildings: (options: { enabled: boolean }) => { h.buildingsAsked(options.enabled); return query([{ id: "toa-a", name: "Toà A", organization_id: "org-a" }]); },
}));
vi.mock("@/hooks/useRooms", () => ({ useRooms: () => query([]) }));
vi.mock("@/hooks/useAssets", () => ({
  useAssets: (_filter: unknown, enabled: boolean) => { h.assetsAsked(enabled); return query([]); },
  filterAssets: () => [], summarizeAssets: () => ({ totalAssets: 0, totalValue: 0, byCondition: {} }),
}));
vi.mock("@/components/ui/searchable-select", () => ({
  SearchableSelect: (p: { value: string; onValueChange: (value: string) => void; options: { value: string; label: string }[] }) =>
    <select value={p.value} onChange={e => p.onValueChange(e.target.value)}>{p.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>,
}));
vi.mock("@/components/assets/CreateAssetDialog", () => ({ CreateAssetDialog: () => null }));
vi.mock("@/components/assets/EditAssetDialog", () => ({ EditAssetDialog: () => null }));
vi.mock("@/components/assets/AssetMovementDialog", () => ({ AssetMovementDialog: () => null }));
vi.mock("@/components/assets/AssetMaintenanceDialog", () => ({ AssetMaintenanceDialog: () => null }));
vi.mock("@/components/assets/AssetHandoverHistory", () => ({
  RecentAssetHandovers: ({ buildingId }: { buildingId: string | null }) => <p>Biên bản của {buildingId ?? "mọi toà"}</p>,
  AssetHandoverHistoryDialog: () => null,
}));
vi.mock("../AssetHistory", () => ({ default: () => null }));

const open = (search = "") => render(<MemoryRouter initialEntries={["/assets" + search]}><AssetsPage /></MemoryRouter>);
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("mở tab Lịch sử bàn giao từ thanh mục và lọc theo toà", () => {
  open();
  expect(screen.queryByText(/Biên bản của/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /Lịch sử bàn giao/ }));
  expect(screen.getByText("Biên bản của mọi toà")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "toa-a" } });
  expect(screen.getByText("Biên bản của toa-a")).toBeTruthy();
});

it("mở thẳng bằng địa chỉ: tải danh sách toà cho ô lọc, không tải kho tài sản", () => {
  open("?tab=handovers");
  expect(screen.getByRole("link", { name: /Lịch sử bàn giao/ }).getAttribute("aria-current")).toBe("page");
  expect(h.buildingsAsked).toHaveBeenLastCalledWith(true);
  expect(h.assetsAsked).toHaveBeenLastCalledWith(false);
});

it("không còn nút lập biên bản tách rời hợp đồng", () => {
  open();
  expect(screen.getByRole("button", { name: "Tạo tài sản" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Biên bản/ })).toBeNull();
});
