import { allowBackgroundPrefetch } from "@/lib/backgroundPrefetch";
import { loadInBackground } from "@/lib/chunkReload";
// =============================================================
// usePrefetchHeavyPages — mount ở màn chính (Dashboard desktop +
// HomeLauncher mobile). Sau khi màn chính settle, tranh thủ lúc rảnh
// (requestIdleCallback) tải nền trang đầu + stats của các trang danh sách
// nặng (xem src/lib/prefetchPages.ts) để bấm vào là hiện ngay.
//
// HÂM LẠI mỗi lần về màn chính, throttle 60s (trước đây chặn vĩnh viễn 1 lần/
// phiên → cache prefetch bị GC sau ~5' mà KHÔNG được nạp lại khi quay về Home,
// nên bấm vào lại "Đang tải"). prefetchQuery tôn trọng staleTime 60s nên lần
// hâm sau gần như miễn phí (data còn tươi = no-op); warmedChunks đã warm chunk
// từ lần đầu nên không parse lại (an toàn với bug giật màn 04/07).
// =============================================================

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useMyPermissions } from "@/hooks/useMyPermissions";

let lastPrefetchAt = 0;
const REWARM_THROTTLE_MS = 60_000;
/** Trần chờ số của chính màn chính; quá hạn thì hâm như thường. */
const WAIT_FOR_OWN_DATA_MS = 6_000;

export function usePrefetchHeavyPages() {
  const queryClient = useQueryClient();
  const { data: perms } = useMyPermissions();

  useEffect(() => {
    if (!perms || !allowBackgroundPrefetch()) return;
    if (Date.now() - lastPrefetchAt < REWARM_THROTTLE_MS) return;

    let cancelled = false;
    let cancelPending: (() => void) | undefined;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const giveUpWaitingAt = Date.now() + WAIT_FOR_OWN_DATA_MS;
    const run = () => {
      if (cancelled || !allowBackgroundPrefetch()) return;
      // Số của chính màn này chưa về thì chưa hâm. Lúc đợi mạng trình duyệt cũng "rảnh": mã của bốn trang chạy xen vào
      // đúng lúc đó thì số về rồi mà màn chưa vẽ được.
      if (queryClient.isFetching() > 0 && Date.now() < giveUpWaitingAt) {
        waiting = setTimeout(run, 200);
        return;
      }
      // Import động: prefetchPages kéo theo hooks của 4 trang — không nhét
      // vào chunk màn chính, chỉ tải khi thật sự chạy prefetch (lúc idle).
      void loadInBackground(async () => {
        const { prefetchHeavyPages } = await import("@/lib/prefetchPages");
        if (cancelled || !allowBackgroundPrefetch() || Date.now() - lastPrefetchAt < REWARM_THROTTLE_MS) return;
        lastPrefetchAt = Date.now();
        cancelPending = prefetchHeavyPages(queryClient, perms);
      });
    };

    // Nhường màn chính tải xong trước — chạy lúc idle, trần 4s để không
    // chờ vô hạn trên trang bận. Safari chưa có requestIdleCallback → setTimeout;
    // trên PHONE lùi hẳn 3s: burst 1.5s từng trúng đúng nhịp entrance fade của
    // màn chính khi quay lại → parse chunk chặn main thread giữa fade = "giật
    // màn hình" (bug 04/07). 3s = màn đã đứng yên, khựng nhẹ không thấy được.
    const stop = () => {
      cancelled = true;
      clearTimeout(waiting);
      cancelPending?.();
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(run, { timeout: 4000 });
      return () => { stop(); w.cancelIdleCallback?.(id); };
    }
    const isPhone = window.matchMedia("(max-width: 767px)").matches;
    const t = setTimeout(run, isPhone ? 3000 : 1500);
    return () => { stop(); clearTimeout(t); };
  }, [perms, queryClient]);
}
