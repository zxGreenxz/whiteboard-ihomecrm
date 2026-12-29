import { useMemo } from 'react';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import { splitLockedProfit, type LockedSplitRow } from '@/lib/profitOverviewCoverage';
import type { ProfitMonthly, useProfitMonthly } from './useShareholderProfit';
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

// readProfitMonthly giữ cả các cột phiên bản của profit_monthly.
type Snapshot = ProfitMonthly & { revision_number?: number; updated_at?: string };
type MonthlySource = Pick<ReturnType<typeof useProfitMonthly>, 'data' | 'isError' | 'isFetching' | 'isPlaceholderData' | 'fetchStatus'>;

// Cùng phạm vi với ma trận đối chiếu, kể cả khi chỉ hiển thị tổng.
const canViewProfit = (perms: PermsLike, buildingId?: string) =>
  canUse(perms, 'shareholder_profit', 'view', buildingId) &&
  canUse(perms, 'shareholder_profit', 'view_building_totals', buildingId);

const buildingMonth = (row: Pick<ProfitMonthly, 'building_id' | 'period_month'>) =>
  `${row.building_id}:${row.period_month.slice(0, 7)}`;

function moreRecent(row: Snapshot, previous: Snapshot) {
  const revision = (row.revision_number ?? 0) - (previous.revision_number ?? 0);
  if (revision) return revision > 0;
  const time = row.updated_at ?? row.locked_at;
  const priorTime = previous.updated_at ?? previous.locked_at;
  if (time && priorTime && time !== priorTime) return Date.parse(time) > Date.parse(priorTime);
  // Nếu không phân biệt được hai bản thì không khôi phục một kỳ đã mở khoá.
  return row.status === 'DRAFT';
}

function currentLocks(rows: readonly Snapshot[], organizationId: string | null, perms: PermsLike) {
  if (!organizationId) return [];
  const current = new Map<string, Snapshot>();
  for (const row of rows) {
    if (row.organization_id !== organizationId || !canViewProfit(perms, row.building_id)) continue;
    const key = buildingMonth(row);
    const previous = current.get(key);
    if (!previous || moreRecent(row, previous)) current.set(key, row);
  }
  // Phải chọn bản hiện hành trước khi lọc LOCKED vì mở khoá đưa bản mới về DRAFT.
  return [...current.values()].filter(row => row.status === 'LOCKED');
}

const unavailable = (splitMessage: string) => ({
  profitMonthly: [], lockedSplit: null, retained: null, fundRows: null, splitMessage,
});

const hasAmount = (row: Snapshot): row is Snapshot & { unallocated_profit: number } =>
  Number.isFinite(row.unallocated_profit);

/** Tổng quan quản lý loại cả toà vận hành đúng tháng đó, kể cả khi không có phần giữ lại. */
export function useOverviewLockedProfit(monthly: MonthlySource, organizationId: string | null, perms: PermsLike) {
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
  else if (locks.length && shares.isError) splitMessage = 'Chưa xác định được tòa vận hành';
  else if (locks.length && (!shares.data || shares.isLoading || shares.isFetching || shares.isPlaceholderData || shares.fetchStatus === 'paused')) {
    splitMessage = 'Đang xác định tòa vận hành';
  }

  return useMemo(() => {
    if (splitMessage) return unavailable(splitMessage);
    const operated = new Set(shares.data?.map(buildingMonth));
    const profitMonthly = locks.filter(row => !operated.has(buildingMonth(row)));
    const fundRows = profitMonthly.filter(isRetained);
    if (!fundRows.every(hasAmount)) return unavailable('Thiếu số lợi nhuận giữ lại của kỳ đã chốt');

    // unallocated_profit đã trừ các phần phân bổ. Không tách tiền chủ nhà lần nữa.
    const lockedSplit = splitLockedProfit(profitMonthly);
    const retained = lockedSplit.retained + lockedSplit.legacyRetained;
    return { profitMonthly, lockedSplit, retained, fundRows, splitMessage };
  }, [locks, shares.data, splitMessage]);
}
