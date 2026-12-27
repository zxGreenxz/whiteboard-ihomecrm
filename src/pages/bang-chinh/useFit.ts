import { useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react';

/** Chiều cao của câu «và N nữa». */
const REST_LINE = 20;

/**
 * Phần dành cho hình trong một ô, khi chiều cao của nó do ô quyết định.
 * null khi ô tự cao theo nội dung (điện thoại) hoặc chưa dựng xong: lúc đó không có gì để tràn.
 */
export function fixedRoom(node: Element | null): HTMLElement | null {
  const form = node?.closest<HTMLElement>('.bc-form');
  const half = node?.closest<HTMLElement>('.bc-half');
  return form && half && form.clientHeight > 0 && getComputedStyle(half).containerType === 'size' ? form : null;
}

/** Báo mỗi khi phần dành cho hình đổi cỡ: đổi cỡ ô, đổi cửa sổ, mở bảng cài đặt. */
export function useRoomResize(ref: RefObject<Element>, mounted: boolean, onResize: () => void): void {
  useEffect(() => {
    const form = ref.current?.closest('.bc-form');
    if (!form || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => onResize());
    watch.observe(form);
    return () => watch.disconnect();
  }, [mounted, onResize, ref]);
}

/**
 * Ô chứa được bao nhiêu mục thì hiện bấy nhiêu. Đo chiều cao thật của ô và của từng mục nên không tràn ở bất kỳ cỡ ô,
 * cỡ chữ hay cỡ màn nào. Không hiện hết thì chừa chỗ cho phần «và N nữa»: một dòng riêng, hoặc một mục (`restIsItem`).
 * `guess` dùng khi ô tự cao theo nội dung.
 */
export function useFit<T extends HTMLElement>(total: number, guess: number, restIsItem = false, hasLandlord = false): { ref: RefObject<T>; count: number } {
  const ref = useRef<T>(null);
  const [count, setCount] = useState(guess);
  // Mục cao nhất từng thấy ở bề ngang này. Không cho giảm, nếu không số mục sẽ nhảy qua nhảy lại giữa hai lần đo.
  const tallest = useRef({ width: 0, height: 0 });
  const [turn, remeasure] = useReducer((n: number) => n + 1, 0);
  useRoomResize(ref, total > 0, remeasure);

  useLayoutEffect(() => {
    const list = ref.current;
    const form = fixedRoom(list);
    if (!list || !form) {
      // Dư đúng một mục thì hiện luôn mục đó, không thay bằng câu «và 1 nữa».
      setCount(total <= guess + 1 ? total : guess);
      return;
    }
    const style = getComputedStyle(list);
    const gap = parseFloat(style.rowGap) || 0;
    const columns = style.gridTemplateColumns.split(' ').length;
    const items = [...list.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hasAttribute('data-rest'));
    const seen = tallest.current.width === form.clientWidth ? tallest.current.height : 0;
    const height = Math.max(1, seen, ...items.map((item) => item.offsetHeight));
    tallest.current = { width: form.clientWidth, height };
    const rowsIn = (space: number) => Math.max(1, Math.floor((space + gap) / (height + gap)));
    const label = hasLandlord ? form.querySelector<HTMLElement>('.bc-landlord') : null;
    const available = form.clientHeight - (label ? label.offsetHeight + (parseFloat(getComputedStyle(label).marginBottom) || 0) : 0);
    const room = rowsIn(available) * columns;
    if (total <= room) setCount(total);
    else setCount(Math.max(1, restIsItem ? room - 1 : rowsIn(available - REST_LINE - gap) * columns));
    // `count`: mục vừa thêm có thể cao hơn các mục trước, phải đo lại; `turn`: ô vừa đổi cỡ.
  }, [count, guess, hasLandlord, restIsItem, total, turn]);

  return { ref, count: Math.min(count, total) };
}
