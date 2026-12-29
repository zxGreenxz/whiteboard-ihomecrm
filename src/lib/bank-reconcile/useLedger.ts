import { MOBILE_FIRST_PAGE_SIZE } from '@/lib/listPageSizes';
import { useQueries, type UseQueryOptions } from '@tanstack/react-query';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { canUse } from '@/lib/permissionCheck';
import { useReconcile } from './context';
import { ledgerRoot, useBankFlags, useDenied, limited, type Scope } from './queries';
import { ledger } from './ledger';
import { BankError, type Match } from './service';

const none = { org: '', actor: '', permissions: 0 };
export const ledgerKey = (scope: Scope) => [...ledgerRoot(scope), scope.permissions] as const;
export const ledgerOptions = {
  gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  meta: { silent: true }, networkMode: 'always' as const,
};

export function useLedgerControls(building?: string | null) {
  const scope = useReconcile();
  const view = !!scope && canUse(scope.rights, 'bank_reconcile', 'view', building);
  const flag = useBankFlags(scope ?? none, view);
  if (!scope || !view || !flag.data || flag.isError || flag.isPlaceholderData) return { access: null, ownerScope: null };
  // Chỉ mở cài đặt lần đầu khi máy chủ xác nhận quyền chủ công ty. Không cấp quyền đọc phiếu khi tắt.
  const ownerScope = flag.data.canManage === true ? scope : null;
  const access = flag.data.enabled ? { ...scope, aiEnabled: flag.data.aiEnabled === true, autoBill: flag.data.autoBill === true, owner: !!ownerScope,
    confirm: canUse(scope.rights, 'bank_reconcile', 'confirm', building) } : null;
  return { access, ownerScope };
}

export function useLedgerAccess(building?: string | null) {
  return useLedgerControls(building).access;
}
export type LedgerAccess = NonNullable<ReturnType<typeof useLedgerAccess>>;
export function eligible(v: IncomeExpenseWithRelations, org: string) {
  return v.organization_id === org && v.type === 'INCOME' && !!v.building_id && !!v.account_id &&
    !v.account_is_virtual && !v.handover_transfer_id && v.approval_status !== 'CANCELLED' &&
    v.posting_status !== 'REVERSED' && (v.invoice_id || v.system_source === 'invoice.collection.v5');
}

// Trên điện thoại danh sách nối thêm 50 dòng. Giữ nguyên các lô cũ, bỏ ngay kết quả khi đổi trang.
export function useVoucherLabels(access: LedgerAccess | null, rows: IncomeExpenseWithRelations[], mobile = false) {
  const queries: UseQueryOptions<Awaited<ReturnType<typeof ledger.vouchers>>>[] = [];
  const size = (start: number) => mobile ? (start === 0 ? MOBILE_FIRST_PAGE_SIZE : 50) : 100;
  if (access) for (let i = 0; i < rows.length; i += size(i)) {
    const part = rows.slice(i, i + size(i)).filter(v => eligible(v, access.org) &&
      canUse(access.rights, 'bank_reconcile', 'view', v.building_id));
    if (!part.length) continue;
    const voucherIds = Array.from(new Set(part.map(v => v.id)));
    queries.push({
      ...ledgerOptions,
      queryKey: [...ledgerKey(access), 'labels', part.map(v => [v.id, v.updated_at, v.account_id, v.posting_version])],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        limited(signal, () => ledger.vouchers(access.org, { voucherIds }, null, signal)),
    });
  }
  const results = useQueries({ queries });
  useDenied(access, results.find(r => r.isError && r.error instanceof BankError && r.error.code === '42501')?.error);
  const labels = new Map<string, Match['state']>();
  for (const result of results) {
    if (result.isError || result.isPlaceholderData) continue;
    for (const row of result.data?.rows ?? []) {
      if (row.mapped && (row.method === 'TK' || row.method === 'TT')) labels.set(row.voucherId, row.state);
    }
  }
  return labels;
}
