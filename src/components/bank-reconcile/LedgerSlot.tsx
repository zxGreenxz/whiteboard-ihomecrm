import { lazy, Suspense, useState } from 'react';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import type { Scope } from '@/lib/bank-reconcile/queries';
import { importInBackground, isChunkLoadError, reloadBustingChunkCache } from '@/lib/chunkReload';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { stateLabel } from '@/lib/bank-reconcile/messages';
import { eligible, useLedgerAccess, type LedgerAccess } from '@/lib/bank-reconcile/useLedger';
import type { Match } from '@/lib/bank-reconcile/service';
import { ReconcileBoundary } from './ReconcileBoundary';

// Mất mạng đúng lúc mở tab thì TabFailed báo. Trang không tự tải lại, vì đang mất mạng mà tải lại thì mất
// luôn cả trang.
const Reconciliation = lazy(() => importInBackground(() => import('./Reconciliation')));
const Comparison = lazy(() => importInBackground(() => import('./Comparison')));

export function BankBadge({ state }: { state?: Match['state'] }) {
  if (!state || !stateLabel(state)) return null;
  const tone = state === 'linked' ? 'bg-emerald-100 text-emerald-900'
    : state === 'suggested' ? 'bg-sky-100 text-sky-900'
    : ['used', 'review', 'review_held'].includes(state) ? 'bg-amber-100 text-amber-950' : 'bg-muted text-foreground';
  return <span className={'inline-flex rounded-full px-2 py-1 text-xs font-medium ' + tone}>{stateLabel(state)}</span>;
}

// React.lazy và trình duyệt đều nhớ lần tải hỏng, nên lối ra duy nhất là tải lại cả trang.
function TabFailed({ cause }: { cause: unknown }) {
  const [reloading, setReloading] = useState(false);
  if (reloading) return <p role="status" className="py-5 text-center text-sm">Đang tải lại…</p>;
  return <div role="alert" className="space-y-3 rounded-xl border bg-background p-5 text-center text-sm text-foreground">
    <p>Chưa mở được phần đối soát. {isChunkLoadError(cause) ? 'Kiểm tra mạng rồi tải lại trang.' : 'Hãy tải lại trang.'}</p>
    <Button variant="outline" className="min-h-11" onClick={() => {
      setReloading(true);
      reloadBustingChunkCache(cause);
    }}>Tải lại</Button>
  </div>;
}

const Setup = lazy(async () => ({
  default: (await importInBackground(() => import('./CompanySwitches'))).CompanySwitches,
}));

// Khi dò đang tắt, không tải danh sách. Chủ công ty có thể bật lại mà không cần vào trang của super admin.
export function LedgerSetup({ owner, enabled }: { owner: Scope | null; enabled: boolean }) {
  return owner && <SetupDialog key={[owner.org, owner.actor, owner.permissions].join('/')} scope={owner} enabled={enabled} />;
}

function SetupDialog({ scope, enabled }: { scope: Scope; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  if (enabled && !open) return null;
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <Button variant="outline" type="button" className="min-h-11 text-sm">Cài đặt đối soát</Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>Cài đặt đối soát</DialogTitle>
        <DialogDescription>Bật Dò tiền vào để hiện mục Đối soát trong Thu chi. Cần gắn tài khoản với sổ quỹ để tìm được tiền vào.</DialogDescription>
      </DialogHeader>
      {open && <ReconcileBoundary fallback={cause => <TabFailed cause={cause} />}>
        <Suspense fallback={<p role="status">Đang mở cài đặt…</p>}>
          <Setup scope={scope} />
        </Suspense>
      </ReconcileBoundary>}
      <DialogFooter><DialogClose asChild><Button type="button" className="min-h-11">Đóng</Button></DialogClose></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function LedgerTab({ access, open }: { access: LedgerAccess; open: (id: string) => void }) {
  const scope = [access.org, access.actor, access.permissions].join('/');
  return <ReconcileBoundary key={scope} fallback={cause => <TabFailed cause={cause} />}>
    <Suspense fallback={<p role="status">Đang mở đối soát…</p>}>
      <Reconciliation access={access} open={open} />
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
