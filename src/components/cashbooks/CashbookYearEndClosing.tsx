import { useRef, useState } from 'react';
import { CalendarCheck2, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CurrencyInput } from '@/components/ui/currency-input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { QueryRegion } from '@/components/errors/QueryRegion';
import ReopenCashbookDialog from '@/components/cashbooks/ReopenCashbookDialog';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useClosingSheet, useSubmitClosings } from '@/hooks/useCashbookYearEndClosing';
import { useCashbookClosings } from '@/hooks/useCashbookClosing';
import { amountToSend, yearEndClosingDate, type ClosingItem, type ClosingSheetRow } from '@/lib/cashbookYearEnd';
import { formatMoney } from '@/lib/moneyInput';
import { vnTodayISO } from '@/lib/vnDate';
import { cn } from '@/lib/utils';

/** Số thật đang gõ, kèm số trên máy lúc gõ. */
type Typed = { amount: number | null; seen?: number };
type Ready = ClosingItem & { row: ClosingSheetRow; entered: boolean; off: boolean };

const ngay = (iso: string) => iso.split('-').reverse().join('/');

/** Nút «Chốt sổ cuối năm» trên trang Sổ quỹ, chỉ hiện từ 25/12 tới hết 31/01. */
export default function CashbookYearEndClosing({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const today = vnTodayISO();
  const date = yearEndClosingDate(today);
  if (!date) return null;
  return (
    <>
      <Button variant="outline" className={className} onClick={() => setOpen(true)}>
        <CalendarCheck2 className="mr-2 h-4 w-4" />Chốt sổ cuối năm
      </Button>
      {open && <ClosingSheetDialog date={date} started={today >= date} onClose={() => setOpen(false)} />}
    </>
  );
}

function ClosingSheetDialog({ date, started, onClose }: { date: string; started: boolean; onClose: () => void }) {
  const { selectedOrganizationId } = useOrganization();
  const sheet = useClosingSheet(selectedOrganizationId, date, true);
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [reopening, setReopening] = useState<ClosingSheetRow | null>(null);
  const [review, setReview] = useState<Ready[] | null>(null);
  const [checking, setChecking] = useState(false);
  const sending = useRef(false);
  const submit = useSubmitClosings(date, setRunning);

  const rows = sheet.data ?? [];
  const owner = rows.some((row) => row.can_close);
  const ready = started
    ? rows.flatMap((row) => {
      const now = typed[row.cashbook_id];
      const amount = amountToSend(row, now?.amount);
      return amount === null ? [] : [{
        row, entered: row.can_enter && now !== undefined, cashbookId: row.cashbook_id,
        amount, seenBalance: now?.seen ?? row.system_balance, off: amount !== row.system_balance,
      }];
    })
    : [];
  const off = ready.filter((item) => item.off).length;
  const closed = rows.filter((row) => row.state === 'CLOSED').length;

  const send = async (selected: Ready[], closing: boolean) => {
    if (sending.current || !selected.length) return;
    sending.current = true;
    setChecking(true);
    try {
      const changed: Record<string, string> = {};
      let items = selected;
      if (closing) {
        // Không chờ lượt tải tự động 30 giây. So cả đề nghị đang chờ, kể cả khi chủ gõ đè số.
        const latest = await sheet.refetch();
        if (latest.isError || !latest.data) {
          toast.error('Chưa kiểm tra được số mới nhất. Chưa chốt sổ nào, hãy thử lại.');
          return;
        }
        const byId = new Map(latest.data.map(row => [row.cashbook_id, row]));
        items = selected.filter(({ row, cashbookId, seenBalance, entered, amount }) => {
          const current = byId.get(cashbookId);
          if (current?.can_close && current.system_balance === row.system_balance && current.system_balance === seenBalance
            && current.request_id === row.request_id && current.counted_balance === row.counted_balance
            && current.state === row.state && current.stale === row.stale && (!entered || current.can_enter)
            && amountToSend(current, entered ? amount : undefined) === amount) return true;
          changed[cashbookId] = `Số của sổ ${row.cashbook_name} vừa đổi, xem lại`;
          return false;
        });
      }
      const result = items.length ? await submit.mutateAsync(items) : { done: [] as string[], failed: {} };
      const failed = { ...changed, ...result.failed };
      setErrors(failed);
      // Giữ số đã gõ và mốc ban đầu cho sổ bỏ tích. Sổ lỗi đã báo xem lại dùng mốc mới ở lần xác nhận sau.
      setTyped(now => Object.fromEntries(Object.entries(now)
        .filter(([id]) => !result.done.includes(id))
        .map(([id, value]) => [id, failed[id] ? { amount: value.amount } : value])));
      setReview(null);
      const n = Object.keys(failed).length;
      if (n) toast.error(`${n} sổ chưa ${closing ? 'chốt' : 'gửi'} được, xem lý do ở từng dòng.`);
      if (result.done.length) toast.success(closing ? `Đã chốt ${result.done.length} sổ tới hết ${ngay(date)}.` : `Đã gửi số của ${result.done.length} sổ cho chủ công ty.`);
    } finally {
      sending.current = false;
      setRunning(null);
      setChecking(false);
    }
  };

  if (review) return <ClosingReview items={review} date={date} busy={checking}
    onBack={() => setReview(null)} onConfirm={selected => void send(selected, true)} />;

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !submit.isPending) onClose(); }}>
      <DialogContent className="flex max-h-[92dvh] max-w-5xl flex-col gap-3">
        <DialogHeader className="pr-8">
          <DialogTitle>Chốt sổ cuối năm, tới hết {ngay(date)}</DialogTitle>
          <DialogDescription>
            {started
              ? `Số thật là tiền đếm được hoặc số dư sao kê cuối ngày ${ngay(date)}, sau khoản thu chi cuối cùng. Chốt rồi thì sổ không nhận phiếu từ ngày đó trở về trước.`
              : `Tới ngày ${ngay(date)} mới nhập được số thật. Số trên máy dưới đây còn thay đổi.`}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <QueryRegion label="bảng chốt sổ cuối năm" queries={[sheet]} skeleton="table" rows={6}>
            {sheet.isSuccess && rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Bạn không giữ sổ nào.</p>}
            {rows.length > 0 && (
              <table className="block w-full text-sm md:table">
                <thead className="hidden text-left text-muted-foreground md:table-header-group">
                  <tr className="border-b">
                    <th className="py-2 pr-3 font-medium">Sổ</th>
                    <th className="py-2 pr-3 font-medium">Người giữ</th>
                    <th className="py-2 pr-3 text-right font-medium">Số trên máy</th>
                    <th className="w-44 py-2 pr-3 text-right font-medium">Số thật</th>
                    <th className="py-2 pr-3 text-right font-medium">Chênh lệch</th>
                    <th className="py-2 font-medium">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="block md:table-row-group">
                  {rows.map((row) => (
                    <SheetRow key={row.cashbook_id} row={row} typed={typed[row.cashbook_id]?.amount} started={started}
                      disabled={submit.isPending} running={submit.isPending && running === row.cashbook_id}
                      error={errors[row.cashbook_id]}
                      onType={(amount) => setTyped((now) => ({ ...now, [row.cashbook_id]: { amount, seen: row.system_balance } }))}
                      onReopen={() => setReopening(row)} />
                  ))}
                </tbody>
              </table>
            )}
          </QueryRegion>
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-sm text-muted-foreground" role="status">
            {rows.length > 0 && `Đã chốt ${closed}/${rows.length} sổ.`}
            {ready.length > 0 && off > 0 && ` ${off} sổ lệch, ${owner ? 'máy lập phiếu chênh lệch' : 'khi chốt máy lập phiếu chênh lệch'} không tính vào thu chi.`}
          </p>
          <Button disabled={ready.length === 0 || checking}
            onClick={() => owner ? setReview(ready) : void send(ready, false)}>
            {submit.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {owner ? 'Chốt tất cả' : 'Gửi số'}{ready.length > 0 && ` (${ready.length} sổ)`}
          </Button>
        </DialogFooter>

        <ReopenCashbookDialog open={!!reopening} onOpenChange={(next) => { if (!next) setReopening(null); }}
          cashbookId={reopening?.cashbook_id ?? null} cashbookName={reopening?.cashbook_name} />
      </DialogContent>
    </Dialog>
  );
}

