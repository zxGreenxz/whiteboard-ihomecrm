import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useVacantRoomNotes } from '@/hooks/reports/realEstateReports';
import { useAuth } from '@/hooks/useAuth';
import { useMonthMeters } from '@/hooks/useBangChinhFund';
import { useBuildings } from '@/hooks/useBuildings';
import { OPEN_INVOICE_STATUSES } from '@/hooks/useDebtChart';
import { myPermissionsQuery, type PermissionsMap } from '@/hooks/useMyPermissions';
import { useProfitPendingReturns } from '@/hooks/useProfitPendingReturns';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { canUse } from '@/lib/permissionCheck';
import { buildProfitIncomeIssues, incomeInvoice, incomeRoom, rentInvoice, type ProfitIncomeIssue } from '@/lib/profitIncomeReview';
import type { RoomReviewSources } from '@/lib/profitRoomReview';
import { NO_BUILDING_ID, orgBuildingsOf } from '@/lib/profitReportScope';
import { chunks } from '@/lib/quickEntry/sharedRules';
import { fetchAllRows, type PagedQueryBuilder } from '@/lib/supabaseFetchAll';
import { monthEndOf, vnTodayISO } from '@/lib/vnDate';

interface IncomeReviewOptions {
  organizationId: string;
  period: string;
  buildingIds: readonly string[];
  enabled: boolean;
  /** Đầu báo cáo dùng chung dư nợ với lúc chốt, không cần rà đủ ngày thuê liên kỳ. */
  preview?: boolean;
}

interface IncomeReviewResult {
  issues: ProfitIncomeIssue[];
  isLoading: boolean;
  errors: string[];
  refresh: () => void;
  roomSources?: RoomReviewSources;
}

// Quyền boolean đời cũ không xác nhận được phạm vi của từng toà.
function canRead(perms: PermissionsMap | undefined, module: string, id: string) {
  return perms?.__superadmin === true ||
    (typeof perms?.[module]?.view === 'object' && canUse(perms, module, 'view', id));
}

async function readScoped<T extends { organization_id: string; building_id: string }>(
  org: string, buildingIds: string[], schema: z.ZodType<T>,
  page: (ids: string[], from: number, to: number) => ReturnType<PagedQueryBuilder>,
) {
  const result: T[] = [];
  for (const ids of chunks(buildingIds, 60)) {
    const rows = schema.array().parse(await fetchAllRows<unknown>((from, to) => page(ids, from, to)));
    if (rows.some(r => r.organization_id !== org || !ids.includes(r.building_id))) {
      throw new Error('Dữ liệu không khớp phạm vi toà nhà.');
    }
    result.push(...rows);
  }
  return result;
}

const openInvoice = incomeInvoice.pick({ id: true, organization_id: true, building_id: true });
type EffectiveDebtRow = Database['public']['Functions']['invoice_effective_outstanding_v1']['Returns'][number];

// Phân trang đầu ra, luôn gửi cùng tập ID qua mọi kỳ và mọi lô toà để giữ liên kết gánh nợ.
async function readEffectiveDebt(org: string, buildings: string[], signal: AbortSignal) {
  const open = await readScoped(org, buildings, openInvoice, (batch, from, to) => supabase
    .from('invoices').select('id, organization_id, building_id')
    .eq('organization_id', org).in('building_id', batch).in('status', [...OPEN_INVOICE_STATUSES])
    .is('deleted_at', null).gt('remaining_amount', 0).order('id').range(from, to).abortSignal(signal));
  const ids = open.map(inv => inv.id);
  const debt = new Map<string, number>();
  if (!ids.length) return debt;
  const expected = new Set(ids);
  const rows = financialReadRows(await fetchAllRows<EffectiveDebtRow>((from, to) => supabase
    .rpc('invoice_effective_outstanding_v1', { p_invoice_ids: ids })
    .order('invoice_id').range(from, to).abortSignal(signal)));
  for (const row of rows) {
    if (!expected.delete(row.invoice_id)) throw new Error('Hoá đơn không khớp danh sách công nợ.');
    debt.set(row.invoice_id, financialReadNumber(row.effective_outstanding));
  }
  if (debt.size !== ids.length) throw new Error('Chưa đọc đủ công nợ.');
  return debt;
}

