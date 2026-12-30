// Khung hợp đồng — phiên B viết phần thân. Phần tính thuần: không gọi mạng, không đọc giờ hệ thống.
import type {
  DraftProblem, FlowCandidateJob, FlowReceipt, FlowVoucher, LineUse, MaterialAiReading, MaterialMatchData,
  ReceiptDraft, ReceiveVoucherInput,
} from '@/types/materialFlow';

/** Dựng bản nháp nhập kho từ tên phiếu, danh mục và (nếu có) kết quả AI. */
export function buildReceiptDraft(_voucher: FlowVoucher, _data: MaterialMatchData, _ai: MaterialAiReading | null): ReceiptDraft {
  throw new Error('CHUA_VIET');
}

/** Bản nháp để sửa một phiếu nhập đã ghi. Tổng tiền các dòng khớp số tiền HIỆN TẠI của phiếu chi. */
export function draftFromReceipt(_voucher: FlowVoucher, _receipt: FlowReceipt): ReceiptDraft {
  throw new Error('CHUA_VIET');
}

/** Việc hợp nhất để nhận vật tư của phiếu; không việc nào đủ gần thì null. */
export function pickJobForVoucher(_voucher: FlowVoucher, _lineTexts: readonly string[]): FlowCandidateJob | null {
  throw new Error('CHUA_VIET');
}

/** Mặc định «dùng ngay» của một dòng theo nơi mua, số lượng và việc hợp nhất. null = cất kho. */
export function defaultLineUse(_voucher: FlowVoucher, _quantity: number, _job: FlowCandidateJob | null): LineUse | null {
  throw new Error('CHUA_VIET');
}

/**
 * Chia `total` đồng theo trọng số thành số nguyên có tổng ĐÚNG bằng `total` (phần dư lớn nhất nhận trước).
 * Trọng số null hoặc toàn 0 ⇒ chia đều.
 */
export function allocateAmounts(_total: number, _weights: ReadonlyArray<number | null>): number[] {
  throw new Error('CHUA_VIET');
}

/** Tiền phiếu chi trừ tiền các món trừ tiền ngoài kho. 0 là khớp. */
export function draftBalance(_draft: ReceiptDraft, _voucherTotal: number): number {
  throw new Error('CHUA_VIET');
}

/** Lỗi chặn lưu, theo đúng thứ tự hiện trên màn hình. */
export function validateReceiptDraft(_draft: ReceiptDraft, _voucherTotal: number): DraftProblem[] {
  throw new Error('CHUA_VIET');
}

/** Đổi bản nháp hợp lệ thành lời gọi máy chủ. Ném lỗi nếu còn lỗi chặn. */
export function toReceiveInput(_args: {
  voucher: FlowVoucher;
  draft: ReceiptDraft;
  requestId: string;
  expectedPurchaseId: string | null;
}): ReceiveVoucherInput {
  throw new Error('CHUA_VIET');
}
