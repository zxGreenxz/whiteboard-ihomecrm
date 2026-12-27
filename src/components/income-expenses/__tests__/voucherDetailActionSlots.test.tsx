// @vitest-environment jsdom
// Hộp chi tiết máy tính và tấm chi tiết điện thoại: đủ nút như nhau (chủ chốt 28/10/2026 "đừng để phân mảnh mất sự thống
// nhất"). Chi, Hoàn tác, Huỷ theo câu trả lời của máy chủ; các nút còn lại theo src/lib/voucherActionRules.ts.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";

const detail = vi.hoisted(() => ({
  data: null as unknown, error: null, isFetching: false, isFetchedAfterMount: true, isSuccess: true,
  isPlaceholderData: false, isPaused: false, refetch: () => {},
}));
const env = vi.hoisted(() => ({ perms: {} as Record<string, unknown>, isAdmin: false, nut: undefined as unknown, nutHong: false, hoiLai: vi.fn() }));
// Không bắn request thật: mọi chuỗi truy vấn trả { data: null, error: null }.
vi.mock("@/integrations/supabase/client", () => {
  const ketQua = Promise.resolve({ data: null, error: null });
  const chuoi: unknown = new Proxy(function () {}, {
    get: (_t, p) => (p === "then" ? ketQua.then.bind(ketQua) : chuoi),
    apply: () => chuoi,
  });
  return { supabase: chuoi };
});
vi.mock("@/hooks/income-expenses/detailRead", () => ({ useIncomeExpenseDetail: () => detail }));
vi.mock("@/hooks/useIncomeExpenses", () => ({ useIncomeExpenseHistory: () => ({ data: [] }) }));
vi.mock("@/hooks/useIsAdmin", () => ({
  useIsAdmin: () => ({ data: env.isAdmin }), useIsSuperAdmin: () => ({ data: env.isAdmin }),
}));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: env.perms }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "u-xem" } }) }));
vi.mock("@/hooks/useAccounts", () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useIsCompanyOwner", () => ({ useIsCompanyOwner: () => ({ data: false }) }));
vi.mock("@/hooks/useReservationSettlement", () => ({
  useReservationSettlementForVoucher: () => ({ data: null, error: null, isSuccess: true, isLoading: false }),
}));
vi.mock("@/hooks/thu-chi/useThuChiNut", () => ({
  useThuChiNut: () => ({ data: env.nut ? { v: env.nut } : undefined, isError: env.nutHong, refetch: env.hoiLai }),
}));
vi.mock("@/components/income-expenses/PayViaBankAppSheet", () => ({ default: () => null, PayViaBankAppSheet: () => null }));
vi.mock("@/components/ui/storage-image", () => ({ StorageImage: ({ alt }: { alt: string }) => <span>{alt}</span> }));
vi.mock("@/components/deposits/ReservationSettlementDialog", () => ({ ReservationSettlementDialog: () => null }));
vi.mock("@/components/income-expenses/QlManagerSelect", () => ({ QlManagerSelect: () => null }));

import IncomeExpenseDetailMobile from "../IncomeExpenseDetailMobile";
import { IncomeExpenseDetailDialog } from "../IncomeExpenseDetailDialog";
import type { VoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import type { ThuChiNut } from "@/lib/thuChi/hopDong";

const scoped = (...actions: string[]) => ({
  income_expenses: Object.fromEntries(actions.map((a) => [a, { org_wide: false, building_ids: ["b1"] }])),
});
const phieu = (p: Record<string, unknown> = {}) => ({
  id: "v", type: "EXPENSE", code: "PC-TEST", name: "Phiếu thử", total_amount: 100, user_id: "u-lap",
  approval_status: "UNAPPROVED", posting_status: "UNPOSTED", attachments: [], items: [], contract_id: null,
  invoice_id: null, system_source: null, building_id: "b1", organization_id: "o1", repeat_cycle: "NONE",
  repeat_parent_id: null, verified_at: null, detail_read: { complete: true, expected_item_count: 0 }, ...p,
});
function wrap(node: ReactNode) {
  return <QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>;
}
const nut = (state: ThuChiNut["state"], p: { pay?: Partial<ThuChiNut["pay"]>; undo?: Partial<ThuChiNut["undo"]>; cancel?: Partial<ThuChiNut["cancel"]>; edit?: Partial<ThuChiNut["edit"]>; warnings?: ThuChiNut["warnings"] } = {}): ThuChiNut => ({
  voucherId: "v", state,
  pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: false, ...p.pay },
  undo: { allowed: true, reason: null, ...p.undo },
  cancel: { allowed: true, reason: null, mode: "THUONG", effects: [], ...p.cancel },
  ...(p.edit && { edit: { allowed: true, reason: null, locked: {}, needReason: false, postedOn: "2026-12-01", cashbookId: "a1", ...p.edit } }),
  warnings: p.warnings ?? [],
});
const LENH = ["pay", "undo", "cancel", "edit", "quickEdit", "restore", "copy", "verify", "history", "stopRecurring"] as const;
const boLenh = () => Object.fromEntries(LENH.map((k) => [k, vi.fn()])) as Record<(typeof LENH)[number], ReturnType<typeof vi.fn>>;
const laBo = (a: ReturnType<typeof boLenh>) => a as unknown as VoucherActions;

/** Hai khổ màn hình, cùng một phiếu. Tên các nút đang hiện đọc theo chữ trên nút hoặc nhãn đọc màn hình. */
const KHO = [
  ["máy tính", (a?: ReturnType<typeof boLenh>, dong = () => {}) =>
    wrap(<IncomeExpenseDetailDialog open voucher={null} voucherId="v" onOpenChange={dong} actions={a && laBo(a)} />)],
  ["điện thoại", (a?: ReturnType<typeof boLenh>, dong = () => {}) =>
    wrap(<IncomeExpenseDetailMobile voucherId="v" onClose={dong} actions={a && laBo(a)} />)],
] as const;
const nutTheo = (ten: RegExp) => Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
  .find((b) => [b.textContent, b.getAttribute("aria-label"), b.title].some((chu) => chu && ten.test(chu.trim())));
const bam = (ten: RegExp) => { const b = nutTheo(ten); expect(b, String(ten)).toBeTruthy(); fireEvent.click(b!); };

beforeEach(() => { env.perms = {}; env.isAdmin = false; env.nut = nut("CHUA_CHI"); env.nutHong = false; env.hoiLai.mockReset(); });
afterEach(cleanup);

describe.each(KHO)("hộp chi tiết trên %s", (_kho, ve) => {
  it.each([null, "payroll.salary", "contract.commission", "termination.refund", "profit.ledger_payout", "profit.manager_salary"])(
    "nguồn %s: Chưa chi có Chi và Huỷ, bấm là mở hộp của trang này với đúng phiếu", (system_source) => {
      detail.data = phieu({ system_source });
      const a = boLenh();
      const dong = vi.fn();
      render(ve(a, dong));
      expect(nutTheo(/^Hoàn tác$/)).toBeUndefined();
      expect(screen.queryByRole("link", { name: /Chờ duyệt/ })).toBeNull();
      expect(nutTheo(/^(Duyệt|Huỷ duyệt|Mở lại)/)).toBeUndefined();
      bam(/^Chi$/);
      expect(a.pay).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: "v", system_source })]);
      expect(dong).toHaveBeenCalled();
      cleanup();
      render(ve(a));
      bam(/^Huỷ$/);
      expect(a.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "v", system_source }));
    });

  it("Đã chi có Hoàn tác và Huỷ, không còn Chi", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED" });
    env.nut = nut("DA_CHI");
    const a = boLenh();
    render(ve(a));
    expect(nutTheo(/^Chi$/)).toBeUndefined();
    bam(/^Hoàn tác$/);
    expect(a.undo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "v" }));
  });

  it("máy chủ chặn: nút mờ và lý do in ngay dưới hàng nút (điện thoại không có chữ nổi)", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED" });
    const chan = { allowed: false, reason: "Sổ quỹ đã chốt tới 30/11." };
    env.nut = nut("DA_CHI", { undo: chan, cancel: chan });
    render(ve(boLenh()));
    expect(nutTheo(/^Hoàn tác$/)?.disabled).toBe(true);
    expect(nutTheo(/^Huỷ$/)?.disabled).toBe(true);
    expect(screen.getByText("Chưa hoàn tác, huỷ được: Sổ quỹ đã chốt tới 30/11.")).toBeTruthy();
  });

  it("Đã chi mà máy chủ cho sửa: nút Sửa mở biểu mẫu với đúng phiếu, dù người xem không có quyền sửa nháp", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED" });
    env.nut = nut("DA_CHI", { edit: {} });
    const a = boLenh();
    const dong = vi.fn();
    render(ve(a, dong));
    bam(/^Sửa phiếu$/);
    expect(a.edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "v" }));
    expect(dong).toHaveBeenCalled();
  });

  it("Đã chi mà máy chủ không cho sửa: nút Sửa mờ, lý do in dưới hàng nút, trùng lý do với Hoàn tác thì nói một lần", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED" });
    env.nut = nut("DA_CHI", { undo: { allowed: false, reason: "Chỉ người giữ sổ mới hoàn tác được." }, edit: { allowed: false, reason: "Chỉ người giữ sổ mới sửa được." } });
    render(ve(boLenh()));
    expect(nutTheo(/^Sửa: Chỉ người giữ sổ mới sửa được\.$/)?.disabled).toBe(true);
    expect(screen.getByText("Chưa hoàn tác, sửa được: Chỉ người giữ sổ mới hoàn tác được.")).toBeTruthy();
  });

  it("cảnh báo vượt mức hiện trên phiếu", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED" });
    env.nut = nut("DA_CHI", { warnings: [{ code: "VUOT_MUC", text: "Vượt mức 1.000.000 đ của hạng mục Sửa chữa.", at: null }] });
    render(ve(boLenh()));
    expect(screen.getByText(/Vượt mức 1\.000\.000 đ của hạng mục Sửa chữa\./)).toBeTruthy();
  });

  it("chưa hỏi được máy chủ: không bày nút tiền, có Thử lại", () => {
    detail.data = phieu();
    env.nut = undefined;
    env.nutHong = true;
    render(ve(boLenh()));
    expect(nutTheo(/^(Chi|Huỷ|Hoàn tác)$/)).toBeUndefined();
    bam(/^Thử lại$/);
    expect(env.hoiLai).toHaveBeenCalledTimes(1);
  });

  it("màn không đưa bộ thao tác: chỉ để xem, chỉ còn In", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED", repeat_cycle: "MONTH" });
    env.nut = nut("DA_CHI");
    env.perms = scoped("edit");
    env.isAdmin = true;
    render(ve());
    expect(nutTheo(/^(Chi|Hoàn tác|Huỷ|Khôi phục|Tạo bản sao|Xem lịch sử|Dừng lặp|Đánh dấu)/)).toBeUndefined();
    expect(nutTheo(/^In/)).toBeTruthy();
  });

  it("Đánh dấu đã kiểm, Lịch sử, Dừng lặp (phiếu gốc đang lặp + quyền sửa ở toà)", () => {
    detail.data = phieu({ approval_status: "APPROVED", posting_status: "POSTED", repeat_cycle: "MONTH" });
    env.nut = nut("DA_CHI");
    env.perms = scoped("edit");
    const a = boLenh();
    render(ve(a));
    bam(/^Đánh dấu đã kiểm tra/);
    bam(/^Xem lịch sử phiếu/);
    bam(/^Dừng lặp lại/);
    expect(a.verify).toHaveBeenCalledWith(expect.objectContaining({ id: "v" }));
    expect(a.history).toHaveBeenCalledWith(expect.objectContaining({ id: "v" }));
    expect(a.stopRecurring).toHaveBeenCalledWith("v");
  });

  // Phiếu lập theo sổ tổng: máy chủ không cho sửa, khôi phục; muốn đổi thì huỷ rồi lập lại ở trang chia lợi nhuận.
  it("phiếu theo sổ tổng: không Sửa, không Khôi phục, không Tạo bản sao; phiếu thường đã huỷ thì có", () => {
    env.isAdmin = true;
    env.perms = scoped("edit");
    env.nut = nut("DA_HUY");
    detail.data = phieu({ system_source: "profit.ledger_payout", approval_status: "CANCELLED", posting_status: "REVERSED" });
    render(ve(boLenh()));
    expect(nutTheo(/^(Sửa|Khôi phục|Tạo bản sao|Chi$|Huỷ$|Hoàn tác)/)).toBeUndefined();
    cleanup();
    detail.data = phieu({ approval_status: "CANCELLED", posting_status: "REVERSED" });
    const a = boLenh();
    render(ve(a));
    bam(/^Khôi phục/);
    bam(/^Tạo bản sao/);
    expect(a.restore).toHaveBeenCalledWith(expect.objectContaining({ id: "v" }));
    expect(a.copy).toHaveBeenCalledWith(expect.objectContaining({ id: "v" }));
  });
});
