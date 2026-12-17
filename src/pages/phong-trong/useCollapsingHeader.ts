/* Đầu trang Phòng trống cuộn CÙNG danh sách và thu thành một dòng tóm tắt bộ lọc khi cuộn xuống.
 *
 * Lỗi cũ (đo 06/12/2026, màn 375×667): đầu trang 354 px nằm NGOÀI vùng cuộn ⇒ danh sách còn 313 px,
 * và vuốt dọc đặt ngón trên đầu trang (kể cả thanh chip ngang) không cuộn được gì. Nay đầu trang nằm
 * trong `.scroll` (vuốt dọc ở đâu cũng cuộn trang; thanh chip chỉ giữ vuốt ngang), một dòng tóm tắt
 * dính trên cùng hiện khi đầu trang đã cuộn khỏi màn — chạm vào thì cuộn lên đầu để mở lại bộ lọc.
 *
 * Gắn qua callback ref (như useChipRail): trang render màn «đang tải» trước nên ref lúc mount còn null. */
import { useCallback, useEffect, useState } from "react";

/** Còn bao nhiêu px đầu trang trên màn thì đã coi là «cuộn khỏi» (tránh nhấp nháy ở mép). */
export const COLLAPSE_SLACK = 12;

/** Thu gọn khi đã cuộn quá gần hết chiều cao đầu trang. */
export function shouldCollapseHeader(scrollTop: number, headerHeight: number): boolean {
  if (!(headerHeight > 0)) return false;
  return scrollTop > Math.max(24, headerHeight - COLLAPSE_SLACK);
}

const nextFrame = (cb: () => void): number =>
  typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame(cb) : window.setTimeout(cb, 16);
const cancelFrame = (id: number) => {
  if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(id);
  else window.clearTimeout(id);
};

export function useCollapsingHeader() {
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [headerEl, setHeaderEl] = useState<HTMLDivElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (!scrollEl || !headerEl) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = shouldCollapseHeader(scrollEl.scrollTop, headerEl.offsetHeight);
      setCollapsed((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => { if (!frame) frame = nextFrame(update); };
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (frame) cancelFrame(frame);
    };
  }, [scrollEl, headerEl]);

  /** Chạm dòng tóm tắt ⇒ cuộn mượt lên đầu, bộ lọc hiện lại đầy đủ. */
  const expand = useCallback(() => {
    if (!scrollEl) return;
    if (typeof scrollEl.scrollTo === "function") scrollEl.scrollTo({ top: 0, behavior: "smooth" });
    else scrollEl.scrollTop = 0;
  }, [scrollEl]);

  return { scrollRef: setScrollEl, headerRef: setHeaderEl, collapsed, expand };
}
