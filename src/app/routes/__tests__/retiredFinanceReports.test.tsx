// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { createRoutesFromChildren, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PermissionsMap } from "@/hooks/useMyPermissions";
import { navigationGroups } from "@/components/layout/Sidebar";
import { financeReportRoutes } from "../financeReportRoutes";

const state = vi.hoisted(() => ({ perms: {} as PermissionsMap }));
vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ({ data: state.perms, isPending: false, isError: false }),
}));
vi.mock("@/components/auth/ProtectedRoute", () => ({ default: ({ children }: { children: ReactNode }) => children }));

const profit = "/reports/finance/profit-distribution";
const cashFlow = "/reports/finance/cash-flow";
const elements = new Map(createRoutesFromChildren(financeReportRoutes).map((route) => [route.path, route.element]));

function Landing() {
  return <output>{useLocation().pathname}</output>;
}

/** Mở `from` với đúng element đang khai trong cây route, rồi trả nơi người xem dừng lại. */
function landing(from: string, perms: PermissionsMap) {
  state.perms = perms;
  render(
    <MemoryRouter initialEntries={[from]}>
      <Routes>
        <Route path={from} element={elements.get(from)} />
        <Route path="*" element={<Landing />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByRole("status").textContent;
}

afterEach(cleanup);

const full = { reports_finance: { profit_distribution: true, cash_flow: true }, shareholder_profit: { view_building_totals: true } };

describe("các báo cáo tài chính đã gỡ", () => {
  it.each(["/reports/finance/business-performance", "/reports/finance/analysis"])("%s chuyển theo quyền của người xem", (from) => {
    expect(landing(from, full)).toBe(profit);
    cleanup();
    expect(landing(from, { ...full, shareholder_profit: { view_building_totals: false } })).toBe(cashFlow);
    cleanup();
    expect(landing(from, { ...full, reports_finance: { profit_distribution: false, cash_flow: true } })).toBe(cashFlow);
  });

  it.each([
    ["/reports/finance/payment-schedule", "/reports/finance"],
    ["/reports/finance/overpayment", "/reports/finance"],
    ["/report/finance/billing-calendar", "/reports/finance"],
    ["/report/finance/prepaid", "/reports/finance"],
    ["/reports/finance/daily-cashbook", cashFlow],
    ["/reports/finance/cash-book", cashFlow],
    ["/report/finance/cashbook", cashFlow],
    ["/report/finance/analysis", "/reports/finance/analysis"],
  ])("%s chuyển sang %s", (from, to) => {
    expect(landing(from, {})).toBe(to);
  });

  it("đích Báo cáo Lợi Nhuận chỉ đòi đăng nhập, quyền do chính trang kiểm", async () => {
    const { collectAllRoutes } = await import("../../../../scripts/check-route-guards.mjs");
    const route = collectAllRoutes().find((item: { path: string }) => item.path === profit);
    expect(route?.guards).toEqual(["ProtectedRoute"]);
  });

  it("không còn mục nào trên menu trỏ tới đường dẫn cũ", () => {
    const hrefs = navigationGroups.flatMap((group) => group.items.flatMap((entry) => ("items" in entry ? entry.items : [entry]))).map((item) => item.href);
    expect(hrefs).toContain(cashFlow);
    for (const path of ["business-performance", "analysis", "daily-cashbook", "cash-book", "payment-schedule", "overpayment"]) {
      expect(hrefs).not.toContain(`/reports/finance/${path}`);
    }
  });
});
