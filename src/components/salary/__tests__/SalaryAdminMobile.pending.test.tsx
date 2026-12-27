// @vitest-environment jsdom
// Điện thoại: trả lương một lần bấm Chi. Người đang có phiếu lương chưa chi thì phải Chi hoặc Huỷ phiếu đó trước, trả riêng
// lẫn trả hàng loạt (máy chủ không chặn phiếu lương thứ hai trong cùng kỳ).
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { salCalc, type SalManager } from "@/lib/managerSalary";
import type { PendingPayout } from "@/hooks/useSalaryFund";

const h = vi.hoisted(() => ({ chi: vi.fn(), huy: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useMyDay", async (original) => ({
  ...(await original<typeof import("@/hooks/useMyDay")>()),
  usePendingLeaveRequests: () => ({ data: [], isError: false, isLoading: false }),
  useApproveLeave: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/income-expenses/deferredPostingEvidence", () => ({
  useDeferredPostingEvidence: () => ({ readyCount: 1, pendingUploads: [], ensureReady: async () => null, sendUrls: (send: (urls: string[]) => unknown) => send(["kho/anh.jpg"]) }),
}));
vi.mock("@/components/thu-chi/AnhChungTu", () => ({ AnhChungTu: () => null }));
vi.mock("@/components/thu-chi/useHopPhieu", () => ({ useHopPhieu: () => ({ chi: h.chi, huy: h.huy, hop: null }) }));
vi.mock("@/hooks/thu-chi/useThuChiNut", () => ({
  useThuChiNut: (ids: string[]) => ({
    data: Object.fromEntries(ids.map((id) => [id, { voucherId: id, state: "CHUA_CHI", pay: { allowed: true, reason: null }, undo: { allowed: false, reason: null }, cancel: { allowed: true, reason: null } }])),
    isError: false, isFetching: false, refetch: vi.fn(),
  }),
}));
vi.mock("../SalaryConfig", () => ({ default: () => null }));
import SalaryAdminMobile from "../SalaryAdminMobile";

beforeAll(() => { window.scrollTo = () => undefined; });
afterEach(() => { cleanup(); h.chi.mockClear(); h.huy.mockClear(); });

function manager(id: string, short: string): SalManager {
  const m: SalManager = {
    id, name: `Nhân viên ${short}`, short, alias: "", role: "Quản lý", initials: short, tone: "primary", workdays: 20,
    base: 5_000_000, roomRent: 0, incomeGoal: 0, bonusAuto: [], adjustments: [], investment: 0, investmentBy: [], investmentLocked: true,
    commission: 0, commissionItems: [], commissionFlagged: [], advance: 0, advanceItems: [], roomRentItems: [], roomRentInvoice: null,
    paid: 0, stats: { jobs: 0, repairs: 0, afterHour: 0, workdays: 20, streak: 0 }, trend: [], status: "DRAFT",
    salaryMonthlyId: null, ledger: [],
  };
  m.calc = salCalc(m);
  return m;
}
const an = manager("s1", "An"), binh = manager("s2", "Bình");
const unspentOf = (staffId: string): PendingPayout => ({ staffId, voucherId: `v-${staffId}`, organizationId: "org-1", amount: 5_000_000, voucherDate: "2026-12-05" });

function view(pending: PendingPayout[], person?: string, options?: { canLockOnPay?: boolean; onUnlockStaff?: (m: SalManager) => void }) {
  const onPay = vi.fn(async (_payment: object) => undefined), onPayMany = vi.fn(async (_payment: object) => undefined);
  const screenOf = (unspent: PendingPayout[], people = [an, binh], refreshing = false) => (
    <MemoryRouter>
      <SalaryAdminMobile person={person} managers={people} refreshing={refreshing} period={{ label: "Tháng 11", year: 2026 }} loading={false} locked={false}
        accounts={[{ id: "acc", name: "Sổ A" }]} pending={unspent} canLock canPay canManageSalary={false}
        {...options}
        onSaveAdjustment={() => {}} onRemoveAdjustment={() => {}} onPay={onPay} onPayMany={onPayMany}
        onLock={() => {}} onUnlock={() => {}} onPrevMonth={() => {}} onNextMonth={() => {}} onRecompute={() => {}} />
    </MemoryRouter>
  );
  const { rerender } = render(screenOf(pending));
  return { onPay, onPayMany, change: (...next: Parameters<typeof screenOf>) => rerender(screenOf(...next)) };
}
const openPerson = (short: string) => fireEvent.click(screen.getAllByText(short)[0]);
const paid = (m: SalManager, amount = 5_000_000): SalManager => { const next = { ...m, paid: amount }; next.calc = salCalc(next); return next; };
/** Nút Chi của tấm trả lương luôn đứng sau nút Chi của phiếu chưa chi (nếu có). */
const spend = () => screen.getAllByRole("button", { name: "Chi" }).at(-1)!;
const payOne = () => screen.queryByRole("button", { name: "Trả lương" });
const openBatch = () => fireEvent.click(screen.getByRole("button", { name: "Trả lương hàng loạt" }));

