import { useRef, useState, type ChangeEvent } from 'react';
import { toast } from 'sonner';
import { uploadReceiptToStorage, validateReceiptFile } from '@/lib/receiptUpload';
import { createReceiptProgress, type ReceiptProgress } from '@/lib/receiptProgress';
import { warmUploadConnection } from '@/lib/storage/resilientUpload';

/** Phiếu tổng trên máy tính và điện thoại có bản nháp riêng, dùng cùng luồng tải. */
export function useBatchReceipts() {
  const [batchAtts, setBatchAtts] = useState<string[]>([]);
  const [batchProgress, setBatchProgress] = useState<ReceiptProgress | null>(null);
  const batchFileRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const pickBatchFile = () => {
    if (busy.current) return;
    warmUploadConnection();
    batchFileRef.current?.click();
  };
  const onBatchFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy.current) return;
    const err = validateReceiptFile(file);
    if (err) { toast.error(err); return; }
    busy.current = true;
    const progress = createReceiptProgress();
    setBatchProgress(progress);
    try {
      const url = await uploadReceiptToStorage(file, undefined, progress.report);
      progress.confirmed();
      setBatchAtts(a => [...a, url]);
      toast.success('Đã tải ảnh phiếu tổng 100%. Bấm Lưu để lưu phiếu.');
    } catch {
      toast.error(`Chưa tải được ảnh ${file.name}. Giữ ảnh để tải lại. Ảnh này chưa được thêm vào phiếu tổng.`);
    } finally {
      busy.current = false;
      setBatchProgress(null);
    }
  };
  return { batchAtts, setBatchAtts, batchFileRef, batchProgress, pickBatchFile, onBatchFile };
}
