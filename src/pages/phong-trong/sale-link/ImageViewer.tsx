/**
 * Xem ảnh lớn cả màn hình, dùng cho DS TỔNG và ảnh phòng. Hai ngón hoặc lăn chuột để phóng, một ngón để kéo, chạm hai lần
 * để phóng và thu, vuốt ngang ở cỡ thường để sang ảnh khác.
 *
 * Ảnh đổi cỡ bằng width/height chứ không bằng transform: scale. Chrome vẽ lớp phóng bằng scale từ bản đã thu nhỏ nên chữ
 * trong bảng nhoè.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-react';
import { inertIf, useLayerFocus } from './layer';
import { Photo } from './Photo';
import { fitImage, keepInFrame, RESET, zoomAround, type Point, type Size, type Zoom } from './zoom';

/** Từ mức này trở lên coi là đang phóng to. */
const BIG = 1.02;
/** Bảng DS TỔNG đọc rõ chữ ở bề ngang này trên máy tính. */
const LIST_WIDTH = 1534;
const TAP_MS = 350;

interface Props {
  kind: 'list' | 'photo';
  /** Tên màn cho trình đọc màn hình. */
  name: string;
  heading: (big: boolean) => string;
  note: string;
  /** Chưa có thì màn chờ, hoặc hiện `children` thay ảnh. */
  src?: string;
  alt: string;
  covered: boolean;
  /** Trang đọc cờ này khi bấm quay lại: đang phóng to thì không đóng ảnh. */
  zoomed: MutableRefObject<boolean>;
  /** Gọi ngay trong cú chạm khi ảnh đang to, để trang kịp giữ nút quay lại. */
  onZoomed: () => void;
  onClose: () => void;
  onStep?: (by: 1 | -1) => void;
  /** Nút đứng cạnh nút phóng. */
  tools?: ReactNode;
  children?: ReactNode;
}

