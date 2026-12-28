import { useEffect, useState } from 'react';

/** Phần màn hình bị che dưới ngưỡng này không phải bàn phím (thanh công cụ trình duyệt co giãn). */
const KEYBOARD_MIN_PX = 80;

/**
 * Chiều cao phần màn hình đang bị bàn phím ảo che. iOS và Android (Chrome ≥ 108) không co khung
 * trang khi bàn phím mở, nên danh sách phải tự đệm đáy thì mới cuộn tới được dòng cuối.
 */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      // Đang phóng to bằng hai ngón: vùng nhìn nhỏ lại không phải vì bàn phím.
      if (Math.abs(viewport.scale - 1) > 0.01) {
        setInset(0);
        return;
      }
      const covered = window.innerHeight - viewport.height - viewport.offsetTop;
      setInset(covered > KEYBOARD_MIN_PX ? Math.round(covered) : 0);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return inset;
}