it("kỳ đã qua có Trả và chốt ở cả hai hộp chi, người đã chốt chỉ còn Chi", () => {
  const { change } = view([], undefined, { canLockOnPay: true });
  openBatch();
  expect(screen.getByRole("button", { name: "Trả và chốt" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  openPerson("An");
  fireEvent.click(payOne()!);
  expect(screen.getByRole("button", { name: "Trả và chốt" })).toBeTruthy();
  change([], [{ ...an, status: "LOCKED" }, binh]);
  expect(screen.queryByRole("button", { name: "Trả và chốt" })).toBeNull();
  expect(spend()).toBeTruthy();
});

it("màn người đã chốt không mở thưởng trừ dù kỳ còn người nháp, chỉ mở khoá người đang xem", () => {
  const onUnlockStaff = vi.fn();
  const { change } = view([], "s1", { onUnlockStaff });
  change([], [{ ...an, status: "LOCKED", paid: 2_000_000 }, binh]);
  expect(screen.getByText("Đã chốt")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Thưởng / trừ" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Mở khoá người này" }));
  expect(onUnlockStaff).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", paid: 2_000_000 }));
});

it("trả hàng loạt: chi một lần cho mọi người, bỏ qua người đang có phiếu chưa chi và nói rõ đã bỏ qua", async () => {
  const { onPayMany } = view([unspentOf("s1")]);
  openBatch();
  expect(document.body.textContent).toContain("Bỏ qua 1 người đang có phiếu lương chưa chi.");
  fireEvent.click(spend());
  await waitFor(() => expect(onPayMany).toHaveBeenCalled());
  expect(onPayMany).toHaveBeenCalledWith({
    cashbookId: "acc", paidOn: expect.any(String), note: "Lương Tháng 11/2026", attachmentUrls: ["kho/anh.jpg"],
    rows: [{ staffId: "s2", staffName: "Nhân viên Bình", amount: 5_000_000 }],
  });
});

it("mọi người đều có phiếu chưa chi: không nói đã trả đủ, nút Chi khoá", () => {
  view([unspentOf("s1"), unspentOf("s2")]);
  openBatch();
  expect(document.body.textContent).not.toContain("Tất cả đã được trả đủ.");
  expect(document.body.textContent).toContain("Bỏ qua 2 người");
  expect(spend().hasAttribute("disabled")).toBe(true);
});

it("trả riêng: người có phiếu chưa chi thì bấm Chi / Huỷ phiếu đó ngay tại đây, người khác vẫn trả được", () => {
  view([unspentOf("s1")]);
  openPerson("An");
  expect(document.body.textContent).toContain("Phiếu lương 5.000.000₫ chưa chi.");
  expect(payOne()).toBeNull();
  fireEvent.click(spend());
  expect(h.chi).toHaveBeenCalledWith({ id: "v-s1", organizationId: "org-1" });
  fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
  expect(h.huy).toHaveBeenCalledWith({ id: "v-s1", organizationId: "org-1" });
  cleanup();
  view([]);
  openPerson("An");
  expect(document.body.textContent).not.toContain("chưa chi.");
  expect(payOne()).toBeTruthy();
});

it("trả lương một người: một lần bấm Chi, xong thì đóng tấm", async () => {
  const { onPay } = view([]);
  openPerson("An");
  fireEvent.click(payOne()!);
  fireEvent.click(spend());
  await waitFor(() => expect(onPay).toHaveBeenCalledTimes(1));
  expect(onPay).toHaveBeenCalledWith({
    cashbookId: "acc", paidOn: expect.any(String), note: "Lương Tháng 11/2026", attachmentUrls: ["kho/anh.jpg"],
    staffId: "s1", staffName: "Nhân viên An", amount: 5_000_000,
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Chi" })).toBeNull());
});

it("hộp của một người đang mở, phiếu được chi ở máy khác: hết tiền phải trả nên không hiện lại nút Trả lương", () => {
  const { change } = view([unspentOf("s1")]);
  openPerson("An");
  expect(payOne()).toBeNull();
  change([], [paid(an), binh]);
  expect(payOne()).toBeNull();
});

it("hộp Trả lương đang mở mà người đó có phiếu chưa chi: khoá nút và nói rõ vì sao", () => {
  const { onPay, change } = view([]);
  openPerson("An");
  fireEvent.click(payOne()!);
  expect(spend().hasAttribute("disabled")).toBe(false);
  change([unspentOf("s1")]);
  expect(spend().hasAttribute("disabled")).toBe(true);
  expect(document.body.textContent).toContain("Phiếu lương 5.000.000₫ chưa chi.");
  fireEvent.click(spend());
  expect(onPay).not.toHaveBeenCalled();
});

it("hộp Trả lương đang mở: bảng lương đang tải lại, hoặc đã trả đủ, thì nút khoá", () => {
  const { change } = view([]);
  openPerson("An");
  fireEvent.click(payOne()!);
  change([], [an, binh], true);
  expect(spend().hasAttribute("disabled")).toBe(true);
  change([], [an, binh]);
  expect(spend().hasAttribute("disabled")).toBe(false);
  change([], [paid(an), binh]);
  expect(spend().hasAttribute("disabled")).toBe(true);
});

it("hộp Trả lương mở lúc bảng còn số cũ, máy khác đã trả một phần: ô tiền đi theo số còn nhận; đã gõ thì giữ số đã gõ", async () => {
  const { onPay, change } = view([]);
  openPerson("An");
  fireEvent.click(payOne()!);
  const amount = () => screen.getByLabelText("Số tiền chi lần này") as HTMLInputElement;
  expect(amount().value).toBe("5.000.000");
  change([], [paid(an, 2_000_000), binh]);
  expect(amount().value).toBe("3.000.000");
  fireEvent.change(amount(), { target: { value: "1000000" } });
  change([], [paid(an, 2_500_000), binh]);
  expect(amount().value).toBe("1.000.000");
  fireEvent.click(spend());
  await waitFor(() => expect(onPay).toHaveBeenCalledTimes(1));
  expect(onPay.mock.calls[0][0]).toMatchObject({ staffId: "s1", amount: 1_000_000 });
});

it("gõ quá số còn nhận thì báo, không chi", async () => {
  const { onPay } = view([]);
  openPerson("An");
  fireEvent.click(payOne()!);
  fireEvent.change(screen.getByLabelText("Số tiền chi lần này"), { target: { value: "5000001" } });
  fireEvent.click(spend());
  await screen.findByText("Chỉ còn nhận 5.000.000₫.");
  expect(onPay).not.toHaveBeenCalled();
});

it("trả hàng loạt: bảng lương đang tải lại thì nút khoá, tải xong mới bấm được", () => {
  const { change } = view([]);
  openBatch();
  change([], [an, binh], true);
  expect(spend().hasAttribute("disabled")).toBe(true);
  change([], [an, binh]);
  expect(spend().hasAttribute("disabled")).toBe(false);
});

it("mở từ một người trên Bảng chính: hiện luôn bảng lương người đó, đóng rồi thì tải lại không bật lên nữa", () => {
  const { change } = view([], "s2");
  const slip = screen.getByText("Lương tháng").closest(".inset-0")!;
  expect([slip.textContent?.includes("Bình"), slip.textContent?.includes("An ·")]).toEqual([true, false]);
  fireEvent.click(slip);
  expect(payOne()).toBeNull();
  change([], [an, binh]);
  expect(payOne()).toBeNull();
});
