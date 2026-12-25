import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { MoveDiagonal2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { type Box, imageSource, initialCrop, moveBox, renderCrop } from '@/lib/bank-reconcile/crop';

type Drag = { id: number; start: Box; x: number; y: number; resize: boolean; index: number };
type Props = { source: string; stored: boolean; send: (image: string) => void; close: () => void };
const label = (i: number) => i ? 'Ô che ' + i : 'Vùng giữ lại';

export default function BillCrop({ source, stored, send, close }: Props) {
  const [url, setUrl] = useState('');
  const [ready, setReady] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [boxes, setBoxes] = useState<Box[]>([initialCrop]);
  const [selected, setSelected] = useState(0);
  const [verified, setVerified] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    let local = '';
    void imageSource(source, stored, controller.signal).then((value) => {
      if (controller.signal.aborted) URL.revokeObjectURL(value);
      else {
        local = value;
        setUrl(value);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('Không mở được ảnh. Kiểm tra quyền xem hoặc chọn ảnh khác.');
    });
    return () => {
      controller.abort();
      if (local) URL.revokeObjectURL(local);
    };
  }, [source, stored]);

  function update(i: number, box: Box) {
    setBoxes((all) => all.map((b, j) => i === j ? box : b));
    setError('');
  }
  function start(e: PointerEvent<HTMLButtonElement>, index: number) {
    if (!e.isPrimary) return;
    const resize = (e.target as HTMLElement).hasAttribute('data-resize');
    drag.current = { index, id: e.pointerId, start: boxes[index], resize, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelected(index);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current, bounds = img.current?.getBoundingClientRect();
    if (!d || d.id !== e.pointerId || !bounds?.width || !bounds.height) return;
    update(
      d.index,
      moveBox(d.start, (e.clientX - d.x) * 100 / bounds.width, (e.clientY - d.y) * 100 / bounds.height, d.resize),
    );
  }
  function keyboard(e: KeyboardEvent, index: number) {
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowDown: [0, 1],
      ArrowUp: [0, -1],
    };
    const delta = offsets[e.key];
    if (!delta) return;
    e.preventDefault();
    update(index, moveBox(boxes[index], ...delta, e.shiftKey));
  }
  function review() {
    try {
      setPreview(renderCrop(img.current!, boxes));
      setVerified(false);
      setError('');
    } catch {
      setError('Không xuất được ảnh dưới 2 MiB. Hãy chọn vùng nhỏ hơn.');
    }
  }
  const box = boxes[selected];
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className='max-h-[96dvh] w-[calc(100vw-1rem)] max-w-xl gap-3 overflow-y-auto rounded-xl p-4'>
        <DialogTitle>{preview ? 'Kiểm tra bản sẽ gửi' : 'Cắt và che ảnh bill'}</DialogTitle>
        <DialogDescription>
          {preview
            ? 'Chỉ bản bên dưới sẽ được gửi tới 9router.'
            : 'Che số dư và số tài khoản nếu có. Kéo khung để di chuyển, kéo góc dưới bên phải để đổi cỡ.'}
        </DialogDescription>
        <div
          className={preview ? 'hidden' : 'relative mx-auto w-fit max-w-full overflow-hidden rounded-md bg-muted'}
        >
          {url && (
            <img
              ref={img}
              src={url}
              alt='Ảnh gốc trên máy'
              draggable={false}
              className='block max-h-[43dvh] max-w-full select-none'
              onLoad={() => setReady(true)}
              onError={() => setError('Không đọc được ảnh này.')}
            />
          )}
          {ready &&
            boxes.map((b, i) => (
              <button
                key={i}
                type='button'
                aria-label={label(i)}
                aria-pressed={selected === i}
                onFocus={() => setSelected(i)}
                onKeyDown={(e) => keyboard(e, i)}
                onPointerDown={(e) => start(e, i)}
                onPointerMove={move}
                onLostPointerCapture={() => {
                  drag.current = undefined;
                }}
                className='absolute touch-none select-none border-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white'
                style={{
                  left: b.x + '%',
                  top: b.y + '%',
                  width: b.w + '%',
                  height: b.h + '%',
                  zIndex: selected === i ? 3 : i ? 2 : 1,
                  borderColor: selected === i ? '#0d9488' : 'white',
                  background: i ? 'black' : 'transparent',
                  boxShadow: i ? 'none' : '0 0 0 100vmax rgba(0,0,0,.48)',
                  cursor: 'move',
                }}
              >
                <span
                  data-resize
                  className='absolute -bottom-2 -right-2 grid size-10 cursor-se-resize place-items-center rounded-full bg-teal-700 text-white'
                >
                  <MoveDiagonal2 aria-hidden className='pointer-events-none size-5' />
                </span>
              </button>
            ))}
        </div>
        {preview
          ? (
            <>
              <img
                src={preview}
                alt='Bản đã cắt và che sẽ gửi'
                className='mx-auto max-h-[52dvh] max-w-full rounded-md'
              />
              <label className='flex min-h-11 items-center gap-3 text-sm'>
                <input
                  className='size-5 shrink-0'
                  type='checkbox'
                  checked={verified}
                  onChange={(e) => setVerified(e.target.checked)}
                />
                Tôi đã kiểm tra, ảnh không còn số dư, số tài khoản đầy đủ, mã QR hay OTP.
              </label>
              <div className='flex flex-wrap justify-end gap-2'>
                <Button type='button' className='min-h-11' variant='outline' onClick={() => setPreview('')}>
                  Sửa vùng cắt
                </Button>
                <Button type='button' className='min-h-11' disabled={!verified} onClick={() => send(preview)}>
                  Gửi cho AI đọc
                </Button>
              </div>
            </>
          )
          : ready
          ? (
            <>
              <div className='flex flex-wrap gap-2'>
                {boxes.map((_, i) => (
                  <Button
                    type='button'
                    key={i}
                    variant={selected === i ? 'secondary' : 'outline'}
                    className='min-h-11'
                    onClick={() => setSelected(i)}
                    onKeyDown={(e) => keyboard(e, i)}
                  >
                    {label(i)}
                  </Button>
                ))}
                <Button
                  type='button'
                  className='min-h-11'
                  variant='outline'
                  disabled={boxes.length >= 12}
                  onClick={() => {
                    setSelected(boxes.length);
                    setBoxes([...boxes, { x: 20, y: 42, w: 60, h: 12 }]);
                  }}
                >
                  + Thêm ô che
                </Button>
                {!!selected && (
                  <Button
                    type='button'
                    className='min-h-11'
                    variant='ghost'
                    onClick={() => {
                      setBoxes(boxes.filter((_, i) => i !== selected));
                      setSelected(0);
                    }}
                  >
                    Bỏ ô che
                  </Button>
                )}
              </div>
              <p className='text-xs leading-5 text-muted-foreground'>
                {label(selected)} · {Math.round(box.w)} × {Math.round(box.h)}%
                {' · '}Dùng phím mũi tên để di chuyển, giữ Shift để đổi cỡ.
              </p>
              <Button type='button' className='min-h-11' onClick={review}>Xem trước bản gửi</Button>
            </>
          )
          : !error && <p role='status'>Đang mở ảnh…</p>}
        {error && <p role='alert'>{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
