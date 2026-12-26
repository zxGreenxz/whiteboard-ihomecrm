import { useEffect, useId, useRef, useState } from 'react';
import { Camera, FileText, ImagePlus, LoaderCircle, X } from 'lucide-react';
import { canCompressPhoto, compressImage } from '@/lib/imageCompress';
import { holdUploadScreen } from '@/lib/storage/uploadScreen';

type Props = {
  kind?: 'deposit' | 'transfer';
  files: File[];
  onChange: (files: File[]) => void;
  disabled: boolean;
  error?: string;
  onBusy: (busy: boolean) => void;
};

const MB = 1024 * 1024;
const MAX_FILES = 4;
const PDF = 'application/pdf';
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf';

async function prepareProof(file: File, signal: AbortSignal, name: string) {
  if (!file.size) throw new Error(`Tệp trống. Hãy chọn lại ${name}.`);
  if (file.size > 10 * MB) throw new Error(`Mỗi tệp ${name} tối đa 10 MB.`);
  if (file.type === PDF) {
    if (!/\.pdf$/i.test(file.name) || (await file.slice(0, 5).text()) !== '%PDF-') {
      throw new Error(`Tệp PDF không hợp lệ. Hãy chọn lại ${name}.`);
    }
    return file;
  }
  if (!canCompressPhoto(file.type)) throw new Error('Chỉ nhận ảnh JPG, PNG, WebP, HEIC hoặc tệp PDF.');
  const jpeg = await compressImage(file, { reencodeJpeg: true, quality: 0.9, maxEdge: 2200, signal });
  // Bộ nén có thể trả lại ảnh gốc nếu trình duyệt không đọc được ảnh hoặc quá hạn.
  if (jpeg === file || !jpeg.size || jpeg.type !== 'image/jpeg') {
    throw new Error(`Không đọc được ảnh ${name}. Hãy thử ảnh JPG hoặc chụp lại.`);
  }
  return jpeg;
}

function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? <img src={url} alt="" className="h-20 w-full object-contain" /> : null;
}

export default function DepositProofPicker({ kind = 'deposit', files, onChange, onBusy, disabled, error }: Props) {
  const name = kind === 'deposit' ? 'giấy cọc' : 'biên nhận';
  const label = kind === 'deposit' ? 'Giấy cọc' : 'Biên nhận CK';
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const helpId = useId();
  const locked = disabled || busy;
  useEffect(() => () => pending.current?.abort(), []);
  // Giữ màn hình sáng khi đang xử lý nhiều ảnh chụp trên điện thoại.
  useEffect(() => busy ? holdUploadScreen() : undefined, [busy]);

  async function add(selection: File[]) {
    if (!selection.length || locked || pending.current) return;
    if (files.length + selection.length > MAX_FILES) {
      setIssue(`Chọn tối đa 4 tệp ${name}.`);
      return;
    }
    setIssue('');
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    onBusy(true);
    try {
      const next = [...files];
      for (const file of selection) {
        const proof = await prepareProof(file, controller.signal, name);
        if (controller.signal.aborted) return;
        next.push(proof);
        if (next.reduce((size, item) => size + item.size, 0) > 20 * MB) {
          throw new Error(`Tổng dung lượng ${name} sau xử lý tối đa 20 MB.`);
        }
      }
      onChange(next);
    } catch (e) {
      if (!controller.signal.aborted) {
        setIssue(e instanceof Error && !(e instanceof DOMException) ? e.message : `Không đọc được tệp. Hãy chọn lại ${name}.`);
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        onBusy(false);
      }
    }
  }

  function pick(input: HTMLInputElement) {
    const selection = Array.from(input.files ?? []);
    input.value = '';
    void add(selection);
  }

  return (
    <div role="group" aria-label={label} className="min-w-0 space-y-1.5">
      <div className="text-[13px] font-medium">{label}</div>
      {files.length < MAX_FILES && (
        <>
          <input hidden ref={picker} type="file" multiple accept={ACCEPT} disabled={locked}
            aria-label={`Chọn tệp ${name}`} onChange={event => pick(event.currentTarget)} />
          <input hidden ref={camera} type="file" accept="image/*" capture="environment" disabled={locked}
            aria-label={`Ảnh chụp ${name}`} onChange={event => pick(event.currentTarget)} />
          <div className="flex gap-1.5" onDragOver={event => event.preventDefault()}
            onDrop={event => { event.preventDefault(); void add(Array.from(event.dataTransfer.files)); }}>
            <button type="button" disabled={locked} onClick={() => picker.current?.click()}
              aria-label={`Thêm ${name}`} aria-describedby={issue || error ? helpId : undefined} aria-invalid={!!(issue || error)}
              className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-dashed border-emerald-600/50 bg-emerald-50/60 text-[13px] font-medium text-emerald-800 hover:bg-emerald-50 disabled:opacity-60">
              {busy ? <LoaderCircle aria-label="Đang xử lý" className="h-5 w-5 animate-spin" /> : <><ImagePlus aria-hidden size={18} />Chọn</>}
            </button>
            <button type="button" disabled={locked} aria-label={`Chụp ${name}`} onClick={() => camera.current?.click()}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 disabled:opacity-60 sm:hidden">
              <Camera aria-hidden className="h-5 w-5" />
            </button>
          </div>
        </>
      )}
      {files.length > 0 && (
        <div className={`grid gap-1.5 ${files.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {files.map((file, index) => (
            <div key={index} className="relative min-w-0 overflow-hidden rounded-lg border border-stone-200 bg-stone-50">
              {file.type === PDF
                ? <FileText aria-hidden className="h-20 w-full px-2 pb-3 pt-7 text-emerald-800" />
                : <Thumbnail file={file} />}
              <span className="block truncate bg-white px-1 py-0.5 text-xs" title={file.name}>{file.name}</span>
              <button type="button" disabled={locked} aria-label={`Gỡ ${name} ${index + 1}`}
                className="absolute right-0 top-0 grid h-9 w-9 place-items-center text-stone-700"
                onClick={() => { setIssue(''); onChange(files.filter((_, i) => i !== index)); }}>
                <X aria-hidden className="h-6 w-6 rounded-full bg-white/95 p-1 shadow-sm" />
              </button>
            </div>
          ))}
        </div>
      )}
      {(issue || error) && <p id={helpId} role="alert" className="break-words text-xs text-red-700">{issue || error}</p>}
    </div>
  );
}
