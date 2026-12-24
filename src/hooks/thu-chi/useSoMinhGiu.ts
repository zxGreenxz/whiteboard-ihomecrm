import { useMemo } from 'react';
import { useCustodianCashbooksV2 } from '@/hooks/income-expenses/financeV2Mutations';
import { useAccounts } from '@/hooks/useAccounts';
import { expenseCashbooksForOrg } from '@/lib/quickEntry/cashbook';

/**
 * Sổ quỹ mà người đang đăng nhập GIỮ trong một công ty (bỏ sổ ảo): nguồn cho ô «Chi từ sổ» trên các màn ngoài trang Thu chi.
 * Chỉ người giữ sổ mới chi được, nên không bày sổ của người khác. Chưa biết công ty thì chưa có sổ nào.
 */
export function useSoMinhGiu(organizationId: string | null | undefined, enabled = true) {
  const bat = enabled && !!organizationId;
  const giu = useCustodianCashbooksV2(bat);
  const tatCa = useAccounts({ enabled: bat });
  const so = useMemo(
    () => (bat ? expenseCashbooksForOrg(giu.data ?? [], tatCa.data, organizationId ?? null) : []),
    [bat, giu.data, tatCa.data, organizationId],
  );
  /** Hai lượt đọc phía sau, cho màn hiện chờ tải hoặc lỗi. */
  return { so, truyVan: [giu, tatCa] };
}
