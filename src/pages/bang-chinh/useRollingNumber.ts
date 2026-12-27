import { useEffect, useRef, useState } from 'react';

const DURATION_MS = 700;

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Chạy số từ giá trị cũ tới giá trị mới. Lần hiện đầu tiên đứng yên: chỉ số nào ĐỔI mới chuyển động.
 * Trình duyệt tắt hiệu ứng, hoặc thẻ đang ẩn (không có khung vẽ), thì nhảy thẳng tới số đúng.
 */
export function useRollingNumber(target: number): number {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    if (reducedMotion() || document.visibilityState !== 'visible') {
      current.current = target;
      setShown(target);
      return;
    }
    let frame = 0;
    const started = performance.now();
    const step = (now: number) => {
      const part = Math.min(1, (now - started) / DURATION_MS);
      const eased = 1 - (1 - part) ** 3;
      const value = part === 1 ? target : from + (target - from) * eased;
      current.current = value;
      setShown(value);
      if (part < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // Thẻ bị ẩn giữa chừng thì khung vẽ ngừng: hẹn giờ này bảo đảm số cuối cùng luôn đúng.
    const settle = setTimeout(() => {
      cancelAnimationFrame(frame);
      current.current = target;
      setShown(target);
    }, DURATION_MS + 300);
    return () => { cancelAnimationFrame(frame); clearTimeout(settle); };
  }, [target]);
  return shown;
}
