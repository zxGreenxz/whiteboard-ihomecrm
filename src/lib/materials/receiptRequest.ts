// Báo «vừa lập phiếu chi» cho khung nhập kho đang gắn trên trang Thu chi.

export interface MaterialReceiptRequest {
  voucherIds: string[];
}

type Listener = (request: MaterialReceiptRequest) => void;

const listeners = new Set<Listener>();

function normalizedRequest(request: MaterialReceiptRequest): MaterialReceiptRequest {
  const voucherIds = [...new Set(request.voucherIds.filter((id) => id.trim().length > 0))];
  return { voucherIds };
}

/** Gọi ngay sau khi lập phiếu chi thành công. Không có khung nào đang nghe thì không làm gì. */
export function requestMaterialReceipt(request: MaterialReceiptRequest): void {
  const next = normalizedRequest(request);
  if (next.voucherIds.length === 0) return;
  for (const listener of [...listeners]) {
    try {
      listener(next);
    } catch {
      // Việc lập phiếu đã thành công. Hộp nhập kho chỉ là bước gợi ý, nên không làm lỗi lan ngược.
    }
  }
}

/** Trả hàm gỡ. */
export function onMaterialReceiptRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
