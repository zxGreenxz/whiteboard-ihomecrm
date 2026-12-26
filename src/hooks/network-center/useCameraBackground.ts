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
    let visible = false;
    let warm = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      if (visible || document.pictureInPictureElement === element) {
        warm = true;
        setNeeded(true);
      } else if (warm) {
        timer = setTimeout(() => { warm = false; setNeeded(false); }, CAMERA_IDLE_GRACE_MS);
      }
    };
    const unsubscribe = observe(element, (shown) => { visible = shown; update(); });
    element.addEventListener("enterpictureinpicture", update);
    element.addEventListener("leavepictureinpicture", update);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      element.removeEventListener("enterpictureinpicture", update);
      element.removeEventListener("leavepictureinpicture", update);
    };
  }, [observe, video]);
  return needed;
}

/** Picture-in-picture is still visible when the browser tab is hidden. */
export function useCameraBackground(active: boolean, player: RefObject<HTMLElement>, playbackGeneration?: number) {
  const [background, setBackground] = useState<{ picture: Element | null; offscreen: boolean }>();
  useEffect(() => {
    if (!active) { setBackground(undefined); return; }
    let offscreen = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      if (!document.hidden && !offscreen) { setBackground(undefined); return; }
      timer = setTimeout(() => {
        if (!document.hidden && !offscreen) return;
        const picture = document.pictureInPictureElement;
        setBackground({ picture: picture && player.current?.contains(picture) ? picture : null, offscreen: !document.hidden && offscreen });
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
  return background;
}
