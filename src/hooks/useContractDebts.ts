import { useQuery, useQueryClient } from '@tanstack/react-query';
import { collectionByContract, readEnabledContractDebts } from '@/lib/contractCollectionRpc';

const meta = { errorDisplay: 'inline', label: 'công nợ của hợp đồng' } as const;

export function useContractDebts(org: string | null | undefined, ids: readonly (string | null | undefined)[], enabled = true, preloadFlag = false) {
  const client = useQueryClient();
  const contracts = [...new Set(ids.filter((id): id is string => !!id))].sort();
  const hasContracts = !!org && contracts.length > 0;
  const active = enabled && hasContracts;
  const flagKey = ['contract-collection-debts', org, 'flag'];
  const debtKey = ['contract-collection-debts', org, contracts];
  // Công tắc dùng chung cả công ty. Thêm phòng không làm mất kết quả TẮT.
  const flag = useQuery({
    queryKey: flagKey,
    queryFn: () => collectionByContract(org),
    enabled: active || (preloadFlag && hasContracts),
    meta,
    refetchOnWindowFocus: false,
  });
  const on = active && flag.data === true;
  const query = useQuery({
    queryKey: debtKey,
    queryFn: () => readEnabledContractDebts(contracts),
    enabled: on,
    meta,
    refetchOnWindowFocus: false,
  });
  const rows = on ? query.data : undefined;
  const missing = (active && flag.data === undefined) || (on && rows === undefined);
  const error = flag.isError || flag.isPaused || (on && (query.isError || query.isPaused));
  const fetching = flag.isFetching || (on && query.isFetching);
  return {
    rows,
    loading: missing && !error,
    failed: missing && error,
    refreshing: on && !missing && fetching,
    refreshFailed: on && !missing && error && !fetching,
    retry: async () => {
      // refetch() dùng lại lượt đầu còn treo nếu chưa có dữ liệu.
      if (!on || flag.isError || flag.isPaused) {
        if (flag.isFetching) await client.cancelQueries({ queryKey: flagKey, exact: true });
        const result = await flag.refetch();
        if (!result.data || result.isError) return;
      }
      if (on) {
        if (query.isFetching) await client.cancelQueries({ queryKey: debtKey, exact: true });
        await query.refetch();
      }
    },
  };
}
