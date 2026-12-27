// @vitest-environment jsdom
// D2.10 — khung "Thu nhập & thanh toán": dòng trừ tạm ứng lợi nhuận, đầu tư đã trả theo mốc, chặn
// trả khi bảng chốt trước mốc, và phần đầu tư được chọn đi theo lời gọi trả lương. Số liệu mẫu.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { PendingPayout } from "@/hooks/useSalaryFund";
import { salCalc, type SalManager } from "@/lib/managerSalary";
import type { SalaryProfitStaff } from "@/lib/profitLedger/salaryReaders";
import { withSalaryProfit } from "@/lib/salaryProfit";
import { SalaryLockRejectedBeforePay } from "@/lib/salaryPayAndLock";

const h = vi.hoisted(() => ({ nut: {} as Record<string, unknown>, chi: vi.fn(), huy: vi.fn() }));
vi.mock("@/hooks/income-expenses/deferredPostingEvidence", () => ({
  useDeferredPostingEvidence: () => ({ readyCount: 1, pendingUploads: [], ensureReady: async () => null, sendUrls: (send: (urls: string[]) => unknown) => send(["kho/anh.jpg"]) }),
}));
vi.mock("@/components/thu-chi/AnhChungTu", () => ({ AnhChungTu: () => null }));
vi.mock("@/components/thu-chi/useHopPhieu", () => ({ useHopPhieu: () => ({ chi: h.chi, huy: h.huy, hop: null }) }));
vi.mock("@/hooks/thu-chi/useThuChiNut", () => ({ useThuChiNut: () => ({ data: h.nut, isError: false, isFetching: false, refetch: vi.fn() }) }));
import { BulkPayoutDialog } from "../SalaryMonthly";
import SalaryIncomePay from "../SalaryIncomePay";

afterEach(() => { cleanup(); h.nut = {}; h.chi.mockClear(); h.huy.mockClear(); });

function profitStaff(over: Partial<SalaryProfitStaff> = {}): SalaryProfitStaff {
  return {
    staff_id: "s1", organization_id: "org-1", shareholder_id: "sh-1", sheet_status: "DRAFT", profit_draft: false,
    allocations: [{ building_id: "b1", building_label: "T1", amount: 3_000_000, status: "LOCKED", is_stale: false }],
    by_building: [], allocated_total: 3_000_000, investment_month: 3_000_000, investment_cap: 3_000_000,
    marker_through: null, settled_by_marker: false, settlement: null, paid_lines: [], paid_investment: 0, paid_offset: 0,
    advance_open: 0, advance_offset_month: 0, suggested_advance_offset: 0, remaining_offset: 0, offset_conflict: false,
    needs_review: { count: 0, suggested: 0 }, ...over,
  };
}

function manager(profit: SalaryProfitStaff | null, over: Partial<SalManager> = {}): SalManager {
  const base: SalManager = {
    id: "s1", name: "Nhân viên A", short: "A", alias: "", role: "Quản lý", initials: "A", tone: "primary", workdays: 20,
    base: 5_000_000, roomRent: 0, incomeGoal: 0, bonusAuto: [], adjustments: [],
    investment: 3_000_000, investmentBy: [{ b: "T1", amount: 3_000_000 }], investmentLocked: true,
    commission: 0, commissionItems: [], commissionFlagged: [],
    advance: 500_000, advanceItems: [{ date: "05/10", label: "Ứng lương", amount: 500_000 }], roomRentItems: [], roomRentInvoice: null,
    paid: 0, stats: { jobs: 0, repairs: 0, afterHour: 0, workdays: 20, streak: 0 }, trend: [], status: "DRAFT",
    salaryMonthlyId: null, ledger: [], ...over,
  };
  const m = withSalaryProfit(base, profit);
  m.calc = m.calc ?? salCalc(m);
  return m;
}

