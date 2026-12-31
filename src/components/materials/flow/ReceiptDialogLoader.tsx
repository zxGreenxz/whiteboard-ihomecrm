import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ReconcileBoundary } from '@/components/bank-reconcile/ReconcileBoundary';
import { importInBackground } from '@/lib/chunkReload';
import { deferDialog } from '@/lib/deferDialog';
import type { VoucherReceiptDialogProps } from './VoucherReceiptDialog';

const defer = () => deferDialog(() => importInBackground(() => import('./VoucherReceiptDialog')));
/** Dùng chung cho cả trang nên lần mở sau hiện ngay. Rớt mạng thì thay bằng lượt nạp mới, bấm lại là thử lại. */
let VoucherReceiptDialog = defer();

function LoadFailed({ onFailed }: { onFailed: () => void }) {
  useEffect(onFailed, [onFailed]);
  return null;
}

/** Bảng «Nhập kho» nạp lười. Rớt mạng thì báo rồi đóng, không tải lại cả trang đang nhập dở. */
export default function ReceiptDialogLoader(props: VoucherReceiptDialogProps) {
  const [attempt, setAttempt] = useState(0);
  const failed = () => {
    toast.error('Chưa mở được bảng Nhập kho. Kiểm tra mạng rồi bấm lại.', { id: 'material-receipt-load' });
    VoucherReceiptDialog = defer();
    setAttempt(attempt + 1);
    props.onOpenChange(false);
  };
  return (
    <ReconcileBoundary key={attempt} fallback={() => <LoadFailed onFailed={failed} />}>
      <VoucherReceiptDialog {...props} />
    </ReconcileBoundary>
  );
}
