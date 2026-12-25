import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { bank, BankError, type DetailLine } from '@/lib/bank-reconcile/service';
import { errorMessage, matchText, messages, paymentText } from '@/lib/bank-reconcile/messages';
import { limited, useBankEnabled, type Scope } from '@/lib/bank-reconcile/queries';
import type { SavedCollection } from '@/lib/bank-reconcile/collection';

type Props = { scope: Scope; rows: SavedCollection[]; close: () => void };
type Result = { lines: DetailLine[]; error?: string };

export default function Receipt({ scope, rows, close }: Props) {
  const flag = useBankEnabled(scope);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [claims, setClaims] = useState<Record<string, string>>({});
  const [refresh, setRefresh] = useState(0);
  const closeButton = useRef<HTMLButtonElement>(null);
  const enabled = flag.data === true && !flag.isError;
  useEffect(() => {
    if (flag.data === false || flag.isError) close();
  }, [flag.data, flag.isError, close]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    for (const { invoiceId, collectionId } of rows) {
      void limited(signal, () => bank.detail(scope.org, { invoiceId, collectionId }, signal))
        .catch((error): Result => ({ lines: [], error: errorMessage(error) }))
        .then(result => {
          if (!signal.aborted) setResults(old => ({ ...old, [collectionId]: result }));
        });
    }
    return () => controller.abort();
  }, [scope.org, rows, refresh, enabled]);

  // Không bật hộp trống cho TT ngoài phạm vi, không đợi detail trong đường thu.
  if (!enabled || !Object.values(results).some(r => r.error || r.lines.some(l => l.match.state !== 'not_applicable'))) return null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[85dvh] gap-3 overflow-y-auto pb-0" hideClose
      onOpenAutoFocus={e => { e.preventDefault(); closeButton.current?.focus({ preventScroll: true }); }}>
      <DialogTitle>Đã lưu phiếu thu</DialogTitle>
      <DialogDescription>Đối chiếu tiền vào từng phiếu. Ghép không ghi thu thêm.</DialogDescription>
      {rows.map(row => {
        const result = results[row.collectionId];
        const lines = result?.lines.filter(line => line.match.state !== 'not_applicable');
        if (result && !result.error && !lines?.length) return null;
        return <section key={row.collectionId} className="space-y-2 rounded-lg border p-3 text-sm">
          <h3 className="font-semibold">{row.label}{row.recovered && ' · Đã khôi phục lần thu trước'}</h3>
          {!result && <p role="status">{messages.searching}</p>}
          {result?.error && <p role="status">{messages.saved}. {result.error}</p>}
          {lines?.map((line, i) => <Pair key={line.voucherId ?? i} org={scope.org} line={line} claims={claims}
            claim={(tx, voucher) => setClaims(old => ({ ...old, [tx]: voucher }))}
            reload={() => { setClaims({}); setResults({}); setRefresh(r => r + 1); }} />)}
        </section>;
      })}
      <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t bg-background py-3">
        {Object.values(results).some(r => r.error) && <Button className="min-h-11" variant="outline"
          onClick={() => setRefresh(r => r + 1)}>Đọc lại kết quả</Button>}
        <Button ref={closeButton} className="min-h-11" onClick={close}>Đóng</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

function Pair({ org, line, reload, claims, claim }: {
  org: string; line: DetailLine; reload: () => void; claims: Record<string, string>;
  claim: (tx: string, voucher: string) => void;
}) {
  const { voucherId, match } = line;
  const [state, setState] = useState<'ready' | 'saving' | 'linked' | 'error' | 'expired'>('ready');
  const [issue, setIssue] = useState('');
  const [checked, setChecked] = useState(false);
  const request = useRef<string>();
  const options = match.candidates.filter(c => c.selectable);
  const candidate = options.length === 1 ? options[0] : undefined;
  const owner = candidate?.txId && claims[candidate.txId];
  const review = match.state === 'review' && match.conflicts.includes('crm:ambiguous');
  const allowed = line.canConfirm && voucherId && candidate?.txId && candidate.version && (review || match.state === 'suggested');

  async function confirm() {
    if (!allowed || !voucherId || !candidate?.txId || !candidate.version || state === 'saving' || (review && !checked)
      || (owner && owner !== voucherId)) return;
    // Giữ riêng cả khi mất phản hồi. Không mời dùng cùng khoản ở phiếu khác trong đợt này.
    claim(candidate.txId, voucherId);
    setState('saving');
    try {
      // SQL lấy giá trị lớn hơn với mặc định của công ty, cùng khoảng dò với detail.
      request.current ??= crypto.randomUUID();
      const result = await bank.confirm(org, request.current, {
        voucherId, txId: candidate.txId, version: candidate.version, days: 0, delta: 0,
        ...(review ? { reason: 'verified_independently' as const } : {}),
      });
      if (result.state !== 'linked') throw new BankError('PT409');
      setState('linked');
    } catch (error) {
      setIssue(errorMessage(error));
      setState(error instanceof BankError && ['42501', 'PT409'].includes(error.code) ? 'expired' : 'error');
    }
  }
  if (state === 'linked') return <p role="status">{messages.linked}</p>;
  if (owner && owner !== voucherId) return <p role="status">{messages.claimed}</p>;
  if (state === 'expired') return <>
    <p role="status">{messages.saved}. {issue}</p>
    <Button className="min-h-11" variant="outline" onClick={reload}>Đọc lại kết quả</Button>
  </>;
  return <div className="space-y-2 border-t pt-2">
    <p>{matchText(match)}</p>
    {state === 'error' && <p role="status">{messages.saved}. {issue}</p>}
    {allowed && <>
      {review && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={checked} disabled={state !== 'ready'} onChange={e => setChecked(e.target.checked)} />
        Tôi đã kiểm tra riêng khoản {paymentText(candidate)}
      </label>}
      <Button className="min-h-11 w-full" disabled={state === 'saving' || (review && !checked)} onClick={confirm}>
        {state === 'saving' ? 'Đang ghép…' : state === 'error' ? 'Thử ghép lại' : 'Ghép với khoản này'}
      </Button>
    </>}
  </div>;
}
