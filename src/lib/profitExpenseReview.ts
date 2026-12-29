import { z } from 'zod';
import type { readProfitCommissionChecks } from '@/hooks/useProfitCommissionChecks';
import type { ProfitRecurringExpense } from '@/hooks/useShareholderProfit';
import { commissionCheckLabel, type CommissionCheckContract } from './profitCommissionChecks';
import { buildFeeKeyContext, resolveFixedFeeKey } from './profitReportChecks';
import { settlementTypeMatches } from './settlementTypes';
import { formatISODateVN } from './vnDate';

export interface ProfitExpenseIssue {
  buildingId: string;
  key: string;
  label: string;
  detail: string;
  voucherId?: string;
  contractId?: string;
  roomId?: string;
  roomName?: string;
  kind: 'commission' | 'pending' | 'expense';
}

export interface ExpenseReviewScope {
  organizationId: string;
  period: string;
  buildingIds: readonly string[];
}

const date = z.iso.date();

/** Tháng bắt đầu hợp đồng quyết định phạm vi. Phiếu gắn hợp đồng được đếm ở mọi kỳ. */
export function reviewCommissions(scope: ExpenseReviewScope, checks: Awaited<ReturnType<typeof readProfitCommissionChecks>>) {
  const issues = new Map<string, ProfitExpenseIssue>();
  const errors = new Set<string>();
  const rooms = new Map<string, CommissionCheckContract['room']>();
  const buildings = new Set(scope.buildingIds);
  const month = scope.period.slice(0, 7);
  const inMonth = (day: string) => day.slice(0, 7) === month && date.safeParse(day).success;
  const invalidScope = 'Chưa đối chiếu được một số phiếu hoa hồng với đúng tòa, phòng và kỳ đã chọn.';
  if (!checks.completeVisibility) errors.add('Chưa đủ quyền xem toàn bộ hợp đồng và phiếu hoa hồng.');

  for (const row of checks.rows) {
    const { contract, state } = row;
    const { room } = contract;
    if (contract.organization_id !== scope.organizationId || !buildings.has(room.building_id)
      || !inMonth(contract.start_date) || room.id !== contract.room_id) {
      errors.add(invalidScope);
      continue;
    }
    rooms.set(room.id, room);
    if (row.vouchers.some(({ voucher }) => voucher.organization_id !== scope.organizationId
      || voucher.building_id !== room.building_id || voucher.contract_id !== contract.id)) {
      errors.add(invalidScope);
      continue;
    }
    const complete = checks.completeVisibility && row.complete;
    if (checks.completeVisibility && (!complete || state === 'UNVERIFIED'
      || row.vouchers.some(v => v.conflict || v.status === 'unknown'))) {
      errors.add('Chưa đủ dữ liệu để xác minh hoa hồng của một số hợp đồng.');
    }
    if (state !== 'DUPLICATE' && !(state === 'MISSING' && complete)) continue;

    const key = `commission:${state}:${contract.id}`;
    const reference = contract.contract_number || `Phòng ${room.name}`;
    const detail = state === 'MISSING'
      ? 'Kiểm tra chứng từ và phiếu chưa gắn hợp đồng trước khi chi thêm.'
      : 'Đối chiếu các phiếu còn hiệu lực của hợp đồng ở mọi kỳ trước khi chi thêm.';
    issues.set(key, {
      kind: 'commission', key, buildingId: room.building_id, roomId: room.id, roomName: room.name,
      contractId: contract.id, label: commissionCheckLabel({ ...row, complete }), detail: `${reference} · ${detail}`,
    });
  }

  // Nguồn trả cả phiếu cũ của cùng phòng. Phiếu rời chỉ xét theo ngày phiếu, không suy ra hợp đồng.
  for (const voucher of checks.orphans) {
    if (voucher.voucher_date && voucher.voucher_date.slice(0, 7) !== month) continue;
    const room = voucher.room_id && rooms.get(voucher.room_id);
    if (!room || !voucher.voucher_date || !inMonth(voucher.voucher_date) || voucher.organization_id !== scope.organizationId
      || voucher.building_id !== room.building_id || voucher.contract_id !== null) {
      errors.add(invalidScope);
      continue;
    }
    const key = `commission:orphan:${voucher.id}`;
    issues.set(key, {
      kind: 'commission', key, buildingId: room.building_id, roomId: room.id, roomName: room.name,
      voucherId: voucher.id, label: 'Phiếu hoa hồng chưa gắn hợp đồng',
      detail: `${voucher.code || 'Phiếu chi'} ngày ${formatISODateVN(voucher.voucher_date)} · Kiểm tra hợp đồng của phòng ${room.name}.`,
    });
  }
  return { issues: [...issues.values()], errors: [...errors] };
}

