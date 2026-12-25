// Các phiếu đang tick ở danh sách Thu chi để Chi một lần. Lật trang vẫn giữ; đổi bộ lọc, ô tìm hay thẻ thì bỏ chọn, để không
// ai chi nhầm phiếu mình không còn nhìn thấy.
import { useCallback, useMemo, useState } from "react";
import type { IncomeExpenseWithRelations } from "@/hooks/income-expenses/types";
import { themVaoLuotChi } from "@/lib/thuChi/nutPhieu";

type Phieu = IncomeExpenseWithRelations;
const TRONG: readonly Phieu[] = [];

/** `scope`: chữ ký của bộ lọc đang xem. `vouchers`: trang đang hiện, để số tiền của phiếu đã chọn luôn theo bản mới nhất. */
export function useVoucherSelection(scope: string, vouchers: readonly Phieu[]) {
  const [state, setState] = useState<{ scope: string; rows: readonly Phieu[] }>({ scope, rows: TRONG });
  const rows = state.scope === scope ? state.rows : TRONG;
  const selected = useMemo(() => rows.map((row) => vouchers.find((v) => v.id === row.id) ?? row), [rows, vouchers]);

  const toggle = useCallback((them: readonly Phieu[], checked: boolean) => {
    setState((cur) => {
      const dang = cur.scope === scope ? cur.rows : TRONG;
      return { scope, rows: checked ? themVaoLuotChi(dang, them) : dang.filter((row) => !them.some((v) => v.id === row.id)) };
    });
  }, [scope]);
  const clear = useCallback(() => setState({ scope, rows: TRONG }), [scope]);

  return { selected, toggle, clear };
}

export type VoucherSelection = ReturnType<typeof useVoucherSelection>;
