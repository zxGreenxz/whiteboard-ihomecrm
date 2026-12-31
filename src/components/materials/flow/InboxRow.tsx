import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';

/** Một nhóm trong tab «Cần ghi»: tiêu đề kèm số, các hàng cách nhau bằng đường kẻ. */
export function InboxSection({ title, warning, children }: { title: string; warning?: boolean; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        {warning && <AlertTriangle aria-hidden className="size-4 text-amber-600" />}
        {title}
      </h3>
      <ul className="divide-y rounded-lg border bg-card">{children}</ul>
    </section>
  );
}

interface InboxRowProps {
  title: string;
  amount?: string;
  details: string;
  /** Các món và nơi dùng, viết cho người đọc. */
  items?: string;
  warning?: string | null;
  error?: string | null;
  /** Phần dưới là cả một khung nhập, không phải vài nút: xếp dọc ở mọi bề rộng. */
  stacked?: boolean;
  /** Các nút của hàng. */
  children: ReactNode;
}

/** Một phiếu chi hoặc một việc: chữ ở trên, nút ở dưới; từ 768 px nút sang bên phải. */
export function InboxRow({ title, amount, details, items, warning, error, stacked, children }: InboxRowProps) {
  return (
    <li className={stacked ? 'p-3' : 'p-3 md:flex md:items-center md:gap-4'}>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 break-words font-medium leading-snug">{title}</p>
          {amount && <span className="shrink-0 font-medium tabular-nums leading-snug">{amount}</span>}
        </div>
        <p className="text-sm text-muted-foreground">{details}</p>
        {items && <p className="text-sm">{items}</p>}
        {warning && <p className="text-sm text-amber-700">{warning}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <div className={stacked ? 'mt-2' : 'mt-2 flex gap-2 md:mt-0 md:min-w-56 md:shrink-0 md:justify-end'}>{children}</div>
    </li>
  );
}