function view(m: SalManager, refreshing = false, pending: PendingPayout[] = [], canLockOnPay = false) {
  const onPay = vi.fn(async (_payment: object) => undefined);
  render(
    <MemoryRouter>
      <SalaryIncomePay managers={[m]} period={{ label: "Tháng 10", year: 2026 }} selectedId={m.id} onSelect={() => {}}
        pending={pending} accounts={[{ id: "acc", name: "Sổ A" }]} canPay canLockOnPay={canLockOnPay} onPay={onPay} payBusy={false} refreshing={refreshing}
        onOpenLedger={() => {}} onAdjust={() => {}} onRemoveAdjustment={() => {}} canEditAmounts={false} onEditAmount={() => {}} />
    </MemoryRouter>,
  );
  return onPay;
}

const payButton = () => screen.getByRole("button", { name: /^Chi$|^Chưa trả được|^Còn phiếu chưa chi$|^Không còn tiền phải trả$/ });
const place = { cashbookId: "acc", paidOn: expect.any(String), attachmentUrls: ["kho/anh.jpg"] };
const dhBox = () => screen.getByRole("checkbox", { name: "Đưa vào thanh toán: T1 · lợi nhuận kỳ" }) as HTMLInputElement;

it("trả và chốt chỉ đưa lối trả chưa chốt ra sau khi lệnh chốt bị từ chối chắc chắn", async () => {
  const onPay = view(manager(null, { investment: 0, investmentBy: [] }), false, [], true);
  onPay.mockRejectedValueOnce(new SalaryLockRejectedBeforePay({ code: "55000", message: "Phải CHỐT LỢI NHUẬN tháng 10/2026 trước khi chốt lương (phần đầu tư trong lương lấy từ đó)" }));
  expect(screen.queryByRole("button", { name: "Trả, chưa chốt" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Trả và chốt" }));
  const fallback = await screen.findByRole("button", { name: "Trả, chưa chốt" });
  expect(screen.getByRole("alert").textContent).toContain("Chưa chốt lợi nhuận tháng 10/2026");
  expect(onPay).toHaveBeenCalledTimes(1);
  fireEvent.click(fallback);
  await waitFor(() => expect(onPay).toHaveBeenCalledTimes(2));
  expect(onPay.mock.calls[1][0]).toMatchObject({ staffId: "s1", withoutLock: true });
});

describe("trừ tạm ứng lợi nhuận chỉ trong phần đầu tư được chọn", () => {
  const withD = profitStaff({ advance_offset_month: 1_200_000, suggested_advance_offset: 1_200_000 });

  it("chọn đủ: tiền chuyển = thực nhận; gửi phần đầu tư đã chọn cùng lời gọi trả lương", async () => {
    const m = manager(withD);
    const onPay = view(m);
    expect(document.body.textContent).toContain("Trừ tạm ứng lợi nhuận");
    expect(document.body.textContent).toContain("Tạm ứng LN");
    fireEvent.click(payButton());
    await waitFor(() => expect(onPay).toHaveBeenCalled());
    expect(onPay).toHaveBeenCalledWith({ ...place, note: "Lương Tháng 10/2026", staffId: "s1", staffName: "Nhân viên A", amount: m.calc!.takehome, choice: { investmentSelected: 3_000_000 } });
    expect(m.calc!.takehome).toBe(5_000_000 + 3_000_000 - 500_000 - 1_200_000);
  });

  it("bỏ chọn phần đầu tư: không trừ tạm ứng vào lương cơ bản", async () => {
    const onPay = view(manager(withD));
    fireEvent.click(dhBox());
    fireEvent.click(payButton());
    await waitFor(() => expect(onPay).toHaveBeenCalled());
    expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ ...place, staffId: "s1", amount: 5_000_000 - 500_000, choice: { investmentSelected: 0 } }));
  });
});

it("tháng trong mốc 'đã trả đủ': dòng đầu tư luôn đi kèm, tiền chuyển bớt đúng phần đó, tổng thu nhập giữ nguyên", async () => {
  const m = manager(profitStaff({ settled_by_marker: true, marker_through: "2026-09-01", investment_cap: 0 }));
  const onPay = view(m);
  expect(dhBox().disabled).toBe(true);
  expect(dhBox().checked).toBe(true);
  expect(document.body.textContent).toContain("Đã trả theo mốc");
  expect(document.body.textContent).toContain("8.000.000");
  fireEvent.click(payButton());
  await waitFor(() => expect(onPay).toHaveBeenCalled());
  expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ ...place, staffId: "s1", amount: 5_000_000 - 500_000, choice: { investmentSelected: 0 } }));
});

