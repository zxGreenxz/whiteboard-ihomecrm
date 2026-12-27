/**
 * Nút quay lại (cả vuốt mép màn hình) trên trang link cho sale: đang mở gì thì chỉ đóng cái đó, đang ở danh sách thì hỏi
 * trước khi thoát, để không lỡ tay mà văng về Zalo hoặc trang trước.
 *
 * Mỗi lớp mở ra là một nấc trong lịch sử trình duyệt. Danh sách lớp nằm ngay trong nấc đó nên tải lại trang vẫn đúng chỗ:
 *   [trang vừa mở] → [chặn: danh sách] → [phòng] → [ảnh lớn] → [đang phóng to]
 * Đường dẫn của nấc ghi luôn phòng đang xem (`?phong=12LD-301`), nên «mở bằng trình duyệt» trong Zalo về đúng phòng.
 *
 * Nấc chỉ được thêm ngay trong cú chạm của người dùng. Chrome và Safari bỏ qua nấc do trang tự thêm khi chưa ai chạm, nên
 * thêm bù trong lúc xử lý nút quay lại là vô tác dụng, và trước cú chạm đầu tiên thì không khoá được.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export type Layer =
  | { kind: 'price' } // bảng chọn khoảng giá
  | { kind: 'list' } // DS TỔNG
  | { kind: 'room'; id: string }
  | { kind: 'photo' } // ảnh lớn của phòng ngay bên dưới
  | { kind: 'video' }
  | { kind: 'map' } // sơ đồ toà
  | { kind: 'save'; id: string } // lấy ảnh về máy
  | { kind: 'staff'; id: string; action: 'deposit' | 'lock' }
  | { kind: 'zoom' }; // không vẽ gì: giữ nút quay lại trong lúc ảnh đang phóng to

const KEY = 'saleLink';
export const ROOM_PARAM = 'phong';
const KINDS = new Set<string>(['price', 'list', 'room', 'photo', 'video', 'map', 'save', 'staff', 'zoom']);
/** Trình duyệt lùi xong mà không báo (hiếm) thì sau chừng này tự đọc lại. */
const STUCK_MS = 800;

const isLayer = (value: unknown): value is Layer =>
  typeof value === 'object' && value !== null && 'kind' in value && KINDS.has(String(value.kind));

/** null khi nấc hiện tại không phải do trang này thêm. */
function readLayers(): Layer[] | null {
  const state: unknown = window.history.state;
  const layers = typeof state === 'object' && state !== null && KEY in state ? (state as Record<string, unknown>)[KEY] : null;
  return Array.isArray(layers) ? layers.filter(isLayer) : null;
}

/** Giữ nguyên phần react-router ghi trong history.state; chỉ thêm khoá của trang. */
function write(how: 'pushState' | 'replaceState', layers: Layer[]): void {
  const url = new URL(window.location.href);
  const rooms = layers.flatMap((layer) => (layer.kind === 'room' ? [layer.id] : []));
  const room = rooms[rooms.length - 1];
  if (room) url.searchParams.set(ROOM_PARAM, room);
  else url.searchParams.delete(ROOM_PARAM);
  window.history[how]({ ...(window.history.state as Record<string, unknown> | null), [KEY]: layers }, '', url);
}

/** Trang vừa mở, chưa có nấc nào của mình: dựng đủ nấc cho những gì đang hiện. */
function build(layers: Layer[]): void {
  if (readLayers()) return;
  write('pushState', []);
  layers.forEach((_, index) => write('pushState', layers.slice(0, index + 1)));
}

function firstLayers(): Layer[] {
  const room = new URLSearchParams(window.location.search).get(ROOM_PARAM);
  return readLayers() ?? (room ? [{ kind: 'room', id: room }] : []);
}

export interface BackLock {
  layers: Layer[];
  /** Đang hỏi «Bạn muốn thoát trang này?». */
  leaving: boolean;
  open: (layer: Layer, options?: { replaceTop?: boolean }) => void;
  /** Đóng lớp thứ `index` và mọi lớp phía trên. */
  closeFrom: (index: number) => void;
  stay: () => void;
}

/** @param keepZoomed gọi khi bấm quay lại lúc ảnh có thể đang phóng to; trả true thì ảnh ở lại */
export function useBackLock(keepZoomed: () => boolean): BackLock {
  const [layers, setLayers] = useState<Layer[]>(firstLayers);
  const [leaving, setLeaving] = useState(false);
  const shown = useRef(layers);
  const asking = useRef(false);
  const goingBack = useRef<number>();
  const askZoomed = useRef(keepZoomed);
  askZoomed.current = keepZoomed;

  const show = useCallback((next: Layer[], ask = false) => {
    shown.current = next;
    asking.current = ask;
    setLayers(next);
    setLeaving(ask);
  }, []);

  const goBack = useCallback((steps: number) => {
    window.clearTimeout(goingBack.current);
    goingBack.current = window.setTimeout(() => { goingBack.current = undefined; show(readLayers() ?? []); }, STUCK_MS);
    window.history.go(-steps);
  }, [show]);

  useEffect(() => {
    const onPop = () => {
      const byPage = goingBack.current !== undefined;
      window.clearTimeout(goingBack.current);
      goingBack.current = undefined;
      const before = shown.current;
      const next = readLayers();
      show(next ?? [], !next);
      const leftZoom = next?.length === before.length - 1 && before[before.length - 1]?.kind === 'zoom';
      // Ảnh đã về cỡ thường thì nấc giữ chỗ không còn việc: lùi tiếp để một lần bấm là đóng ảnh.
      if (leftZoom && !byPage && !askZoomed.current()) goBack(1);
    };
    const onTouch = () => {
      if (asking.current || goingBack.current !== undefined) return;
      if (navigator.userActivation?.hasBeenActive === false) return;
      build(shown.current);
    };
    // Rời trang rồi bấm «tiến tới»: trình duyệt dựng lại y màn cũ, kể cả câu hỏi thoát trang đã trả lời xong.
    const onReturn = (event: PageTransitionEvent) => { if (event.persisted) show(readLayers() ?? []); };
    const touches = ['pointerup', 'touchend', 'click', 'keydown'] as const;
    window.addEventListener('popstate', onPop);
    window.addEventListener('pageshow', onReturn);
    for (const name of touches) window.addEventListener(name, onTouch, { capture: true, passive: true });
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('pageshow', onReturn);
      for (const name of touches) window.removeEventListener(name, onTouch, { capture: true });
      window.clearTimeout(goingBack.current);
      goingBack.current = undefined;
    };
  }, [goBack, show]);

  const open = useCallback<BackLock['open']>((layer, { replaceTop = false } = {}) => {
    if (goingBack.current !== undefined) return;
    if (layer.kind === 'zoom' && shown.current[shown.current.length - 1]?.kind === 'zoom') return;
    build(shown.current);
    const next = [...(replaceTop ? shown.current.slice(0, -1) : shown.current), layer];
    write(replaceTop ? 'replaceState' : 'pushState', next);
    show(next);
  }, [show]);

  const closeFrom = useCallback((index: number) => {
    const steps = shown.current.length - index;
    if (steps <= 0 || goingBack.current !== undefined) return;
    if (readLayers()) goBack(steps);
    else show(shown.current.slice(0, index));
  }, [goBack, show]);

  const stay = useCallback(() => {
    if (!readLayers()) write('pushState', []);
    show([]);
  }, [show]);

  return { layers, leaving, open, closeFrom, stay };
}