export function ImageViewer({
  kind, name, heading, note, src, alt, covered, zoomed, onZoomed, onClose, onStep, tools, children,
}: Props) {
  const layer = useLayerFocus<HTMLElement>();
  const frame = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const natural = useRef<Size | null>(null);
  const base = useRef<Size>({ w: 0, h: 0 });
  const zoom = useRef<Zoom>(RESET);
  const [big, setBig] = useState(false);
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const [soft, setSoft] = useState<string>();

  const place = useCallback((next: Zoom, smooth = false) => {
    const box = frame.current;
    const picture = image.current;
    if (!box || !picture || !natural.current) return;
    const now = keepInFrame(next, { w: box.offsetWidth, h: box.offsetHeight }, base.current);
    zoom.current = now;
    const still = !smooth || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    picture.style.transition = still ? 'none' : 'width .2s ease-out, height .2s ease-out, transform .2s ease-out';
    picture.style.width = `${base.current.w * now.s}px`;
    picture.style.height = `${base.current.h * now.s}px`;
    picture.style.transform = `translate(${now.x}px, ${now.y}px)`;
    zoomed.current = now.s > BIG;
    setBig(now.s > BIG);
  }, [zoomed]);

  const fit = useCallback((keep: boolean) => {
    const box = frame.current;
    if (!box || !natural.current) return;
    base.current = fitImage({ w: box.offsetWidth, h: box.offsetHeight }, natural.current);
    place(keep ? zoom.current : RESET);
  }, [place]);

  const limit = useCallback((s: number) => {
    // Ảnh phòng to quá 1,6 lần cỡ thật thì chỉ thêm nhoè.
    const most = kind === 'list' || !natural.current ? 8 : Math.min(4, Math.max(1, natural.current.w / base.current.w) * 1.6);
    return Math.min(most, Math.max(1, s));
  }, [kind]);

  /** Bấm «Phóng ra», chạm hai lần: phóng tới cỡ đọc rõ; đang to thì về cỡ thường. */
  const toggle = useCallback((at?: Point) => {
    const box = frame.current;
    if (!box || !natural.current) return;
    if (zoom.current.s > BIG) { place(RESET, true); return; }
    const step = kind === 'photo' ? Math.max(1.6, Math.min(2.5, natural.current.w / base.current.w))
      : box.offsetWidth < 900 ? 3 : Math.max(1.5, LIST_WIDTH / base.current.w);
    // Bảng thì đọc từ góc trên bên trái; ảnh thì phóng vào giữa.
    if (!at && kind === 'list') place({ s: step, x: 0, y: 0 }, true);
    else place(zoomAround(zoom.current, at ?? { x: box.offsetWidth / 2, y: box.offsetHeight / 2 }, step), true);
    onZoomed();
  }, [kind, onZoomed, place]);

  const latest = useRef({ limit, onStep, onZoomed, toggle });
  latest.current = { limit, onStep, onZoomed, toggle };

  // Layout effect: ảnh đã có sẵn trong máy có thể báo tải xong trước cả effect thường.
  useLayoutEffect(() => {
    zoom.current = RESET;
    natural.current = null;
    zoomed.current = false;
    setBig(false);
    return () => { zoomed.current = false; };
  }, [src, zoomed]);

  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    const fingers = new Map<number, Point>();
    let start: { x: number; y: number; apart: number; zoom: Zoom } | null = null;
    let tap: (Point & { time: number }) | null = null;
    let lastTap: (Point & { time: number }) | null = null;

    const point = (event: MouseEvent): Point => {
      const edge = box.getBoundingClientRect();
      return { x: event.clientX - edge.left, y: event.clientY - edge.top };
    };
    const middle = () => {
      const [a, b] = [...fingers.values()];
      if (!a) return null;
      return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) } : { ...a, apart: 0 };
    };
    const restart = () => { const now = middle(); start = now && { ...now, zoom: zoom.current }; };

    const onDown = (event: PointerEvent) => {
      if (event.button) return;
      box.setPointerCapture?.(event.pointerId);
      fingers.set(event.pointerId, point(event));
      tap = fingers.size === 1 ? { ...point(event), time: event.timeStamp } : null;
      restart();
    };
    const onMove = (event: PointerEvent) => {
      if (!start || !fingers.has(event.pointerId)) return;
      fingers.set(event.pointerId, point(event));
      const now = middle();
      if (!now) return;
      const s = start.apart && now.apart ? latest.current.limit((start.zoom.s * now.apart) / start.apart) : start.zoom.s;
      const k = s / start.zoom.s;
      place({ s, x: now.x - (start.x - start.zoom.x) * k, y: now.y - (start.y - start.zoom.y) * k });
    };
    const onUp = (event: PointerEvent) => {
      if (!fingers.delete(event.pointerId)) return;
      restart();
      if (fingers.size) return;
      if (zoom.current.s < 1.08) place(RESET, true);
      const from = tap;
      if (from && event.type === 'pointerup') {
        const now = point(event);
        const dx = now.x - from.x;
        const dy = now.y - from.y;
        if (Math.hypot(dx, dy) < 10 && event.timeStamp - from.time < TAP_MS) {
          const twice = lastTap && event.timeStamp - lastTap.time < TAP_MS && Math.hypot(now.x - lastTap.x, now.y - lastTap.y) < 40;
          lastTap = twice ? null : { ...now, time: event.timeStamp };
          if (twice) latest.current.toggle(now);
        } else if (zoom.current.s === 1 && Math.abs(dx) > 48 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
          latest.current.onStep?.(dx < 0 ? 1 : -1);
        }
      }
      if (zoom.current.s > BIG) latest.current.onZoomed();
    };
    // Không chặn thì Chrome coi cú vuốt nhanh là cuộn trang và nuốt luôn cú chạm kế tiếp.
    const onTouchMove = (event: TouchEvent) => event.preventDefault();
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const s = latest.current.limit(zoom.current.s * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)));
      place(zoomAround(zoom.current, point(event), s));
    };
    box.addEventListener('pointerdown', onDown);
    box.addEventListener('pointermove', onMove);
    box.addEventListener('pointerup', onUp);
    box.addEventListener('pointercancel', onUp);
    box.addEventListener('touchmove', onTouchMove, { passive: false });
    box.addEventListener('wheel', onWheel, { passive: false });
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit(true)) : null;
    resized?.observe(box);
    return () => {
      resized?.disconnect();
      box.removeEventListener('pointerdown', onDown);
      box.removeEventListener('pointermove', onMove);
      box.removeEventListener('pointerup', onUp);
      box.removeEventListener('pointercancel', onUp);
      box.removeEventListener('touchmove', onTouchMove);
      box.removeEventListener('wheel', onWheel);
    };
  }, [fit, place]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onClose();
    else if (event.key === 'ArrowLeft') onStep?.(-1);
    else if (event.key === 'ArrowRight') onStep?.(1);
  };

  const failed = !!src && broken === src;
  const waiting = !children && !failed && (!src || loaded !== src);
  // Ảnh phòng: bản nhẹ đỡ trong lúc chờ, và cả khi ảnh gốc hỏng. Ảnh gốc về thì phủ kín lên trên nên không phải gỡ ra.
  const under = kind === 'photo' ? src : undefined;
  return (
    <section ref={layer} className="sl-view" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1} onKeyDown={onKeyDown}
      {...inertIf(covered)}>
      <div className="sl-view-head">
        <div><p className="sl-view-title">{heading(big)}</p><p className="sl-view-note" aria-live="polite">{note}</p></div>
        <button type="button" className="sl-view-round" aria-label="Đóng ảnh" onClick={onClose}><X /></button>
      </div>
      <div ref={frame} className="sl-view-frame">
        {under && <span key={`soft-${under}`} className="sl-view-soft"><Photo src={under} onSettled={() => setSoft(under)} /></span>}
        {src && !failed && (
          <img key={src} ref={image} src={src} alt={alt} draggable={false} className={loaded === src ? '' : 'off'}
            onError={() => setBroken(src)}
            onLoad={(event) => {
              natural.current = { w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight };
              setLoaded(src);
              fit(false);
            }} />
        )}
        {waiting && <><span role="status" className="sr-only">Đang mở ảnh</span>{!(src && soft === src) && <i className="sl-view-wait ld-appear" />}</>}
        {failed && <div className="sl-view-say"><p>Chưa tải được ảnh này. Kiểm tra mạng rồi mở lại.</p></div>}
        {children}
      </div>
      <div className="sl-view-foot">
        {tools}
        {onStep && <button type="button" className="sl-view-round" aria-label="Ảnh trước" onClick={() => onStep(-1)}><ChevronLeft /></button>}
        <button type="button" className="sl-btn sl-view-zoom" disabled={waiting || failed || !src} onClick={() => toggle()}>
          {big ? <ZoomOut /> : <ZoomIn />}{big ? 'Thu nhỏ lại' : 'Phóng ra'}
        </button>
        {onStep && <button type="button" className="sl-view-round" aria-label="Ảnh sau" onClick={() => onStep(1)}><ChevronRight /></button>}
      </div>
    </section>
  );
}
