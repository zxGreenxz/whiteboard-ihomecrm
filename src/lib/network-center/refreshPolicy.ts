import { khiDuocXem } from "@/lib/realtime/tabNghi";

/** Mốc phút 00 và 30 đồng bộ với nhịp lấy mẫu của router và camera. */
export const NETWORK_CENTER_REFRESH_MS = 30 * 60_000;

// Chờ qua giới hạn 10 giây của cron, rải các trình duyệt từ giây 12 đến
// trước giây 30. Mọi lần render trong cùng một phiên dùng chung độ lệch.
export const NETWORK_CENTER_REFRESH_OFFSET_MS = 12_000 + Math.floor(Math.random() * 18_000);

export function networkCenterRefreshDelay(
  now = Date.now(),
  offsetMs = NETWORK_CENTER_REFRESH_OFFSET_MS,
): number {
  const remaining = offsetMs - now % NETWORK_CENTER_REFRESH_MS;
  return remaining > 0 ? remaining : remaining + NETWORK_CENTER_REFRESH_MS;
}

/** Nhiều mốc trôi qua khi tab ẩn chỉ để lại một lượt cập nhật. */
export function scheduleNetworkCenterRefresh(refresh: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelPending: (() => void) | null = null;
  let stopped = false;
  function schedule() {
    timer = setTimeout(() => {
      timer = undefined;
      cancelPending = khiDuocXem(() => {
        cancelPending = null;
        if (stopped) return;
        try {
          refresh();
        } finally {
          if (!stopped) schedule();
        }
      });
    }, networkCenterRefreshDelay());
  }
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    cancelPending?.();
  };
}
