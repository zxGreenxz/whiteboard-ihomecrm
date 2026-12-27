import { useCallback, useEffect, useRef } from 'react';

const CLOSE_ANIMATION_MS = 200;

/**
 * Xoá dữ liệu đã nhập của hộp thoại sau khi hiệu ứng đóng chạy xong. Trả hàm hẹn lượt xoá, gọi lúc đóng hộp.
 * - Hộp bị gỡ khỏi trang: huỷ lượt xoá, không cập nhật state nữa.
 * - Hộp mở lại trước hạn: xoá ngay, để lượt xoá trễ không xoá mất tệp vừa chọn.
 */
export function useResetAfterClose(open: boolean, reset: () => void): () => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(false);
  const latestReset = useRef(reset);
  latestReset.current = reset;

  const cancel = useCallback(() => {
    if (timer.current === null) return false;
    clearTimeout(timer.current);
    timer.current = null;
    return true;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel();
    };
  }, [cancel]);

  useEffect(() => {
    if (open && cancel()) latestReset.current();
  }, [open, cancel]);

  return useCallback(() => {
    cancel();
    // Lượt nhập có thể xong sau khi người dùng đã rời trang.
    if (!mounted.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      latestReset.current();
    }, CLOSE_ANIMATION_MS);
  }, [cancel]);
}
