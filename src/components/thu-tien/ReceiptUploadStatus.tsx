import { useSyncExternalStore } from 'react';
import type { ReceiptProgress } from '@/lib/receiptProgress';

export function ReceiptUploadStatus({ progress }: { progress: ReceiptProgress }) {
  const label = useSyncExternalStore(progress.subscribe, progress.read, progress.read);
  return <span role="status" className="ptt-nhac tabular-nums">{label}</span>;
}
