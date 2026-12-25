import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ReconcileBoundary } from './ReconcileBoundary';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { flagKey, flagLifetime, ReconcileContext } from '@/lib/bank-reconcile/context';
import type { SavedCollection } from '@/lib/bank-reconcile/collection';

const Receipt = lazy(() => import('@/components/bank-reconcile/Receipt'));
type Batch = { org: string; actor: string; rows: SavedCollection[] };

// Chỉ theo dõi cache hiện có. Không tải quyền, phiên hay cờ khi mở ứng dụng.
export function ReconcileProvider({ children }: { children: ReactNode }) {
  const { selectedOrganizationId: org } = useOrganization();
  const client = useQueryClient();
  const auth = useQuery<{ id: string } | null>({ queryKey: ['auth', 'user'], queryFn: skipToken });
  const rights = useQuery<PermissionsMap>({ queryKey: ['my-permissions', org], queryFn: skipToken });
  const revision = useRef({ data: rights.data, value: 0 }).current;
  if (revision.data !== rights.data) {
    revision.data = rights.data;
    revision.value++;
  }
  const actor = auth.data?.id;
  const [batch, setBatch] = useState<Batch>();
  useEffect(() => {
    if (batch && (batch.actor !== actor || batch.org !== org || rights.isError || auth.isError)) setBatch(undefined);
  }, [actor, org, batch, rights.isError, auth.isError]);
  const scope = org && actor && !rights.isError && !auth.isError ? {
    org, actor, permissions: revision.value, rights: rights.data,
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
