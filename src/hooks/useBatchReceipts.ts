import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { toast } from 'sonner';
import { uploadReceiptToStorage, validateReceiptFile } from '@/lib/receiptUpload';
import { createReceiptProgress, type ReceiptProgress } from '@/lib/receiptProgress';
import { warmUploadConnection } from '@/lib/storage/resilientUpload';

/** Phiếu tổng trên máy tính và điện thoại có bản nháp riêng, dùng cùng luồng tải. */
export function useBatchReceipts(period: string) {
  const [batchAtts, setBatchAtts] = useState<string[]>([]);
  const [batchProgress, setBatchProgress] = useState<ReceiptProgress | null>(null);
  const batchFileRef = useRef<HTMLInputElement>(null);
  // Giữ nguyên cả bản nháp khi xem kỳ khác, kể cả lúc kho chưa trả lời.
  const [receiptPeriod, setReceiptPeriod] = useState<string | null>(null);
  const otherPeriod = receiptPeriod && receiptPeriod !== period ? receiptPeriod : null;
  const pickedFor = useRef<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  const resetBatchImages = () => {
    active.current?.abort();
    active.current = null;
    pickedFor.current = null;
    setBatchProgress(null);
    setBatchAtts([]);
    setReceiptPeriod(null);
  };
  const pickBatchFile = () => {
    if (active.current || otherPeriod) return;
    pickedFor.current = period;
    warmUploadConnection();
    batchFileRef.current?.click();
  };
  const onBatchFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const selectedPeriod = pickedFor.current;
    pickedFor.current = null;
    if (!file || active.current) return;
    if (otherPeriod || (selectedPeriod && selectedPeriod !== period)) {
      toast.error('Đã đổi kỳ. Hãy chọn lại ảnh cho đúng phiếu tổng.');
      return;
    }
    const err = validateReceiptFile(file);
    if (err) { toast.error(err); return; }
    const controller = new AbortController();
    active.current = controller;
    setReceiptPeriod(period);
    const progress = createReceiptProgress();
    setBatchProgress(progress);
    try {
      const url = await uploadReceiptToStorage(file, undefined, progress.report, controller.signal);
      if (controller.signal.aborted) return;
      progress.confirmed();
      setBatchAtts(a => [...a, url]);
      toast.success(`Đã tải ảnh 100% cho bản nháp phiếu tổng kỳ ${period}.`);
    } catch {
      if (controller.signal.aborted) return;
      if (!batchAtts.length) setReceiptPeriod(null);
      toast.error(`Chưa tải được ảnh ${file.name}. Giữ ảnh để tải lại. Ảnh này chưa được thêm vào phiếu tổng.`);
    } finally {
      if (active.current === controller && !controller.signal.aborted) {
        active.current = null;
        setBatchProgress(null);
      }
    }
  };
  return { batchAtts, resetBatchImages, otherPeriod, batchFileRef, batchProgress, pickBatchFile, onBatchFile };
}
