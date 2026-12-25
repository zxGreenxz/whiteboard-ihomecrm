// @vitest-environment jsdom
// Bộ lọc trang Thu chi: đường dẫn mở sẵn thẻ, giá trị của bản web cũ, và trả lại lựa chọn của người dùng khi rời trang.
import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVoucherFilters } from "../useVoucherFilters";
import { EMPTY_INCOME_EXPENSE_FILTERS } from "../types";

const KEY = "flt:thu:filters";
const luu = () => JSON.parse(sessionStorage.getItem(KEY) ?? "null");
function mo(url: string, daLuu?: object) {
  if (daLuu) sessionStorage.setItem(KEY, JSON.stringify(daLuu));
  const setPage = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;
  const view = renderHook(() => ({ loc: useVoucherFilters(KEY, setPage), url: useLocation().search }), { wrapper });
  return { ...view, setPage, filters: () => view.result.current.loc[0], set: (next: Parameters<typeof view.result.current.loc[1]>[0]) => act(() => view.result.current.loc[1](next)) };
}

afterEach(() => sessionStorage.clear());

describe("useVoucherFilters", () => {
  it("thông báo cũ (UNAPPROVED + PENDING) mở đúng thẻ Chưa chi, xoá tham số, rời trang trả lại lựa chọn cũ", () => {
    const daLuu = { ...EMPTY_INCOME_EXPENSE_FILTERS, type: "INCOME", account_id: "so-1", source_group: "Lương" };
    const view = mo("/income-expense?approval_status=UNAPPROVED&layer=PENDING&giu=1", daLuu);
    // Phiếu thu và sổ quỹ đang chọn ngược với Chưa chi nên bị gỡ; ô khác giữ nguyên.
    expect(view.filters()).toMatchObject({ approval_status: "CHUA_CHI", layer: "CASH", type: null, account_id: null, source_group: "Lương" });
    expect(view.result.current.url).toBe("?giu=1");
    expect(view.setPage).toHaveBeenCalledWith(1);
    view.unmount();
    expect(luu()).toEqual(daLuu);
  });

  it("mở theo sổ quỹ thì bỏ thẻ Chưa chi đang lưu (phiếu chưa chi chưa có sổ) và giữ sau khi rời trang", () => {
    const view = mo("/income-expense?account_id=so-2", { ...EMPTY_INCOME_EXPENSE_FILTERS, approval_status: "CHUA_CHI" });
    expect(view.filters()).toMatchObject({ approval_status: "ALL_ACTIVE", account_id: "so-2" });
    view.unmount();
    expect(luu().account_id).toBe("so-2");
  });

  it("lần đầu mở theo sổ quỹ lọc ngay từ lượt vẽ đầu", () => {
    const view = mo("/income-expense?account_id=so-3");
    expect(view.filters()).toEqual({ ...EMPTY_INCOME_EXPENSE_FILTERS, account_id: "so-3" });
  });

  it.each([
    ["UNAPPROVED", "PENDING", "CHUA_CHI"],
    ["APPROVED_UNPOSTED", "CASH", "CHUA_CHI"],
    ["CANCELLED", null, "DA_HUY"],
    ["POSTED", "CASH", "ALL_ACTIVE"],
  ])("bộ lọc của bản web cũ còn trong trình duyệt: %s + %s ⇒ %s", (approval_status, layer, mongDoi) => {
    const view = mo("/income-expense", { ...EMPTY_INCOME_EXPENSE_FILTERS, approval_status, layer });
    expect(view.filters().approval_status).toBe(mongDoi);
  });

  it("tham số lạ không đổi bộ lọc đang có", () => {
    const view = mo("/income-expense?approval_status=XYZ&layer=ABC", { ...EMPTY_INCOME_EXPENSE_FILTERS, approval_status: "DA_CHI" });
    expect(view.filters().approval_status).toBe("DA_CHI");
    expect(view.result.current.url).toBe("");
  });

  it("đổi bộ lọc thì về trang 1", () => {
    const view = mo("/income-expense");
    view.set({ ...EMPTY_INCOME_EXPENSE_FILTERS, type: "EXPENSE" });
    expect(view.filters().type).toBe("EXPENSE");
    expect(view.setPage).toHaveBeenLastCalledWith(1);
  });
});