const id = z.string().guid();
const expenseType = z.object({
  id, organization_id: id, name: z.string(), category: z.string().nullable(), fee_category: z.string().nullable(),
});
const voucher = z.object({
  id, organization_id: id, building_id: id, repeat_parent_id: id.nullable(), code: z.string().nullable(),
  business_result_accounting: z.boolean().nullable(),
  items: z.array(z.object({ income_expense_type_id: id, accounting_class: z.string() })).min(1),
});

/** Khóa đã gắn ở hạng mục khác trong công ty cũng tắt khớp tên cho khoản đó. */
export function recurringExpenseTypes(organizationId: string, data: unknown) {
  const types = z.array(expenseType).parse(data);
  if (types.some(t => t.organization_id !== organizationId)) throw new Error('Hạng mục chi sai công ty.');
  const context = buildFeeKeyContext(types);
  return new Map<string, string | null>(types.map(t => {
    const fixed = resolveFixedFeeKey({ typeId: t.id, typeName: t.name, category: t.category, voucherName: '' }, context);
    return [t.id, fixed || settlementTypeMatches(t.category, t.name) ? null : t.name];
  }));
}

function businessItems(row: z.infer<typeof voucher>) {
  return row.items.filter(i => row.business_result_accounting ?? (i.accounting_class === 'PNL'));
}

/** Một lô chỉ thuộc một tòa. Kỳ và liên kết con do bộ sinh xác nhận, kể cả khi ngày phiếu đã dời. */
export function reviewRecurringExpenses(
  organizationId: string, buildingId: string, due: readonly ProfitRecurringExpense[],
  data: unknown, types: ReturnType<typeof recurringExpenseTypes>,
) {
  const rows = z.array(voucher).parse(data);
  if (rows.some(row => row.organization_id !== organizationId || row.building_id !== buildingId)
    || due.some(d => d.building_id !== buildingId)) throw new Error('Phiếu chi định kỳ sai phạm vi.');
  const vouchers = new Map(rows.map(row => [row.id, row]));
  const issues: ProfitExpenseIssue[] = [];
  let unverified = false;
  for (const { parent_id, child_id, due_date } of due) {
    const parent = vouchers.get(parent_id);
    const child = child_id ? vouchers.get(child_id) : undefined;
    // RLS có thể trả thiếu mã. Không biến chứng từ không xem được thành khoản chưa chi.
    if (!parent || parent.repeat_parent_id !== null || (child_id && child?.repeat_parent_id !== parent_id)
      || parent.items.some(i => !types.has(i.income_expense_type_id))
      || child?.items.some(i => !types.has(i.income_expense_type_id))) {
      unverified = true;
      continue;
    }
    const counts = new Map<string, number>();
    for (const { income_expense_type_id: key } of child ? businessItems(child) : []) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const missing: string[] = [];
    for (const { income_expense_type_id: key } of businessItems(parent)) {
      const name = types.get(key);
      if (name == null) continue;
      const count = counts.get(key) ?? 0;
      if (count > 0) counts.set(key, count - 1);
      else missing.push(name);
    }
    if (missing.length) issues.push({
      kind: 'expense', key: `recurring:${parent_id}:${due_date}`, buildingId, voucherId: parent_id,
      label: child ? 'Hạng mục chi định kỳ chưa khớp' : 'Lịch chi định kỳ đến hạn',
      detail: `${parent.code || 'Phiếu gốc'} · Ngày lặp ${formatISODateVN(due_date)} · ${missing.join(', ')}. Đối chiếu chứng từ của kỳ này trước khi chi thêm.`,
    });
  }
  return { issues, unverified };
}
