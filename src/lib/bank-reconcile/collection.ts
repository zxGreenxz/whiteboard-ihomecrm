import type { Collection } from './service';

export type SavedCollection = Collection & { recovered: boolean; label: string };

// Tiền đã ghi. Lỗi dựng dữ kiện hoặc mở đối soát không được đi vào đường thử lại thu.
export function reconcileAfterPayment(work: () => void) {
  const failed = () => console.warn('Đã ghi thu, chưa mở được đối soát.');
  try {
    void Promise.resolve(work()).catch(failed);
  } catch {
    failed();
  }
}

// Lần được khôi phục có thể có hình thức thu khác với biểu mẫu đang nhập.
export function savedCollection(result: Record<string, unknown> | undefined, invoiceId: string, label: string,
  hasTransfer: boolean): SavedCollection[] {
  if (!result || result.invoice_id !== invoiceId || typeof result.collection_id !== 'string') return [];
  const recovered = result.recovered === true;
  if (!recovered && !hasTransfer) return [];
  return [{ invoiceId, collectionId: result.collection_id, recovered, label }];
}
