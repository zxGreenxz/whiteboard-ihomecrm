import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

/** Dưới bề ngang này thì cạnh ngăn xem nhanh không còn đủ chỗ cho hai ô một hàng: ngăn che hết bảng. */
const BESIDE_FROM = 880;

/** Ngăn xem nhanh đứng cạnh bảng được, hay phải che bảng (điện thoại, máy tính bảng dựng dọc). */
export function useBeside(stage: RefObject<HTMLElement>): boolean {
  const [beside, setBeside] = useState(true);
  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => setBeside(node.clientWidth >= BESIDE_FROM);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [stage]);
  return beside;
}

/**
 * Đang sắp xếp thì cả bảng thu nhỏ cho vừa phần còn lại cạnh khung cài đặt: thứ nhìn thấy đúng là bố cục sẽ dùng,
 * không phải một bảng khác bị bóp hẹp. `--bc-full` là chiều cao màn thật, để các hàng giữ đúng tỷ lệ;
 * `--bc-zoom` để nút X trên ô vẫn đủ to cho ngón tay sau khi thu nhỏ.
 */
export function useShrink(active: boolean): { stage: RefObject<HTMLDivElement>; style: CSSProperties | undefined } {
  const stage = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ zoom: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const node = stage.current;
    if (!active || !node) {
      setFit(null);
      return;
    }
    const measure = () => {
      const panel = node.querySelector<HTMLElement>('.bc-settings')?.offsetWidth ?? 0;
      const left = node.clientWidth - panel;
      // Điện thoại: khung cài đặt che hết bảng, không còn gì để thu nhỏ.
      setFit(left > 0 ? { zoom: left / node.clientWidth, height: node.clientHeight } : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [active]);
  return { stage, style: fit ? { zoom: fit.zoom, '--bc-zoom': fit.zoom, '--bc-full': `${fit.height}px` } as CSSProperties : undefined };
}
