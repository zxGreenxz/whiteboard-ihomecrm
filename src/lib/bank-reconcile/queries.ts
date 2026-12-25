import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { bank, BankError } from './service';
import { flagKey, flagLifetime } from './context';

export type Scope = { org: string; actor: string; permissions: number };
export const ledgerRoot = ({ org, actor }: Pick<Scope, 'org' | 'actor'>) => ['bank-reconcile-ledger', org, actor] as const;

// Mỗi query giữ lỗi riêng theo công ty, người và quyền. Không kéo dài tuổi cache.
const failedPage = new WeakMap<object, string>();
const page = () => globalThis.location?.pathname ?? '';

export function useBankFlags(scope: Scope, enabled = true) {
  return useQuery({
    queryKey: flagKey(scope),
    queryFn: async ({ client, queryKey }) => {
      const path = page();
      try {
        return await bank.flags(scope.org);
      } catch (error) {
        const query = client.getQueryCache().find({ queryKey, exact: true });
        if (query) failedPage.set(query, path);
        throw error;
      }
    },
    enabled: query => enabled && !(query.state.status === 'error' &&
      failedPage.get(query) === page() && Date.now() - query.state.errorUpdatedAt < 5 * 60_000),
    staleTime: flagLifetime, gcTime: flagLifetime, retry: false, refetchOnWindowFocus: false,
    meta: { silent: true }, networkMode: 'always',
  });
}

// Máy khác có thể vừa tắt công tắc. Chỉ làm mới cấu hình khi RPC từ chối,
// không lặp lại thao tác và không đợi hết tuổi cache của cờ.
export function useDenied(scope: Scope | null, error?: unknown) {
  const client = useQueryClient();
  const { org, actor, permissions } = scope ?? {};
  const refresh = useCallback((issue: unknown) => {
    if (!org || !actor || permissions === undefined || !(issue instanceof BankError) || issue.code !== '42501') return;
    const filter = { queryKey: flagKey({ org, actor, permissions }), exact: true };
    const query = client.getQueryCache().find(filter);
    if (query) failedPage.delete(query);
    void client.invalidateQueries(filter, { cancelRefetch: false });
  }, [client, org, actor, permissions]);
  useEffect(() => { refresh(error); }, [error, refresh]);
  return refresh;
}

export function useBankEnabled(scope: Scope) {
  const flag = useBankFlags(scope);
  return { data: flag.data?.enabled, aiEnabled: flag.data?.aiEnabled, isError: flag.isError };
}

// Dùng chung cho mọi dòng và mọi đợt. Lệnh ghi thu không đi qua hàng đợi này.
function queue() {
  const waiting: Array<() => void> = [];
  let active = 0;
  return async function limited<T>(signal: AbortSignal, work: () => Promise<T>) {
    if (active >= 2) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
export const limited = queue();
// Xếp hạng có thể chờ Edge lâu. Không cản dò và không mở hàng chục lượt đồng thời.
export const limitedRank = queue();
