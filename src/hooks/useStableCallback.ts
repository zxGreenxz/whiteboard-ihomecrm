import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Hàm giữ nguyên qua các lần vẽ mà vẫn chạy với dữ liệu mới nhất. Dùng khi đưa hàm xuống danh sách dài: mỗi lần dữ liệu đổi,
 * các dòng không đổi khỏi phải vẽ lại. Chỉ gọi từ sự kiện, không gọi trong lúc vẽ.
 */
export function useStableCallback<Args extends unknown[], Result>(run: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; });
  return useCallback((...args: Args) => latest.current(...args), []);
}