it("bảng chốt trước mốc: chặn nút trả, nói rõ phải chốt lại", () => {
  const frozen = { base: 5_000_000, investment: 3_000_000, commission: 0, advance: 500_000 };
  const m = manager(profitStaff({ sheet_status: "LOCKED", settled_by_marker: true, marker_through: "2026-09-01" }), {
    status: "LOCKED", frozen, calc: { autoSum: 0, adjSum: 0, bonus: 0, gross: 8_000_000, takehome: 7_500_000 },
  });
  const onPay = view(m);
  expect((payButton() as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toMatch(/Mở chốt rồi chốt lại/);
  expect(onPay).not.toHaveBeenCalled();
});

it("hồi quy — nhân viên không phải cổ đông: không dòng mới, trả đúng số cũ, không gửi phần đầu tư", async () => {
  const m = manager(null, { investment: 0, investmentBy: [] });
  const onPay = view(m);
  expect(document.body.textContent).not.toContain("Trừ tạm ứng lợi nhuận");
  expect(document.body.textContent).not.toContain("theo mốc");
  fireEvent.click(payButton());
  await waitFor(() => expect(onPay).toHaveBeenCalled());
  expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ ...place, staffId: "s1", amount: 5_000_000 - 500_000, choice: undefined }));
});

it.each([0, 600_000, 1_000_000])("so sánh cấn phòng với số trừ lương khi dư nợ %s", remaining => {
  view(manager(null, {roomRent: 1_000_000, roomRentInvoice: {
    invoiceId: "i", roomId: "r", buildingId: "b", contractId: "c", amount: 1_000_000, remaining,
  }}));
  expect(screen.getByText(/Dự kiến cấn/)).toBeTruthy();
  expect(!!screen.queryByText(/Kiểm tra người đã nộp/)).toBe(remaining < 1_000_000);
});

const currentInvoice = {
  invoiceId: "i", roomId: "r", buildingId: "b", contractId: "c", amount: 500_000, remaining: 500_000,
};

it.each([0, 100_000])("cảnh báo khi tiền phòng đã chốt %s thấp hơn khoản cấn hiện tại", roomRent => {
  view(manager(null, { status: "LOCKED", roomRent, roomRentInvoice: currentInvoice }));
  expect(screen.getByRole("note").textContent).toContain("Dự kiến cấn cao hơn khoản trừ lương");
  expect(screen.getByText(/Dư nợ hóa đơn/).textContent).toContain("500.000₫");
});

it.each(["lẻ", "hàng loạt"])("cảnh báo cấn thiếu khi trả %s, giữ nguyên số chuyển", async kind => {
  const m = manager(null, {
    roomRent: 500_000, roomRentInvoice: { ...currentInvoice, remaining: 150_000 },
    investment: 0, investmentBy: [],
  });
  const onPayMany = vi.fn(async (_payment: object) => undefined);
  const onPay = kind === "lẻ" ? view(m) : onPayMany;
  if (kind !== "lẻ") render(<BulkPayoutDialog managers={[m]} waiting={new Set()} accounts={[{ id: "a", name: "Sổ A" }]} period={{ label: "T11", year: 2026 }} onClose={vi.fn()} onPay={onPayMany} />);
  expect(screen.getByRole("note").textContent).toContain("350.000₫");
  fireEvent.click(payButton());
  await waitFor(() => expect(onPay).toHaveBeenCalledTimes(1));
  expect(onPay.mock.calls[0][0]).toMatchObject(kind === "lẻ" ? { amount: 4_000_000 } : { rows: [{ staffId: "s1", amount: 4_000_000 }] });
});

it("kỳ đã chốt thiếu hóa đơn không mô tả nhầm thành mức cấu hình hiện tại", () => {
  view(manager(null, {status: "LOCKED", roomRent: 500_000, roomRentInvoice: null}));
  expect(screen.getByText(/giữ khoản trừ đã chốt/)).toBeTruthy();
});

