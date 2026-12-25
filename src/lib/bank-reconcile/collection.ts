import type { Collection } from './service';

export type SavedCollection = Collection & { recovered: boolean; label: string };

// Lần được khôi phục có thể có hình thức thu khác với biểu mẫu đang nhập.
export function savedCollection(result: Record<string, unknown> | undefined, invoiceId: string, label: string,
  hasTransfer: boolean): SavedCollection[] {
  if (!result || result.invoice_id !== invoiceId || typeof result.collection_id !== 'string') return [];
  const recovered = result.recovered === true;
  if (recovered ? result.has_transfer !== true : !hasTransfer) return [];
  return [{ invoiceId, collectionId: result.collection_id, recovered, label }];
}
