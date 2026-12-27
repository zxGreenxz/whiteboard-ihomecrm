import { ReconcileBoundary } from './ReconcileBoundary';
import { lazy, Suspense, useContext, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock3, Loader2 } from 'lucide-react';
import { importInBackground } from '@/lib/chunkReload';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { BulkReport } from '@/lib/bank-reconcile/transfer';
import { bank, type Match, type Preview } from '@/lib/bank-reconcile/service';
import { methodText, errorMessage, matchText, messages } from '@/lib/bank-reconcile/messages';
import { limited, useDenied, useBankEnabled, type Scope } from '@/lib/bank-reconcile/queries';
import { cn } from '@/lib/utils';

const AIResult = lazy(() => importInBackground(() => import('./AIResult')));

interface Props {
  org?: string | null;
  invoiceId: string;
  paid: number;
  lineKey: string;
  method: string;
  accountId?: string | null;
  amount: number;
  day: string;
  image?: string | null;
  competing?: boolean;
  table?: number;
}

export function TransferStatus(props: Props) {
  return <ReconcileBoundary><TransferLine {...props} /></ReconcileBoundary>;
}

function TransferLine({ org, invoiceId, paid, lineKey, method, accountId, amount, day, image, competing, table }: Props) {
  const scope = useReconcile();
  if (!scope || org !== scope.org || !invoiceId || !accountId || (method !== 'TK' && method !== 'TT')
    || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(paid) || paid < 0
    || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const input: Preview = { invoiceId, lineKey, accountId, method, day, amount: String(amount), expectedPaid: String(paid) };
  // Remount ngay khi đổi dữ kiện, kể cả A → B → A. URL ảnh chỉ dùng trong bộ nhớ trình duyệt.
  return <Probe key={JSON.stringify([scope.actor, org, scope.permissions, input, image])}
    scope={scope} input={input} image={image} competing={competing} table={table} />;
}

function Probe({ scope, input, competing, table, image }: {
  scope: Scope; input: Preview; image?: string | null; competing?: boolean; table?: number;
}) {
  const report = useContext(BulkReport);
  const denied = useDenied(scope);
  const flag = useBankEnabled(scope);
  const [match, setMatch] = useState<Match>();
  const [failure, setFailure] = useState('');
  const [draft] = useState(input);
  const enabled = flag.data === true && !flag.isError;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const until = Date.now() + 300000;
    let timer: ReturnType<typeof setTimeout>;
    async function run() {
      if (signal.aborted || Date.now() > until) return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', run, { once: true, signal });
        return;
      }
      try {
        const result = await limited(signal, () => bank.preview(scope.org, draft, signal));
        if (signal.aborted) return;
        setMatch(result.match);
        if (result.match.state === 'not_seen') timer = setTimeout(run, report ? 60000 : 20000);
      } catch (error) {
        if (!signal.aborted) { denied(error); setFailure(errorMessage(error)); }
      }
    }
    timer = setTimeout(run, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, scope.org, draft, report, denied]);

  const issue = failure;
  const state = issue ? 'unavailable' : competing && match?.state === 'suggested' ? 'review' : match?.state ?? 'searching';
  const group = enabled && (state === 'searching' || state === 'not_seen') ? state : undefined;
  useEffect(() => {
    if (!report || !group) return;
    const key = draft.invoiceId + ':' + draft.lineKey;
    report(key, group);
    return () => report(key);
  }, [report, draft, group]);
  const showAI = flag.aiEnabled && match && !issue && (image ||
    (match.state === 'review' && match.candidates.length >= 2 && match.candidates.length <= 5));
  if (!enabled || state === 'not_applicable' || (report && group && !showAI)) return null;
  const text = issue ? messages.unavailable + ' ' + issue
    : match && match.state === state ? matchText(match, true, input.day) : messages[state];
  const line = <>
    {!(report && group) && <StatusLine state={state} text={table ? methodText(input.method) + ' · ' + text : text} />}
    {showAI && match && <ReconcileBoundary><Suspense fallback={null}>
      <AIResult scope={scope} target={draft} match={match} day={draft.day} amount={draft.amount} image={image}/>
    </Suspense></ReconcileBoundary>}
  </>;
  return table ? <tr><td className="border-x px-2" colSpan={table}>
    <div className="sticky left-2 w-[min(36rem,74vw)]">{line}</div>
  </td></tr> : line;
}

export function StatusLine({ state, text }: { state: Match['state'] | 'searching'; text: string }) {
  if (state === 'not_applicable') return null;
  const Icon = state === 'searching' ? Loader2 : state === 'suggested' ? CheckCircle2 : state === 'not_seen' ? Clock3 : AlertCircle;
  return <div data-bank-status role="status" aria-live="polite" aria-atomic="true" className={cn(
    'flex h-12 min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs leading-4',
    state === 'suggested' ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
      : state === 'searching' || state === 'not_seen' ? 'bg-muted text-foreground'
      : 'bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-100',
  )}>
    <Icon aria-hidden className={cn('h-4 w-4 shrink-0', state === 'searching' && 'motion-safe:animate-spin')} />
    <span className="max-h-full min-w-0 overflow-y-auto break-words">{text}</span>
  </div>;
}
