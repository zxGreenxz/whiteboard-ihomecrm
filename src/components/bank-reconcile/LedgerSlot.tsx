import { lazy, Suspense } from 'react';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { importInBackground } from '@/lib/chunkReload';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { stateLabel } from '@/lib/bank-reconcile/messages';
import { eligible, useLedgerAccess, type LedgerAccess } from '@/lib/bank-reconcile/useLedger';
import type { Match } from '@/lib/bank-reconcile/service';
import { ReconcileBoundary } from './ReconcileBoundary';

// Tab do người dùng tự mở và không có gì đang nhập: thiếu chunk thì để trang tự tải lại như các màn khác.
const Reconciliation = lazy(() => import('./Reconciliation'));
const Comparison = lazy(() => importInBackground(() => import('./Comparison')));

export function BankBadge({ state }: { state?: Match['state'] }) {
  if (!state || !stateLabel(state)) return null;
  const tone = state === 'linked' ? 'bg-emerald-100 text-emerald-900'
    : state === 'suggested' ? 'bg-sky-100 text-sky-900'
    : ['used', 'review', 'review_held'].includes(state) ? 'bg-amber-100 text-amber-950' : 'bg-muted text-foreground';
  return <span className={'inline-flex rounded-full px-2 py-1 text-xs font-medium ' + tone}>{stateLabel(state)}</span>;
}

export function LedgerTab({ access, open }: { access: LedgerAccess; open: (id: string) => void }) {
  return <ReconcileBoundary>
    <Suspense fallback={<p role="status">Đang mở đối soát…</p>}>
      <Reconciliation key={[access.org, access.actor, access.permissions].join('/')} access={access} open={open} />
    </Suspense>
  </ReconcileBoundary>;
}

export type ComparisonProps = {
  voucher: IncomeExpenseWithRelations; attachments: string[]; viewImage: (i: number) => void;
  open?: (id: string) => void;
};
export function LedgerDetail(props: ComparisonProps) {
  const scope = useReconcile();
  const v = props.voucher;
  return scope && eligible(v, scope.org) ? <ReconcileBoundary>
    <DetailGate key={[scope.org, scope.actor, scope.permissions, v.id, v.updated_at, v.posting_version].join('/')} {...props} />
  </ReconcileBoundary> : null;
}

function DetailGate(props: ComparisonProps) {
  const access = useLedgerAccess(props.voucher.building_id);
  return access && <Suspense fallback={null}><Comparison {...props} /></Suspense>;
}
