/* Thanh chip cuộn ngang (Khu vực / Toà nhà) của trang Phòng trống.
 *
 * Lỗi cũ (đo 06/12/2026): kéo chuột gắn trong useEffect(..., []) chạy lúc trang còn ở màn
 * đang tải nên ref null ⇒ không bao giờ gắn; thanh cuộn ẩn ⇒ máy tính dùng chuột không lướt
 * được; toà đang chọn (khôi phục từ phiên trước) nằm ngoài màn khi mở lại trang.
 *
 * Nay gắn qua callback ref (chạy đúng lúc thanh xuất hiện), lăn chuột dọc ⇒ cuộn ngang,
 * mũi tên chỉ hiện với chuột khi còn tràn, giữ vuốt cảm ứng gốc, chặn click sau khi kéo,
 * và tự đưa chip đang chọn vào giữa thanh bằng scrollLeft (không scrollIntoView — hàm đó
 * cuộn luôn cả trang). Chip đổi bề rộng sau lần căn đầu (phông web tải xong) thì căn lại,
 * trừ khi người dùng đã tự cuộn thanh. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { centerScrollLeft } from "./phongTrongFilters";

/** Thuộc tính đánh dấu chip đang chọn để thanh tự cuộn tới. */
export const CHIP_ON_ATTR = "data-chip-on";

function finePointerNow(): boolean {
  try { return typeof window !== "undefined" && !!window.matchMedia?.("(pointer: fine)").matches; } catch { return false; }
}

const nextFrame = (cb: () => void): number =>
  typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame(cb) : window.setTimeout(cb, 16);
const cancelFrame = (id: number) => {
  if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(id);
  else window.clearTimeout(id);
};

export function useChipRail(selectedKey: string, itemsKey: string) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [fine, setFine] = useState(finePointerNow);
  const centeredOnce = useRef<HTMLDivElement | null>(null);
  // Người dùng đã tự cuộn thanh kể từ lần chọn gần nhất ⇒ không tự căn lại khi bề rộng đổi.
  const touched = useRef(false);
  // Đang có cú cuộn mượt tới chip ⇒ căn lại cũng cuộn mượt (không cắt ngang hoạt ảnh).
  const smoothUntil = useRef(0);

  useEffect(() => {
    const mq = typeof window !== "undefined" ? window.matchMedia?.("(pointer: fine)") : undefined;
    if (!mq) return;
    const on = () => setFine(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  const updateEdges = useCallback(() => {
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const left = max > 1 && el.scrollLeft > 1;
    const right = max > 1 && el.scrollLeft < max - 1;
    setEdges((p) => (p.left === left && p.right === right ? p : { left, right }));
  }, [el]);

  const centerSelected = useCallback((smooth: boolean) => {
    if (!el) return;
    const chip = el.querySelector<HTMLElement>(`[${CHIP_ON_ATTR}="true"]`);
    if (!chip) return;
    const box = el.getBoundingClientRect();
    const c = chip.getBoundingClientRect();
    const left = centerScrollLeft({
      chipLeft: c.left - box.left + el.scrollLeft, chipWidth: c.width,
      viewWidth: el.clientWidth, scrollWidth: el.scrollWidth,
    });
    if (Math.abs(left - el.scrollLeft) <= 1) return;
    if (smooth && typeof el.scrollTo === "function") {
      smoothUntil.current = Date.now() + 600;
      el.scrollTo({ left, behavior: "smooth" });
    } else {
      el.scrollLeft = left;
    }
  }, [el]);

  useEffect(() => {
    if (!el) return;
    let down = false, startX = 0, startScroll = 0, moved = false, frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = nextFrame(() => { frame = 0; updateEdges(); });
    };
    const markTouched = () => { touched.current = true; };
    // Kéo chuột (cảm ứng giữ vuốt gốc của trình duyệt).
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      down = true; moved = false; startX = e.clientX; startScroll = el.scrollLeft;
    };
    const onMove = (e: MouseEvent) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) > 4) { moved = true; el.classList.add("dragging"); }
      if (moved) { el.scrollLeft = startScroll - dx; e.preventDefault(); }
    };
    const onUp = () => {
      if (!down) return;
      down = false;
      el.classList.remove("dragging");
      // Nhả chuột ngoài thanh thì không có click để tiêu cờ — xoá sau nhịp click.
      if (moved) window.setTimeout(() => { moved = false; }, 0);
    };
    // Vừa kéo xong thì nhả chuột trên chip không được tính là bấm chọn.
    const onClick = (e: MouseEvent) => {
      if (!moved) return;
      moved = false;
      e.preventDefault();
      e.stopPropagation();
    };
    // Lăn chuột dọc khi trỏ trên thanh ⇒ cuộn ngang; tới mép thì nhả cho trang cuộn.
    const onWheel = (e: WheelEvent) => {
      markTouched();
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      const nextLeft = Math.min(max, Math.max(0, el.scrollLeft + e.deltaY * unit));
      if (nextLeft === el.scrollLeft) return;
      e.preventDefault();
      el.scrollLeft = nextLeft;
    };
    el.addEventListener("pointerdown", markTouched);
    el.addEventListener("touchstart", markTouched, { passive: true });
    el.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    el.addEventListener("click", onClick, true);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", schedule, { passive: true });
    updateEdges();
    return () => {
      el.removeEventListener("pointerdown", markTouched);
      el.removeEventListener("touchstart", markTouched);
      el.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", schedule);
      if (frame) cancelFrame(frame);
    };
  }, [el, updateEdges]);

  // Đưa chip đang chọn vào giữa: lần đầu (mount / khôi phục) nhảy ngay, sau đó cuộn mượt.
  useLayoutEffect(() => {
    if (!el) return;
    touched.current = false;
    const first = centeredOnce.current !== el;
    centeredOnce.current = el;
    centerSelected(!first);
    updateEdges();
  }, [el, selectedKey, itemsKey, centerSelected, updateEdges]);

  // Thanh hoặc chip đổi bề rộng (phông tải xong, đổi dải giá làm đổi số «N trống»…) ⇒ căn lại
  // chip đang chọn nếu người dùng chưa tự cuộn; luôn cập nhật mũi tên.
  useEffect(() => {
    if (!el) return;
    let frame = 0;
    let alive = true;
    const onResize = () => {
      if (frame) return;
      frame = nextFrame(() => {
        frame = 0;
        if (!touched.current) centerSelected(Date.now() < smoothUntil.current);
        updateEdges();
      });
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (ro) {
      ro.observe(el);
      Array.from(el.children).forEach((child) => ro.observe(child));
    }
    const fonts = typeof document !== "undefined" ? (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts : undefined;
    void fonts?.ready?.then(() => { if (alive) onResize(); }, () => {});
    return () => {
      alive = false;
      ro?.disconnect();
      if (frame) cancelFrame(frame);
    };
  }, [el, itemsKey, centerSelected, updateEdges]);

  const scrollByPage = (dir: -1 | 1) => {
    if (!el) return;
    touched.current = true;
    const left = el.scrollLeft + dir * Math.max(120, Math.round(el.clientWidth * 0.7));
    if (typeof el.scrollTo === "function") el.scrollTo({ left, behavior: "smooth" });
    else el.scrollLeft = left;
  };

  return { ref: setEl, showLeft: fine && edges.left, showRight: fine && edges.right, scrollByPage };
}
