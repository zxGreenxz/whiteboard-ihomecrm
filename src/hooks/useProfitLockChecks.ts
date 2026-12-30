// Tải toàn bộ kỳ phân bổ của các nhà trong phạm vi. Không dùng các bộ lọc
// xem nhanh (phòng, bên thu hoặc chi) để quyết định số chốt cả tháng.
import { useProfitIncomeReview } from './useProfitIncomeReview';
import { useProfitExpenseReview } from './useProfitExpenseReview';
import type { ProfitReviewIssue } from '@/lib/profitLockPrecheck';
import type { AccrualReportRow } from './useAccrualReport';
import { useMemo } from 'react';
import { useBuildings } from '@/hooks/useBuildings';
import { useAccrualMonthReport } from '@/hooks/useAccrualReport';
import { useFeeConfigMatrix } from '@/hooks/useFeeConfigMatrix';
import { useProfitReviewRates } from '@/hooks/useProfitReminderSettings';
import { vnTodayISO } from '@/lib/vnDate';
import { useIncomeExpenseTypes } from '@/hooks/useIncomeExpenseTypes';
import { useLandlordOperations } from '@/hooks/useLandlordSettlement';
import { orgBuildingsOf } from '@/lib/profitReportScope';
import { landlordOperatedBuildingIds } from '@/lib/profitLockPrecheck';
import {
  computeProfitReportChecks,
  findStalePendingVouchers,
  type ProfitCheckBuilding,
  type ProfitReportChecksResult,
} from '@/lib/profitReportChecks';

export interface ProfitLockChecksData {
  /** Kết quả dò cho `targetBuildingIds`; null khi chưa đủ dữ liệu, đang tải hoặc lỗi. */
  checks: ProfitReportChecksResult | null;
  /** undefined khi chưa kiểm được nguồn, [] khi đã tải thành công và không có dòng. */
  rows: AccrualReportRow[] | undefined;
  unreadableIds: readonly string[];
  issues: ProfitReviewIssue[];
  errors: string[];
  refresh: () => void;
  isLoading: boolean;
  isError: boolean;
  /** Toà vận hành cho chủ nhà trong kỳ — rỗng khi chưa tải / lỗi / không có quyền. */
  operatedBuildingIds: ReadonlySet<string>;
}

type OrgBuilding = ProfitCheckBuilding & { organization_id?: string | null };

