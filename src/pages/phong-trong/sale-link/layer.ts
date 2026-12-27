/** Phần chung của các lớp nằm trên danh sách phòng. */
import { useEffect, useRef } from 'react';

/** Báo ngắn ở dưới màn hình; `done` thêm dấu tích xanh. */
export type Say = (message: string, done?: boolean) => void;

/** Lớp đang bị che thì bàn phím và trình đọc màn hình không lọt xuống được. React 18 chưa khai kiểu cho `inert`. */
export const inertIf = (covered: boolean): Record<string, string> => (covered ? { inert: '' } : {});

/** Mở lớp thì đưa con trỏ bàn phím vào lớp, đóng thì trả về đúng nút vừa bấm. */
export function useLayerFocus<T extends HTMLElement>() {
  const layer = useRef<T>(null);
  useEffect(() => {
    const before = document.activeElement;
    layer.current?.focus({ preventScroll: true });
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true }); };
  }, []);
  return layer;
}
