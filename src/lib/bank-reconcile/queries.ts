import { useQuery } from '@tanstack/react-query';
import { bank } from './service';
import { flagKey, flagLifetime } from './context';

export type Scope = { org: string; actor: string; permissions: number };

export function useBankFlags(scope: Scope, enabled = true) {
  return useQuery({
    queryKey: flagKey(scope), queryFn: () => bank.flags(scope.org), enabled,
    staleTime: flagLifetime, gcTime: flagLifetime, retry: false, refetchOnWindowFocus: false,
    meta: { silent: true }, networkMode: 'always',
  });
}

export function useBankEnabled(scope: Scope) {
  const flag = useBankFlags(scope);
  return { data: flag.data?.enabled, aiEnabled: flag.data?.aiEnabled, isError: flag.isError };
}

// Dùng chung cho mọi dòng và mọi đợt. Lệnh ghi thu không đi qua hàng đợi này.
const waiting: Array<() => void> = [];
let active = 0;
export async function limited<T>(signal: AbortSignal, work: () => Promise<T>) {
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
}
