import { useSyncExternalStore } from "react";

function viewportHook(rule: string) {
  const matches = () => typeof window.matchMedia === "function" && window.matchMedia(rule).matches;
  const subscribe = (onChange: () => void) => {
    if (typeof window.matchMedia !== "function") return () => undefined;
    const query = window.matchMedia(rule);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  };
  return function useViewport() {
    return useSyncExternalStore(subscribe, matches, () => false);
  };
}

// Cùng hai mốc trong networkCenter.css. Chỉ nhận sự kiện khi vượt qua mốc.
export const useWideNav = viewportHook("(min-width: 1024px)");
export const useFleetCards = viewportHook("(max-width: 980px)");

type NativeVideo = HTMLVideoElement & { webkitEnterFullscreen?(): void };

/** Some mobile browsers support fullscreen for a single native video only. */
export async function toggleCameraFullscreen(target: HTMLElement | null, report: (message: string) => void) {
  if (!target) return;
  try {
    if (document.fullscreenElement === target) {
      await document.exitFullscreen();
    } else if (typeof target.requestFullscreen === "function") {
      await target.requestFullscreen();
    } else {
      const videos = target instanceof HTMLVideoElement
        ? [target] : target.querySelectorAll<HTMLVideoElement>("article:not([hidden]) video");
      const video = videos.length === 1 ? videos[0] as NativeVideo : undefined;
      if (!video?.webkitEnterFullscreen) {
        report("Trình duyệt này chưa hỗ trợ toàn màn hình cho chế độ đang xem.");
        return;
      }
      video.webkitEnterFullscreen();
    }
  } catch {
    report("Trình duyệt chưa cho phép toàn màn hình.");
  }
}
