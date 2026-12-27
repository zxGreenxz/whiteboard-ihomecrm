import { useLayoutEffect, useRef } from "react";

/**
 * Bảng phẳng trên điện thoại dùng chính tiêu đề cột làm nhãn. Đọc DOM vì
 * các hàng có thể ở component con, thay đổi theo quyền hoặc được ảo hoá.
 * Không dùng cho ma trận có rowSpan hoặc nhiều tầng tiêu đề.
 */
export function usePhoneCards(enabled: boolean) {
  const wrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const table = wrapper.current?.querySelector("table");
    if (!enabled || !table || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 767px)");

    const labelRows = () => {
      const headers = table.tHead?.rows[0];
      if (!headers) return;
      const labels = Array.from(headers.cells, (cell) =>
        cell.dataset.label ?? (cell.textContent?.trim() ||
          (cell.querySelector('[role="checkbox"]') ? "Chọn" : "Thao tác")),
      );
      // Chỉ duyệt hàng của bảng hiện tại. Bảng lồng tự quản lý bộ nhãn riêng.
      for (const section of Array.from(table.tBodies)) {
        for (const row of Array.from(section.rows)) {
          if (row.getAttribute("aria-hidden") === "true") continue;
          let index = 0;
          for (const cell of Array.from(row.cells)) {
            const label = cell.colSpan === 1 ? labels[index] : undefined;
            if (label && cell.dataset.label !== label) cell.dataset.label = label;
            if (!label && cell.dataset.label) delete cell.dataset.label;
            index += cell.colSpan;
          }
        }
      }
    };

    const observer = new MutationObserver(labelRows);
    const sync = () => {
      observer.disconnect();
      if (!media.matches) return;
      labelRows();
      observer.observe(table, { childList: true, characterData: true, subtree: true });
    };
    sync();
    media.addEventListener("change", sync);
    return () => {
      media.removeEventListener("change", sync);
      observer.disconnect();
    };
  }, [enabled]);
  return wrapper;
}
