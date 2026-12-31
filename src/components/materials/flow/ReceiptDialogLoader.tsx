import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ReconcileBoundary } from '@/components/bank-reconcile/ReconcileBoundary';
import { importInBackground } from '@/lib/chunkReload';
import { deferDialog } from '@/lib/deferDialog';
import type { VoucherReceiptDialogProps } from './VoucherReceiptDialog';

function LoadFailed({ onFailed }: { onFailed: () => void }) {
  useEffect(onFailed, [onFailed]);
  return null;
}

function LoadOnce({ onFailed, ...props }: VoucherReceiptDialogProps & { onFailed: () => void }) {
  const [VoucherReceiptDialog] = useState(() => deferDialog(
    () => importInBackground(() => import('./VoucherReceiptDialog')),
  ));
  return (
    <ReconcileBoundary fallback={() => <LoadFailed onFailed={onFailed} />}>
      <VoucherReceiptDialog {...props} />
    </ReconcileBoundary>
  );
}

/** Bảng «Nhập kho» nạp lười. Rớt mạng thì báo rồi đóng, không tải lại cả trang đang nhập dở; bấm lại là nạp lượt mới. */
export default function ReceiptDialogLoader(props: VoucherReceiptDialogProps) {
  const [attempt, setAttempt] = useState(0);
  const failed = () => {
    toast.error('Chưa mở được bảng Nhập kho. Kiểm tra mạng rồi bấm lại.', { id: 'material-receipt-load' });
    setAttempt(attempt + 1);
    props.onOpenChange(false);
  };
  return <LoadOnce key={attempt} {...props} onFailed={failed} />;
}