function ClosingReview({ items, date, busy, onBack, onConfirm }: {
  items: Ready[]; date: string; busy: boolean; onBack: () => void; onConfirm: (items: Ready[]) => void;
}) {
  const closings = useCashbookClosings();
  const [skipped, setSkipped] = useState<string[]>([]);
  const selected = items.filter(item => !skipped.includes(item.cashbookId));
  const priority = (item: Ready) => (item.entered ? 0 : 2) + Number(item.off);
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onBack(); }}>
      <DialogContent className="flex max-h-[88dvh] max-w-5xl flex-col gap-3 p-4 sm:p-6">
        <DialogHeader className="shrink-0 pr-8 text-left">
          <DialogTitle>Xác nhận chốt sổ cuối năm</DialogTitle>
          <DialogDescription>
            Ký {selected.length} sổ, lập {selected.filter(item => item.off).length} phiếu bù
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <table className="block w-full text-left text-sm md:table">
            <thead className="hidden md:table-header-group">
              <tr>{['Sổ', 'Số trên máy', 'Số sẽ ký', 'Ai gửi số', 'Phiếu máy sẽ lập'].map(label =>
                <th scope="col" key={label} className="p-2 font-medium">{label}</th>)}</tr>
            </thead>
            <tbody className="block md:table-row-group">
              {[...items].sort((a, b) => priority(b) - priority(a)).map(item => {
                const { cashbookId: id, row, amount, entered } = item;
                const proposal = closings.data?.pending.find(p => p.cashbook_id === id && p.closed_through === date
                  && (!row.request_id || p.request_id === row.request_id));
                const name = entered ? 'Bạn vừa nhập' : (!closings.isError && proposal?.proposed_by_name?.trim())
                  || 'Người giữ sổ gửi, chưa tải được tên';
                const diff = Math.round(amount * 100) - Math.round(row.system_balance * 100);
                const voucher = diff === 0 ? 'Không lập phiếu'
                  : `Phiếu ${diff > 0 ? 'thu thừa' : 'chi thiếu'} quỹ ${(Math.abs(diff) / 100).toLocaleString('vi-VN')} đ, ngày ${ngay(date)}`;
                return (
                  <tr key={id} className={cn('block border-b py-2 md:table-row', priority(item) > 0 && 'bg-amber-50 dark:bg-amber-950/40')}>
                    <th scope="row" className="block px-2 py-1 md:table-cell md:p-2">
                      <label className="flex cursor-pointer items-center gap-2 break-words">
                        <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={!skipped.includes(id)} disabled={busy}
                          onChange={e => setSkipped(e.target.checked ? skipped.filter(x => x !== id) : [...skipped, id])} />
                        {row.cashbook_name}
                      </label>
                    </th>
                    {[['Số trên máy', formatMoney(row.system_balance)], ['Số sẽ ký', formatMoney(amount)], ['Ai gửi số', name]].map(([label, value]) =>
                      <td key={label} className="flex justify-between gap-2 px-2 py-1 text-right tabular-nums md:table-cell md:p-2 md:text-left">
                        <span className="shrink-0 text-muted-foreground md:hidden">{label}</span>{value}
                      </td>)}
                    <td className={cn('block px-2 py-1 md:table-cell md:p-2', diff !== 0 && 'font-medium')}>{voucher}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <DialogFooter className="shrink-0 flex-row flex-wrap gap-2">
          <Button variant="outline" onClick={onBack} disabled={busy}>Xem lại</Button>
          <Button disabled={busy || !selected.length} onClick={() => onConfirm(selected)}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Đồng ý, chốt {selected.length} sổ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SheetRow({ row, typed, started, disabled, running, error, onType, onReopen }: {
  row: ClosingSheetRow; typed: number | null | undefined; started: boolean; disabled: boolean; running: boolean; error?: string;
  onType: (value: number | null) => void; onReopen: () => void;
}) {
  const counted = typed === undefined ? row.counted_balance : typed;
  const diff = counted === null || !Number.isFinite(counted) ? null : counted - row.system_balance;
  const status = running ? 'Đang ghi…'
    : row.state === 'CLOSED' ? 'Đã chốt'
      : row.state === 'OPEN' ? 'Chưa nhập'
        : row.stale ? `Số trên máy đã đổi, ${row.can_enter ? 'nhập lại số thật' : 'chờ người giữ nhập lại'}`
          : row.can_close ? 'Đã nhập, chờ chốt' : 'Đã gửi, chờ chủ chốt';
  const o = 'flex items-center justify-between gap-3 py-1 md:table-cell md:py-2 md:pr-3 md:align-middle';
  const nhan = 'text-muted-foreground md:hidden';
  return (
    <tr className="block border-b py-2 md:table-row md:py-0" data-testid={`closing-row-${row.cashbook_id}`}>
      <td className={cn(o, 'font-medium')}>
        {row.cashbook_name}{row.bank_name && <span className="ml-1 font-normal text-muted-foreground">{row.bank_name}</span>}
      </td>
      <td className={o}><span className={nhan}>Người giữ</span>{row.holder_name ?? '—'}</td>
      <td className={cn(o, 'tabular-nums md:text-right')}><span className={nhan}>Số trên máy</span>{formatMoney(row.system_balance)}</td>
      <td className={cn(o, 'tabular-nums md:text-right')}>
        <span className={nhan}>Số thật</span>
        {row.can_enter && started ? (
          <div className="w-44 md:w-full">
            <CurrencyInput aria-label={`Số thật của sổ ${row.cashbook_name}`} className="text-right" placeholder="Nhập số" showZero allowNegative
              value={counted} disabled={disabled} onChange={onType} onClear={() => onType(null)} />
          </div>
        ) : formatMoney(row.counted_balance)}
      </td>
      <td className={cn(o, 'tabular-nums md:text-right', diff !== null && diff !== 0 && (diff > 0 ? 'text-emerald-700' : 'text-red-600'))}>
        <span className={nhan}>Chênh lệch</span>{diff !== null && diff > 0 && '+'}{formatMoney(diff)}
      </td>
      <td className={cn(o, 'md:pr-0')}>
        <span className={nhan}>Trạng thái</span>
        <div className="text-right md:text-left">
          <span className={cn(row.state === 'CLOSED' && 'text-emerald-700', row.stale && 'text-amber-700')}>{status}</span>
          {row.state === 'CLOSED' && row.can_close && (
            <Button variant="link" className="h-auto p-0 pl-2 text-sm" disabled={disabled} onClick={onReopen}>Mở khoá</Button>
          )}
          {error && <p role="alert" className="text-red-600">{error}</p>}
        </div>
      </td>
    </tr>
  );
}
