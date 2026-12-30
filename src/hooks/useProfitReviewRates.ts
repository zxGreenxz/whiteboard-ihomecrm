import { useMemo } from 'react';
import type { ProfitCheckFeeRate } from '@/lib/profitReportChecks';
import { useProfitFeeRates, type ProfitFeeSources } from './useProfitFeeRates';
import { useProfitReminderSettings } from './useProfitReminderSettings';

/** Giữ trình sửa lịch độc lập với truy vấn chứng từ và các phụ thuộc của báo cáo. */
export function useProfitReviewRates(period: string, enabled: boolean, fees: readonly ProfitCheckFeeRate[] | undefined,
  org: string | null | undefined, sources: ProfitFeeSources) {
  const settings = useProfitReminderSettings(period, enabled, org);
  const combined = useMemo(() => {
    if (!settings.data || !fees) return undefined;
    const indexed = new Map(settings.data.map(r => [r.buildingId + ':' + r.feeCategory, r]));
    return fees.map((fee): ProfitCheckFeeRate => indexed.get(fee.buildingId + ':' + fee.feeCategory) ??
      { ...fee, basis: 'UNVERIFIED', canReadLimits: false });
  }, [settings.data, fees]);
  const detail = useProfitFeeRates(period, enabled, combined, org, sources);
  return {
    ...detail, isLoading: settings.isLoading || detail.isLoading, isFetching: settings.isFetching || detail.isFetching,
    isError: settings.isError || detail.isError,
    refetch: () => { void settings.refetch(); detail.refetch(); },
  };
}