describe("hoa hồng còn ở sổ quỹ mà chưa chi (chủ chốt 22/12/2026)", () => {
  const hh = (item: object) => manager(null, {
    investment: 0, investmentBy: [], commission: 700_000,
    commissionItems: [{ label: "HH phòng mẫu", amount: 700_000, approved: true, voucherId: "v-1", paidFrom: "Sổ B", ...item }],
  });

  it("chưa chi: không trừ như đã chi, không cho vào tiền chuyển, nói rõ còn thiếu", async () => {
    const m = hh({ unpaidFromBook: 700_000 });
    const onPay = view(m);
    expect(m.calc!.takehome).toBe(5_000_000 + 700_000 - 500_000);
    expect(screen.getByTestId("salary-unpaid-commission").textContent).toContain("700.000");
    expect(document.body.textContent).not.toContain("Hoa hồng chi từ sổ thật");
    fireEvent.click(payButton());
    await waitFor(() => expect(onPay).toHaveBeenCalled());
    expect(onPay.mock.calls[0][0]).toMatchObject({ amount: 5_000_000 - 500_000 });
  });

  it("sổ quỹ đã ghi chi: trừ khỏi tiền chuyển như trước, không còn lời nhắc", () => {
    const m = hh({ paidElsewhere: 700_000 });
    view(m);
    expect(m.calc!.takehome).toBe(5_000_000 - 500_000);
    expect(screen.queryByTestId("salary-unpaid-commission")).toBeNull();
    expect(document.body.textContent).toContain("Hoa hồng chi từ sổ thật");
  });

  it("đã chuyển sang trả qua lương: nằm trong tiền chuyển", async () => {
    const onPay = view(hh({ paidFrom: null }));
    expect(screen.queryByTestId("salary-unpaid-commission")).toBeNull();
    fireEvent.click(payButton());
    await waitFor(() => expect(onPay).toHaveBeenCalled());
    expect(onPay.mock.calls[0][0]).toMatchObject({ amount: 5_000_000 + 700_000 - 500_000 });
  });

  it("kỳ đã chốt giữ số đóng băng: phiếu sổ thật vẫn hiện là đã chi", () => {
    view(hh({ unpaidFromBook: 700_000 }));
    cleanup();
    const m = { ...hh({ unpaidFromBook: 700_000 }), status: "LOCKED" as const };
    view(m);
    expect(screen.queryByTestId("salary-unpaid-commission")).toBeNull();
  });
});

it.each([true, false])("bảng lương đang tải lại = %s: nút trả một người và nút trả hàng loạt khoá theo", refreshing => {
  const m = manager(null, { investment: 0, investmentBy: [] });
  view(m, refreshing);
  expect((payButton() as HTMLButtonElement).disabled).toBe(refreshing);
  cleanup();
  render(<BulkPayoutDialog managers={[m]} waiting={new Set()} refreshing={refreshing} accounts={[{ id: "a", name: "Sổ A" }]}
    period={{ label: "T11", year: 2026 }} onClose={vi.fn()} onPay={vi.fn(async () => undefined)} />);
  expect((payButton() as HTMLButtonElement).disabled).toBe(refreshing);
});

