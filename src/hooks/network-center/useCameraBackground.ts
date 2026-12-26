import { useEffect, useState, type RefObject } from "react";

// Quick app switches and a quick look at a single tile should not tear down healthy streams.
export const CAMERA_IDLE_GRACE_MS = 8_000;

/** One observer per wall. Keep the video in the layout while its stream is idle. */
export function createCameraViewport() {
  const subscriptions = new Map<Element, (visible: boolean) => void>();
  let observer: IntersectionObserver | undefined;
  return (element: HTMLVideoElement, notify: (visible: boolean) => void) => {
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) subscriptions.get(entry.target)?.(entry.isIntersecting);
    });
    subscriptions.set(element, notify);
    observer.observe(element);
    return () => {
      subscriptions.delete(element);
      observer?.unobserve(element);
      if (subscriptions.size === 0) { observer?.disconnect(); observer = undefined; }
    };
  };
}

export function useCameraInView(observe: ReturnType<typeof createCameraViewport>, video: RefObject<HTMLVideoElement>) {
  const [needed, setNeeded] = useState(() => typeof IntersectionObserver !== "function");
  useEffect(() => {
    const element = video.current;
    if (!element || typeof IntersectionObserver !== "function") return;
    let warm = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = observe(element, (visible) => {
      clearTimeout(timer);
      if (visible) {
        warm = true;
        setNeeded(true);
      } else if (warm) {
        timer = setTimeout(() => { warm = false; setNeeded(false); }, CAMERA_IDLE_GRACE_MS);
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [observe, video]);
  return needed;
}

/** Theo dõi một lần cho cả lưới. Cửa sổ nổi vẫn hiển thị khi phóng to ô khác. */
export function useCameraBackground(active: boolean, player: RefObject<HTMLElement>, playbackGeneration?: number) {
  const [idle, setIdle] = useState<"offscreen" | "background">();
  const [picture, setPicture] = useState<Element | null>(null);
  const [blocked, setBlocked] = useState<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (!blocked) return;
    const dismiss = () => setBlocked(null);
    if (picture !== blocked || !blocked.paused) { dismiss(); return; }
    blocked.addEventListener("playing", dismiss, { once: true });
    return () => blocked.removeEventListener("playing", dismiss);
  }, [blocked, picture]);
  useEffect(() => {
    if (!active) { setIdle(undefined); setPicture(null); return; }
    let offscreen = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (event?: Event) => {
      clearTimeout(timer);
      const floating = document.pictureInPictureElement;
      const pinned = floating && player.current?.contains(floating) ? floating : null;
      setPicture(pinned);
      // Chromium tự dừng video autoplay bị ẩn ngay cả khi đang xem nổi.
      // Chuyển sang phát chủ động đúng lúc mở PiP, không bật lại video người dùng đã dừng.
      if (event?.type === "enterpictureinpicture" && pinned instanceof HTMLVideoElement && !pinned.paused) {
        void pinned.play().catch(() => {
          // Đổi kênh hoặc đóng cửa sổ cũng có thể ngắt play() đang chờ.
          if (pinned.paused && player.current?.contains(pinned) && document.pictureInPictureElement === pinned) {
            setBlocked(pinned);
          }
        });
      }
      if (!document.hidden && !offscreen) { setIdle(undefined); return; }
      timer = setTimeout(() => {
        if (!document.hidden && !offscreen) return;
        setIdle(document.hidden ? "background" : "offscreen");
      }, CAMERA_IDLE_GRACE_MS);
    };
    // A new seek can replace the playback element. Live tiles share their own observer.
    let observer: IntersectionObserver | undefined;
    if (playbackGeneration !== undefined && player.current && typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(entries => {
        const latest = entries.at(-1);
        if (!latest || latest.target !== player.current) return;
        offscreen = !latest.isIntersecting;
        update();
      });
      observer.observe(player.current);
    }
    update();
    document.addEventListener("visibilitychange", update);
    document.addEventListener("enterpictureinpicture", update, true);
    document.addEventListener("leavepictureinpicture", update, true);
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", update);
      document.removeEventListener("enterpictureinpicture", update, true);
      document.removeEventListener("leavepictureinpicture", update, true);
    };
  }, [active, player, playbackGeneration]);
  const pictureHint = blocked && blocked === picture ? "Bấm Phát trong cửa sổ nổi để tiếp tục xem." : "";
  return { idle, picture, pictureHint };
}
