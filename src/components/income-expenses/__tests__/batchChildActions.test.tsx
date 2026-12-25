// @vitest-environment jsdom
// Phiếu tổng (đợt nhiều toà): nút Chi cả đợt, Huỷ cả đợt, và phiếu con mở ra dùng đúng bộ thao tác của màn đang đặt hộp.
// Phiếu con không nằm trong trang danh sách nên hộp phải tự hỏi máy chủ nút của chúng (review chéo 30/10/2026).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncomeExpenseBatchSummary } from "@/hooks/useIncomeExpenses";
import type { VoucherActions } from "@/hooks/income-expenses/useVoucherActions";

const h = vi.hoisted(() => ({
  state: { data: null as unknown, isFetching: false, isFetchedAfterMount: true, isSuccess: true, refetch: () => {} },
  hoiNut: vi.fn(),
  nut: undefined as unknown,
  detailProps: [] as Array<Record<string, unknown>>,
  ghiProps(p: Record<string, unknown>) { if (p.voucher || p.voucherId) h.detailProps.push(p); return null; },
}));
vi.mock("@/hooks/useVoucherDetail", () => ({ useVoucherWithBatch: () => h.state }));
vi.mock("@/hooks/useIncomeExpenses", () => ({ useUpdateBatchAccount: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ data: false }) }));
vi.mock("@/hooks/useAccounts", () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/thu-chi/useThuChiNut", () => ({ useThuChiNut: (ids: readonly string[]) => { h.hoiNut(ids); return { data: h.nut }; } }));
vi.mock("@/components/ui/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/ui/storage-image", () => ({ StorageImage: () => null }));
vi.mock("../BatchAccountReasonDialog", () => ({ default: () => null }));
vi.mock("../IncomeExpenseDetailMobile", () => ({ default: h.ghiProps }));
vi.mock("../IncomeExpenseDetailDialog", () => ({ default: h.ghiProps }));

import { IncomeExpenseBatchDetailMobile } from "../IncomeExpenseBatchDetailMobile";
import { IncomeExpenseBatchDetailDialog } from "../IncomeExpenseBatchDetailDialog";

const con = (id: string, p: Record<string, unknown> = {}) => ({
  id, organization_id: "org1", code: `PC-${id}`, type: "EXPENSE", items: [], total_amount: 100, approval_status: "UNAPPROVED", posting_status: "UNPOSTED",
  account_id: "a", user_id: "nguoi-lap", building_name: null, voucher_date: "2026-10-01", ...p,
});
const batch = {
  id: "b1", name: "Đợt thử", type: "EXPENSE", total_amount: 200, voucher_count: 2, building_names: [],
  attachments: [], vouchers: [con("c1"), con("c2", { approval_status: "APPROVED", posting_status: "POSTED" })], has_approved: true, all_cancelled: false,
} as unknown as IncomeExpenseBatchSummary;
h.state.data = { batch };

const lenh = { pay: vi.fn(), edit: vi.fn(), cancel: vi.fn(), cancelBatch: vi.fn() };
const actions = lenh as unknown as VoucherActions;
const dong = vi.fn();

beforeEach(() => { for (const fn of [...Object.values(lenh), dong, h.hoiNut]) fn.mockReset(); h.nut = undefined; h.detailProps.length = 0; });
afterEach(cleanup);

describe.each([
  ["máy tính", () => <IncomeExpenseBatchDetailDialog open onOpenChange={(o) => { if (!o) dong(); }} batch={batch} actions={actions} />, () => screen.getAllByTitle("Xem chi tiết phiếu")[0]!],
  ["điện thoại", () => <IncomeExpenseBatchDetailMobile batch={batch} onClose={dong} actions={actions} />, () => document.querySelector(".bchild-main")!],
] as const)("hộp phiếu tổng trên %s", (_ten, ve, dongCon) => {
  it("hỏi máy chủ nút của mọi phiếu con; Chi cả đợt chỉ lấy phiếu còn Chưa chi", () => {
    render(ve());
    expect(h.hoiNut).toHaveBeenLastCalledWith(["c1", "c2"]);
    fireEvent.click(screen.getByRole("button", { name: "Chi 1 phiếu" }));
    expect(lenh.pay).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: "c1" })]);
  });

  it("Huỷ cả đợt đi theo mã đợt rồi đóng hộp", () => {
    render(ve());
    fireEvent.click(screen.getByRole("button", { name: /Huỷ cả đợt/ }));
    expect(lenh.cancelBatch).toHaveBeenCalledExactlyOnceWith("b1");
    expect(dong).toHaveBeenCalled();
  });

  it("mở phiếu con: đúng bộ thao tác của màn; Huỷ mở chồng lên phiếu tổng, Sửa thì đóng phiếu tổng", () => {
    render(ve());
    fireEvent.click(dongCon());
    const nhan = h.detailProps.at(-1)!.actions as VoucherActions;
    act(() => nhan.cancel(batch.vouchers[0]!));
    expect(lenh.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "c1" }));
    expect(dong).not.toHaveBeenCalled();
    act(() => nhan.edit(batch.vouchers[0]!));
    expect(lenh.edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "c1" }));
    expect(dong).toHaveBeenCalled();
  });
});
