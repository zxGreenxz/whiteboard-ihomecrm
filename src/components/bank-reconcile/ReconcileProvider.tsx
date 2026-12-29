import { lazy, Suspense, useCallback, useSyncExternalStore, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { importInBackground } from '@/lib/chunkReload';
import { canUse } from '@/lib/permissionCheck';
import { flagKey, flagLifetime, ReconcileContext } from '@/lib/bank-reconcile/context';
import type { SavedCollection } from '@/lib/bank-reconcile/collection';

// Tệp này nằm trong gói tải ngay khi mở web nên giữ thật nhỏ. Thiếu chunk thì bỏ khối báo: không tải lại
// trang (importInBackground), không hạ trang (catch). Lỗi lúc vẽ do ReconcileBoundary trong Receipt bắt.
const Receipt = lazy<typeof import('./Receipt').default>(() =>
  importInBackground(() => import('./Receipt')).catch(() => ({ default: () => null })));
const AutoBills = lazy<typeof import('./AutoBills').default>(() =>
  importInBackground(() => import('./AutoBills')).catch(() => ({ default: () => null })));
type Batch = { owner: string; rows: SavedCollection[] };

// Không tự tải quyền hay phiên. Bộ đọc chỉ kiểm tra cờ khi đã có quyền xem và ghép.
export function ReconcileProvider({ children }: { children: ReactNode }) {
  const { selectedOrganizationId: org } = useOrganization();
  const client = useQueryClient();
  // Không mở QueryObserver ở đây. Observer thứ hai có thể thay queryFn của hook sở hữu.
  // Cache báo «added» ngay trong lúc màn con đang vẽ, nên dời sang sau lượt vẽ như useIsFetching của thư
  // viện. Không cần lọc sự kiện: useSyncExternalStore chỉ vẽ lại khi một trong hai trạng thái dưới đổi.
  const subscribe = useCallback((notify: () => void) =>
    client.getQueryCache().subscribe(notifyManager.batchCalls(notify)), [client]);
  const auth = useSyncExternalStore(subscribe, () => client.getQueryState<{ id: string } | null>(['auth', 'user']));
  const rights = useSyncExternalStore(subscribe, () => client.getQueryState<PermissionsMap>(['my-permissions', org]));
  const failed = rights?.status === 'error' || auth?.status === 'error';
  const revision = useRef({ data: rights?.data, value: 0 }).current;
  if (revision.data !== rights?.data) {
    revision.data = rights?.data;
    revision.value++;
  }
  const actor = auth?.data?.id;
  // Kết quả vừa thu chỉ thuộc đúng người và công ty lúc thu.
  const owner = org + ':' + actor;
  const [batch, setBatch] = useState<Batch>();
  useEffect(() => {
    if (batch && (batch.owner !== owner || failed)) setBatch(undefined);
  }, [owner, batch, failed]);
  const scope = org && actor && !failed ? {
    org, actor, permissions: revision.value, rights: rights?.data,
    afterSave: (company: string | null | undefined, rows?: SavedCollection[]) => {
      if (company !== org || !rows?.length) return;
      const flag = client.getQueryState<{ enabled: boolean }>(flagKey({ org, actor, permissions: revision.value }));
      if (!rows.some(row => 'notice' in row) &&
          (flag?.status === 'error' || flag?.data?.enabled === false && Date.now() - flag.dataUpdatedAt < flagLifetime)) return;
      setBatch({ owner, rows });
    },
  } : null;
  return <ReconcileContext.Provider value={scope}>
    {children}
    {scope && canUse(scope.rights, 'bank_reconcile', 'confirm') && canUse(scope.rights, 'bank_reconcile', 'view') &&
      <Suspense fallback={null}><AutoBills key={owner} scope={scope} /></Suspense>}
    {scope && batch?.owner === owner &&
      <Suspense key={batch.rows[0].collectionId + ':' + scope.permissions} fallback={null}>
        <Receipt scope={scope} rows={batch.rows} close={() => setBatch(undefined)} />
      </Suspense>}
  </ReconcileContext.Provider>;
}
