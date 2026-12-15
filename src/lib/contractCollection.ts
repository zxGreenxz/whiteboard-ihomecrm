export interface ContractDebt {
  id: string;
  billing_month: string;
  invoice_number: string | null;
  total_amount: number;
  paid_amount: number;
  previous_debt?: number | null;
  previous_debt_sources?: unknown;
}

export const hasTransferredDebt = (row: Pick<ContractDebt, 'previous_debt' | 'previous_debt_sources'>) =>
  Number(row.previous_debt ?? 0) !== 0 ||
  (Array.isArray(row.previous_debt_sources) && row.previous_debt_sources.length > 0);

export const dueOn = (row: ContractDebt) => Math.max(0, row.total_amount - row.paid_amount);

// Giữ thứ tự billing_month, created_at, id từ máy chủ. Tiền thối và tiền giữ hộ đã tách trước khi chia.
export function allocateContractDebt(rows: ContractDebt[], amount: number) {
  let available = Math.max(0, Math.round(amount * 100));
  return rows.map(row => {
    const due = Math.round(dueOn(row) * 100);
    const applied = Math.min(due, available);
    available -= applied;
    return { ...row, due: due / 100, applied: applied / 100, remaining: (due - applied) / 100 };
  });
}

export function contractSnapshot(rows: ContractDebt[]): [string, number, number][] {
  return rows.map(row => [row.id, row.total_amount, row.paid_amount]);
}
