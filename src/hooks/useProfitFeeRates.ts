import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import { chunks } from '@/lib/quickEntry/sharedRules';
import { canUse } from '@/lib/permissionCheck';
import { suyTrangThai } from '@/lib/thuChi/hopDong';
import {
  buildFeeKeyContext, resolveFixedFeeKey, type ProfitCheckExpenseType, type ProfitCheckFeeRate,
} from '@/lib/profitReportChecks';
import type { AccrualReportRow } from './useAccrualReport';
import { useAuth } from './useAuth';
import { myPermissionsQuery, type PermissionsMap } from './useMyPermissions';

const id = z.string().guid();
const evidence = z.object({
  id, organization_id: id, building_id: id, updated_at: z.string().min(1),
  approval_status: z.enum(['APPROVED', 'UNAPPROVED']),
  review_state: z.string().nullable(),
  meter: z.object({
    id, organization_id: id, building_id: id, utility_type: z.enum(['ELECTRIC', 'WATER']),
  }).nullable(),
  account_id: id.nullish(),
  posting_status: z.string().nullish(),
  posting_mode: z.string().nullish(),
  book: z.object({ id, organization_id: id, is_virtual: z.boolean() }).nullish(),
});

type Evidence = z.infer<typeof evidence>;
type ExpenseFacts = Pick<AccrualReportRow,
  'cashState' | 'utilityAccountId' | 'utilityType' | 'needsReview' | 'evidenceVersion'>;

function paymentState(v: Evidence, permissions: PermissionsMap): ExpenseFacts['cashState'] {
  const scope = permissions.cashbooks?.view;
  const allowed = permissions.__superadmin === true || (scope && typeof scope === 'object' &&
    (scope.org_wide || (!!v.account_id && Array.isArray(scope.cashbook_ids) && scope.cashbook_ids.includes(v.account_id))));
  if (!allowed || !v.posting_status) return null;
  if (v.account_id && (!v.book || v.book.id !== v.account_id || v.book.organization_id !== v.organization_id)) return null;
  if (!['POSTED', 'UNPOSTED', 'REVERSED', 'NOT_APPLICABLE'].includes(v.posting_status)) return null;
  if (v.posting_status === 'POSTED' && !v.book) return null;
  const state = suyTrangThai({ ...v, type: 'EXPENSE', account_is_virtual: v.book?.is_virtual });
  if (state === 'DA_CHI') return 'PAID';
  if (state === 'CHUA_CHI') return 'UNPAID';
  return state === 'GHI_NHAN' ? 'INTERNAL' : null;
}

export function readFeeEvidence(
  raw: unknown, organizationId: string, selected: ReadonlyMap<string, AccrualReportRow>, permissions: PermissionsMap,
) {
  const result = new Map<string, ExpenseFacts>();
  for (const v of z.array(evidence).parse(raw)) {
    const original = selected.get(v.id);
    if (!original || result.has(v.id) || v.organization_id !== organizationId ||
      original.organizationId !== organizationId || original.buildingId !== v.building_id ||
      original.approvalStatus !== v.approval_status) {
      throw new Error('Phạm vi hoặc trạng thái phiếu chi đã thay đổi. Tải lại báo cáo để đối chiếu.');
    }
    const meter = v.meter?.organization_id === organizationId && v.meter.building_id === v.building_id ? v.meter : null;
    result.set(v.id, {
      cashState: paymentState(v, permissions),
      utilityAccountId: meter?.id ?? null,
      utilityType: meter?.utility_type ?? null,
      needsReview: v.review_state === 'CHANGES_REQUESTED',
      evidenceVersion: v.updated_at,
    });
  }
  return result;
}

const FEE_FIELDS = `id,organization_id,building_id,approval_status,review_state,updated_at,
  meter:building_utility_accounts!income_expenses_utility_account_id_fkey(id,organization_id,building_id,utility_type)`;
const BOOK_FIELDS = `account_id,posting_status,posting_mode,
  book:accounts!income_expenses_account_id_fkey(id,organization_id,is_virtual)`;

async function loadEvidence(
  organizationId: string, selected: ReadonlyMap<string, AccrualReportRow>, permissions: PermissionsMap, signal: AbortSignal,
) {
  const readBook = permissions.__superadmin === true || (typeof permissions.cashbooks?.view === 'object' &&
    canUse(permissions, 'cashbooks', 'view'));
  const result = new Map<string, ExpenseFacts>();
  // Đọc theo chính ID của các phiếu đã nằm trong báo cáo. Không đọc chứng từ, tên hay số tài khoản.
  for (const ids of chunks([...selected.keys()], 80)) {
    const { data, error } = await supabase.from('income_expenses')
      .select(readBook ? `${FEE_FIELDS},${BOOK_FIELDS}` : FEE_FIELDS)
      .eq('organization_id', organizationId).eq('type', 'EXPENSE')
      .in('approval_status', ['APPROVED', 'UNAPPROVED']).is('deleted_at', null)
      .in('id', ids).abortSignal(signal);
    if (error) throw error;
    for (const [key, value] of readFeeEvidence(data, organizationId, selected, permissions)) result.set(key, value);
  }
  // RLS che mất phiếu hoặc sổ thì số lượng/số tiền gốc của báo cáo vẫn giữ nguyên.
  return result;
}