export function useProfitLockChecks(opts: {
  organizationId: string;
  /** 'YYYY-MM-01' */
  period: string;
  targetBuildingIds: readonly string[];
  recurringExpenses?: readonly import('./useShareholderProfit').ProfitRecurringExpense[] | null;
  /** Người xem chốt được (can_lock) — tắt thì không tải dữ liệu dò. */
  enabled: boolean;
}): ProfitLockChecksData {
  const { organizationId, period, targetBuildingIds, enabled } = opts;
  const validPeriod = /^\d{4}-\d{2}-01$/.test(period);
  const active = enabled && !!organizationId && validPeriod;

  const buildingsQuery = useBuildings({ includeVirtual: true, enabled: active });
  const orgBuildings = useMemo(
    () => orgBuildingsOf((buildingsQuery.data ?? []) as OrgBuilding[], organizationId || null),
    [buildingsQuery.data, organizationId],
  );
  const realIds = useMemo(
    () => orgBuildings.filter((b) => !b.is_virtual).map((b) => b.id).sort(),
    [orgBuildings],
  );
  const targetKey = [...new Set(targetBuildingIds)].sort().join(',');
  const targets = useMemo(() => targetKey ? targetKey.split(',') : [], [targetKey]);
  const ready = active && buildingsQuery.isSuccess && targets.length > 0 && targets.every(id => realIds.includes(id));
  const scope = { organizationId, period, buildingIds: targets, enabled: ready };
  const income = useProfitIncomeReview(scope);
  const expense = useProfitExpenseReview({ ...scope, recurringExpenses: opts.recurringExpenses });

  // Tháng '' ⇒ hook trả rỗng, không truy vấn — nên `ready` phải chốt trước khi tin kết quả.
  const accrualQuery = useAccrualMonthReport(
    ready ? period.slice(0, 7) : '',
    { building_ids: targets, approval_status: 'ALL_ACTIVE', business_result_only: true },
    { businessResultOnly: true },
  );
  const feeQuery = useFeeConfigMatrix(undefined, { enabled: active });
  const typesQuery = useIncomeExpenseTypes('expense', { enabled: active });
  const operationsQuery = useLandlordOperations();

  const operatedBuildingIds = useMemo(
    () => landlordOperatedBuildingIds(operationsQuery.data?.operations, period, organizationId || null),
    [operationsQuery.data, period, organizationId],
  );

  const baseRates = useMemo(() => feeQuery.data?.filter(r => targets.includes(r.buildingId)), [feeQuery.data, targets]);
  const expenseTypes = useMemo(() => typesQuery.data?.filter(t => !t.organization_id || t.organization_id === organizationId),
    [typesQuery.data, organizationId]);
  const verified = ready && accrualQuery.isSuccess && !accrualQuery.isPlaceholderData &&
    !accrualQuery.isFetching && accrualQuery.fetchStatus !== 'paused';
  const rows = useMemo(() => verified
    ? accrualQuery.data?.rows.filter(row => row.buildingId && targets.includes(row.buildingId))
    : undefined, [verified, accrualQuery.data, targets]);
  const rates = useProfitReviewRates(period, ready, baseRates, organizationId, { rows, expenseTypes });
  const errors = [...income.errors, ...expense.errors];
  const badScope = active && buildingsQuery.isSuccess && !!targets.length && !ready;
  const queries = [buildingsQuery, accrualQuery, feeQuery, typesQuery];
  // Khi mất nguồn bổ sung vẫn đối chiếu được tiền và danh sách phiếu từ báo cáo.
  const evidenceError = rates.evidenceError && !!rates.data;
  const isError = active && (badScope || queries.some(q => q.isError) || (rates.isError && !evidenceError));
  if (isError) errors.push('Chưa đối chiếu được chi cố định và số thu chi. Tải lại danh sách nhà và dữ liệu trong kỳ.');
  else if (evidenceError) errors.push('Chưa kiểm đủ sổ và công tơ. Số tiền đã lập và đã tính lợi nhuận vẫn lấy từ báo cáo.');
  const isLoading = active && targets.length > 0 && (
    income.isLoading || expense.isLoading || rates.isLoading || rates.isFetching || queries.some(q => q.isLoading || q.isFetching));
  const today = vnTodayISO();
  const checks = useMemo(() => {
    if (!rows || isError || !rates.data || !expenseTypes || isLoading) return null;
    return computeProfitReportChecks({
      // Cùng tập phiếu với báo cáo. Hiển thị riêng số đã lập và số đã tính lợi nhuận.
      rows: rates.rows ?? rows,
      closing: true,
      period,
      organizationId,
      buildings: orgBuildings,
      feeRates: rates.data,
      expenseTypes,
      scopeBuildingIds: targets,
      skipRentBuildingIds: operatedBuildingIds,
      today,
    });
  }, [isError, isLoading, rates.data, rates.rows, expenseTypes, targets, rows, organizationId, period, today, orgBuildings, operatedBuildingIds]);

  const issues: ProfitReviewIssue[] = [...income.issues, ...expense.issues].filter(item => targets.includes(item.buildingId));
  for (const v of findStalePendingVouchers(rows ?? [], today).vouchers) {
    if (v.buildingId && !expense.unreadableIds?.includes(v.buildingId)) issues.push({
      buildingId: v.buildingId, key: v.voucherId, voucherId: v.voucherId, kind: 'stale',
      basis: JSON.stringify([v.voucherDate, v.income, v.expense]),
      label: 'Phiếu chờ quá 30 ngày', detail: v.voucherName + ' · ' + v.ageDays + ' ngày. Kiểm tra lại trạng thái và kỳ ghi nhận.',
    });
  }
  const refresh = () => {
    void buildingsQuery.refetch();
    if (!ready) return;
    void feeQuery.refetch();
    void rates.refetch();
    void typesQuery.refetch();
    void accrualQuery.refetch();
    void operationsQuery.refetch();
    income.refresh();
    expense.refresh();
  };
  return { checks, rows, issues, errors, isLoading, isError: errors.length > 0, operatedBuildingIds, refresh,
    unreadableIds: expense.unreadableIds ?? [] };
}
