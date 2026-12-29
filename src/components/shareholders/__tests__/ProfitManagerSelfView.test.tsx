// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProfitManager } from "@/hooks/useProfitManagers";
import { formatCurrency } from "@/lib/utils";
import ProfitManagerSelfView from "../ProfitManagerSelfView";

const context = vi.hoisted(() => ({ selectedOrganizationId: "org-a" as string | null, isError: false }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => context }));

const year = new Date().getFullYear();
const ok = (data: unknown) => ({
  data, status: "success", fetchStatus: "idle", isLoading: false, isError: false, error: null, refetch: vi.fn(),
});
const me: ProfitManager = {
  id: "manager-a", organization_id: "org-a", name: "Quản lý A", user_id: "admin", auth_user_id: "account-a",
  is_active: true, note: null, deleted_at: null, created_at: "2025-01-01", updated_at: "2025-01-01",
};
const allocations = [
  { manager_id: me.id, building_id: "a", period_month: `${year}-02-01`, amount: 200_000 },
  { manager_id: me.id, building_id: "a", period_month: `${year - 1}-02-01`, amount: 50_000 },
  { manager_id: "manager-b", building_id: "b", period_month: `${year}-02-01`, amount: 700_000 },
];
const payouts = [
  { id: "pay-a", manager_id: me.id, name: "Phiếu A", total_amount: 80_000, voucher_date: "2025-03-01" },
  { id: "pay-b", manager_id: "manager-b", name: "Phiếu B", total_amount: 120_000, voucher_date: "2025-03-01" },
];
vi.mock("@/pages/reports/finance/ProfitHubShell", () => ({
  ProfitHubSlot: ({ children }: { children: ReactNode }) => <div data-testid="kpis">{children}</div>,
}));
vi.mock("@/hooks/useShareholders", () => ({
  useMyShareBuildings: () => ok([{ id: "a", name: "Tòa A" }, { id: "b", name: "Tòa B" }]),
}));
vi.mock("@/hooks/useShareholderProfit", async () => ({
  computeShareholderSummary: (await import("@/lib/shareholderProfit")).computeShareholderSummary,
  useProfitManagerAllocations: () => ok(allocations),
  useManagerSalaryPayouts: () => ok(payouts),
}));

afterEach(() => { cleanup(); context.selectedOrganizationId = "org-a"; context.isError = false; });

it("ẩn cả biểu đồ và phiếu khi đổi công ty dù vẫn nhận hồ sơ cũ", () => {
  const { rerender, container } = render(<ProfitManagerSelfView me={me} />);
  expect(screen.getByText("Phiếu A")).toBeTruthy();
  for (const org of ["org-b", null]) {
    context.selectedOrganizationId = org;
    rerender(<ProfitManagerSelfView me={me} />);
    expect(container.textContent).toBe("");
  }
  context.selectedOrganizationId = "org-a";
  rerender(<ProfitManagerSelfView me={{ ...me, organization_id: undefined }} />);
  expect(container.textContent).toBe("");
  context.isError = true;
  rerender(<ProfitManagerSelfView me={me} />);
  expect(container.textContent).toBe("");
});

it("quản trị kiêm quản lý chỉ thấy lương, biểu đồ và phiếu chi của mình", () => {
  render(<ProfitManagerSelfView me={me} />);
  const kpis = screen.getByTestId("kpis");
  expect(kpis.textContent).toContain("từ 2 kỳ chốt");
  expect(kpis.textContent).toContain("1 phiếu chi lương");
  expect(kpis.textContent).toContain(formatCurrency(250_000));
  expect(kpis.textContent).toContain(formatCurrency(80_000));
  expect(kpis.textContent).toContain(formatCurrency(170_000));
  expect(kpis.textContent).toContain(`Lương năm ${year}: ${formatCurrency(200_000)}`);
  expect(screen.getByTitle(/^T2:/).getAttribute("title")).toBe(`T2: ${formatCurrency(200_000)}`);
  expect(screen.getByTitle("Tòa A")).toBeTruthy();
  expect(screen.queryByText(/Tòa B/)).toBeNull();
  const history = within(screen.getByRole("table"));
  expect(history.getByText("Phiếu A")).toBeTruthy();
  expect(history.queryByText("Phiếu B")).toBeNull();
  expect(screen.getByText("Tổng đã trả (luỹ kế)").parentElement?.textContent).toContain(formatCurrency(80_000));
});

it("đổi hồ sơ trong khi dữ liệu chung giữ nguyên không giữ lại số của người trước", () => {
  const { rerender } = render(<ProfitManagerSelfView me={me} />);
  rerender(<ProfitManagerSelfView me={{ ...me, id: "manager-c", name: "Quản lý C" }} />);
  expect(screen.getByText("từ 0 kỳ chốt")).toBeTruthy();
  expect(screen.getByText("0 phiếu chi lương")).toBeTruthy();
  expect(screen.getByText("Chưa có khoản trả nào")).toBeTruthy();
  expect(screen.getByText("Chưa có dữ liệu")).toBeTruthy();
  expect(screen.queryByText(/Phiếu [AB]|Tòa [AB]/)).toBeNull();
});