describe("trả làm nhiều đợt", () => {
  const staff = () => manager(null, { investment: 0, investmentBy: [] });
  const amount = () => screen.getByLabelText("Số tiền chi lần này") as HTMLInputElement;

  it("ô số tiền điền sẵn phần còn phải trả, sửa nhỏ hơn thì chi đúng số đó", async () => {
    const onPay = view(staff());
    expect(amount().value).toBe("4.500.000");
    fireEvent.change(amount(), { target: { value: "1500000" } });
    fireEvent.click(payButton());
    await waitFor(() => expect(onPay).toHaveBeenCalled());
    expect(onPay.mock.calls[0][0]).toMatchObject({ amount: 1_500_000 });
    // Chi xong thì ô tiền quay về phần còn lại, không giữ số vừa gõ.
    await waitFor(() => expect(amount().value).toBe("4.500.000"));
  });

  it("gõ quá số còn phải trả thì báo, không chi", async () => {
    const onPay = view(staff());
    fireEvent.change(amount(), { target: { value: "4500001" } });
    fireEvent.click(payButton());
    await screen.findByText("Chỉ còn phải trả 4.500.000₫.");
    expect(onPay).not.toHaveBeenCalled();
  });

  it.each(["-100", "abc100", "1.5"])("số tiền %s không hợp lệ: báo lỗi, giữ nguyên chữ đã gõ, không chi", async value => {
    const onPay = view(staff());
    fireEvent.change(amount(), { target: { value } });
    fireEvent.click(payButton());
    await screen.findByText(value.startsWith("-") ? "Số tiền không được âm." : "Nhập số tiền nguyên theo đồng, ví dụ 800.000; không nhập chữ hoặc số lẻ.");
    expect(amount().value).toBe(value);
    expect(onPay).not.toHaveBeenCalled();
  });

  it("gõ thêm số 0 qua dấu chấm vẫn thành một số tiền", async () => {
    const onPay = view(staff());
    fireEvent.change(amount(), { target: { value: "100" } });
    amount().focus();
    for (let i = 0; i < 3; i++) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(amount(), amount().value + "0");
      fireEvent.input(amount(), { inputType: "insertText" });
    }
    expect(amount().value).toBe("100.000");
    fireEvent.click(payButton());
    await waitFor(() => expect(onPay).toHaveBeenCalled());
    expect(onPay.mock.calls[0][0]).toMatchObject({ amount: 100_000 });
  });

  it("đổi khoản được chọn thì ô tiền tính lại, bỏ số đã gõ", () => {
    view(manager(profitStaff()));
    fireEvent.change(amount(), { target: { value: "1000" } });
    fireEvent.click(dhBox());
    expect(amount().value).toBe("4.500.000");
  });
});

describe("phiếu lương chưa chi", () => {
  const unspent: PendingPayout = { staffId: "s1", voucherId: "v1", organizationId: "org-1", amount: 2_000_000, voucherDate: "2026-11-05" };
  const nut = (over: object) => ({ v1: { voucherId: "v1", state: "CHUA_CHI", pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: false }, undo: { allowed: false, reason: null }, cancel: { allowed: true, reason: null, mode: "THUONG", effects: [] }, warnings: [], ...over } });

  it("Chi và Huỷ mở đúng hộp chung của phiếu; chưa xử lý xong thì không trả tiếp", () => {
    h.nut = nut({});
    const onPay = view(manager(null, { investment: 0, investmentBy: [] }), false, [unspent]);
    expect(document.body.textContent).toContain("2.000.000₫ chưa chi");
    fireEvent.click(screen.getByRole("button", { name: "Chi" }));
    expect(h.chi).toHaveBeenCalledWith({ id: "v1", organizationId: "org-1" });
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    expect(h.huy).toHaveBeenCalledWith({ id: "v1", organizationId: "org-1" });
    expect((screen.getByRole("button", { name: "Còn phiếu chưa chi" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onPay).not.toHaveBeenCalled();
  });

  it("không giữ sổ nào: nút Chi khoá và hiện đúng câu máy chủ trả", () => {
    h.nut = nut({ pay: { allowed: false, reason: "Bạn không giữ sổ quỹ nào.", lockedCashbookId: null, hasImage: false } });
    view(manager(null, { investment: 0, investmentBy: [] }), false, [unspent]);
    expect((screen.getByRole("button", { name: "Chi" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain("Bạn không giữ sổ quỹ nào.");
  });

  it.each(["DRAFT", "LOCKED"] as const)("kỳ %s: còn phải trả = thực nhận trừ đã trả trừ phiếu chưa chi, cột người nhận và khung trả lương cùng một số", (status) => {
    h.nut = nut({});
    view(manager(null, { investment: 0, investmentBy: [], paid: 1_000_000, status }), false, [unspent]);
    const chu = document.body.textContent;
    expect(chu).toContain("1.500.000₫còn phải trả · 2.000.000₫ chưa chi");
    expect(chu).toContain("Còn phải trả1.500.000₫");
    expect(chu).toContain("Đã lập phiếu, chưa chi−2.000.000₫");
  });

  it("không có phiếu chưa chi thì không thêm dòng nào", () => {
    view(manager(null, { investment: 0, investmentBy: [], paid: 1_000_000 }));
    expect(document.body.textContent).toContain("Còn phải trả3.500.000₫");
    expect(document.body.textContent).not.toContain("Đã lập phiếu, chưa chi");
  });
});
