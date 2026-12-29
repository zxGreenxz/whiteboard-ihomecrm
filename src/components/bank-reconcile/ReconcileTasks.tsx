import { lazy, Suspense, type ReactElement } from 'react';
import { importInBackground } from '@/lib/chunkReload';
import type { SavedCollection } from '@/lib/bank-reconcile/collection';
import type { Scope } from '@/lib/bank-reconcile/queries';

// Đặt hai nhánh tải chậm ở đây để danh sách phụ thuộc của màn phiếu và OCR
// không đi vào gói mở CRM. Mỗi nhánh có thể tải hoặc lỗi riêng.
const Receipt = lazy<typeof import('./Receipt').default>(() =>
  importInBackground(() => import('./Receipt')).catch(() => ({ default: () => null })));
const AutoBills = lazy<typeof import('./AutoBills').default>(() =>
  importInBackground(() => import('./AutoBills')).catch(() => ({ default: () => null })));

type Props = { scope: Scope; automatic: boolean; rows?: SavedCollection[]; close: () => void };

export default function ReconcileTasks({ scope, automatic, rows, close }: Props): ReactElement | null {
  return <>
    {automatic && <Suspense fallback={null}><AutoBills scope={scope} /></Suspense>}
    {rows &&
      <Suspense key={rows[0].collectionId + ':' + scope.permissions} fallback={null}>
        <Receipt scope={scope} rows={rows} close={close} />
      </Suspense>}
  </>;
}
