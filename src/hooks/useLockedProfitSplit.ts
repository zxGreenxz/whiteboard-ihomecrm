import { useMemo } from 'react';
import { splitLockedProfit, type LockedSplitRow } from '@/lib/profitOverviewCoverage';
import { useLandlordIhomeProfit } from './useLandlordSettlement';

/** Luỹ kế mọi kỳ đã giữ lại, độc lập với tháng người xem đang lọc ở báo cáo. */
export function useLockedProfitSplit(rows: readonly LockedSplitRow[]) {
  const months = useMemo(() => rows.flatMap(row =>
    row.status === 'LOCKED' && row.period_month && row.unallocated_profit &&
    (row.unallocated_disposition === 'RETAINED_EARNINGS' || row.unallocated_disposition === 'LEGACY_RETAINED_UNALLOCATED')
      ? [row.period_month] : [],
  ).sort(), [rows]);
  const shares = useLandlordIhomeProfit(months[0] ?? null, months.at(-1) ?? null);
  const lockedSplit = useMemo(() => splitLockedProfit(rows, shares.data), [rows, shares.data]);
  const splitMessage = !months.length || shares.data ? null
    : shares.isError ? 'Chưa tách được tiền chủ nhà' : 'Đang tách tiền chủ nhà';
  return { lockedSplit, splitMessage };
}
