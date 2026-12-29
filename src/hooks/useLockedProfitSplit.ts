import { useMemo } from 'react';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import {
  buildingMonth, currentProfitSnapshots, splitLockedProfit, unverifiedProfitNote,
  type LockedSplitRow, type ScopedBuildingRow,
} from '@/lib/profitOverviewCoverage';
import { useBuildings } from './useBuildings';
import type { ProfitAllocation, ProfitMonthly, useProfitMonthly } from './useShareholderProfit';
import { useLandlordIhomeProfit } from './useLandlordSettlement';

const isRetained = (row: LockedSplitRow) =>
  row.unallocated_disposition === 'RETAINED_EARNINGS' || row.unallocated_disposition === 'LEGACY_RETAINED_UNALLOCATED';

/** Nơi cần tách phần giữ hộ chủ nhà vẫn dùng kết quả gần nhất khi tải lại lỗi. */
export function useLockedProfitSplit(rows: readonly LockedSplitRow[]) {
  const months = useMemo(() => rows.flatMap(row =>
    row.status === 'LOCKED' && row.period_month && row.unallocated_profit && isRetained(row)
      ? [row.period_month] : [],
  ).sort(), [rows]);
  const shares = useLandlordIhomeProfit(months[0] ?? null, months.at(-1) ?? null);
  const lockedSplit = useMemo(() => splitLockedProfit(rows, shares.data), [rows, shares.data]);
  const splitMessage = !months.length || shares.data ? null
    : shares.isError ? 'Chưa tách được tiền chủ nhà' : 'Đang tách tiền chủ nhà';
  return { lockedSplit, splitMessage };
}

type MonthlySource = Pick<ReturnType<typeof useProfitMonthly>, 'data' | 'isError' | 'isFetching' | 'isPlaceholderData' | 'fetchStatus'>;

// Cùng phạm vi với ma trận đối chiếu, kể cả khi chỉ hiển thị tổng.
const canViewProfit = (perms: PermsLike, buildingId?: string) =>
  canUse(perms, 'shareholder_profit', 'view', buildingId) &&
  canUse(perms, 'shareholder_profit', 'view_building_totals', buildingId);

function currentLocks(rows: readonly ProfitMonthly[], organizationId: string | null, perms: PermsLike) {
  if (!organizationId) return [];
  const scoped = rows.filter(row => row.organization_id === organizationId && canViewProfit(perms, row.building_id));
  return currentProfitSnapshots(scoped).filter(row => row.status === 'LOCKED');
}

/** Chỉ ghép phân bổ với bản chốt chung hiện hành đã qua lọc công ty và quyền theo tòa. */
export function allocationsForLocks(rows: readonly ProfitAllocation[], locks: readonly ProfitMonthly[]) {
  const byId = new Map(locks.map(row => [row.id, row]));
  return rows.filter(row => {
    const lock = byId.get(row.profit_monthly_id);
    return !!lock && lock.building_id === row.building_id && lock.period_month === row.period_month;
  });
}

const unavailable = (splitMessage: string) => ({
  profitMonthly: [], lockedSplit: null, retained: null, fundRows: null, splitMessage,
});

const hasAmount = (row: ProfitMonthly): row is ProfitMonthly & { unallocated_profit: number } =>
  Number.isFinite(row.unallocated_profit);

/** Tổng quan quản lý loại cả toà vận hành đúng tháng đó, kể cả khi không có phần giữ lại. */
export function useOverviewLockedProfit(monthly: MonthlySource, organizationId: string | null, perms: PermsLike) {
  const buildingsQuery = useBuildings({ includeVirtual: true });
  const buildings: ScopedBuildingRow[] | undefined = buildingsQuery.data;
  const data = monthly.isError || monthly.isPlaceholderData ? undefined : monthly.data;
  const locks = useMemo(() => currentLocks(data ?? [], organizationId, perms), [data, organizationId, perms]);
  const months = useMemo(() => locks.map(row => row.period_month).sort(), [locks]);
  const shares = useLandlordIhomeProfit(months[0] ?? null, months.at(-1) ?? null);

  let splitMessage: string | null = null;
  if (!organizationId) splitMessage = 'Chọn công ty để xem lợi nhuận';
  else if (!perms) splitMessage = 'Chưa xác định được quyền xem lợi nhuận';
  else if (!canViewProfit(perms)) splitMessage = 'Chưa có quyền xem lợi nhuận theo tòa';
  else if (monthly.isError) splitMessage = 'Chưa tải được các kỳ đã chốt';
  else if (!data || monthly.isFetching || monthly.fetchStatus === 'paused') splitMessage = 'Đang tải các kỳ đã chốt';
  else if (locks.length && buildingsQuery.isError) splitMessage = 'Chưa xác minh được danh mục tòa đang hoạt động';
  else if (locks.length && (!buildings || buildingsQuery.isFetching || buildingsQuery.isPlaceholderData || buildingsQuery.fetchStatus === 'paused')) {
    splitMessage = 'Đang xác minh danh mục tòa đang hoạt động';
  } else if (locks.length && shares.isError) splitMessage = 'Chưa xác định được tòa vận hành';
  else if (locks.length && (!shares.data || shares.isLoading || shares.isFetching || shares.isPlaceholderData || shares.fetchStatus === 'paused')) {
    splitMessage = 'Đang xác định tòa vận hành';
  }

  const result = useMemo(() => {
    if (splitMessage) return unavailable(splitMessage);
    const operated = new Set(shares.data?.map(buildingMonth));
    const listed = new Map(buildings?.map(b => [b.id, b]));
    const profitMonthly: ProfitMonthly[] = [];
    const unverified: ProfitMonthly[] = [];
    for (const row of locks) {
      if (operated.has(buildingMonth(row))) continue;
      const building = listed.get(row.building_id);
      if (!building?.organization_id || building.deleted_at) unverified.push(row);
      else if (building.organization_id === organizationId && !building.is_virtual) profitMonthly.push(row);
    }
    const note = unverifiedProfitNote(unverified);
    if (note && !profitMonthly.length) return unavailable(note);
    const fundRows = profitMonthly.filter(isRetained);
    if (!fundRows.every(hasAmount)) return unavailable('Thiếu số lợi nhuận giữ lại của kỳ đã chốt');

    // unallocated_profit đã trừ các phần phân bổ. Không tách tiền chủ nhà lần nữa.
    const lockedSplit = splitLockedProfit(profitMonthly);
    const retained = lockedSplit.retained + lockedSplit.legacyRetained;
    return { profitMonthly, lockedSplit, retained, fundRows, splitMessage: note };
  }, [locks, shares.data, splitMessage, buildings, organizationId]);
  return { ...result, buildingsQuery };
}
