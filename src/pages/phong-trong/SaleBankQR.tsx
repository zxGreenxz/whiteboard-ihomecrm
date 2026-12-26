import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, QrCode, X } from 'lucide-react';
import { canCompressPhoto, compressImage } from '@/lib/imageCompress';
import { holdUploadScreen } from '@/lib/storage/uploadScreen';
import { scanBankQR, type BankQRData } from './saleBankQRData';

type Props = {
  file?: File;
  disabled?: boolean;
  onChange: (file: File | undefined, data?: Partial<BankQRData>) => void;
  onBusy: (busy: boolean) => void;
};

const MAX_BYTES = 10 * 1024 * 1024;

export default function SaleBankQR({ file, disabled, onChange, onBusy }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState('');
  const [stage, setStage] = useState<'' | 'image' | 'qr' | 'name'>('');
  const [issue, setIssue] = useState('');
  const [hint, setHint] = useState('');
  const busy = !!stage;
  const locked = !!disabled || busy;

  useEffect(() => {
    const src = file ? URL.createObjectURL(file) : '';
    setPreview(src);
    return () => { if (src) URL.revokeObjectURL(src); };
  }, [file]);
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  useEffect(() => busy ? holdUploadScreen() : undefined, [busy]);

  async function choose(source?: File) {
    if (!source || locked || pending.current) return;
    if (!source.size || !canCompressPhoto(source.type)) return setIssue('Chọn ảnh QR dạng JPG, PNG, WebP hoặc HEIC.');
    if (source.size > MAX_BYTES) return setIssue('Ảnh QR tối đa 10 MB.');
    const controller = new AbortController();
    pending.current = controller;
    setIssue('');
    setHint('');
    setStage('image');
    onBusy(true);
    try {
      const jpeg = await compressImage(source, { reencodeJpeg: true, quality: 0.9, maxEdge: 2200, signal: controller.signal });
      if (pending.current !== controller) return;
      if (jpeg === source || !jpeg.size || jpeg.type !== 'image/jpeg') {
        setIssue('Không mở được ảnh QR. Hãy chọn ảnh khác.');
        return;
      }
      if (jpeg.size > MAX_BYTES) return setIssue('Ảnh QR sau xử lý vượt 10 MB.');
      setStage('qr');
      // Giữ ảnh đính kèm cả khi thiết bị không hỗ trợ bộ đọc mã.
      let data: BankQRData | undefined;
      try {
        data = await scanBankQR(jpeg, controller.signal, () => {
          if (pending.current === controller) setStage('name');
        });
      } catch {
        if (pending.current !== controller) return;
        onChange(jpeg);
        setHint('Đã đính kèm ảnh. Thiết bị chưa đọc được QR, hãy nhập thông tin bên dưới.');
        return;
      }
      if (pending.current !== controller) return;
      onChange(jpeg, data);
      setHint(!data ? 'Đã đính kèm ảnh. Chưa đọc được QR, hãy nhập thông tin bên dưới.'
        : data.holder ? 'Đã điền từ ảnh. Hãy đối chiếu lại thông tin.'
        : 'Đã điền ngân hàng và số tài khoản. Hãy kiểm tra tên chủ tài khoản.');
    } catch {
      if (pending.current === controller) setIssue('Chưa xử lý được ảnh QR. Hãy chọn lại.');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setStage('');
        onBusy(false);
      }
    }
  }

  return (
    <div className="min-w-0 space-y-1">
      <input hidden type="file" ref={picker} aria-label="Chọn ảnh QR nhận hoa hồng" disabled={locked}
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        onChange={event => {
          const source = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void choose(source);
        }} />
      <div className="flex items-center gap-2">
        <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg border border-dashed border-emerald-600/50 bg-emerald-50/60 px-2 text-[13px] font-medium text-emerald-800 disabled:opacity-70"
          disabled={locked} onClick={() => picker.current?.click()}>
          {stage ? <LoaderCircle aria-hidden className="h-4 w-4 shrink-0 animate-spin" />
            : preview ? <img src={preview} className="h-10 w-10 shrink-0 object-contain" alt="" /> : <QrCode aria-hidden size={18} />}
          <span aria-live="polite">{stage ? (stage === 'name' ? 'Đang đọc tên…' : 'Đang đọc QR…')
            : file ? 'Đổi ảnh QR' : 'Thêm ảnh QR nhận tiền (nếu có)'}</span>
        </button>
        {stage === 'name' ? (
          <button type="button" className="min-h-11 shrink-0 px-1 text-xs font-medium text-emerald-800"
            onClick={() => pending.current?.abort()}>Bỏ qua</button>
        ) : file && !stage && (
          <button type="button" aria-label="Gỡ ảnh QR" disabled={locked} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-stone-600 hover:bg-stone-100"
            onClick={() => { setHint(''); setIssue(''); onChange(undefined); }}>
            <X aria-hidden size={18} />
          </button>
        )}
      </div>
      {issue ? <p role="alert" className="text-xs text-red-700">{issue}</p>
        : file && hint && <p role="status" className="text-xs text-stone-600">{hint}</p>}
    </div>
  );
}
