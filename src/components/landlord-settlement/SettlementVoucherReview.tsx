import { createContext, useContext, type ReactNode } from 'react';
import { CheckCheck, ClipboardCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useCheckLandlordVoucher } from '@/hooks/useLandlordSettlement';
import { landlordErrorMessage, vnDateTime, type SettlementPublic, type SettlementVoucher } from '@/lib/landlordSettlement';
import { cn } from '@/lib/utils';

type Accountant = NonNullable<SettlementPublic['accountant']>;
const ReviewContext = createContext<{
  accountant: Accountant;
  busy: boolean;
  savingKey?: string;
  setChecked: (key: string, checked: boolean) => void;
} | null>(null);

/** Chỉ bọc màn /qt khi chính gói server xác nhận vai trò kế toán. */
export function AccountantReviewProvider({ token, month, accountant, disabled, children }: {
  token: string; month: string; accountant: Accountant; disabled: boolean; children: ReactNode;
}) {
  const save = useCheckLandlordVoucher();
  const busy = disabled || save.isPending;
  const setChecked = (key: string, checked: boolean) => {
    if (busy) return;
    save.mutate({ token, month, key, checked }, {
      onError: (err) => toast.error(landlordErrorMessage(err, 'Chưa lưu được dấu kiểm')),
    });
  };
  return (
    <ReviewContext.Provider value={{ accountant, busy, savingKey: save.isPending ? save.variables.key : undefined, setChecked }}>
      {children}
    </ReviewContext.Provider>
  );
}

export function ReviewSummary({ rows }: { rows: SettlementVoucher[] }) {
  const ctx = useContext(ReviewContext);
  if (!ctx) return null;
  const total = rows.filter(v => v.review).length;
  const checked = rows.filter(v => v.review?.checked).length;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100">
      <div className="flex min-w-0 items-center gap-2 font-bold">
        <ClipboardCheck className="h-4 w-4 shrink-0" aria-hidden />
        <span className="[overflow-wrap:anywhere]">Kế toán · {ctx.accountant.name}</span>
      </div>
      <span role="status" className="ml-auto font-semibold tabular-nums">Đã kiểm {checked}/{total} khoản</span>
      <p className="basis-full leading-relaxed">Tích từng khoản sau khi đối chiếu tiền thực nhận hoặc đã chi. Chủ nhà sẽ thấy tên người kiểm.</p>
    </div>
  );
}

export function VoucherReview({ review, label }: { review: SettlementVoucher['review']; label: string }) {
  const ctx = useContext(ReviewContext);
  if (!review) return null;
  const { checked, key } = review;
  const title = checked ? `Đã kiểm lúc ${vnDateTime(checked.at)}` : undefined;
  if (!ctx || (checked && !ctx.accountant.own_keys.includes(key))) {
    return checked && (
      <span title={title} className="inline-flex min-w-0 items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
        <CheckCheck aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <span>{checked.name} đã kiểm</span>
      </span>
    );
  }
  const saving = ctx.savingKey === key;
  return (
    <label title={title} className={cn('inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs font-semibold',
      checked ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-muted text-foreground',
      ctx.busy ? 'opacity-70' : 'cursor-pointer hover:bg-emerald-100 dark:hover:bg-emerald-900')}>
      <input type="checkbox" aria-label={`Đã kiểm · ${label}`} checked={!!checked} disabled={ctx.busy}
        className="h-4 w-4 shrink-0 accent-emerald-700" onChange={(e) => ctx.setChecked(key, e.target.checked)} />
      <span>{saving ? 'Đang lưu…' : 'Đã kiểm'}</span>
    </label>
  );
}
