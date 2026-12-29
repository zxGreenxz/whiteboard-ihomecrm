import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ReconcileBoundary } from './ReconcileBoundary';
import { listenBills } from '@/lib/bank-reconcile/billProgress';
import { ContractReceipt } from './ContractReceipt';
import { Button } from '@/components/ui/button';
import { bank, BankError, type DetailLine } from '@/lib/bank-reconcile/service';
import { errorMessage, matchText, messages, paymentText } from '@/lib/bank-reconcile/messages';
import { ledgerRoot, limited, useDenied, useBankFlags, type Scope } from '@/lib/bank-reconcile/queries';
import type { SavedCollection } from '@/lib/bank-reconcile/collection';

type Props = { scope: Scope; rows: SavedCollection[]; close: () => void };
type Result = { lines: DetailLine[]; error?: string };

export default function Receipt(props: Props): ReactElement | null {
  return <ReconcileBoundary><SavedReceipt {...props} /></ReconcileBoundary>;
}

function SavedReceipt({ scope, rows, close }: Props) {
  const denied = useDenied(scope);
  const hasNotice = rows.some(row => 'notice' in row);
  const flag = useBankFlags(scope, rows.some(row => 'invoiceId' in row));
  const client = useQueryClient();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [claims, setClaims] = useState<Record<string, string>>({});
  const [refresh, setRefresh] = useState(0);
  const enabled = flag.data?.enabled === true && !flag.isError;
  const tracked = Object.values(results).flatMap(r => r.lines)
    .filter(l => l.voucherId && !l.match.link).map(l => l.voucherId).join(',');
  useEffect(() => {
    if (!enabled || !flag.data?.autoBill || !tracked) return;
    const ids = tracked.split(',');
    return listenBills({ org: scope.org, actor: scope.actor, permissions: scope.permissions }, ids, (id, status) => {
      if (status === 'linked' && ids.includes(id)) setRefresh(r => r + 1);
    });
  }, [scope.org, scope.actor, scope.permissions, enabled, flag.data?.autoBill, tracked]);
  useEffect(() => {
    if (!hasNotice && (flag.data?.enabled === false || flag.isError)) close();
  }, [flag.data, flag.isError, close, hasNotice]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    for (const row of rows) {
      if ('notice' in row) continue;
      const { invoiceId, collectionId } = row;
      void limited(signal, () => bank.detail(scope.org, { invoiceId, collectionId }, signal))
        .catch((error): Result => {
          if (!signal.aborted) denied(error);
          return { lines: [], error: errorMessage(error) };
        })
        .then(result => {
          if (!signal.aborted) setResults(old => ({ ...old, [collectionId]: result }));
        });
    }
    return () => controller.abort();
  }, [scope.org, rows, refresh, enabled, denied]);

  const actionable = ({ match, canConfirm, voucherId }: DetailLine) =>
    ['used', 'review', 'review_held'].includes(match.state) || (match.state === 'linked' && match.byBillTime) ||
    (match.state === 'suggested' && canConfirm && voucherId &&
      match.candidates.filter(c => c.selectable && c.txId && c.version).length === 1);
  const showMatches = enabled && Object.values(results).some(r => r.lines.some(actionable));
  if (!hasNotice && !showMatches) return null;
  return <aside aria-label="Đã lưu phiếu thu" className={`fixed right-2 top-[max(0.5rem,env(safe-area-inset-top))] z-40 w-[min(24rem,calc(100vw-1rem))] space-y-2 overflow-auto rounded-xl border bg-background p-3 shadow-lg sm:right-5 sm:top-5 sm:max-h-[50dvh] ${hasNotice ? 'max-h-[60dvh]' : 'max-h-[32dvh]'}`}>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm">Đã lưu phiếu thu</strong>
        <Button variant="ghost" className="min-h-11 text-muted-foreground" onClick={close}>Đóng</Button>
      </div>
      {showMatches && <p className="text-xs">Ghép không đổi trạng thái phiếu, sổ quỹ hay công nợ.</p>}
      {rows.map(row => {
        if ('notice' in row) return <ContractReceipt key={row.collectionId} org={scope.org}
          notice={row.notice} recovered={row.recovered} />;
        if (!showMatches) return null;
        const result = results[row.collectionId];
        const lines = result?.lines.filter(actionable);
        if (!lines?.length) return null;
        return <section key={row.collectionId} className="space-y-2 rounded-lg border p-3 text-sm">
          <h3 className="font-semibold">{row.label}{row.recovered && ' · Đã khôi phục lần thu trước'}</h3>
          {lines?.map((line, i) => <Pair denied={denied} key={line.voucherId ?? i} org={scope.org} line={line} claims={claims}
            linked={() => void client.invalidateQueries({ queryKey: ledgerRoot(scope) })}
            claim={(tx, voucher) => setClaims(old => ({ ...old, [tx]: voucher }))}
            reload={() => { setClaims({}); setResults({}); setRefresh(r => r + 1); }} />)}
        </section>;
      })}
  </aside>;
}

function Pair({ denied, org, line, reload, claims, claim, linked }: {
  denied: (error: unknown) => void; org: string; line: DetailLine; reload: () => void; claims: Record<string, string>;
  linked: () => void; claim: (tx: string, voucher: string) => void;
}) {
  const { voucherId, match } = line;
  const [state, setState] = useState<'ready' | 'saving' | 'linked' | 'error' | 'expired'>('ready');
  const [issue, setIssue] = useState('');
  const [checked, setChecked] = useState(false);
  const busy = useRef(false);
  const request = useRef<string>();
  const options = match.candidates.filter(c => c.selectable);
  const candidate = options.length === 1 ? options[0] : undefined;
  const owner = candidate?.txId && claims[candidate.txId];
  const review = match.state === 'review' && match.conflicts.includes('crm:ambiguous');
  const allowed = line.canConfirm && voucherId && candidate?.txId && candidate.version && (review || match.state === 'suggested');

  async function confirm() {
    if (busy.current || !allowed || !voucherId || !candidate?.txId || !candidate.version || state === 'saving' || (review && !checked)
      || (owner && owner !== voucherId)) return;
    // Giữ riêng cả khi mất phản hồi. Không mời dùng cùng khoản ở phiếu khác trong đợt này.
    busy.current = true;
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
      linked();
    } catch (error) {
      busy.current = false;
      denied(error);
      setIssue(errorMessage(error));
      setState(error instanceof BankError && ['42501', 'PT409'].includes(error.code) ? 'expired' : 'error');
    }
  }
  if (match.state === 'linked' && match.byBillTime) return <p role="status">Đã tự ghép theo giờ trên bill.</p>;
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
