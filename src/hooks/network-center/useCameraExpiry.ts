import { useEffect, useState } from "react";

/** Đổi nhãn đúng lúc hết hạn, dù đang ngoại tuyến hoặc chưa đến lượt đọc tiếp. */
export function useCameraExpiry(nextExpiry: number) {
  const [, setExpiredAt] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setExpiredAt(nextExpiry), Math.min(nextExpiry - Date.now(), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [nextExpiry]);
}
