import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import { canUse } from '@/lib/permissionCheck';
import {
  dueExpenseSchedules, reviewCommissions, reviewRecurringExpenses,
  type ExpenseReviewScope, type ProfitExpenseIssue,
} from '@/lib/profitExpenseReview';
import { NO_BUILDING_ID, orgBuildingsOf } from '@/lib/profitReportScope';
import { chunks } from '@/lib/quickEntry/sharedRules';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import { monthEndOf, vnTodayISO } from '@/lib/vnDate';
import { useAuth } from './useAuth';
import { useBuildings } from './useBuildings';
import { myPermissionsQuery } from './useMyPermissions';
import { useProfitCommissionChecks } from './useProfitCommissionChecks';

const scopeId = z.string().guid().refine(value => value !== NO_BUILDING_ID);

async function readRecurringExpenses(scope: ExpenseReviewScope, until: string, signal: AbortSignal) {
  const { organizationId, buildingIds, period } = scope;
  const issues: ProfitExpenseIssue[] = [];
  // Giới hạn độ dài .in() trên URL và phân trang độc lập ở cả hai lượt đọc.
  for (const ids of chunks(buildingIds, 60)) {
    const rows = await fetchAllRows<unknown>((from, to) => supabase.from('income_expenses')
      .select(`id,code,organization_id,building_id,repeat_next_date,repeat_infinity,repeat_remaining,business_result_accounting,
        items:income_expense_items(accounting_class,expense_type:income_expense_types(organization_id,fee_category,category,name))`)
      .eq('organization_id', organizationId).in('building_id', ids)
      .eq('type', 'EXPENSE').is('deleted_at', null).in('approval_status', ['APPROVED', 'UNAPPROVED'])
      .is('repeat_parent_id', null).is('commission_kind', null).in('repeat_cycle', ['WEEK', 'MONTH', 'QUARTER', 'YEAR'])
      .gte('repeat_next_date', period).lte('repeat_next_date', until)
      .order('id').range(from, to).abortSignal(signal));
    const due = dueExpenseSchedules({ ...scope, buildingIds: ids }, until, rows);
    for (const parents of chunks(due, 60)) {
      const children = await fetchAllRows<unknown>((from, to) => supabase.from('income_expenses')
        .select('organization_id,building_id,repeat_parent_id,items:income_expense_items!inner(start_date,end_date)')
        .eq('organization_id', organizationId).in('building_id', ids)
        .eq('type', 'EXPENSE').is('deleted_at', null).in('approval_status', ['APPROVED', 'UNAPPROVED'])
        .in('repeat_parent_id', parents.map(p => p.id))
        .lte('items.start_date', until).gte('items.end_date', period)
        .order('id').range(from, to).abortSignal(signal));
      issues.push(...reviewRecurringExpenses(parents, children));
    }
  }
  return issues;
}