export interface ProfitFeeSources {
  rows?: readonly AccrualReportRow[];
  expenseTypes?: readonly ProfitCheckExpenseType[];
}

/** Mức theo kỳ đã được tra bằng đúng công ty, tháng, phiên bản và quyền xem tại nguồn cấu hình. */
export function useProfitFeeRates(
  period: string, enabled: boolean, feeRates: readonly ProfitCheckFeeRate[] | undefined,
  organizationId: string | null | undefined, opts: ProfitFeeSources = {},
) {
  const auth = useAuth();
  const org = useOrganization();
  const actor = auth.data?.id;
  const requested = enabled && !!organizationId && !!feeRates?.length && !!opts.rows?.length;
  const active = requested && !!actor && auth.isSuccess && !org.isLoading && !org.isError &&
    org.selectedOrganizationId === organizationId;
  const permissions = useQuery({ ...myPermissionsQuery(organizationId ?? null), enabled: active });
  const perms = active && permissions.isSuccess && !permissions.isPlaceholderData ? permissions.data : undefined;
  const selected = useMemo(() => {
    const map = new Map<string, AccrualReportRow>();
    if (!perms || !opts.rows || !feeRates || !opts.expenseTypes) return map;
    const ctx = buildFeeKeyContext(opts.expenseTypes);
    const buildings = new Set(feeRates.map(f => f.buildingId));
    for (const row of opts.rows) {
      if (row.organizationId !== organizationId || !row.buildingId || !buildings.has(row.buildingId) ||
        row.countsInBusinessResult === false || row.expense <= 0 || !resolveFixedFeeKey(row, ctx)) continue;
      if (perms.__superadmin !== true && (typeof perms.income_expenses?.view !== 'object' ||
        !canUse(perms, 'income_expenses', 'view', row.buildingId))) continue;
      map.set(row.voucherId, row);
    }
    return map;
  }, [perms, opts.rows, opts.expenseTypes, feeRates, organizationId]);
  const query = useQuery({
    queryKey: ['income-expenses', 'profit-fee-evidence', actor, organizationId, period, perms?.__superadmin,
      perms?.income_expenses?.view, perms?.cashbooks?.view,
      [...selected.values()].map(row => [row.voucherId, row.buildingId, row.approvalStatus])],
    enabled: selected.size > 0,
    meta: { label: 'đối chiếu phiếu chi, sổ và công tơ', errorDisplay: 'inline' },
    queryFn: ({ signal }) => {
      if (!organizationId || !perms || !selected.size) throw new Error('Chưa xác nhận quyền xem phiếu chi.');
      return loadEvidence(organizationId, selected, perms, signal);
    },
  });
  const isLoading = requested && (auth.isLoading || org.isLoading || permissions.isLoading || query.isLoading);
  // Khi truy vấn phụ bị từ chối hoặc mất mạng, vẫn đối chiếu số liệu dồn tích và
  // hiển thị phần chưa xác minh trên từng khoản. Chốt cần biết nguồn này đã lỗi.
  const evidenceError = active && !isLoading && (!perms || permissions.fetchStatus === 'paused' ||
    (selected.size > 0 && (query.isError || query.fetchStatus === 'paused' || query.isPlaceholderData)));
  const isError = requested && !isLoading && (!active || evidenceError);
  // Chỉ giữ dữ liệu cùng tài khoản, công ty, kỳ, quyền và danh sách phiếu trong lúc tải nền.
  // Khi chốt, isFetching bên dưới vẫn buộc chờ lượt đọc mới nhất.
  const facts = query.isSuccess && !query.isPlaceholderData && active && !evidenceError ? query.data : undefined;
  const rows = useMemo(() => opts.rows?.map(row => {
    const detail = selected.has(row.voucherId) && facts?.get(row.voucherId);
    return detail ? { ...row, ...detail } : row;
  }), [opts.rows, selected, facts]);
  const refetch = () => {
    if (!requested) return;
    if (org.isError) void org.refetchOrganizations();
    if (!actor || auth.isError) void auth.refetch();
    if (!active) return;
    void permissions.refetch({ cancelRefetch: false });
    if (selected.size > 0) void query.refetch({ cancelRefetch: false });
  };
  return {
    data: feeRates, rows, isLoading, isError, evidenceError, refetch,
    isFetching: active && (permissions.isFetching || query.isFetching),
  };
}
