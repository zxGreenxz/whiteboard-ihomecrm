// Khung hợp đồng — phiên C viết phần thân. Bảng nhập kho từ phiếu chi, đi lần lượt nhiều phiếu.
export interface VoucherReceiptDialogProps {
  voucherIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Gọi sau mỗi phiếu đã ghi, để hàng chờ, hoặc bỏ qua. */
  onAnswered?: (voucherId: string) => void;
}

export default function VoucherReceiptDialog(_props: VoucherReceiptDialogProps) {
  return null;
}
