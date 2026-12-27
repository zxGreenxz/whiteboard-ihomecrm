import { uploadProgressText, type UploadProgress } from './storage/resilientUpload';

/** Chỉ nhãn của ảnh đang gửi vẽ lại theo từng đợt byte, tránh vẽ lại cả bảng. */
export function createReceiptProgress() {
  const listeners = new Set<() => void>();
  let label = 'Chuẩn bị ảnh 0%';
  const set = (next: string) => {
    if (label === next) return;
    label = next;
    listeners.forEach(notify => notify());
  };
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    read: () => label,
    report: (p: UploadProgress) => set(p.phase === 'waiting' ? '99% · Chờ xác nhận…' : uploadProgressText(p)),
    confirmed: () => set('Đã tải ảnh 100%'),
  };
}

export type ReceiptProgress = ReturnType<typeof createReceiptProgress>;
