import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { commissionFollowupPageSchema, type ContractCommissionFollowup } from '@/lib/contractCommissionFollowup';
import { buildProfitCommissionChecks, commissionVoucherKind, isLiveCommissionVoucher,
  type CommissionCheckContract, type CommissionCheckVoucher } from '@/lib/profitCommissionChecks';
import { financialReadNumber } from '@/lib/financialReadValidation';

const scopeSchema = z.object({ org_wide: z.boolean(), building_ids: z.array(z.string()), cashbook_ids: z.array(z.string()).optional() });
const permissionSchema = z.object({ __superadmin: z.boolean().optional(),
  contracts: z.object({ view: scopeSchema.optional() }).optional(),
  buildings: z.object({ view: scopeSchema.optional() }).optional(),
  income_expenses: z.object({ view: scopeSchema.optional() }).optional(),
});

/** Sufficient, deliberately conservative coverage. A scoped/custodian reader can see
 * individual vouchers but must never interpret RLS-filtered zero as absence. */
export function hasCompleteCommissionVisibility(raw: unknown, restricted: boolean): boolean {
  const permissions = permissionSchema.parse(raw);
  return restricted && (permissions.__superadmin === true ||
    (permissions.contracts?.view?.org_wide === true && permissions.buildings?.view?.org_wide === true &&
      permissions.income_expenses?.view?.org_wide === true));
}

export interface ProfitCommissionScope {
  organizationId: string | null;
  buildingIds: readonly string[];
  month: string;
  roomId?: string | null;
  contractId?: string;
  enabled?: boolean;
}

const nullableText = z.string().nullable();
const contractSchema = z.object({
  id: z.string().guid(), organization_id: z.string().guid(), contract_number: nullableText, start_date: z.string(),
  signed_date: nullableText, status: z.string(), room_id: z.string().guid(),
  room: z.object({ id: z.string().guid(), name: z.string(), building_id: z.string().guid(), building: z.object({ name: z.string() }).nullable() }),
});
const voucherSchema = z.object({
  id: z.string().guid(), organization_id: z.string().guid(), code: nullableText, contract_id: nullableText, room_id: nullableText,
  building_id: nullableText, type: z.string(), deleted_at: nullableText, total_amount: z.unknown().transform(financialReadNumber),
  voucher_date: nullableText, commission_kind: nullableText, system_source: nullableText, approval_status: z.string(),
  posting_status: nullableText, active_posting_id_v2: nullableText, business_result_accounting: z.boolean().nullable(),
  invoice_id: nullableText, invoice: z.object({ billing_month: z.string() }).nullable(),
  items: z.array(z.object({ id: z.string().guid(), start_date: nullableText, end_date: nullableText, accounting_class: nullableText,
    income_expense_type_id: nullableText,
    expense_type: z.object({ name: z.string(), category: nullableText, is_deposit: z.boolean().nullable() }).nullable() })),
});
const checksSchema = z.object({
  permissions: z.unknown(), restricted: z.boolean(), contracts: z.array(contractSchema), vouchers: z.array(voucherSchema),
  followups: z.array(commissionFollowupPageSchema),
  /** null = không đọc được bút toán (thiếu quyền sổ quỹ): ngày chi chưa rõ, phiếu vẫn còn. */
  postings: z.array(z.object({ id: z.string().guid(), posted_on: nullableText })).nullable(),
});

/** Một lệnh profit_commission_checks_read_v1 (trước 23/12/2026 là 10 lệnh nối đuôi); luật đối chiếu vẫn ở đây. */
export async function readProfitCommissionChecks(scope: ProfitCommissionScope, signal: AbortSignal) {
  const organizationId = z.string().guid().parse(scope.organizationId);
  const buildingIds = z.array(z.string().guid()).nonempty().parse([...new Set(scope.buildingIds)]);
  const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).parse(scope.month);
  const { data, error } = await supabase.rpc('profit_commission_checks_read_v1', {
    p_organization_id: organizationId, p_building_ids: buildingIds, p_month: month,
    p_room_id: scope.roomId ?? undefined, p_contract_id: scope.contractId,
  }).abortSignal(signal);
  if (error) throw error;
  // tsconfig không strict nên zod suy cột nullable thành tuỳ chọn; schema đã bắt buộc có mặt.
  const read = checksSchema.parse(data) as Omit<z.infer<typeof checksSchema>, 'contracts' | 'vouchers' | 'followups'>
    & { contracts: CommissionCheckContract[]; vouchers: CommissionCheckVoucher[]; followups: { rows: ContractCommissionFollowup[]; total: number }[] };
  const completeVisibility = hasCompleteCommissionVisibility(read.permissions, read.restricted);
  const ids = new Set(read.contracts.map(contract => contract.id));
  const followups = read.followups.flatMap(page => {
    if (page.total !== page.rows.length || page.rows.some(row => !ids.has(row.contract_id)))
      throw new Error('Danh sách đối chiếu hoa hồng chưa đầy đủ hoặc sai hợp đồng.');
    return page.rows;
  });
  if (read.contracts.some(c => c.organization_id !== organizationId) || read.vouchers.some(v => v.organization_id !== organizationId
    || (v.contract_id !== null && !ids.has(v.contract_id)))) throw new Error('Dữ liệu đối chiếu hoa hồng sai phạm vi.');
  const vouchers = read.vouchers.filter(v => v.contract_id !== null);
  // Legacy vouchers without a contract cannot be assigned by matching room names.
  // Show them separately so a missing link never invites another payment.
  const orphans = read.vouchers.filter(v => v.contract_id === null && isLiveCommissionVoucher(v) && commissionVoucherKind(v).kind === 'commission');
  const postedOn = new Map<string, string>();
  for (const row of read.postings ?? []) if (row.posted_on) postedOn.set(row.id, row.posted_on);
  // An unavailable or partial cashbook read makes the payment date unknown, not the voucher absent.
  const postingReadFailed = vouchers.some(v => commissionVoucherKind(v).kind === 'commission' && v.posting_status === 'POSTED'
    && !!v.active_posting_id_v2 && !postedOn.has(v.active_posting_id_v2));
  return { rows: buildProfitCommissionChecks({ organizationId, contracts: read.contracts, vouchers, followups, completeVisibility, postedOn }),
    completeVisibility, orphans, postingReadFailed };
}

export function useProfitCommissionChecks(scope: ProfitCommissionScope) {
  const actorId = useAuth().data?.id;
  return useQuery({
    queryKey: ['contract-settlement', 'profit-commission-checks', actorId, scope.organizationId,
      [...new Set(scope.buildingIds)].sort(), scope.month, scope.roomId ?? null, scope.contractId ?? null],
    enabled: scope.enabled !== false && !!actorId && !!scope.organizationId && scope.buildingIds.length > 0,
    meta: { label: 'đối chiếu hoa hồng hợp đồng', errorDisplay: 'inline' },
    // Realtime đã làm mới khoá này khi phiếu, hạng mục, hoá đơn, hợp đồng, phòng, toà đổi (hooks/realtime). Bảng theo dõi hoa hồng không
    // phát realtime nên vẫn hỏi lại mỗi 5 phút và khi quay lại cửa sổ; trước 23/12/2026 là 10 lệnh mỗi 30 giây.
    staleTime: 60_000, refetchOnWindowFocus: true, refetchInterval: 300_000,
    queryFn: ({ signal }) => readProfitCommissionChecks(scope, signal),
  });
}