export function useProfitIncomeReview({ organizationId, period, buildingIds, enabled, preview }: IncomeReviewOptions): IncomeReviewResult {
  const org = useOrganization();
  const auth = useAuth();
  const actor = auth.data?.id;
  const ids = [...new Set(buildingIds)].filter(id => id && id !== NO_BUILDING_ID).sort();
  const valid = !!organizationId && /^(?!0000)\d{4}-(0[1-9]|1[0-2])-01$/.test(period) && ids.length > 0;
  const month = period.slice(0, 7);
  const end = valid ? monthEndOf(period) : '';
  const active = enabled && valid && !org.isLoading && !org.isError && org.selectedOrganizationId === organizationId &&
    !!actor && auth.isSuccess && !auth.isPlaceholderData && auth.fetchStatus !== 'paused';
  const permissions = useQuery({ ...myPermissionsQuery(organizationId), enabled: active });
  const buildings = useBuildings({ includeVirtual: true, enabled: active });
  const ready = active && permissions.isSuccess && !permissions.isPlaceholderData && permissions.fetchStatus !== 'paused' &&
    buildings.isSuccess && !buildings.isPlaceholderData && buildings.fetchStatus !== 'paused';
  const catalog = ready ? buildings.data ?? [] : [];
  const visible = new Set(orgBuildingsOf<{ id: string; organization_id: string; is_virtual: boolean }>(catalog, organizationId)
    .filter(b => !b.is_virtual).map(b => b.id));
  const allowed = ids.filter(id => visible.has(id) && canRead(permissions.data, 'buildings', id));
  const invoiceBuildings = allowed.filter(id => canRead(permissions.data, 'invoices', id));
  const contractBuildings = allowed.filter(id => canRead(permissions.data, 'rooms', id) && canRead(permissions.data, 'contracts', id));
  const rentBuildings = contractBuildings.filter(id => invoiceBuildings.includes(id));
  const meterBuildings = allowed.filter(id => canRead(permissions.data, 'meters', id) && canRead(permissions.data, 'meter_readings', id));

  const rooms = useQuery({
    queryKey: ['contracts', 'profit-income-rooms', actor, organizationId, period, contractBuildings],
    enabled: contractBuildings.length > 0,
    meta: { label: 'phòng và thời gian tính tiền thuê', errorDisplay: 'inline' },
    queryFn: ({ signal }) => readScoped(organizationId, contractBuildings, incomeRoom, (batch, from, to) => supabase
      .from('rooms').select(`id, organization_id, building_id, name,
        contracts!contracts_room_id_fkey(id, status, signed_date, start_date, start_billing_date, end_date,
          actual_end_date, expected_move_out_date, rent_price,
          contract_terminations(id, updated_at, actual_move_out_date, status, approved_at, prorated_rent, outstanding_debt))`)
      .eq('organization_id', organizationId).in('building_id', batch).is('deleted_at', null)
      .eq('contracts.organization_id', organizationId).is('contracts.deleted_at', null)
      .eq('contracts.contract_terminations.organization_id', organizationId)
      .lte('contracts.start_date', end)
      .or(`actual_end_date.gte.${period},and(actual_end_date.is.null,end_date.gte.${period})`, { referencedTable: 'contracts' })
      .order('id').range(from, to).abortSignal(signal)),
  });
  const invoices = useQuery({
    queryKey: ['invoices', 'profit-income-month', actor, organizationId, month, invoiceBuildings],
    enabled: invoiceBuildings.length > 0,
    meta: { label: 'hoá đơn trong kỳ', errorDisplay: 'inline' },
    queryFn: ({ signal }) => readScoped(organizationId, invoiceBuildings,
      incomeInvoice.refine(inv => inv.billing_month === month), (batch, from, to) => supabase
        .from('invoices').select(`id, organization_id, building_id, room_id, contract_id, billing_month, kind, status,
          invoice_number, due_date, is_overdue,
          adjustment_review_status, adjustment_revision, paid_amount, remaining_amount, total_amount, invoice_items(id, amount, type, from_date, to_date)`)
        .eq('organization_id', organizationId).in('building_id', batch).eq('billing_month', month)
        .is('deleted_at', null).neq('status', 'CANCELLED').eq('invoice_items.type', 'RENT')
        .order('id').range(from, to).abortSignal(signal)),
  });
  const debt = useQuery({
    queryKey: ['invoices', 'profit-income-month', actor, organizationId, month, invoiceBuildings, 'effective-debt'],
    enabled: invoiceBuildings.length > 0,
    meta: { label: 'công nợ thực', errorDisplay: 'inline' },
    queryFn: ({ signal }) => readEffectiveDebt(organizationId, invoiceBuildings, signal),
  });
  // !inner chỉ dùng ở kỳ khác. Hoá đơn cùng kỳ không có dòng RENT vẫn phải được rà nợ và điều chỉnh.
  const otherRent = useQuery({
    queryKey: ['invoices', 'profit-income-overlap', actor, organizationId, month, rentBuildings],
    enabled: !preview && rentBuildings.length > 0,
    meta: { label: 'tiền thuê trên hoá đơn liên kỳ', errorDisplay: 'inline' },
    queryFn: ({ signal }) => readScoped(organizationId, rentBuildings,
      rentInvoice.refine(inv => inv.billing_month !== month && inv.invoice_items.length > 0 &&
        inv.invoice_items.every(i => i.from_date && i.to_date && i.from_date <= end && i.to_date >= period)),
      (batch, from, to) => supabase
        .from('invoices').select('id, organization_id, building_id, contract_id, billing_month, invoice_items!inner(id, amount, type, from_date, to_date)')
        .eq('organization_id', organizationId).in('building_id', batch).neq('billing_month', month)
        .is('deleted_at', null).neq('status', 'CANCELLED').eq('invoice_items.type', 'RENT')
        .lte('invoice_items.from_date', end).gte('invoice_items.to_date', period)
        .order('id').range(from, to).abortSignal(signal)),
  });

  const pending = useProfitPendingReturns(contractBuildings.length ? organizationId : null, contractBuildings);
  // [] ở hook ghi chú có nghĩa là mọi toà. Không bật hay refetch khi không có phạm vi.
  const notes = useVacantRoomNotes(rentBuildings, end, rentBuildings.length > 0, { includeEndedContracts: true });
  const meters = useMonthMeters(meterBuildings.length ? organizationId : '', meterBuildings, month);

  const errors: string[] = [];
  const reload: (() => unknown)[] = [];
  const refresh = () => { for (const refetch of reload) void refetch(); };
  const empty = (isLoading: boolean, error?: string): IncomeReviewResult =>
    ({ issues: [], isLoading, errors: error ? [error] : [], refresh });

  if (!enabled) return empty(false);
  if (!valid) return empty(false, 'Chưa xác định được công ty, kỳ hoặc toà nhà cần rà.');
  if (org.isLoading || auth.isLoading || auth.isPlaceholderData) return empty(true);
  if (!active) {
    if (org.isError) reload.push(org.refetchOrganizations);
    if (!auth.isSuccess || !actor || auth.fetchStatus === 'paused') reload.push(auth.refetch);
    return empty(false, 'Chưa xác nhận được tài khoản và công ty đang chọn.');
  }
  reload.push(permissions.refetch, () => buildings.refetch({ cancelRefetch: false }));
  // Chỉ phần xem trước giữ kết quả đã xác minh cho đúng khoá khi tải nền. Chốt luôn đợi nguồn mới.
  if (permissions.isLoading || permissions.isPlaceholderData || buildings.isLoading || buildings.isPlaceholderData ||
      (!preview && (permissions.isFetching || buildings.isFetching))) return empty(true);
  if (!ready) return empty(false, 'Chưa tải được quyền và phạm vi toà nhà.');
  if (allowed.length < ids.length) errors.push('Chưa xác minh được quyền xem một số toà đã chọn.');
  if (invoiceBuildings.length < allowed.length) errors.push('Thiếu quyền xem hoá đơn ở một số toà. Chưa xác định nợ và điều chỉnh.');
  if (contractBuildings.length < allowed.length) errors.push('Thiếu quyền xem phòng hoặc hợp đồng ở một số toà. Chưa xác định hồ sơ trả phòng.');
  if (rentBuildings.length < allowed.length) errors.push('Chưa xác định tiền thuê và thanh lý ở các toà thiếu quyền đối chiếu.');
  if (meterBuildings.length < allowed.length) errors.push('Chưa xác định chỉ số ở các toà thiếu quyền xem công tơ hoặc chỉ số.');

  let isLoading = false;
  function read<T>(query: UseQueryResult<T>, scope: string[], label: string) {
    if (!scope.length) return;
    reload.push(query.refetch);
    if (query.isLoading || query.isPlaceholderData || (!preview && query.isFetching)) {
      isLoading = true;
      return;
    }
    if (query.fetchStatus === 'paused' || !query.isSuccess || query.data == null) {
      errors.push(`Chưa tải đủ ${label}.`);
      return;
    }
    return query.data;
  }
  const roomRows = read(rooms, contractBuildings, 'phòng và hợp đồng');
  const returns = read(pending, contractBuildings, 'hồ sơ trả phòng chờ quyết toán');
  if (roomRows && returns?.size) {
    const roomIds = new Set(roomRows.map(r => r.id));
    if ([...returns.values()].some(item => item.month === month && !roomIds.has(item.roomId))) {
      errors.push('Chưa xác định được phòng của một số hồ sơ chờ quyết toán.');
    }
  }
  const readings = read(meters, meterBuildings, 'công tơ và chỉ số');
  const missingReadings = readings && (!Array.isArray(readings.meters) || !Array.isArray(readings.readings));
  if (missingReadings) errors.push('Chưa tải đủ công tơ và chỉ số.');
  const monthly = read(invoices, invoiceBuildings, 'hoá đơn trong kỳ');
  let effectiveDebt = read(debt, invoiceBuildings, 'công nợ thực');
  if (effectiveDebt && monthly?.some(inv => OPEN_INVOICE_STATUSES.some(status => status === inv.status) &&
      (inv.remaining_amount ?? inv.total_amount - inv.paid_amount) > 0 && !effectiveDebt?.has(inv.id))) {
    errors.push('Công nợ và hoá đơn trong kỳ chưa khớp. Hãy tải lại.');
    effectiveDebt = undefined;
  }
  const roomNotes = read(notes, rentBuildings, 'thông tin thanh lý');
  const issues = buildProfitIncomeIssues({
    period, today: vnTodayISO(), rentBuildingIds: rentBuildings, meterBuildingIds: meterBuildings,
    rooms: roomRows, pending: returns, meters: missingReadings ? undefined : readings,
    invoices: monthly, effectiveDebt,
    otherRent: preview ? undefined : read(otherRent, rentBuildings, 'tiền thuê trên hoá đơn liên kỳ'),
    notes: roomNotes,
  });
  const roomSources = preview ? {
    invoices: monthly, rooms: roomRows, notes: roomNotes,
    debtComplete: !!effectiveDebt && !!monthly && invoiceBuildings.length === ids.length,
  } : undefined;
  return { issues, isLoading, errors, refresh, roomSources };
}