export function useProfitExpenseReview({ organizationId, period, buildingIds, enabled }: ExpenseReviewScope & { enabled: boolean }) {
  const ids = [...new Set(buildingIds)].sort();
  const valid = /^(?!0000)\d{4}-(0[1-9]|1[0-2])-01$/.test(period)
    && scopeId.safeParse(organizationId).success && ids.every(id => scopeId.safeParse(id).success);
  const org = useOrganization();
  const auth = useAuth();
  const actor = auth.data?.id;
  const requested = enabled && ids.length > 0 && valid;
  const active = requested && !!actor && auth.isSuccess && !org.isLoading && !org.isError
    && org.selectedOrganizationId === organizationId;
  const permissions = useQuery({ ...myPermissionsQuery(organizationId), enabled: active });
  const perms = permissions.data;
  // Quyền boolean cũ gộp nhiều công ty, không xác nhận được phạm vi từng tòa.
  const canView = (module: string, id: string) => perms?.__superadmin === true
    || (typeof perms?.[module]?.view === 'object' && canUse(perms, module, 'view', id));
  const permitted = active && permissions.isSuccess && !permissions.isPlaceholderData
    ? ids.filter(id => canView('buildings', id) && canView('income_expenses', id)) : [];
  const buildings = useBuildings({ includeVirtual: true, enabled: permitted.length > 0 });
  const visible = new Set(orgBuildingsOf(buildings.data ?? [], organizationId)
    .filter(b => !b.is_virtual).map(b => b.id));
  const allowed = buildings.isSuccess && !buildings.isPlaceholderData ? permitted.filter(id => visible.has(id)) : [];
  const commissionIds = allowed.filter(id => canView('rooms', id) && canView('contracts', id));
  const commissions = useProfitCommissionChecks({
    organizationId, buildingIds: commissionIds, month: period.slice(0, 7), enabled: commissionIds.length > 0,
  });

  const today = vnTodayISO();
  const end = valid ? monthEndOf(period) : '';
  const until = end < today ? end : today;
  const checkRecurring = allowed.length > 0 && period <= until;
  const recurring = useQuery({
    queryKey: ['income-expenses', 'profit-expense-review', actor, organizationId, allowed, period, until],
    enabled: checkRecurring,
    meta: { label: 'đối chiếu lịch chi định kỳ', errorDisplay: 'inline' },
    queryFn: ({ signal }) => readRecurringExpenses({ organizationId, buildingIds: allowed, period }, until, signal),
  });

  function refresh() {
    if (!requested) return;
    if (org.isError) void org.refetchOrganizations();
    if (!actor || auth.isError) void auth.refetch();
    if (!active) return;
    void permissions.refetch({ cancelRefetch: false });
    if (permitted.length) void buildings.refetch({ cancelRefetch: false });
    if (commissionIds.length) void commissions.refetch();
    if (checkRecurring) void recurring.refetch();
  }

  const issues: ProfitExpenseIssue[] = [];
  const errors: string[] = [];
  let isLoading = active && (permissions.isFetching || (permitted.length > 0 && !!buildings.isFetching));
  if (enabled && ids.length && !valid) errors.push('Chưa xác định được công ty, tòa hoặc tháng cần đối chiếu chi phí.');
  if (requested) {
    if (auth.isLoading || org.isLoading) isLoading = true;
    else if (!active) errors.push('Chưa xác minh được tài khoản và công ty đang chọn để đối chiếu chi phí.');
    else if (permissions.isLoading || (permitted.length > 0 && buildings.isLoading)) isLoading = true;
    else if (!permissions.isSuccess || permissions.isPlaceholderData
      || (permitted.length > 0 && (!buildings.isSuccess || buildings.isPlaceholderData))) {
      errors.push('Chưa tải được quyền xem chi phí và danh sách tòa nhà.');
    } else if (allowed.length < ids.length) {
      errors.push('Chưa xác minh được quyền xem tòa và phiếu chi ở một số tòa đã chọn.');
    }
    if (commissionIds.length < allowed.length) errors.push('Chưa đủ quyền xem phòng hoặc hợp đồng để đối chiếu hoa hồng ở một số tòa.');
  }
  if (commissionIds.length) {
    isLoading ||= commissions.isLoading || commissions.isFetching;
    if (commissions.isSuccess && !commissions.isPlaceholderData && commissions.data) {
      const result = reviewCommissions({ organizationId, period, buildingIds: commissionIds }, commissions.data);
      issues.push(...result.issues);
      errors.push(...result.errors);
    } else if (!commissions.isLoading) errors.push('Chưa tải được dữ liệu đối chiếu hoa hồng.');
  }
  if (checkRecurring) {
    isLoading ||= recurring.isLoading || recurring.isFetching;
    if (recurring.isSuccess && !recurring.isPlaceholderData && recurring.data) issues.push(...recurring.data);
    else if (!recurring.isLoading) errors.push('Chưa tải đủ lịch chi và phiếu chi định kỳ.');
  }
  return { issues, isLoading, errors, refresh };
}
