import type { Account } from "@/hooks/useAccounts";

export const NO_DEPOSIT_ACCOUNT = "Bạn chưa có sổ nhận tiền. Nhờ chủ gắn sổ.";

export function selectDepositAccounts(accounts: Account[], userId?: string | null): Account[] {
  const real = accounts.filter(account => !account.is_virtual && !account.stopped_at);
  // Giữ thứ tự tên trong từng nhóm. Form hợp đồng không truyền userId nên giữ nguyên thứ tự cũ.
  if (!userId) return real;
  return real.sort((a, b) => Number(b.user_id === userId) - Number(a.user_id === userId));
}

export function pickOwnDefaultDepositAccountId(accounts: Account[], userId?: string | null): string {
  if (!userId) return "";
  return selectDepositAccounts(accounts).find(account => account.user_id === userId && account.is_default)?.id ?? "";
}
