import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import { canUse } from '@/lib/permissionCheck';
import {
  recurringExpenseTypes, reviewCommissions, reviewRecurringExpenses,
  type ExpenseReviewScope, type ProfitExpenseIssue,
} from '@/lib/profitExpenseReview';
import { NO_BUILDING_ID, orgBuildingsOf } from '@/lib/profitReportScope';
import { chunks } from '@/lib/quickEntry/sharedRules';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import type { ProfitRecurringExpense } from './useShareholderProfit';
import { useAuth } from './useAuth';
import { useBuildings } from './useBuildings';
import { myPermissionsQuery } from './useMyPermissions';
import { useProfitCommissionChecks } from './useProfitCommissionChecks';

const scopeId = z.string().guid().refine(value => value !== NO_BUILDING_ID);

const schedule = z.object({
  building_id: scopeId, parent_id: scopeId, child_id: scopeId.nullable(), due_date: z.iso.date(),
});

async function readRecurringExpenses(organizationId: string, due: readonly ProfitRecurringExpense[], signal: AbortSignal) {
  const catalog = await fetchAllRows<unknown>((from, to) => supabase.from('income_expense_types')
    .select('id,organization_id,name,category,fee_category')
    .eq('organization_id', organizationId).eq('type', 'expense')
    .order('id').range(from, to).abortSignal(signal));
  const types = recurringExpenseTypes(organizationId, catalog);
  const byBuilding = new Map<string, ProfitRecurringExpense[]>();
  for (const row of due) {
    const group = byBuilding.get(row.building_id) ?? [];
    group.push(row);
    byBuilding.set(row.building_id, group);
  }
  const issues: ProfitExpenseIssue[] = [];
  let unverified = false;
  for (const [buildingId, schedules] of byBuilding) {
    // Tối đa 60 mã gốc và con trong URL. Giữ cả cặp trong cùng lượt đọc theo RLS.
    for (const batch of chunks(schedules, 30)) {
      const ids = [...new Set(batch.flatMap(d => d.child_id ? [d.parent_id, d.child_id] : [d.parent_id]))];
      const rows = await fetchAllRows<unknown>((from, to) => supabase.from('income_expenses')
        .select(`id,code,organization_id,building_id,repeat_parent_id,business_result_accounting,voucher_date,
          items:income_expense_items(income_expense_type_id,accounting_class,amount,start_date,end_date)`)
        .eq('organization_id', organizationId).eq('building_id', buildingId).in('id', ids)
        .eq('type', 'EXPENSE').is('deleted_at', null).in('approval_status', ['APPROVED', 'UNAPPROVED'])
        .order('id').range(from, to).abortSignal(signal));
      const result = reviewRecurringExpenses(organizationId, buildingId, batch, rows, types);
      issues.push(...result.issues);
      unverified ||= result.unverified;
    }
  }
  return { issues, unverified };
}

type ExpenseReviewOptions = ExpenseReviewScope & {
  enabled: boolean;
  recurringExpenses?: readonly ProfitRecurringExpense[] | null;
};

export function useProfitExpenseReview({ organizationId, period, buildingIds, enabled, recurringExpenses }: ExpenseReviewOptions) {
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

  const due = Array.isArray(recurringExpenses) && recurringExpenses.every(row =>
    schedule.safeParse(row).success && row.due_date.slice(0, 7) === period.slice(0, 7))
    ? recurringExpenses.filter(row => allowed.includes(row.building_id)) : null;
  const checkRecurring = !!due?.length;
  const recurring = useQuery({
    queryKey: ['income-expenses', 'profit-expense-review', actor, organizationId, allowed, period, due],
    enabled: checkRecurring,
    meta: { label: 'đối chiếu lịch chi định kỳ', errorDisplay: 'inline' },
    queryFn: ({ signal }) => readRecurringExpenses(organizationId, due ?? [], signal),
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
  if (allowed.length && !due) errors.push('Chưa xác định được lịch chi định kỳ trong tháng.');
  if (checkRecurring) {
    isLoading ||= recurring.isLoading || recurring.isFetching;
    if (recurring.isSuccess && !recurring.isPlaceholderData && recurring.data) {
      issues.push(...recurring.data.issues);
      if (recurring.data.unverified) errors.push('Chưa xác minh được một số phiếu chi định kỳ.');
    } else if (!recurring.isLoading) errors.push('Chưa tải đủ lịch chi và phiếu chi định kỳ.');
  }
  // Nếu chỉ thấy một phần danh sách phiếu thì số 0 không chứng minh nhà này thiếu khoản chi.
  return { issues, isLoading, errors, refresh, unreadableIds: ids.filter(id => !allowed.includes(id)) };
}
