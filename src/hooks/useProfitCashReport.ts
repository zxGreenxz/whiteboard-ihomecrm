import { useIncomeExpenses, useIncomeExpenseStats, type IncomeExpenseFilters } from "@/hooks/useIncomeExpenses";

/** Danh sách tiền mặt bị giới hạn theo màn hình, tổng luôn lấy đủ theo cùng bộ lọc.
 * Chờ cả hai trước khi hiển thị, kể cả khi danh sách đã có sẵn trong cache. */
export function useProfitCashReport(filters: IncomeExpenseFilters, pageSize: number, enabled: boolean) {
  const rows = useIncomeExpenses(filters, { page: 1, pageSize }, undefined, { enabled });
  const stats = useIncomeExpenseStats(filters, {
    enabled,
    businessResultOnly: filters.business_result_only ?? false,
    inlineErrors: true,
  });
  return {
    data: rows.data,
    stats: stats.data,
    isLoading: enabled && (rows.isPending || stats.isPending),
    isError: enabled && (rows.isError || stats.isError),
    refetch: () => Promise.all([rows.refetch(), stats.refetch()]),
  };
}
