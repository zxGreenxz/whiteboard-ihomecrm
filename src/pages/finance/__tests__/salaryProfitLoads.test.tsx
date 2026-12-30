import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ManagerSalaryPage from "../ManagerSalaryPage";
import MySalaryPage from "../MySalaryPage";
import ProfitDistributionReport from "../../reports/finance/ProfitDistributionReport";

const state = vi.hoisted(() => ({
  tab: "overview", admin: true, phone: false, org: "A", accrual: true,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: state.org }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "viewer" } }) }));
vi.mock("@/hooks/useMyPermissions", async importOriginal => ({
  ...await importOriginal<typeof import("@/hooks/useMyPermissions")>(),
  useMyPermissions: () => ({ data: { __superadmin: state.admin }, isSuccess: true }),
}));
vi.mock("@/hooks/useBuildings", () => ({
  useBuildings: () => ({ isSuccess: true, data: [{ id: "b1", name: "Tòa 1", organization_id: "A" }] }),
}));
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => state.phone }));
vi.mock("@/components/layout/MainLayout", () => ({ default: () => null }));
vi.mock("@/components/invoices/PaymentsSummaryDialog", () => ({ default: () => null }));
vi.mock("@/components/invoices/InvoiceDetailModal", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseForm", () => ({ default: () => null }));
vi.mock("@/components/reports/MissingExpenseSettingsDialog", () => ({ default: () => null }));
vi.mock("@/hooks/usePersistedState", () => ({
  usePersistedState: (key: string, fallback: unknown) => [
    key === "flt:salary-manager:tab" ? state.tab
      : key === "flt:salary-manager:period" ? "2026-12-01"
      : key.endsWith(":accrualMode") ? state.accrual : fallback,
    vi.fn(),
  ],
}));

// Dựng trang nhưng không chạy hiệu ứng hoặc gọi mạng. Ghi lại các truy vấn
// được bật trên QueryClient thật, gồm cả khoá kỳ và engine.
function enabledQueries(page: ReactNode, ready = true, withCurrent = true, seed?: (client: QueryClient) => void) {
  const client = new QueryClient();
  if (ready) {
    client.setQueryData(["v5-config-salary-engine"], { system_v5: { salary_engine: "v5", effective_from: "2026-11-01" } });
    client.setQueryData(["my-manager-config"], { staff_id: "staff" });
    if (withCurrent) client.setQueryData(["manager-salary", "2026-12-01", "v5"], {
      managers: [{ id: "staff", ledger: [], adjustments: [], status: "LOCKED" }],
    });
  }
  const render = () => renderToStaticMarkup(
    <QueryClientProvider client={client}><StaticRouter location="/">{page}</StaticRouter></QueryClientProvider>);
  render();
  if (seed) { seed(client); render(); }
  const keys = client.getQueryCache().getAll()
    .filter(query => query.options.queryFn && (!("enabled" in query.options) || query.options.enabled !== false))
    .map(query => query.queryKey);
  client.clear();
  return keys;
}

beforeEach(() => {
  Object.assign(state, { tab: "overview", admin: true, phone: false, org: "A", accrual: true });
});

describe("Nguồn dữ liệu bảng lương", () => {
  const salary = (ready = true) => enabledQueries(<ManagerSalaryPage />, ready)
    .filter(([name]) => name === "manager-salary" || name === "special-fee-prices");
  it("không tính tạm theo legacy khi cấu hình kỳ lương chưa về", () => {
    expect(salary(false)).toEqual([]);
  });
  it("đọc đúng một kỳ ở bảng kê công việc", () => {
    state.tab = "ledger";
    expect(salary()).toEqual([["manager-salary", "2026-12-01", "v5"]]);
  });
  it("đã có quyền và cấu hình thì tải song song ba kỳ dù kỳ hiện tại chưa về", () => {
    const keys = enabledQueries(<ManagerSalaryPage />, true, false);
    expect(keys.filter(([name]) => name === "manager-salary")).toHaveLength(3);
    // Phí quản lý hai tháng trước suy từ câu trả lời của kỳ đang xem; chỉ hỏi thêm khi có toà đổi giá sau đó.
    expect(keys.filter(([name]) => name === "special-fee-prices")).toEqual([["special-fee-prices", null, "2026-12"]]);
  });
  it("giữ ba kỳ và chọn đúng engine của từng tháng khi xem tổng quan", () => {
    const keys = salary();
    expect(keys.filter(([name]) => name === "manager-salary")).toEqual(expect.arrayContaining([
      ["manager-salary", "2026-12-01", "v5"], ["manager-salary", "2026-11-01", "v5", "fund"],
      ["manager-salary", "2026-10-01", "legacy", "fund"],
    ]));
    expect(keys).toHaveLength(4);
  });
  it("chờ tháng được phép xem của nhân viên trước khi tải lương", () => {
    state.admin = false;
    expect(salary()).toEqual([]);
  });
});

describe("Lương của tôi chỉ tính một lần", () => {
  const seeds: [readonly unknown[], unknown][] = [
    [["v5-config-salary-engine"], { system_v5: { salary_engine: "v5", effective_from: "2026-11-01" } }],
    [["my-manager-config"], { staff_id: "staff" }],
    [["salary-staff-month", "staff"], "2026-12-01"],
  ];
  const salary = (known: typeof seeds) => {
    const client = new QueryClient();
    for (const [key, value] of known) client.setQueryData(key, value);
    renderToStaticMarkup(<QueryClientProvider client={client}><StaticRouter location="/"><MySalaryPage /></StaticRouter></QueryClientProvider>);
    const keys = client.getQueryCache().findAll({ queryKey: ["manager-salary"] }).map(query => query.queryKey).filter(([, period]) => period !== ""); // kỳ rỗng = hook tự tắt, không hỏi
    client.clear();
    return keys;
  };
  it("chưa biết cách tính, nhân viên hay tháng được xem thì chưa hỏi", () => {
    for (const missing of seeds) expect(salary(seeds.filter(seed => seed !== missing))).toEqual([]);
  });
  it("biết đủ thì hỏi đúng một kỳ theo đúng cách tính", () => {
    expect(salary(seeds)).toEqual([["manager-salary", "2026-12-01", "v5"]]);
  });
});

describe.each([true, false])("Phân phối lợi nhuận trên điện thoại = %s", phone => {
  // Số chính đã về: phiếu của tháng và khoản phát sinh sau chốt.
  const mainArrived = (client: QueryClient) => {
    client.setQueriesData({ predicate: ({ queryKey }) => queryKey[1] === "accrual-month" },
      () => ({ totalIncome: 0, totalExpense: 0, difference: 0, rows: [], pendingIncome: 0, pendingExpense: 0, pendingCount: 0 }));
    client.setQueriesData({ queryKey: ["profit-post-lock"] },
      () => ({ from: "2026-12-01", to: "2026-12-01", locked: [], after_lock: [] }));
  };
  const reads = (seed?: (client: QueryClient) => void) => enabledQueries(<ProfitDistributionReport />, true, true, seed).filter(([kind, sub]) =>
    (kind === "income-expenses" && sub === "stats") || (kind === "landlord-settlement" && sub === "ihome")
      || kind === "fee-config-matrix").map(key => key[0]);
  it("chờ chọn công ty", () => {
    state.phone = phone;
    state.org = "";
    expect(reads()).toEqual([]);
  });
  it("chưa có số chính thì chưa hỏi nguồn phụ", () => {
    state.phone = phone;
    expect(reads()).toEqual([]);
  });
  it("chỉ đọc nguồn dùng cho từng chế độ", () => {
    state.phone = phone;
    expect(reads(mainArrived)).toEqual(["fee-config-matrix", "landlord-settlement"]);
    state.accrual = false;
    expect(reads()).toEqual(["income-expenses"]);
  });
});
