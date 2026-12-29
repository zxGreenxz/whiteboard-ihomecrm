// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SettlementScreen } from "@/components/landlord-settlement/SettlementScreen";
import { settlementReportLink } from "@/lib/profitLockPrecheck";
import LandlordSettlementPage from "../LandlordSettlementPage";

const state = vi.hoisted(() => ({ month: vi.fn(), overview: vi.fn(), canManage: true, loadingB: false }));

vi.mock("@/hooks/useLandlordSettlement", () => ({
  useLandlordOperations: () => ({ data: {
    can_manage: state.canManage,
    operations: ["a", "b"].map(id => ({ building_id: id, building_name: "Nhà " + id, is_active: true })),
  } }),
  useLandlordSettlementOverview: (id: string | null) => {
    state.overview(id);
    if (id === "b" && state.loadingB) return { isLoading: true };
    return { data: id ? { effective_from: "2025-01-01", current_month: "2025-04-01", totals: {} } : undefined };
  },
  useLandlordSettlementMonth: (id: string | null, month: string | null) => {
    state.month(id, month);
    return {};
  },
}));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/errors/QueryRegion", () => ({ QueryRegion: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/landlord-settlement/SettlementScreen", () => ({
  SettlementScreen: ({ buildingPicker, actions, selectedMonth, onSelectMonth }: ComponentProps<typeof SettlementScreen>) =>
    <>{buildingPicker}{actions}<span>{selectedMonth}</span><button onClick={() => onSelectMonth("2025-03")}>Tháng 3</button></>,
}));
vi.mock("@/components/landlord-settlement/OperationConfigDialog", () => ({
  OperationConfigDialog: ({ initialBuildingId, onSaved }: { initialBuildingId: string; onSaved: (id: string) => void }) =>
    <button onClick={() => onSaved(initialBuildingId)}>Lưu cài đặt</button>,
}));
vi.mock("@/components/landlord-settlement/SettlementOverviewCard", () => ({ SettlementOverviewCard: () => null }));
vi.mock("@/components/landlord-settlement/SharedMonthPicker", () => ({ SharedMonthPicker: () => null }));
vi.mock("@/components/landlord-settlement/LandlordPortalDialog", () => ({ LandlordPortalDialog: () => null }));
vi.mock("@/components/landlord-settlement/ShareLinkDialog", () => ({ ShareLinkDialog: () => null }));
vi.mock("@/components/landlord-settlement/SettlementActionDialogs", () => ({
  CloseMonthDialog: () => null, ReopenMonthDialog: () => null, PaymentDialog: () => null, VoidPaymentDialog: () => null,
}));

function Location() {
  return <output>{useLocation().search}</output>;
}

function openLink(id = "a", period = "2025-02-01") {
  return render(<MemoryRouter initialEntries={[settlementReportLink(id, period)]}>
    <LandlordSettlementPage /><Location />
  </MemoryRouter>);
}

beforeEach(() => {
  state.canManage = true;
  state.loadingB = false;
  sessionStorage.setItem("flt:quyet-toan-van-hanh:toa", JSON.stringify("b"));
  sessionStorage.setItem("flt:quyet-toan-van-hanh:thang", JSON.stringify("2025-04"));
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.clearAllMocks(); });

it.each(["chọn lại", "lưu cài đặt"])("mở tháng 02 từ báo cáo rồi %s cùng nhà không nhảy về tháng 04", action => {
  openLink();
  expect(screen.getByText("2025-02")).toBeTruthy();
  if (action === "chọn lại") {
    fireEvent.click(screen.getByTestId("settlement-building-picker"));
    fireEvent.click(screen.getByRole("option", { name: "Nhà a" }));
  } else {
    fireEvent.click(screen.getByText("Cài đặt toà"));
    fireEvent.click(screen.getByText("Lưu cài đặt"));
  }
  expect(screen.getByText("?building=a&month=2025-02")).toBeTruthy();
  expect(state.month.mock.calls.every(([id, period]) => id === "a" && period === "2025-02-01")).toBe(true);
  fireEvent.click(screen.getByText("Tháng 3"));
  expect(screen.getByText("?building=a&month=2025-03")).toBeTruthy();
  expect(state.month).toHaveBeenLastCalledWith("a", "2025-03-01");
});

it("giữ tháng từ liên kết khi đổi A → B → A trước khi tổng quan B tải xong", () => {
  state.loadingB = true;
  openLink();
  fireEvent.click(screen.getByTestId("settlement-building-picker"));
  fireEvent.click(screen.getByRole("option", { name: "Nhà b" }));
  expect(screen.getByText("?building=b&month=2025-02")).toBeTruthy();
  expect(state.month).toHaveBeenLastCalledWith("b", null);

  fireEvent.click(screen.getByTestId("settlement-building-picker"));
  fireEvent.click(screen.getByRole("option", { name: "Nhà a" }));
  expect(screen.getByText("?building=a&month=2025-02")).toBeTruthy();
  expect(state.month).toHaveBeenLastCalledWith("a", "2025-02-01");
  expect(state.month).not.toHaveBeenCalledWith("a", "2025-04-01");
});

it.each([["ngoài-scope", "2025-02-01"], ["a", "2024-12-01"]])("không thay đích sai %s %s bằng nhà hoặc tháng đã nhớ", (id, period) => {
  openLink(id, period);
  expect(screen.getByText("Không mở được đúng tòa và tháng đã chọn")).toBeTruthy();
  expect(state.month).toHaveBeenLastCalledWith(id === "a" ? "a" : null, null);
});

it("mất quyền quản lý không tiếp tục hỏi số liệu theo liên kết cũ", () => {
  state.canManage = false;
  openLink();
  expect(screen.getByText("Chỉ chủ công ty hoặc quản trị hệ thống")).toBeTruthy();
  expect(state.overview).toHaveBeenCalledWith(null);
  expect(state.month).toHaveBeenCalledWith(null, null);
});
