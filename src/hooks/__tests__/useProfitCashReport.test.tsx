// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useProfitCashReport } from "../useProfitCashReport";

const api = vi.hoisted(() => ({ rpc: vi.fn(), rows: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc } }));
vi.mock("@/hooks/useIncomeExpenses", async () => {
  const { useIncomeExpenseStats } = await import("../income-expenses/queries");
  return { useIncomeExpenseStats, useIncomeExpenses: api.rows };
});
const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={cache}>{children}</QueryClientProvider>;
afterEach(() => { cleanup(); cache.clear(); vi.resetAllMocks(); });

it("chờ tổng tiền, báo lỗi và tải lại cùng phạm vi, giữ đủ số liệu ngoài trang đầu", async () => {
  const reload = vi.fn();
  api.rows.mockReturnValue({ data: { data: [], totalCount: 1200 }, isPending: false, isError: false, refetch: reload });
  api.rpc.mockResolvedValueOnce({ data: null, error: new Error("offline") }).mockResolvedValueOnce({
    data: [{ cash_income: 1200, cash_expense: 800, pending_income: 100, pending_expense: 300,
      internal_income: 150, internal_expense: 0, internal_count: 1, pending_count: 2, pending_total: 400 }],
    error: null,
  });
  const filters = {
    building_ids: ["A"], start_date: "2026-12-01", end_date: "2026-12-31",
    approval_status: "ALL_ACTIVE" as const, business_result_only: false,
  };
  const view = renderHook((enabled: boolean) => useProfitCashReport(filters, 1000, enabled), { wrapper, initialProps: false });
  expect(api.rpc).not.toHaveBeenCalled();
  view.rerender(true);
  expect(view.result.current.isLoading).toBe(true);
  await waitFor(() => expect(view.result.current.isError).toBe(true));
  expect(view.result.current.stats).toBeUndefined();
  await act(async () => { await view.result.current.refetch(); });
  await waitFor(() => expect(view.result.current.isError).toBe(false));
  expect(view.result.current.isLoading).toBe(false);
  expect(view.result.current.stats).toMatchObject({ allIncome: 1450, allExpense: 1100, totalIncome: 1200, totalExpense: 800 });
  expect(api.rpc).toHaveBeenCalledTimes(2);
  expect(api.rpc).toHaveBeenLastCalledWith("get_income_expense_layer_stats", expect.objectContaining({
    p_building_ids: ["A"], p_kqkd_only: false, p_approval: "ALL_ACTIVE", p_start_date: "2026-12-01", p_end_date: "2026-12-31",
  }));
  expect(reload).toHaveBeenCalledTimes(1);
  expect(api.rows).toHaveBeenLastCalledWith(filters, { page: 1, pageSize: 1000 }, undefined, { enabled: true });
});
