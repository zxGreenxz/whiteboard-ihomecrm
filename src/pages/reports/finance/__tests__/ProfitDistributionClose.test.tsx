// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { createPortal } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type ProfitLockTab from "@/components/shareholders/ProfitLockTab";
import type IncomeExpenseForm from "@/components/income-expenses/IncomeExpenseForm";
import type { FixedFeeCell } from "@/lib/profitReportChecks";
import type { ProfitVerificationVisualState } from "@/lib/profitVerification";
import { NO_BUILDING_ID } from "@/lib/profitReportScope";
import ProfitDistributionReport from "../ProfitDistributionReport";

const state = vi.hoisted(() => ({
  phone: false, org: "demo", error: "", canSettle: true,
  perms: {} as Record<string, unknown>,
  rows: [
    { id: "a", name: "Nhà A", organization_id: "demo" },
    { id: "b", name: "Nhà B", organization_id: "demo" },
    { id: "c", name: "Nhà C", organization_id: "demo" },
    { id: "v", name: "Chung", organization_id: "demo", is_virtual: true },
    { id: "d", name: "Nhà D", organization_id: "other" },
  ],
  managed: [
    { building_id: "a", period_month: "2025-01-01", status: "OPEN" },
    { building_id: "b", period_month: "2025-02-01", status: "CLOSED" },
    { building_id: "d", period_month: "2025-02-01", status: "OPEN" },
  ],
  income: [{ itemId: "item", invoiceId: "hd-a", buildingId: "a", buildingName: "Nhà A", income: 320000 }],
  invoice: vi.fn(), confirm: vi.fn(),
  empty: [], notes: new Map(), retry: vi.fn(), reads: vi.fn(), invalidate: vi.fn(),
  lock: vi.fn<(props: ComponentProps<typeof ProfitLockTab>) => void>(),
  form: vi.fn<(props: ComponentProps<typeof IncomeExpenseForm>) => void>(),
  compare: undefined as ((state: ProfitVerificationVisualState) => void) | undefined,
}));

vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => state.phone }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: state.org }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: state.perms }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: state.invalidate }) }));
vi.mock("@/hooks/useBuildings", () => ({ useBuildings: () => ({
  data: state.rows, isSuccess: state.error !== "buildings", isError: state.error === "buildings", refetch: state.retry,
}) }));
vi.mock("@/hooks/useAccrualReport", () => ({ useAccrualMonthReport: (month: string, filters: { building_ids: string[] }) => {
  state.reads(month, filters.building_ids);
  return { data: { rows: state.error === "income" ? state.income : state.empty }, isError: state.error === "report", refetch: state.retry };
} }));
vi.mock("@/hooks/useProfitPostLock", () => ({
  useProfitPostLockReport: ({ accrual }: { accrual: unknown }) => ({
    accrual, entries: [], warnings: [], count: 0, isError: state.error === "post",
  }),
}));
vi.mock("@/hooks/useLandlordSettlement", () => ({
  useLandlordIhomeProfit: () => ({
    data: state.error === "pending" ? undefined : state.error === "refreshModel" ? state.empty : state.managed,
    isFetching: state.error === "refreshModel", isError: state.error === "managed", refetch: state.retry,
  }),
  useLandlordOperations: () => ({ data: {
    can_manage: true,
    operations: [{ organization_id: state.canSettle ? "demo" : "other", building_id: "b", effective_from: "2025-01-01" }],
  } }),
}));
vi.mock("@/hooks/useReports", () => ({ useVacantRoomNotes: () => ({ data: state.notes }) }));
vi.mock("@/hooks/useProfitReminderSettings", () => ({
  useProfitReminderSettings: () => ({ data: [] }),
}));
vi.mock("@/hooks/useProfitReviewRates", () => ({
  useProfitReviewRates: (_period: string, _enabled: boolean, base: unknown) => ({
    data: state.error === "history" ? ["a", "c"].map(buildingId =>
      ({ buildingId, feeCategory: "tien_nha", defaultAmount: 100, historyIncomplete: true })) :
      state.error === "calendar" ? [{ buildingId: "a", feeCategory: "dien", defaultAmount: 700_000, dueDay: 15 }] : base,
    refetch: vi.fn(), isError: ["rates", "evidence"].includes(state.error),
    evidenceError: state.error === "evidence",
  }),
}));
vi.mock("@/hooks/useProfitIncomeReview", () => ({ useProfitIncomeReview: () => ({ errors: [], issues: [] }) }));
vi.mock("@/hooks/useInvoiceAmountParts", () => ({ useInvoiceAmountParts: () => ({ isPlaceholderData: state.error === "parts" }) }));
vi.mock("@/hooks/useProfitReportInvoices", () => ({ useProfitReportInvoices: () => ({}) }));
vi.mock("@/hooks/useProfitPendingReturns", () => ({ useProfitPendingReturns: () => ({ data: state.notes }) }));
vi.mock("@/hooks/useInvoices", () => ({ useInvoice: (id?: string) => {
  state.invoice(id);
  return { data: { id: "hd-a", building_id: "a" } };
} }));
vi.mock("@/hooks/useFeeConfigMatrix", () => ({ useFeeConfigMatrix: () => ({
  data: state.empty, isError: state.error === "fees", refetch: state.retry,
  fetchStatus: state.error === "pausedFees" ? "paused" : "idle",
}) }));
vi.mock("@/hooks/useProfitCashReport", () => ({ useProfitCashReport: () => ({
  data: { data: [] }, stats: {}, isLoading: state.error === "cashLoading", isError: state.error === "cashError",
}) }));
vi.mock("@/hooks/useFinancialAnalysis", () => ({ useFaMonthlyPnl: () => ({ data: state.empty }) }));
vi.mock("@/hooks/useUiPreferences", () => ({
  useUiPrefBool: (_: string, def: boolean) => def, useSetUiPreference: () => ({}),
}));
vi.mock("@/hooks/useIncomeExpenseTypes", () => ({
  useHiddenInReportTypes: () => ({ data: state.empty }),
  useIncomeExpenseTypes: () => ({ isError: state.error === "types", data: [
    { id: "other-type", organization_id: "other", fee_category: "dien", name: "Điện" },
    { id: "type", organization_id: "demo", fee_category: "dien", name: "Điện" },
  ] }),
}));
vi.mock("@/hooks/useIhomeProfitLine", () => ({
  useIhomeProfitLine: () => ({ kind: "none" }), pendingBuildingIdsOf: () => [],
}));
vi.mock("@/components/ui/searchable-select", () => ({
  SearchableSelect: (props: {
    "aria-label": string; value?: string; onValueChange: (value: string) => void; options: { value: string; label: string }[];
  }) => (
    <select aria-label={props["aria-label"]} value={props.value} onChange={e => props.onValueChange(e.target.value)}>
      {props.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  ),
}));
vi.mock("@/pages/reports/finance/ProfitHubShell", () => ({ ProfitHubSlot: () => null }));
vi.mock("@/components/shareholders/ProfitLockTab", () => ({
  default: (props: ComponentProps<typeof ProfitLockTab>) => {
    state.lock(props);
    return <>
      {props.report?.settlements}
      <input aria-label="Nháp chốt" />
      {props.report?.buildingIds.map(id => <input key={id} type="checkbox" aria-label={`Chọn ${id}`} defaultChecked />)}
      {createPortal(<button onClick={state.confirm}>Xác nhận mẫu</button>, document.body)}
    </>;
  },
}));
vi.mock("@/components/income-expenses/IncomeExpenseForm", () => ({
  default: (props: ComponentProps<typeof IncomeExpenseForm>) => {
    state.form(props);
    return <button onClick={() => { props.onSaved?.(1); props.onOpenChange(false); }}>Lưu phiếu mẫu</button>;
  },
}));
vi.mock("@/components/reports/ProfitVoucherViewer", () => ({
  default: (p: { voucherId: string; organizationId: string; onClose: () => void }) =>
    <button onClick={p.onClose}>{p.organizationId}/{p.voucherId}</button>,
}));
vi.mock("@/components/invoices/InvoiceDetailModal", () => ({
  default: (p: { invoiceId: string; onOpenChange: (open: boolean) => void }) =>
    <button onClick={() => p.onOpenChange(false)}>{p.invoiceId}</button>,
}));
vi.mock("@/components/reports/room-contract-lifecycle/RoomContractLifecycleDrawer", () => ({
  default: (p: { roomId: string; roomName: string; initialYear: number }) =>
    <span>{p.roomId}/{p.roomName}/{p.initialYear}</span>,
}));
vi.mock("@/components/invoices/PaymentsSummaryDialog", () => ({
  default: ({ open, invoice }: { open: boolean; invoice: { id: string } | null }) =>
    open && <span>Các lần thanh toán {invoice?.id}</span>,
}));
vi.mock("@/components/reports/MissingExpenseSettingsDialog", () => ({ default: () => null }));
vi.mock("@/components/reports/ProfitVerificationBar", () => ({
  default: ({ feeReviewIssue, onComparisonChange }: { feeReviewIssue?: string; onComparisonChange?: typeof state.compare }) => {
    state.compare = onComparisonChange;
    return <span data-testid="verification-fees">{feeReviewIssue}</span>;
  },
}));
vi.mock("@/components/reports/ProfitReportChecks", () => ({ default: () => null }));
vi.mock("@/components/reports/ProfitCommissionChecks", () => ({ default: () => null }));
vi.mock("@/components/reports/ProfitPostLockNotice", () => ({ default: () => null }));
vi.mock("@/components/reports/ProfitAlertsMobile", () => ({
  default: ({ unchecked, onOpenVerify, verifyState }: {
    unchecked: { source: string; group: string }[]; onOpenVerify: () => void; verifyState: ProfitVerificationVisualState;
  }) => <>
    <span data-testid="mobile-unchecked">{unchecked.map(item => item.group + "/" + item.source).join(", ")}</span>
    <button onClick={onOpenVerify}>Xem đối chiếu {verifyState}</button>
  </>,
}));
vi.mock("@/components/reports/ProfitRowFilters", () => ({ ProfitFilterBar: () => null, ProfitRowSearchInput: () => null }));

const closeOrg = {
  organization_id: "demo", organization_name: "Mẫu", organization_slug: "demo", can_lock: true, can_unlock: false,
};
const cell: FixedFeeCell = {
  buildingId: "a", buildingName: "Nhà A", key: "dien", label: "Điện", status: "SHORT",
  basis: "PUBLISHED", dueDate: null, deferred: false, incomplete: false, note: "", profitAmount: 10, paidAmount: 10,
  expected: 100, actual: 10, pendingAmount: 0, gap: 90, ratio: 0.1, vouchers: [],
};
const report = () => state.lock.mock.lastCall![0].report!;
const renderPage = (org = closeOrg, openClose = true) => (
  <MemoryRouter><ProfitDistributionReport closeOrganizations={[org]} openClose={openClose} /></MemoryRouter>
);

afterEach(() => { cleanup(); vi.useRealTimers(); sessionStorage.clear(); vi.clearAllMocks(); });
describe.each([false, true])("Chốt trong báo cáo, điện thoại %s", phone => {
  const prefix = phone ? "flt:rpt-profit-dist-mb:" : "flt:rpt-profit-dist:";
  const pick = (...ids: string[]) => sessionStorage.setItem(prefix + "buildingIds", JSON.stringify(ids));
  beforeEach(() => {
    state.phone = phone;
    state.org = "demo";
    state.canSettle = true;
    state.error = "";
    state.perms = { reports_finance: { profit_distribution: true }, shareholder_profit: { view_building_totals: true } };
    sessionStorage.setItem(prefix + (phone ? "ym" : "month"), JSON.stringify(phone ? { y: 2025, m: 2 } : "02-2025"));
  });

  it("chỉ chốt nhà thuê đúng công ty và kỳ, giữ nháp khi thu gọn", () => {
    render(renderPage(closeOrg, false));
    expect(state.lock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Chốt lợi nhuận tháng" }));
    expect(report()).toMatchObject({
      organizationId: "demo", period: "2025-02-01", buildingIds: ["a", "c"], filtered: false, partialView: false,
    });
    expect(state.reads).toHaveBeenLastCalledWith("2025-02", ["a", "b", "c", "v"]);
    expect(screen.getByText(/Nhà B · Đã quyết toán/)).toBeTruthy();
    const panel = screen.getByRole("region", { name: "Chốt lợi nhuận tháng" });
    if (phone) expect(panel.className).toMatch(/overflow-auto/);
    fireEvent.change(screen.getByLabelText("Nháp chốt"), { target: { value: "mẫu" } });
    fireEvent.click(screen.getByText("Thu gọn bảng chốt"));
    expect(panel.hidden).toBe(true);
    fireEvent.click(screen.getByText("Chốt lợi nhuận tháng"));
    expect(screen.getByDisplayValue("mẫu")).toBeTruthy();
  });

  if (phone) it("mở và thu được thanh khi thiếu nguồn, chấm đỏ chỉ hiện khi lệch thật", () => {
    render(renderPage(closeOrg, false));
    const bar = document.getElementById("ph-verify")!;
    const total = screen.getByText("LỢI NHUẬN");
    act(() => state.compare!("UNAVAILABLE"));
    expect(bar.classList.contains("hidden")).toBe(true);
    expect(total.querySelector(".animate-pulse")).toBeNull();
    fireEvent.click(screen.getByText("Xem đối chiếu UNAVAILABLE"));
    expect(bar.classList.contains("hidden")).toBe(false);
    fireEvent.click(screen.getByText("Ẩn thanh kiểm chứng"));
    expect(bar.classList.contains("hidden")).toBe(true);
    act(() => state.compare!("ERROR"));
    expect(total.querySelector(".animate-pulse")).toBeTruthy();
    fireEvent.click(total);
    expect(bar.classList.contains("hidden")).toBe(false);
  });

  it("ghi chú lịch sử hiển thị một lần trên báo cáo hoặc trong bảng chốt trên điện thoại", () => {
    state.error = "history";
    render(renderPage());
    expect(screen.queryAllByText(/chưa lưu đủ quy tắc chi phí/)).toHaveLength(phone ? 0 : 1);
    expect(report().feeHistoryShown).toBe(!phone);
  });

  it("chỉ quyền mở khoá, báo rõ khi đang xem số theo ngày phiếu", () => {
    pick("a", "b");
    sessionStorage.setItem(prefix + "accrualMode", "false");
    const unlock = { ...closeOrg, can_lock: false, can_unlock: true };
    render(renderPage(unlock, false));
    fireEvent.click(screen.getByRole("button", { name: "Mở khoá tháng" }));
    expect(state.lock.mock.lastCall![0].organizations).toEqual([unlock]);
    expect(report()).toMatchObject({ buildingIds: ["a"], filtered: true, partialView: true });
  });

  it("giữ vùng chọn và nháp khi chuyển sang ngày phiếu, chặn cả xác nhận qua portal khi tải lại", () => {
    state.perms = { __superadmin: true };
    const page = render(renderPage());
    const draft = screen.getByLabelText("Nháp chốt");
    fireEvent.change(draft, { target: { value: "-25000" } });
    fireEvent.click(screen.getByLabelText("Chọn c"));
    state.error = "cashLoading";
    if (phone) {
      fireEvent.click(screen.getByLabelText("Lọc"));
      fireEvent.click(screen.getByText("Phân bổ theo kỳ áp dụng"));
      fireEvent.click(screen.getByText("Xong"));
    } else fireEvent.click(screen.getByLabelText("Kỳ phân bổ"));
    for (const step of ["cashLoading", "cashError", "pending", "managed", "parts"]) {
      state.error = step;
      page.rerender(renderPage());
      expect(screen.queryByLabelText("Nháp chốt")).toBe(draft);
      expect(draft.closest("section")?.hasAttribute("inert")).toBe(true);
      expect(report()).toMatchObject({ buildingIds: ["a", "c"], blocked: true });
      expect(report().onCreateExpense).toBeUndefined();
      fireEvent.click(screen.getByText("Xác nhận mẫu"));
      expect(state.confirm).not.toHaveBeenCalled();
      if (step === "managed") {
        fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
        expect(state.retry).toHaveBeenCalledOnce();
      }
    }
    state.error = "";
    page.rerender(renderPage());
    expect(screen.getByDisplayValue("-25000")).toBe(draft);
    expect(screen.getByRole("checkbox", { name: "Chọn a", checked: true })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Chọn c", checked: false })).toBeTruthy();
    expect(report()).toMatchObject({ period: "2025-02-01", buildingIds: ["a", "c"], partialView: true, blocked: false });
    fireEvent.click(screen.getByText("Xác nhận mẫu"));
    expect(state.confirm).toHaveBeenCalledOnce();
  });

  it("đổi tháng dùng đúng mô hình từng kỳ và bỏ nháp cũ cả khi đang tải", () => {
    const page = render(renderPage());
    fireEvent.change(screen.getByLabelText("Nháp chốt"), { target: { value: "tháng 2" } });
    state.error = "pending";
    if (phone) {
      fireEvent.click(screen.getByRole("button", { name: "02/2025" }));
      fireEvent.click(screen.getByRole("button", { name: "Tháng 1" }));
    } else fireEvent.click(screen.getByLabelText("Tháng trước"));
    expect(screen.queryByLabelText("Nháp chốt")).toBeNull();
    state.error = "";
    page.rerender(renderPage());
    expect(report()).toMatchObject({ period: "2025-01-01", buildingIds: ["b", "c"] });
    expect(screen.queryByDisplayValue("tháng 2")).toBeNull();
  });

  it("kỳ tương lai không suy ra nhà thuê từ kết quả quyết toán trống", () => {
    pick("b");
    sessionStorage.setItem(prefix + (phone ? "ym" : "month"), JSON.stringify(phone ? { y: 2099, m: 2 } : "02-2099"));
    render(renderPage());
    expect(state.reads).toHaveBeenLastCalledWith("2099-02", ["b"]);
    expect(state.lock).not.toHaveBeenCalled();
    expect(screen.getByText(/Chưa thể chốt lợi nhuận cho tháng tương lai/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("qua giao tháng giờ Việt Nam vẫn chặn chốt khi đang xác minh lại mô hình", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2025-01-31T23:59:59+07:00") });
    pick("b");
    const page = render(renderPage());
    expect(screen.getByText(/Chưa thể chốt lợi nhuận cho tháng tương lai/)).toBeTruthy();

    vi.setSystemTime(new Date("2025-02-01T00:00:00+07:00"));
    state.error = "refreshModel";
    page.rerender(renderPage());
    expect(screen.queryByText(/tháng tương lai/)).toBeNull();
    expect(screen.queryByText("Chốt lợi nhuận tháng")).toBeNull();
    expect(state.lock).not.toHaveBeenCalled();

    state.error = "";
    page.rerender(renderPage());
    expect(screen.getByRole("link", { name: "Xem quyết toán vận hành" })).toBeTruthy();
    expect(state.lock).not.toHaveBeenCalled();
  });

  it("không giữ bảng cũ khi quyền chốt bị thu hồi trong lúc tải lại", () => {
    const page = render(renderPage());
    expect(screen.getByLabelText("Nháp chốt")).toBeTruthy();
    state.error = "parts";
    page.rerender(renderPage({ ...closeOrg, can_lock: false }));
    expect(screen.queryByLabelText("Nháp chốt")).toBeNull();
    expect(screen.queryByText("Xác nhận mẫu")).toBeNull();
  });

  it("thu hồi quyền hoá đơn đúng nhà dừng truy vấn các lần thanh toán và không tự mở lại", () => {
    state.error = "income";
    state.perms = { ...state.perms, invoices: { view: true } };
    const page = render(renderPage());
    const row = screen.getByTestId(phone ? "profit-mobile-row-income" : "profit-income-row");
    fireEvent.click(within(row).getByText(phone ? "320k" : /320\.000/));
    expect(state.invoice).toHaveBeenLastCalledWith("hd-a");
    expect(screen.getByText("Các lần thanh toán hd-a")).toBeTruthy();
    state.invoice.mockClear();
    state.perms = { ...state.perms, invoices: { view: { org_wide: false, building_ids: ["c"] } } };
    page.rerender(renderPage());
    expect(state.invoice).toHaveBeenCalledWith(undefined);
    expect(state.invoice).not.toHaveBeenCalledWith("hd-a");
    expect(screen.queryByText(/Các lần thanh toán/)).toBeNull();
    state.perms = { ...state.perms, invoices: { view: true } };
    page.rerender(renderPage());
    expect(screen.queryByText(/Các lần thanh toán/)).toBeNull();
  });

  it("không dùng quyền của công ty khác hoặc toà ảo để mở bảng", () => {
    pick("v");
    const page = render(renderPage());
    expect(screen.getByText(/Toà ảo không chốt/)).toBeTruthy();
    expect(state.lock).not.toHaveBeenCalled();
    page.unmount();
    pick("a");
    render(renderPage({ ...closeOrg, organization_id: "other" }));
    expect(state.lock).not.toHaveBeenCalled();
    expect(screen.queryByText("Chốt lợi nhuận tháng")).toBeNull();
  });

  it("nhà vận hành mở đúng kỳ, không hiện liên kết khi chỉ quản lý công ty khác", () => {
    pick("b");
    const page = render(renderPage());
    expect(screen.getByRole("link", { name: "Xem quyết toán vận hành" }).getAttribute("href"))
      .toBe("/reports/finance/quyet-toan-van-hanh?building=b&month=2025-02");
    state.canSettle = false;
    page.rerender(renderPage());
    expect(screen.queryByRole("link")).toBeNull();
    expect(state.lock).not.toHaveBeenCalled();
  });

  it("mất quyền một phần buộc chọn lại, không tự bỏ toà hoặc tải rộng hơn", () => {
    pick("a", "c");
    const page = render(renderPage());
    expect(report().buildingIds).toEqual(["a", "c"]);
    state.perms = { ...state.perms, shareholder_profit: {
      view_building_totals: { org_wide: false, building_ids: ["a", "b"] },
    } };
    page.rerender(renderPage());
    expect(screen.getByRole("alert").textContent).toMatch(/chọn lại toà nhà/);
    expect(screen.queryByLabelText("Nháp chốt")).toBeNull();
    expect(state.reads).toHaveBeenLastCalledWith("", [NO_BUILDING_ID]);
    expect(sessionStorage.getItem(prefix + "buildingIds")).toBe('["a","c"]');
    if (phone) {
      fireEvent.click(screen.getByLabelText("Chọn toà nhà"));
      fireEvent.click(screen.getByText("Nhà A"));
      fireEvent.click(screen.getByText("Xong"));
    } else fireEvent.change(screen.getByLabelText("Chọn toà nhà"), { target: { value: "a" } });
    expect(state.reads).toHaveBeenLastCalledWith("2025-02", ["a"]);
    expect(report().buildingIds).toEqual(["a"]);
  });

  it("đổi công ty khi còn lọc nhà cũ không tự chuyển sang tất cả nhà", () => {
    pick("a");
    const page = render(renderPage());
    state.org = "other";
    page.rerender(renderPage({ ...closeOrg, organization_id: "other" }));
    expect(screen.getByRole("alert").textContent).toMatch(/chọn lại/);
    expect(screen.queryByLabelText("Nháp chốt")).toBeNull();
    expect(state.reads).toHaveBeenLastCalledWith("", [NO_BUILDING_ID]);
    expect(sessionStorage.getItem(prefix + "buildingIds")).toBe('["a"]');
  });

  it("trước hạn vẫn thấy dòng Chi theo khoản và lập phiếu đúng nhà, kỳ, giá gợi ý", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2025-02-06T09:00:00+07:00") });
    state.perms = { __superadmin: true };
    state.error = "calendar";
    pick("a");
    render(renderPage(closeOrg, false));
    if (phone) fireEvent.click(screen.getByRole("button", { name: /Khoản chi/ }));
    expect(screen.getAllByText("(Chưa ghi nhận)").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("(Chưa đến lịch · hạn 15/02/2025)"));
    expect(state.form.mock.lastCall?.[0].defaultPrefill).toMatchObject({
      building_id: "a", period: { start_date: "2025-02-01", end_date: "2025-02-28" },
      items: [{ income_expense_type_id: "type", quantity: 1, unit_price: 700_000 }],
    });
  });

  it.each([
    ["fees", "phí cố định"], ["types", "danh mục chi"], ["managed", "mô hình vận hành"],
    ["rates", "mức chi theo tháng"], ["evidence", "sổ và công tơ"], ["pausedFees", "phí cố định"],
  ])("thanh kiểm chứng nhận đúng nguồn chi bị lỗi %s dù còn cache", (source, label) => {
    state.error = source;
    const page = render(renderPage(closeOrg, false));
    expect(screen.getByTestId("verification-fees").textContent).toContain(label);
    if (phone) expect(screen.getByTestId("mobile-unchecked").textContent)
      .toBe((source === "evidence" ? "info/" : "todo/") + label);
    state.error = "";
    page.rerender(renderPage(closeOrg, false));
    expect(screen.getByTestId("verification-fees").textContent).toBe("");
  });

  it.each(["buildings", "report", "managed", "post", "fees", "pausedFees"])("chặn nguồn lỗi %s dù còn cache và có cách tải lại", source => {
    state.error = source;
    render(renderPage());
    expect(state.lock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Chốt lợi nhuận tháng" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Tải lại|Thử lại/ }));
    if (source === "post") expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["profit-post-lock", "2025-02-01", "2025-02-01"] });
    else expect(state.retry).toHaveBeenCalledOnce();
  });

  it("đợi xác định nhà vận hành và không cấp quyền tạo phiếu hay xem chi tiết qua nút chốt", () => {
    state.error = "pending";
    state.perms = { ...state.perms, income_expenses: {
      create: { org_wide: false, building_ids: ["b"] }, view: { org_wide: false, building_ids: ["a"] },
    } };
    const page = render(renderPage());
    expect(state.lock).not.toHaveBeenCalled();
    state.error = "";
    page.rerender(renderPage());
    expect(report().onCreateExpense).toBeUndefined();
    expect(report().onVoucher).toBeUndefined();
    expect(report().onInvoice).toBeUndefined();
    expect(report().onRoom).toBeUndefined();
  });

  it("thu hồi quyền một toà đóng chi tiết đang xem và kiểm lại từng toà khi lập phiếu", async () => {
    state.perms = { __superadmin: true };
    pick("a", "c");
    const page = render(renderPage());
    act(() => report().onVoucher!("voucher"));
    expect(await screen.findByText("demo/voucher")).toBeTruthy();
    const onlyA = { org_wide: false, building_ids: ["a"] };
    state.perms = {
      reports_finance: { profit_distribution: true }, shareholder_profit: { view_building_totals: true },
      income_expenses: { view: onlyA, create: onlyA },
    };
    page.rerender(renderPage());
    expect(screen.queryByText("demo/voucher")).toBeNull();
    expect(report().onVoucher).toBeUndefined();
    act(() => report().onCreateExpense!({ ...cell, buildingId: "c" }));
    expect(state.form).not.toHaveBeenCalled();
    act(() => report().onCreateExpense!(cell));
    expect(screen.getByText("Lưu phiếu mẫu")).toBeTruthy();
  });

  it("lập phiếu đúng phần thiếu và kỳ, cập nhật bảng chốt cùng bộ dò, mở các chi tiết khi có quyền", async () => {
    state.perms = { __superadmin: true };
    pick("a", "b");
    render(renderPage());
    act(() => report().onCreateExpense!({ ...cell, buildingId: "b" }));
    expect(state.form).not.toHaveBeenCalled();
    act(() => report().onCreateExpense!(cell));
    expect(state.form.mock.lastCall![0]).toMatchObject({
      defaultType: "EXPENSE",
      defaultPrefill: {
        building_id: "a", period: { start_date: "2025-02-01", end_date: "2025-02-28" },
        items: [{ income_expense_type_id: "type", quantity: 1, unit_price: 90 }],
      },
    });
    fireEvent.click(screen.getByText("Lưu phiếu mẫu"));
    expect(state.invalidate.mock.calls.map(([q]) => q.queryKey)).toEqual(expect.arrayContaining([
      ["profit-close-preview", "demo"], ["profit-close-state", "demo"],
      ["income-expenses", "accrual-month"], ["income-expenses", "profit-expense-review"],
      ["contract-settlement", "profit-commission-checks"],
    ]));
    act(() => report().onVoucher!("voucher"));
    fireEvent.click(await screen.findByText("demo/voucher"));
    act(() => report().onInvoice!("invoice"));
    fireEvent.click(screen.getByText("invoice"));
    act(() => report().onRoom!("room", "101"));
    expect(await screen.findByText("room/101/2025")).toBeTruthy();
  });
});
