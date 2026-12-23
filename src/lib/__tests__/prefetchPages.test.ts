// @vitest-environment jsdom
// Tải trước các trang danh sách nặng: chỉ trang được xem, không tải nền khi máy hạn chế dữ liệu, huỷ khi rời màn.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

vi.mock("@/hooks/useJobs", () => ({
  jobsQuery: () => ({ queryKey: ["jobs", "prefetch"], queryFn: () => [] }),
}));
vi.mock("@/hooks/useInvoices", () => ({
  invoicesListQuery: () => ({ queryKey: ["invoices", "prefetch"], queryFn: () => [] }),
  invoiceStatisticsQuery: () => ({ queryKey: ["invoice-statistics", "prefetch"], queryFn: () => [] }),
}));
vi.mock("@/hooks/useIncomeExpenses", () => ({
  incomeExpensesListQuery: () => ({ queryKey: ["income-expenses", "prefetch"], queryFn: () => [] }),
  incomeExpenseStatsQuery: () => ({ queryKey: ["income-expenses", "stats"], queryFn: () => [] }),
  EMPTY_INCOME_EXPENSE_FILTERS: {},
}));
vi.mock("@/hooks/useContracts", () => ({
  contractsPagedQuery: () => ({ queryKey: ["contracts", "prefetch"], queryFn: () => [] }),
  contractStatsQuery: () => ({ queryKey: ["contracts", "stats"], queryFn: () => [] }),
}));
// warmRouteChunk nạp chunk trang — thay bằng module rỗng để test không kéo cả trang.
vi.mock("@/pages/payments/IncomeExpensePage", () => ({ default: null }));
vi.mock("@/pages/payments/IncomeExpenseMobilePage", () => ({ default: null }));
vi.mock("@/pages/TaskManagementPage", () => ({ default: null }));
vi.mock("@/pages/TasksMobilePage", () => ({ default: null }));
vi.mock("@/pages/invoices/InvoicesPage", () => ({ default: null }));
vi.mock("@/pages/invoices/InvoicesMobilePage", () => ({ default: null }));

import type { PermissionsMap } from "@/lib/permissions";
import { duocXemDomain, prefetchDomain, prefetchHeavyPages } from "@/lib/prefetchPages";

describe("prefetchPages: tải trước trang danh sách", () => {
  let qc: QueryClient;
  let prefetch: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
    qc = new QueryClient();
    prefetch = vi.spyOn(qc, "prefetchQuery").mockResolvedValue(undefined);
  });

  afterEach(() => {
    qc.clear();
    sessionStorage.removeItem("flt:income-expense:viewMode");
    sessionStorage.removeItem("flt:income-expense-mb:viewMode");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("chỉ tải trước trang được xem; super admin xem được mọi trang", () => {
    prefetchHeavyPages(qc, { tasks: { view: true }, invoices: { view: false } });
    expect(prefetch).toHaveBeenCalledTimes(1);
    const superAdmin = { __superadmin: true } as unknown as PermissionsMap;
    expect(duocXemDomain(superAdmin, "contracts")).toBe(true);
    expect(duocXemDomain(superAdmin, "income-expenses")).toBe(true);
    expect(duocXemDomain({}, "contracts")).toBe(false);
  });

  it.each([{ saveData: true }, { effectiveType: "slow-2g" }, { effectiveType: "2g" }])(
    "không tải nền khi hạn chế dữ liệu %o, vẫn tải theo thao tác",
    (connection) => {
      const perms = { tasks: { view: true } };
      vi.stubGlobal("navigator", { connection });
      prefetchHeavyPages(qc, perms);
      expect(prefetch).not.toHaveBeenCalled();
      prefetchDomain(qc, "jobs");
      expect(prefetch).toHaveBeenCalledTimes(1);
    },
  );

  it("huỷ lượt tải điện thoại khi rời trang và kiểm lại kết nối ngay trước tải", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const perms = { tasks: { view: true } };
    const connection = { saveData: false };
    vi.stubGlobal("navigator", { connection });
    const cancel = prefetchHeavyPages(qc, perms);
    cancel();
    vi.runOnlyPendingTimers();
    expect(prefetch).not.toHaveBeenCalled();
    prefetchHeavyPages(qc, perms);
    connection.saveData = true;
    vi.runOnlyPendingTimers();
    expect(prefetch).not.toHaveBeenCalled();
    connection.saveData = false;
    prefetchHeavyPages(qc, perms);
    vi.runOnlyPendingTimers();
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("phiếu tổng không tải trước danh sách phiếu lẻ, mobile=%s", mobile => {
    vi.stubGlobal("matchMedia", () => ({ matches: mobile }));
    const key = mobile ? "flt:income-expense-mb:viewMode" : "flt:income-expense:viewMode";
    sessionStorage.setItem(key, JSON.stringify("batch"));
    prefetchDomain(qc, "income-expenses");
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch.mock.calls[0][0].queryKey).toEqual(["income-expenses", "stats"]);
    sessionStorage.removeItem(key);
    prefetch.mockClear();
    prefetchDomain(qc, "income-expenses");
    expect(prefetch).toHaveBeenCalledTimes(2);
  });
});
