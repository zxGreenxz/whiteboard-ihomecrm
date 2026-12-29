import { useEffect, useState } from 'react';

/** Phần màn hình bị che dưới ngưỡng này không phải bàn phím (thanh công cụ trình duyệt co giãn). */
const KEYBOARD_MIN_PX = 80;

/** Khoảng cách từ mép trên và mép dưới của trang tới phần còn nhìn thấy. */
export interface KeyboardFrame { top: number; bottom: number }

function read(): KeyboardFrame | null {
  const viewport = window.visualViewport;
  // Đang phóng to bằng hai ngón: vùng nhìn nhỏ lại không phải vì bàn phím.
  if (!viewport || Math.abs(viewport.scale - 1) > 0.01 || window.innerHeight - viewport.height <= KEYBOARD_MIN_PX) return null;
  const top = Math.max(0, Math.round(viewport.offsetTop));
  return { top, bottom: Math.max(0, Math.round(window.innerHeight - viewport.height) - top) };
}

/**
 * Phần màn hình còn nhìn thấy khi bàn phím ảo mở, `null` khi bàn phím đóng. iPhone không co trang mà đẩy cả trang lên, nên
 * ngoài phần bị che ở đáy còn phải biết trang đã bị đẩy lên bao nhiêu, nếu không đầu trang trôi khỏi màn hình.
 */
export function useKeyboardFrame(): KeyboardFrame | null {
  const [frame, setFrame] = useState<KeyboardFrame | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setFrame(now => {
      const next = read();
      return now?.top === next?.top && now?.bottom === next?.bottom ? now : next;
    });
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return frame;
}
