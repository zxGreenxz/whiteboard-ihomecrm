import type { ContractExitCase } from '@/lib/contractExitCases';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import { fullMoney } from './format';
import { roomCount } from './metrics';
import type { InvoiceFact } from './types';

const labels = {
  monthly: 'Hoá đơn tháng · Hợp đồng còn hiệu lực',
  pending: 'Đã trả phòng · Chờ quyết toán',
  settled: 'Còn nợ sau thanh lý',
  forfeit: 'Còn nợ sau bỏ cọc',
  unknown: 'Chưa rõ tình trạng hợp đồng',
};
type Case = keyof typeof labels;
export type ExitEvidence = Pick<ContractExitCase, 'contract_id' | 'building_id' | 'room_at_handover_id'
  | 'organization_id' | 'current_kind' | 'state' | 'settlement_result'>;

export function needsExit(invoice: InvoiceFact, perms: PermsLike) {
  return !!invoice.contractId && !!invoice.roomId && canUse(perms, 'contracts', 'view', invoice.buildingId)
    && (invoice.contractStatus === 'TERMINATED' || invoice.invoiceKind === 'SETTLEMENT');
}

function classify(invoice: InvoiceFact, exit: ExitEvidence | undefined, perms: PermsLike): Case {
  if (!invoice.contractId || !invoice.roomId || !canUse(perms, 'contracts', 'view', invoice.buildingId)) return 'unknown';
  if (invoice.contractStatus === 'ACTIVE' || invoice.contractStatus === 'EXTENDED') {
    return invoice.invoiceKind === 'MONTHLY' ? 'monthly' : 'unknown';
  }
  if (exit?.state === 'PENDING') return 'pending';
  if (exit?.state === 'FINALIZED') return exit.current_kind === 'FORFEIT' ? 'forfeit' : 'settled';
  return 'unknown';
}

function documentKind(invoice: InvoiceFact, exit: ExitEvidence | undefined, perms: PermsLike) {
  if (invoice.invoiceKind === 'MONTHLY') return 'Hoá đơn tháng';
  if (invoice.invoiceKind !== 'SETTLEMENT') return 'Hoá đơn';
  const result = exit?.settlement_result;
  if (exit?.state === 'FINALIZED' && exit.current_kind === 'FORFEIT' && canUse(perms, 'contracts', 'edit', invoice.buildingId)
    && result && typeof result === 'object' && !Array.isArray(result)) {
    const termination = result.termination;
    if (termination && typeof termination === 'object' && !Array.isArray(termination)
      && termination.extra_invoice_id === invoice.id) return 'Thu thêm';
  }
  return 'Hoá đơn quyết toán';
}

/** Phần đã ghi nhận không nhất thiết là tiền khách đưa. Không phân bổ tiền trả dở cho từng phí. */
export function paymentLabel(invoice: InvoiceFact) {
  if (invoice.status !== 'partial') return 'Chưa thanh toán';
  const offset = invoice.payments.reduce((n, p) => n + (p.method === 'CT' ? p.amount : 0), 0);
  if (offset > 0 && offset === invoice.paid) return `Đã cấn trừ ${fullMoney(offset)}`;
  if (offset > 0) return `Một phần · có cấn trừ ${fullMoney(offset)}`;
  return invoice.paid > 0 ? `Đã trả một phần · ${fullMoney(invoice.paid)}` : 'Đã trả một phần';
}

export interface DebtItem {
  invoice: InvoiceFact;
  kind: string;
}

export function unpaidGroups(invoices: readonly InvoiceFact[], org: string, perms: PermsLike, exits: readonly ExitEvidence[]) {
  const byContract = new Map(exits.filter((e) => e.organization_id === org).map((e) => [e.contract_id, e]));
  const buckets = new Map<Case, DebtItem[]>();
  for (const invoice of invoices) {
    const match = byContract.get(invoice.contractId);
    const exit = match && needsExit(invoice, perms) && match.building_id === invoice.buildingId
      && match.room_at_handover_id === invoice.roomId ? match : undefined;
    const key = classify(invoice, exit, perms);
    const items = buckets.get(key) ?? [];
    items.push({ invoice, kind: documentKind(invoice, key === 'unknown' ? undefined : exit, perms) });
    buckets.set(key, items);
  }
  return (Object.keys(labels) as Case[]).flatMap((id) => {
    const items = buckets.get(id);
    if (!items) return [];
    items.sort((a, b) => b.invoice.remaining - a.invoice.remaining || a.invoice.id.localeCompare(b.invoice.id));
    return [{
      id, title: labels[id], items, rooms: roomCount(items.map(({ invoice }) => invoice)),
      amount: items.reduce((n, { invoice }) => n + invoice.remaining, 0),
    }];
  });
}
