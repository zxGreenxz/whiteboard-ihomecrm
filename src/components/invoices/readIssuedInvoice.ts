import { isCancelledError } from '@tanstack/react-query';
import type { useInvoice } from '@/hooks/useInvoices';

// A realtime invalidation can cancel this read and start another one. By default
// refetch then resolves with the old cache, which an editor would keep as its
// snapshot. Join the replacement once, or ask for an explicit retry on failure.
export async function readIssuedInvoice(refetch: ReturnType<typeof useInvoice>['refetch']) {
  for (const cancelRefetch of [true, false]) {
    try {
      const result = await refetch({ cancelRefetch, throwOnError: true });
      if (result.isFetching) continue;
      if (result.isPaused) return { status: 'interrupted' } as const;
      if (result.isError || result.error || !result.data) {
        return { status: 'failed', cause: result.error } as const;
      }
      return { status: 'ready', invoice: result.data } as const;
    } catch (error) {
      if (!isCancelledError(error)) return { status: 'failed', cause: error } as const;
    }
  }
  return { status: 'interrupted' } as const;
}
