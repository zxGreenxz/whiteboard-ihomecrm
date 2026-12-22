/**
 * Hàng của fa_monthly_pnl / fa_monthly_pnl_accrual, khớp 1-1 RETURNS TABLE
 * (migration 20260611140000_financial_analysis_rpcs.sql).
 */
export interface FaMonthlyPnlRow {
  month: string; // 'YYYY-MM-01'
  building_id: string;
  building_name: string;
  is_virtual: boolean;
  revenue: number;
  expense: number;
  net: number;
}
