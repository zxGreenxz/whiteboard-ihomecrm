import { lazy, Suspense, useCallback, useSyncExternalStore, useEffect, useRef, useState, type ReactNode } from 'react';
import { ReconcileBoundary } from './ReconcileBoundary';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { flagKey, flagLifetime, ReconcileContext } from '@/lib/bank-reconcile/context';
import type { SavedCollection } from '@/lib/bank-reconcile/collection';

const Receipt = lazy(() => import('@/components/bank-reconcile/Receipt'));
type Batch = { org: string; actor: string; rows: SavedCollection[] };

// Chỉ theo dõi cache hiện có. Không tải quyền, phiên hay cờ khi mở ứng dụng.
export function ReconcileProvider({ children }: { children: ReactNode }) {
  const { selectedOrganizationId: org } = useOrganization();
  const client = useQueryClient();
  // Không mở QueryObserver ở đây. Observer thứ hai có thể thay queryFn của hook sở hữu.
  const subscribe = useCallback((notify: () => void) => {
    // Cache báo «added» ngay trong lúc màn con đang vẽ. Dời sang sau lượt vẽ như useIsFetching của thư viện.
    const later = notifyManager.batchCalls(notify);
    return client.getQueryCache().subscribe(event => {
      if (event.type !== 'updated' && event.type !== 'added' && event.type !== 'removed') return;
      const key = event.query.queryKey;
      if (key.length === 2 && ((key[0] === 'auth' && key[1] === 'user') ||
          (key[0] === 'my-permissions' && key[1] === org))) later();
    });
  }, [client, org]);
  const auth = useSyncExternalStore(subscribe, () => client.getQueryState<{ id: string } | null>(['auth', 'user']));
  const rights = useSyncExternalStore(subscribe, () => client.getQueryState<PermissionsMap>(['my-permissions', org]));
  const failed = rights?.status === 'error' || auth?.status === 'error';
  const revision = useRef({ data: rights?.data, value: 0 }).current;
  if (revision.data !== rights?.data) {
    revision.data = rights?.data;
    revision.value++;
  }
  const actor = auth?.data?.id;
  const [batch, setBatch] = useState<Batch>();
  useEffect(() => {
    if (batch && (batch.actor !== actor || batch.org !== org || failed)) setBatch(undefined);
  }, [actor, org, batch, failed]);
  const scope = org && actor && !failed ? {
    org, actor, permissions: revision.value, rights: rights?.data,
    afterSave: (company: string | null | undefined, rows?: SavedCollection[]) => {
      if (company !== org || !rows?.length) return;
      const flag = client.getQueryState<{ enabled: boolean }>(flagKey({ org, actor, permissions: revision.value }));
      if (flag?.status === 'error' || flag?.data?.enabled === false && Date.now() - flag.dataUpdatedAt < flagLifetime) return;
      setBatch({ org, actor, rows });
    },
  } : null;
  return <ReconcileContext.Provider value={scope}>
    {children}
    {scope && batch && batch.actor === scope.actor && batch.org === scope.org &&
      <ReconcileBoundary key={batch.rows[0].collectionId + ':' + scope.permissions}>
      <Suspense fallback={null}>
        <Receipt
          scope={scope} rows={batch.rows} close={() => setBatch(undefined)} />
      </Suspense>
    </ReconcileBoundary>}
  </ReconcileContext.Provider>;
}
