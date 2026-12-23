// @vitest-environment jsdom
// Điện thoại: người đang có phiếu chi lương chờ duyệt thì không lập được phiếu thứ hai, trả riêng lẫn trả hàng loạt.
// `paid` chỉ tăng khi duyệt nên "còn phải trả" vẫn đủ số cũ, và máy chủ không chặn phiếu thứ hai.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { salCalc, type SalManager } from "@/lib/managerSalary";
import type { PendingPayout } from "@/hooks/useSalaryFund";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useMyDay", async (original) => ({
  ...(await original<typeof import("@/hooks/useMyDay")>()),
  usePendingLeaveRequests: () => ({ data: [], isError: false, isLoading: false }),
  useApproveLeave: () => ({ mutate: vi.fn() }),
}));
vi.mock("../SalaryConfig", () => ({ default: () => null }));
import SalaryAdminMobile from "../SalaryAdminMobile";

beforeAll(() => { window.scrollTo = () => undefined; });
afterEach(cleanup);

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
const waitingFor = (staffId: string): PendingPayout => ({ staffId, voucherId: `v-${staffId}`, amount: 5_000_000, voucherDate: "2026-12-05" });

function view(pending: PendingPayout[]) {
  const onPayout = vi.fn(async () => undefined), onBulkPayout = vi.fn(async () => undefined);
  render(
    <MemoryRouter>
      <SalaryAdminMobile managers={[an, binh]} period={{ label: "Tháng 11", year: 2026 }} loading={false} locked={false}
        accounts={[{ id: "acc", name: "Sổ A" }]} pending={pending} canLock canPay canManageSalary={false}
        onSaveAdjustment={() => {}} onRemoveAdjustment={() => {}} onPayout={onPayout} onBulkPayout={onBulkPayout}
        onLock={() => {}} onUnlock={() => {}} onPrevMonth={() => {}} onNextMonth={() => {}} onRecompute={() => {}} />
    </MemoryRouter>,
  );
  return { onPayout, onBulkPayout };
}
const openPerson = (short: string) => fireEvent.click(screen.getAllByText(short)[0]);
const payOne = () => screen.queryByRole("button", { name: "Trả lương" });

it("trả hàng loạt bỏ qua người đang có phiếu chờ duyệt và nói rõ đã bỏ qua", async () => {
  const { onBulkPayout } = view([waitingFor("s1")]);
  fireEvent.click(screen.getByRole("button", { name: /Trả lương/ }));
  expect(document.body.textContent).toContain("Bỏ qua 1 người đang có phiếu chi lương chờ duyệt.");
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận trả" }));
  await waitFor(() => expect(onBulkPayout).toHaveBeenCalled());
  expect(onBulkPayout).toHaveBeenCalledWith([{ staffId: "s2", staffName: "Bình", amount: 5_000_000 }], "acc");
});

it("mọi người đều đang chờ duyệt: không nói đã trả đủ, nút xác nhận khoá", () => {
  view([waitingFor("s1"), waitingFor("s2")]);
  fireEvent.click(screen.getByRole("button", { name: /Trả lương/ }));
  expect(document.body.textContent).not.toContain("Tất cả đã được trả đủ.");
  expect(document.body.textContent).toContain("Bỏ qua 2 người");
  expect(screen.getByRole("button", { name: "Xác nhận trả" }).hasAttribute("disabled")).toBe(true);
});

it("trả riêng: người có phiếu chờ duyệt không còn nút, người khác vẫn trả được", () => {
  view([waitingFor("s1")]);
  openPerson("An");
  expect(document.body.textContent).toContain("Đang có phiếu chi lương chờ duyệt.");
  cleanup();
  view([]);
  openPerson("An");
  expect(document.body.textContent).not.toContain("Đang có phiếu chi lương chờ duyệt.");
  expect(payOne()).toBeTruthy();
});

it("vừa lập phiếu xong thì khoá ngay, không chờ danh sách phiếu chờ duyệt tải lại", async () => {
  const { onPayout } = view([]);
  openPerson("An");
  fireEvent.click(payOne()!);
  fireEvent.click(screen.getByRole("button", { name: "Ghi phiếu chi" }));
  await waitFor(() => expect(onPayout).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Ghi phiếu chi" })).toBeNull());
  openPerson("An");
  expect(document.body.textContent).toContain("Đang có phiếu chi lương chờ duyệt.");
});
