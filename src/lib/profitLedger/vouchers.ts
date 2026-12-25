// Phiếu chi theo sổ tổng (nguồn `profit.ledger_payout`, `profit.manager_salary`). Phiếu nguồn cũ (`profit.distribution`,
// `salary.manager`) KHÔNG thuộc nhóm này.

export const PROFIT_LEDGER_SOURCES = ['profit.ledger_payout', 'profit.manager_salary'] as const;
export type ProfitLedgerSource = (typeof PROFIT_LEDGER_SOURCES)[number];

/** Phiếu chi theo sổ tổng: máy chủ chặn sửa; muốn bỏ thì Huỷ có lý do. */
export function isProfitLedgerVoucher(systemSource: string | null | undefined): systemSource is ProfitLedgerSource {
  return systemSource === 'profit.ledger_payout' || systemSource === 'profit.manager_salary';
}
