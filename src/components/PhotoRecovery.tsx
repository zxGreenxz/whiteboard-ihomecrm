import { toast } from 'sonner';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { claimPhoto, currentPhotoOwner, forgetPhoto, recoveredPhotos, restoringPhoto, resumePhotos, subscribePhotos } from '@/lib/storage/photoResume';
import type { SavedPhoto } from '@/lib/storage/photoStore';
import { isR2Bucket, r2PublicUrl } from '@/lib/storage/r2Config';

const labels: Record<string, string> = {
  'payment-receipts': 'Ảnh thanh toán', 'income-expense-attachments': 'Chứng từ thu chi',
  'job-attachments': 'Ảnh công việc', 'meter-images': 'Công tơ', 'room-sale-images': 'Ảnh phòng',
  'zalo-media': 'Ảnh Zalo', 'residence-docs': 'Hồ sơ tạm trú', avatars: 'Ảnh đại diện hoặc logo',
  'vehicle-images': 'Phương tiện', 'customer-images': 'Ảnh khách hàng',
};

function useRecoveredPhotos() {
  return useSyncExternalStore(subscribePhotos, recoveredPhotos);
}

function Thumbnail({ file, download }: { file: File; download?: boolean }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (!src) return null;
  const image = <img src={src} loading="lazy" className="size-14 shrink-0 rounded-lg object-cover" alt={download ? "Ảnh đã giữ" : ""} />;
  return download ? <a className="shrink-0 text-xs underline" href={src} download={file.name}>{image}Lưu về máy</a> : image;
}

export function RecoveredPicker({ bucket, field, policy, onUse, onBusyChange }: {
  onBusyChange: (busy: boolean) => void;
  bucket: string; field: string; policy?: SavedPhoto['policy']; onUse: (url: string, photo: SavedPhoto) => void;
}) {
  const claiming = useRef(false);
  const photos = useRecoveredPhotos().filter(p => p.ready && !p.unverified && !p.capture && p.owner === currentPhotoOwner() &&
    p.bucket === bucket && p.field === field && (field === 'attachment' || p.policy === policy));
  if (!photos.length) return null;
  const attachRestored = async (photo: SavedPhoto) => {
    if (claiming.current) return;
    claiming.current = true;
    onBusyChange(true);
    try {
      const { getPublicUrl } = await import('@/lib/storage');
      const item = await claimPhoto(photo);
      if (item) onUse(isR2Bucket(bucket) ? r2PublicUrl(bucket, item.path) : getPublicUrl(bucket, item.path), item);
    } catch {
      toast.error('Chưa gắn được ảnh. Kiểm tra biểu mẫu trước khi lưu.');
    } finally {
      claiming.current = false;
      onBusyChange(false);
    }
  };
  return <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-950">
    <p>Kiểm tra ảnh trước khi gắn vào mục này.</p>
    {photos.map(p => <button type="button" key={p.id} onClick={() => void attachRestored(p)}
      className="mt-1 flex w-full flex-wrap items-center gap-2 text-left">
      <Thumbnail file={p.file} /><span className="font-medium underline">Dùng ảnh đã tải</span>
    </button>)}
  </div>;
}

export function PhotoRecovery() {
  const photos = useRecoveredPhotos();
  const busy = useSyncExternalStore(subscribePhotos, restoringPhoto);
  const panel = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  if (!photos.length) return null;
  return <>
    <button type="button" onClick={() => { setOpen(true); panel.current?.showModal(); }}
      className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-3 z-40 rounded-full bg-emerald-800 px-4 py-3 text-sm font-semibold text-white shadow-lg">
      {busy ? 'Đang tải lại ảnh' : 'Ảnh đã giữ'} ({photos.length})
    </button>
    <dialog ref={panel} onClose={() => setOpen(false)}
      className="m-auto max-h-[80dvh] w-[min(92vw,27rem)] rounded-2xl bg-white p-5 text-slate-900 backdrop:bg-black/50">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Ảnh từ lần trước</h2>
        <button type="button" className="p-2 underline" onClick={() => panel.current?.close()}>Đóng</button>
      </div>
      <p className="mb-3 text-sm">Máy giữ ảnh tối đa 24 giờ. Mở đúng công việc hoặc biểu mẫu để dùng ảnh. Kiểm tra kết quả trước khi xác nhận.</p>
      {open && photos.map(p => <div key={p.id} className="flex items-start gap-3 border-t py-3 text-sm">
        <Thumbnail file={p.file} download />
        <div className="min-w-0 flex-1">
          <strong>{labels[p.bucket] ?? 'Ảnh đính kèm'}</strong>
          <p>{new Date(p.createdAt).toLocaleString('vi-VN')}</p>
          <p role="status">{busy === p.id ? 'Đang tải lại…' : p.unverified ? 'Cần đối chiếu hồ sơ' : p.ready ? p.field ? 'Đã tải ảnh, chưa gắn vào biểu mẫu' : 'Đã tải ảnh. Lưu về máy nếu cần chọn lại.' : 'Đang chờ tải'}</p>
          <button type="button" disabled={!!busy} className="mt-2 min-h-10 text-red-700 underline disabled:opacity-50"
            onClick={() => { if (window.confirm('Bỏ ảnh tạm này khỏi máy?')) void forgetPhoto(p); }}>Bỏ ảnh tạm</button>
        </div>
      </div>)}
      {photos.some(p => !p.ready) && <button type="button" disabled={!!busy} onClick={() => void resumePhotos()}
        className="w-full rounded-lg bg-emerald-800 p-3 font-medium text-white disabled:opacity-50">Tải tiếp ảnh còn thiếu</button>}
    </dialog>
  </>;
}
