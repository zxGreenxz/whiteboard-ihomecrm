import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import type { MenuAt } from './menuAt';

const HOLD_MS = 400;
/** Ngón tay xê dịch quá ngần này là đang cuộn, không phải đang giữ. */
const DRIFT_PX = 8;
/** Nhấc tay ra rồi, cú chạm thừa của trình duyệt tới trong khoảng này. */
const RELEASE_MS = 400;

/**
 * Nuốt cú chạm sinh ra khi nhấc tay, để không vừa mở menu vừa bấm trúng dòng hay nút nằm ngay dưới ngón tay. Cú chạm thừa
 * không có lượt đặt tay riêng, nên hễ ngón tay đặt xuống lần nữa là thôi nuốt: bấm nhanh một việc trong menu vẫn ăn.
 */
function swallowNextClick() {
  const eat = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  const stop = () => {
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', release, true);
    window.removeEventListener('pointerdown', stop, true);
    window.removeEventListener('click', eat, true);
  };
  const release = () => { window.setTimeout(stop, RELEASE_MS); };
  window.addEventListener('click', eat, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  window.addEventListener('pointerdown', stop, true);
  return stop;
}

/** Chỗ mở menu và phần tử nằm ngay dưới tay, để một khung cuộn lắng nghe thay cho mọi dòng bên trong. */
type Open = (at: MenuAt, pressed: Element) => void;

/**
 * Giữ ngón tay 0,4 giây, bấm chuột phải hoặc phím menu trên bàn phím đều mở cùng một menu. Android tự báo «chuột phải»
 * sau khi giữ, nên lượt báo đó bị bỏ qua khi menu vừa mở. Không truyền `onOpen` thì để nguyên cho trình duyệt.
 * `leave` trả về đúng thì nhường menu của trình duyệt, ví dụ khi người dùng đang bôi đen chữ.
 */
export function useLongPress(onOpen: Open | undefined, leave?: (event: MouseEvent) => boolean) {
  const hold = useRef<{ timer: number; x: number; y: number }>();
  const openedAt = useRef(0);
  const stopEating = useRef<() => void>();
  const latest = useRef(onOpen);
  latest.current = onOpen;

  const clear = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = undefined;
  };
  useEffect(() => () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    stopEating.current?.();
  }, []);

  if (!onOpen) return {};
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || !event.isPrimary) return;
      clear();
      const { clientX: x, clientY: y } = event;
      const pressed = event.target as Element;
      const timer = window.setTimeout(() => {
        hold.current = undefined;
        openedAt.current = Date.now();
        stopEating.current?.();
        stopEating.current = swallowNextClick();
        latest.current?.({ x, y }, pressed);
      }, HOLD_MS);
      hold.current = { timer, x, y };
    },
    onPointerMove: (event: PointerEvent) => {
      const start = hold.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRIFT_PX) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onContextMenu: (event: MouseEvent) => {
      if (leave?.(event)) return;
      event.preventDefault();
      clear();
      if (Date.now() - openedAt.current < 1000) return;
      const pressed = event.target as Element;
      const rect = pressed.getBoundingClientRect();
      const byKey = !event.clientX && !event.clientY;
      latest.current?.(byKey ? { x: rect.left + 16, y: rect.top + 16 } : { x: event.clientX, y: event.clientY }, pressed);
    },
  };
}
