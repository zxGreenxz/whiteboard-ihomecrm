import { z } from 'zod';
import type { readProfitCommissionChecks } from '@/hooks/useProfitCommissionChecks';
import { feeTypeMatches } from './feeCategories';
import { commissionCheckLabel, type CommissionCheckContract } from './profitCommissionChecks';
import { FIXED_FEE_KINDS, isFixedFeeKey } from './profitReportChecks';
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
  if (checks.postingReadFailed) errors.add('Chưa đọc được ngày ghi sổ của một số phiếu hoa hồng.');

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
const voucherScope = z.object({ organization_id: id, building_id: id });
const schedule = voucherScope.extend({
  id, code: z.string().nullable(), repeat_next_date: date, repeat_infinity: z.boolean(),
  repeat_remaining: z.number().int(), business_result_accounting: z.boolean().nullable(),
  items: z.array(z.object({
    accounting_class: z.string(),
    expense_type: z.object({
      organization_id: id, fee_category: z.string().nullable(), category: z.string().nullable(), name: z.string(),
    }),
  })).min(1),
});
const child = voucherScope.extend({
  repeat_parent_id: id,
  items: z.array(z.object({ start_date: date, end_date: date })).min(1),
});

/** Chỉ dùng ngày lặp kế tiếp đã ghi trên phiếu gốc, không dựng lịch từ ngày chi. */
export function dueExpenseSchedules(scope: ExpenseReviewScope, until: string, data: unknown) {
  return z.array(schedule).parse(data).filter(row => {
    if (row.organization_id !== scope.organizationId || !scope.buildingIds.includes(row.building_id)
      || row.items.some(i => i.expense_type.organization_id !== scope.organizationId)
      || row.repeat_next_date < scope.period || row.repeat_next_date > until) {
      throw new Error('Lịch chi không khớp phạm vi đã chọn.');
    }
    if (!row.repeat_infinity && row.repeat_remaining <= 0) return false;
    if (row.business_result_accounting === false) return false;
    // Bỏ cả lịch hỗn hợp nếu một dòng có thể đã được bộ dò chi cố định hoặc hoa hồng xử lý.
    if (row.items.some(({ expense_type: t }) => isFixedFeeKey(t.fee_category)
      || FIXED_FEE_KINDS.some(({ key }) => feeTypeMatches(key, t.category, t.name))
      || settlementTypeMatches(t.category, t.name))) return false;
    return row.business_result_accounting === true || row.items.some(i => i.accounting_class === 'PNL');
  });
}

/** Ngày thực chi có thể dời. Chỉ đối chiếu phiếu con theo liên kết gốc và kỳ hạng mục. */
export function reviewRecurringExpenses(parents: ReturnType<typeof dueExpenseSchedules>, data: unknown): ProfitExpenseIssue[] {
  const byId = new Map(parents.map(row => [row.id, row]));
  const matched = new Set<string>();
  for (const row of z.array(child).parse(data)) {
    const parent = byId.get(row.repeat_parent_id);
    if (!parent || parent.organization_id !== row.organization_id || parent.building_id !== row.building_id) {
      throw new Error('Phiếu chi định kỳ không khớp phiếu gốc.');
    }
    if (row.items.some(i => i.start_date <= parent.repeat_next_date && parent.repeat_next_date <= i.end_date)) {
      matched.add(parent.id);
    }
  }
  return [...byId.values()].filter(row => !matched.has(row.id)).map(row => ({
    kind: 'expense', key: `recurring:${row.id}:${row.repeat_next_date}`, buildingId: row.building_id,
    voucherId: row.id, label: 'Lịch chi định kỳ đến hạn',
    detail: `${row.code || 'Phiếu gốc'} · Ngày lặp ${formatISODateVN(row.repeat_next_date)}. Đối chiếu chứng từ của kỳ này trước khi chi thêm.`,
  }));
}
