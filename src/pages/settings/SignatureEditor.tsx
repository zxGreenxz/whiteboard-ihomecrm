import { useRef, useState, type PointerEvent } from 'react';
import { Download, Pencil, RotateCcw, Type, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const WIDTH = 1200;
const HEIGHT = 480;
const modes = [
  { id: 'upload', label: 'Tải ảnh lên', Icon: Upload },
  { id: 'draw', label: 'Vẽ chữ ký', Icon: Pencil },
  { id: 'text', label: 'Nhập chữ', Icon: Type },
] as const;
type Mode = typeof modes[number]['id'];

// Mỗi thẻ giữ bản nháp riêng trong bộ nhớ của trang. Không gửi chữ ký tới kho ảnh công khai.
export function SignatureEditor() {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Ảnh chỉ được xử lý trên thiết bị này. Hãy tải PNG trước khi rời trang. CRM không lưu mẫu này hay tự ký tài liệu.
      </p>
      <Tabs defaultValue="upload">
        <TabsList className="grid h-auto w-full grid-cols-3">
          {modes.map(({ id, label, Icon }) => (
            <TabsTrigger key={id} value={id} className="flex-col gap-1 whitespace-normal px-1 py-2 sm:flex-row">
              <Icon className="h-4 w-4" />{label}
            </TabsTrigger>
          ))}
        </TabsList>
        {modes.map(({ id, label }) => (
          <TabsContent key={id} value={id} forceMount className="data-[state=inactive]:hidden">
            <SignatureCanvas mode={id} label={label} />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function SignatureCanvas({ mode, label }: { mode: Mode; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pointer = useRef<number | null>(null);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function reset() {
    canvas.current?.getContext('2d')?.clearRect(0, 0, WIDTH, HEIGHT);
    pointer.current = null;
    setText('');
    setFileName('');
    setError('');
    setReady(false);
  }

  async function loadImage(file: File) {
    reset();
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
      setError('Chọn ảnh PNG, JPG hoặc WEBP không quá 8 MB.');
      return;
    }
    setBusy(true);
    const src = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = src;
      await image.decode();
      const ctx = canvas.current?.getContext('2d');
      if (!ctx) throw new Error();
      const scale = Math.min(WIDTH / image.naturalWidth, HEIGHT / image.naturalHeight);
      const w = image.naturalWidth * scale;
      const h = image.naturalHeight * scale;
      ctx.drawImage(image, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
      setFileName(file.name);
      setReady(true);
    } catch {
      setError('Không đọc được ảnh. Hãy chọn lại tệp hoặc dùng ảnh khác.');
    } finally {
      URL.revokeObjectURL(src);
      setBusy(false);
    }
  }

  function write(value: string) {
    reset();
    setText(value);
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !value.trim()) return;
    ctx.font = 'italic 144px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#173669';
    ctx.fillText(value.trim(), WIDTH / 2, HEIGHT / 2, WIDTH - 112);
    setReady(true);
  }

  function draw(event: PointerEvent<HTMLCanvasElement>) {
    if (mode !== 'draw') return;
    const el = event.currentTarget;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const bounds = el.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * WIDTH / bounds.width;
    const y = (event.clientY - bounds.top) * HEIGHT / bounds.height;
    if (event.type === 'pointerdown') {
      if (pointer.current !== null || event.button !== 0) return;
      el.setPointerCapture(event.pointerId);
      pointer.current = event.pointerId;
      ctx.strokeStyle = '#173669';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
    }
    if (pointer.current !== event.pointerId) return;
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, y);
    setReady(true);
  }

  function download() {
    const el = canvas.current;
    if (!el || !ready) return;
    const link = document.createElement('a');
    link.download = 'chu-ky.png';
    link.href = el.toDataURL('image/png');
    link.click();
  }

  return (
    <div className="space-y-4 rounded-xl border bg-card p-4">
      {mode === 'upload' && <>
        <Button type="button" variant="outline" disabled={busy} onClick={() => picker.current?.click()}>
          <Upload className="mr-2 h-4 w-4" />{fileName ? 'Đổi ảnh' : 'Chọn ảnh chữ ký'}
        </Button>
        <input ref={picker} hidden type="file" aria-label="Chọn ảnh chữ ký" accept="image/png,image/jpeg,image/webp" disabled={busy}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void loadImage(file);
          }} />
        <p className="break-all text-sm text-muted-foreground" role="status">{busy ? 'Đang đọc ảnh…' : fileName || 'Chọn ảnh PNG, JPG hoặc WEBP tối đa 8 MB.'}</p>
      </>}
      {mode === 'text' && <Input aria-label="Nội dung chữ ký" placeholder="Nhập họ tên" maxLength={64} value={text} onChange={event => write(event.target.value)} />}
      {mode === 'draw' && <p className="text-sm text-muted-foreground">Dùng chuột, bút hoặc ngón tay để ký trong khung trắng.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} aria-label={label}
        className={`block w-full rounded-lg border border-dashed border-slate-400 bg-white ${mode === 'draw' ? 'touch-none cursor-crosshair' : ''}`}
        onPointerDown={draw} onPointerMove={draw} onLostPointerCapture={event => {
          if (pointer.current === event.pointerId) pointer.current = null;
        }} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy || (!ready && !text && !error)} onClick={reset}><RotateCcw className="mr-2 h-4 w-4" />Làm lại</Button>
        <Button type="button" disabled={!ready || busy} onClick={download}><Download className="mr-2 h-4 w-4" />Tải PNG</Button>
      </div>
    </div>
  );
}
