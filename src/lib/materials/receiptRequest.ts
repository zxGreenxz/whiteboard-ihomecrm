// Khung hợp đồng — phiên C viết phần thân. Báo «vừa lập phiếu chi» cho khung nhập kho đang gắn trên trang.

export interface MaterialReceiptRequest {
  voucherIds: string[];
}

/** Gọi ngay sau khi lập phiếu chi thành công. Không có khung nào đang nghe thì không làm gì. */
export function requestMaterialReceipt(_request: MaterialReceiptRequest): void {
  throw new Error('CHUA_VIET');
}

/** Trả hàm gỡ. */
export function onMaterialReceiptRequest(_listener: (request: MaterialReceiptRequest) => void): () => void {
  throw new Error('CHUA_VIET');
}
