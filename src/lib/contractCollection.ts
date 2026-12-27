export interface ContractDebt {
  contract_id: string;
  invoice_id: string;
  billing_month: string;
  total_amount: number;
  paid_amount: number;
  outstanding: number;
  deposit_remaining: number;
}

export type ContractPlan = [string, number, number, number][];
export type DebtByMonth = Pick<ContractDebt, 'billing_month' | 'outstanding' | 'deposit_remaining'>;

// Giữ thứ tự tháng, thời điểm lập và mã do máy chủ xếp.
// Không tự trừ nợ cũ lần nữa khi tờ khác đã nhận gánh khoản đó.
export const dueOn = (row: ContractDebt) => row.outstanding;
export const totalDue = (rows: readonly DebtByMonth[]) =>
  rows.reduce((sum, row) => sum + row.outstanding, 0);
export const depositDue = (rows: readonly DebtByMonth[]) =>
  rows.reduce((sum, row) => sum + row.deposit_remaining, 0);

export function contractSnapshot(rows: readonly ContractDebt[]): ContractPlan {
  return rows.map(row => [row.invoice_id, row.total_amount, row.paid_amount, row.outstanding]);
}

export function allocateContractDebt(rows: readonly ContractDebt[], amount: number) {
  let available = Math.max(0, Math.round(amount * 100));
  return rows.map(row => {
    const due = Math.round(dueOn(row) * 100);
    const applied = Math.min(due, available);
    available -= applied;
    return { ...row, applied: applied / 100, remaining: (due - applied) / 100 };
  });
}

export function contractTender(rows?: readonly ContractDebt[], confirmed = false) {
  if (!rows) return {};
  if (!rows.length) throw new Error('Hợp đồng đã hết nợ. Tải lại trang để kiểm tra.');
  return { contract_plan: contractSnapshot(rows), ...(confirmed ? { duplicate_confirmed: true } : {}) };
}

export function canRoundContract(rows: readonly ContractDebt[], applied: number) {
  const last = rows[rows.length - 1];
  return !!last && depositDue(rows) === 0 && applied > totalDue(rows) - last.outstanding;
}

export function previousMonths(rows: readonly ContractDebt[], month?: string | null) {
  return rows.filter(row => !!month && row.billing_month < month);
}

const vnd = (n: number) => n.toLocaleString('vi-VN') + ' đ';
export function debtNotice(rows: readonly DebtByMonth[]) {
  const byMonth = new Map<string, number>();
  for (const row of rows) byMonth.set(row.billing_month, (byMonth.get(row.billing_month) ?? 0) + row.outstanding);
  const months = [...byMonth].map(([month, amount]) => 'tháng ' + month.slice(5) + '/' + month.slice(0,4) + ' ' + vnd(amount)).join(', ');
  const dep = depositDue(rows);
  return 'Còn nợ các tháng trước ' + vnd(totalDue(rows)) + ' (' + months + ')' +
    (dep > 0 ? ', trong đó tiền cọc ' + vnd(dep) : '');
}

export function debtForInvoice(rows: readonly ContractDebt[] | undefined, id: string, status: string, fallback: number) {
  if (status === 'CANCELLED') return 0;
  if (!rows || fallback < 0 || !['APPROVED', 'PARTIAL_PAID', 'OVERDUE'].includes(status)) return fallback;
  return rows.find(row => row.invoice_id === id)?.outstanding ?? 0;
}

export function matchesIncoming(rows: readonly ContractDebt[] | undefined, id: string, single: number, amount: number) {
  // bank_rec_hints_v1 chỉ gợi ý theo số tiền của chính tờ đó.
  return amount > 0 && amount === single && (!rows || rows.find(row => row.invoice_id === id)?.outstanding === amount);
}
