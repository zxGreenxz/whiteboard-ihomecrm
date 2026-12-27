import type { Collection } from './service';

export type ReceiptPart = Collection & { month?: string; amount: number; voucherIds?: string[] };
export type ReceiptNotice = { parts: ReceiptPart[]; voucherIds: string[]; total?: number };
export type SavedCollection = { recovered: boolean; label: string } & (
  Collection | { collectionId: string; notice: ReceiptNotice }
);

// Tiền đã ghi. Lỗi dựng dữ kiện hoặc mở đối soát không được đi vào đường thử lại thu.
export function reconcileAfterPayment(work: () => void) {
  const failed = () => console.warn('Đã ghi thu, chưa mở được đối soát.');
  try {
    void Promise.resolve(work()).catch(failed);
  } catch {
    failed();
  }
}

// Hợp đồng trả invoice_id của tờ đã bấm nhưng collection_id của phần đầu tiên.
// Chỉ phần con mới cho biết khoản thu thực sự thuộc hoá đơn nào.
function receiptParts(value: unknown): ReceiptPart[] {
  if (!Array.isArray(value)) return [];
  const parts: ReceiptPart[] = [];
  for (const part of value) {
    const amount = part?.amount ?? (part?.gross_amount - (part?.change_amount ?? 0));
    if (typeof part?.invoice_id !== 'string' || !part.invoice_id ||
        typeof part.collection_id !== 'string' || !part.collection_id ||
        !Number.isFinite(amount) || amount <= 0) return [];
    const month = typeof part.billing_month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(part.billing_month)
      ? part.billing_month : undefined;
    const voucherIds = Array.isArray(part.voucher_ids)
      ? part.voucher_ids.filter((id: unknown) => typeof id === 'string' && id) : undefined;
    parts.push({ invoiceId: part.invoice_id, collectionId: part.collection_id, amount, month, voucherIds });
  }
  return parts;
}

// Lần được khôi phục có thể có hình thức thu khác với biểu mẫu đang nhập.
export function savedCollection(result: Record<string, unknown> | undefined, invoiceId: string, label: string,
  hasTransfer: boolean): SavedCollection[] {
  if (!result || result.invoice_id !== invoiceId || typeof result.collection_id !== 'string' || !result.collection_id) return [];
  const recovered = result.recovered === true;
  if (!recovered && !hasTransfer) return [];
  if ('parts' in result || 'receipt_id' in result || (recovered && result.singleInvoice !== true)) {
    const parts = receiptParts(result.parts);
    const total = typeof result.applied_amount === 'number' && Number.isFinite(result.applied_amount) ? result.applied_amount : undefined;
    // Nếu tổng đã phân bổ lớn hơn phần duy nhất trả về thì biên nhận còn thiếu phần.
    const part = parts.length === 1 ? parts[0] : undefined;
    if (part && (total == null || Math.round(part.amount * 100) >= Math.round(total * 100))) {
      const month = part.month?.split('-').reverse().join('/');
      return [{ invoiceId: part.invoiceId, collectionId: part.collectionId, recovered,
        label: month ? 'Hoá đơn tháng ' + month : 'Hoá đơn' }];
    }
    const voucherIds = Array.isArray(result.tenders)
      ? result.tenders.flatMap(t => typeof t?.voucher_id === 'string' && t.voucher_id ? [t.voucher_id] : [])
      : parts.flatMap(part => part.voucherIds ?? []);
    return [{ collectionId: result.collection_id, recovered, label, notice: { parts, voucherIds, total } }];
  }
  return [{ invoiceId, collectionId: result.collection_id, recovered, label }];
}
