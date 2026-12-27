// Bộ lọc của trang Thu chi, chung cho bản máy tính và bản điện thoại: giữ qua F5, nhận đường dẫn mở sẵn bộ lọc (Sổ quỹ,
// thông báo, Bảng chính), và đổi giá trị trạng thái của bản web cũ sang trạng thái đang dùng.
//  ?account_id=<uuid>          lọc theo sổ quỹ
//  ?approval_status=CHUA_CHI   mở thẻ trạng thái (thông báo cũ gửi UNAPPROVED kèm layer=PENDING)

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { usePersistedState } from "@/hooks/usePersistedState";
import { IE_APPROVAL_STATUS_PARAM_VALUES, IE_LAYER_PARAM_VALUES } from "@/lib/notificationRoutes";
import { chuanHoaBoLoc, chuanHoaTrangThai, suaBoLoc } from "@/lib/thuChi/boLoc";
import { EMPTY_INCOME_EXPENSE_FILTERS, type IncomeExpenseFilters } from "./types";

const giaTri = (value: string | null, hopLe: ReadonlySet<string>) => (value && hopLe.has(value) ? value : null);

export function useVoucherFilters(storageKey: string, setPage: (page: number) => void) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [saved, setSaved] = usePersistedState<IncomeExpenseFilters>(storageKey, () => ({
    ...EMPTY_INCOME_EXPENSE_FILTERS,
    account_id: searchParams.get("account_id"),
  }));
  const filters = useMemo(() => chuanHoaBoLoc(saved), [saved]);
  const setFilters = useCallback((next: IncomeExpenseFilters) => {
    setSaved(next);
    setPage(1);
  }, [setSaved, setPage]);

  // Đường dẫn mở thẻ trạng thái là ghi đè lựa chọn của người dùng: chụp chuỗi đang lưu, trả lại khi rời trang.
  const truocLink = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const accountId = searchParams.get("account_id");
    const thoStatus = searchParams.get("approval_status");
    const thoLayer = searchParams.get("layer");
    if (!accountId && !thoStatus && !thoLayer) return;

    const status = giaTri(thoStatus, IE_APPROVAL_STATUS_PARAM_VALUES);
    const layer = giaTri(thoLayer, IE_LAYER_PARAM_VALUES);
    const moThe = status !== null || layer !== null;
    if (moThe && truocLink.current === undefined) {
      try {
        truocLink.current = sessionStorage.getItem(storageKey);
      } catch {
        truocLink.current = null;
      }
    }
    setSaved((f) => suaBoLoc(chuanHoaBoLoc(f), {
      ...(accountId ? { account_id: accountId } : null),
      ...(moThe ? chuanHoaTrangThai(status, layer) : null),
    }));
    setPage(1);

    // Xoá tham số để URL sạch; bấm lại cùng thông báo lúc đang ở sẵn trang này vẫn mở lại đúng thẻ.
    const next = new URLSearchParams(searchParams);
    for (const name of ["account_id", "approval_status", "layer"]) next.delete(name);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSaved, setSearchParams, setPage, storageKey]);

  // Ghi thẳng sessionStorage: lúc rời trang không còn effect nào của usePersistedState chạy.
  useEffect(() => () => {
    const cu = truocLink.current;
    if (cu === undefined) return;
    try {
      if (cu === null) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, cu);
    } catch {
      // Trình duyệt chặn lưu: chỉ mất phần khôi phục bộ lọc.
    }
  }, [storageKey]);

  return [filters, setFilters] as const;
}
