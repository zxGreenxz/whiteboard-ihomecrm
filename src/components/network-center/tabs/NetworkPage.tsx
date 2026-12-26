import { useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/** Chia phần đã tải, không gửi thêm yêu cầu khi đổi trang hoặc hiện tất cả. */
export function NetworkPage<T>({ items, children, pageSize = 20 }: {
  items: T[];
  children: (rows: T[], offset: number) => ReactNode;
  pageSize?: number;
}) {
  const [requested, setRequested] = useState(1);
  const top = useRef<HTMLDivElement>(null);
  if (items.length <= pageSize) return <>{children(items, 0)}</>;

  // Dữ liệu có thể thu ngắn trong lúc làm mới. Trang 0 là chế độ xem tất cả.
  const page = Math.min(requested, Math.ceil(items.length / pageSize));
  const start = page ? (page - 1) * pageSize : 0;
  const end = page ? Math.min(start + pageSize, items.length) : items.length;
  const change = (next: number, fromBottom: boolean) => {
    setRequested(next);
    if (fromBottom) {
      top.current?.focus({ preventScroll: true });
      top.current?.scrollIntoView({ block: "start" });
    }
  };
  const controls = (fromBottom: boolean) => (
    <div className="flex flex-wrap items-center justify-between gap-2 px-[var(--nc-pad)] py-3 text-sm">
      <span aria-live={fromBottom ? undefined : "polite"}>{start + 1}–{end} / {items.length} dòng đã tải</span>
      <div className="nc-heading-actions">
        {page > 0 && (
          <>
            <Button type="button" variant="outline" size="sm" disabled={start === 0} onClick={() => change(page - 1, fromBottom)}>Trang trước</Button>
            <Button type="button" variant="outline" size="sm" disabled={end === items.length} onClick={() => change(page + 1, fromBottom)}>Trang sau</Button>
          </>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={() => change(page ? 0 : 1, fromBottom)}>
          {page ? "Xem tất cả" : "Chia trang"}
        </Button>
      </div>
    </div>
  );

  return (
    <>
      <div ref={top} tabIndex={-1} className="scroll-mt-24">{controls(false)}</div>
      {children(page ? items.slice(start, end) : items, start)}
      {controls(true)}
    </>
  );
}
