// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keepPreviousData, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import IncomeExpensePage from "../IncomeExpensePage";
import IncomeExpenseMobilePage from "../IncomeExpenseMobilePage";

// Dùng observer thật để đi qua enabled=false, đổi key và bật lại với placeholderData.
const row = (id: string) => ({
  id, code: `PC-${id}`, name: id, type: "EXPENSE", approval_status: "UNAPPROVED", posting_status: "UNPOSTED", posting_mode: "CASHBOOK",
  total_amount: 100, receive_bank_account: "test", voucher_date: "2026-12-01",
});
const page = (id: string) => ({ data: [row(id)], totalCount: 1 });
const read = vi.fn(async (id: string) => page(id));
const eligibility = vi.fn();
const seenFilters = vi.fn();
const pay = vi.fn();
let nut: Record<string, unknown> | undefined;
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
type Options = { enabled: boolean; keepPreviousData?: boolean };
type Filters = { account_id?: string; approval_status?: string; layer?: string };
type ListArgs = [filters: Filters, pagination: unknown, search: string, options: Options];
function useRows(mode: string, ...[filters, , search, options]: ListArgs) {
  seenFilters(filters);
  const id = [mode, filters.account_id ?? "A", search].filter(Boolean).join("-");
  return useQuery({
    queryKey: ["test", id], queryFn: () => read(id), enabled: options.enabled,
    placeholderData: mode === "batch" || options.keepPreviousData ? keepPreviousData : undefined,
  });
}
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useIncomeExpenses", () => ({
  EMPTY_INCOME_EXPENSE_FILTERS: {},
  useIncomeExpenses: (...args: ListArgs) => useRows("single", ...args),
  useIncomeExpenseBatches: (...args: ListArgs) => useRows("batch", ...args),
  useIncomeExpenseStats: () => ({ data: {
    totalIncome: 0, totalExpense: 0, difference: 0, pendingIncome: 0, pendingExpense: 0,
  }, status: "success", fetchStatus: "idle" }),
  useIncomeExpenseUnposted: () => ({ data: { chuaChi: { count: 3, total: 300 }, choThu: { count: 0, total: 0 } } }),
  useGenerateRecurringVouchers: () => ({ isPending: false }),
}));
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => false }));
let choLap = false;
vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ({ data: { income_expenses: { view: true, create: choLap } } }),
}));
vi.mock("@/hooks/useRoomIdsByCode", () => ({ useRoomIdsByCode: () => ({}) }));
vi.mock("@/hooks/useVoucherDisplayNames", () => ({ useVoucherDisplayNames: () => (v: { name: string }) => v.name }));
vi.mock("@/hooks/income-expenses/revisions", () => ({ useRevisionCounts: () => ({}) }));
vi.mock("@/hooks/income-expenses/detailRead", () => ({
  useIncomeExpenseDetail: (id: string | null) => ({ data: id && row(id), isSuccess: true, fetchStatus: "idle" }),
}));
vi.mock("@/hooks/income-expenses/useVoucherActions", () => ({
  useVoucherActions: ({ vouchers }: { vouchers: { id: string }[] }) => {
    eligibility(vouchers.map(v => v.id));
    return { nut, pay };
  },
}));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/income-expenses/VoucherActionDialogs", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseForm", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseQuickCreateDialog", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseBatchForm", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseBatchDetailMobile", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/PayViaBankAppSheet", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseFilterChips", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseFilters", () => ({ IncomeExpenseFiltersBar: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseStats", () => ({ IncomeExpenseStats: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseFilterPanel", () => ({
  default: ({ open, onApply }: { open: boolean; onApply: (filters: { account_id: string }) => void }) =>
    open && <button onClick={() => onApply({ account_id: "B" })}>Chọn sổ B</button>,
}));
vi.mock("@/components/income-expenses/IncomeExpenseList", () => ({
  default: ({ vouchers, onView }: { vouchers: ReturnType<typeof row>[]; onView: (v: ReturnType<typeof row>) => void }) =>
    vouchers.map(v => <button key={v.id} onClick={() => onView(v)}>{v.name}</button>),
}));
function BatchList({ batches }: { batches: { name: string }[] }) {
  return batches.map(b => <button key={b.name}>{b.name}</button>);
}
vi.mock("@/components/income-expenses/IncomeExpenseBatchList", () => ({ default: BatchList }));
vi.mock("@/components/income-expenses/IncomeExpenseBatchListMobile", () => ({ default: BatchList }));
function Detail({ voucherId }: { voucherId: string }) {
  return voucherId ? <div role="dialog">{voucherId}</div> : null;
}
vi.mock("@/components/income-expenses/IncomeExpenseDetailDialog", () => ({ default: Detail }));
vi.mock("@/components/income-expenses/IncomeExpenseDetailMobile", () => ({ default: Detail }));

afterEach(() => {
  choLap = false;
  cleanup();
  sessionStorage.clear();
  client.clear();
  read.mockReset();
  eligibility.mockClear();
  seenFilters.mockClear();
  pay.mockClear();
  nut = undefined;
});

describe.each(["desktop", "mobile"])("Thu chi %s", device => {
  const mobile = device === "mobile";
  function mount(initial: "individual" | "batch", url = "/income-expense") {
    sessionStorage.setItem(`flt:income-expense${mobile ? "-mb" : ""}:viewMode`, JSON.stringify(initial));
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}>
      {mobile ? <IncomeExpenseMobilePage /> : <IncomeExpensePage />}
    </MemoryRouter></QueryClientProvider>);
  }
  it.each([true, false])("quyền lập phiếu %s không đổi nút chuyển tiền nội bộ", async (duocLap) => {
    choLap = duocLap;
    mount("individual");
    await screen.findByText("single-A");
    expect(screen.getByRole("button", { name: "Chuyển tiền nội bộ" })).toBeTruthy();
    expect(!!screen.queryByRole("button", { name: mobile ? /^Phiếu$/ : /^Thêm phiếu$/ })).toBe(duocLap);
    if (!mobile) expect(!!screen.queryByRole("button", { name: "Import" })).toBe(duocLap);
  });

  function switchMode(batch: boolean) {
    const tab = screen.getByRole(mobile ? "button" : "tab", { name: batch ? /Phiếu tổng/ : /Phiếu lẻ/ });
    if (mobile) fireEvent.click(tab);
    else fireEvent.mouseDown(tab, { button: 0 });
  }
  function selectB() {
    fireEvent.click(screen.getByRole("button", { name: "Lọc dữ liệu" }));
    fireEvent.click(screen.getByText("Chọn sổ B"));
  }

  it("đổi sổ khi ẩn phiếu lẻ, chờ đúng sổ B rồi mới cho chọn hoặc chia sẻ QR", async () => {
    mount("individual");
    await screen.findByText("single-A");
    switchMode(true);
    await screen.findByText("batch-A");
    selectB();
    await screen.findByText("batch-B");
    expect(read.mock.calls.flat()).toEqual(["single-A", "batch-A", "batch-B"]);
    let finish!: (result: ReturnType<typeof page>) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    switchMode(false);
    expect(screen.queryByText("single-A")).toBeNull();
    expect(screen.queryByLabelText("Gửi/lưu QR chuyển khoản")).toBeNull();
    expect(eligibility).toHaveBeenLastCalledWith([]);
    expect(screen.getByRole("status").textContent).toContain("Đang tải");
    await act(async () => finish(page("single-B")));
    await screen.findByText("single-B");
    expect(screen.queryByRole("status")).toBeNull();
    if (mobile) expect(screen.getByLabelText("Gửi/lưu QR chuyển khoản")).toBeTruthy();
    expect(read.mock.calls.flat()).toEqual(["single-A", "batch-A", "batch-B", "single-B"]);
  });

  it("đổi sổ khi ẩn phiếu tổng, báo lỗi và thử lại đúng một lần cho sổ mới", async () => {
    mount("batch");
    await screen.findByText("batch-A");
    switchMode(false);
    await screen.findByText("single-A");
    selectB();
    await screen.findByText("single-B");
    read.mockRejectedValueOnce(new Error("Lỗi đọc B"));
    switchMode(true);
    expect(screen.queryByText("batch-A")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Đang tải");
    const error = await screen.findByRole("alert");
    expect(error.textContent).toContain("Chưa tải được danh sách phiếu thu chi");
    fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
    await screen.findByText("batch-B");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(read.mock.calls.flat()).toEqual(["batch-A", "single-A", "single-B", "batch-B", "batch-B"]);
  });

  it("không gỡ chi tiết phiếu đang mở khi danh sách chuyển bộ lọc", async () => {
    mount("individual");
    fireEvent.click(await screen.findByText("single-A"));
    const detail = await screen.findByText("single-A", { selector: "[role=dialog]" });
    selectB();
    expect(screen.getByRole("dialog")).toBe(detail);
    await screen.findByText("single-B");
    expect(screen.getByRole("dialog").textContent).toBe("single-A");
    await waitFor(() => expect(eligibility).toHaveBeenLastCalledWith(["single-B", "single-A"]));
  });

  it("khôi phục từ khoá rồi chuyển tab ngay khi đang gõ chỉ đọc đúng từ khoá mới", async () => {
    sessionStorage.setItem(`flt:income-expense${mobile ? "-mb" : ""}:search`, JSON.stringify("saved"));
    mount("individual");
    await screen.findByText("single-A-saved");
    fireEvent.change(screen.getByPlaceholderText(/mã phòng/), { target: { value: "fresh" } });
    expect(screen.queryByText("single-A-saved")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Đang tải");
    switchMode(true);
    await screen.findByText("batch-A-fresh");
    expect(read.mock.calls.flat()).toEqual(["single-A-saved", "batch-A-fresh"]);
  });

  it("liên kết thông báo cũ mở đúng thẻ Chưa chi, kèm số phiếu đang chờ chi", async () => {
    mount("individual", "/income-expense?approval_status=UNAPPROVED&layer=PENDING");
    await screen.findByText("single-A");
    expect(seenFilters).toHaveBeenLastCalledWith(expect.objectContaining({ approval_status: "CHUA_CHI", layer: "CASH" }));
    const the = screen.getByRole(mobile ? "button" : "tab", { name: /Chưa chi/ });
    expect(the.textContent).toContain("3");
    expect(mobile ? the.className : the.getAttribute("data-state")).toMatch(mobile ? /\bon\b/ : /^active$/);
    expect(screen.queryByText(/duyệt/i)).toBeNull();
  });
});

describe("Thu chi điện thoại: Chi ngay trên dòng", () => {
  const cho = (allowed: boolean) => ({ "single-A": { state: "CHUA_CHI", pay: { allowed, reason: allowed ? null : "Không giữ sổ" }, warnings: [] } });
  const mo = async () => {
    render(<QueryClientProvider client={client}><MemoryRouter><IncomeExpenseMobilePage /></MemoryRouter></QueryClientProvider>);
    await screen.findByText("single-A");
  };
  it("phiếu Chưa chi mà máy chủ cho Chi: bấm là mở hộp Chi của đúng phiếu", async () => {
    nut = cho(true);
    await mo();
    fireEvent.click(screen.getByRole("button", { name: "Chi phiếu PC-single-A" }));
    expect(pay).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: "single-A" })]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("máy chủ chưa cho Chi thì dòng không có nút, lý do nằm ở tấm chi tiết", async () => {
    nut = cho(false);
    await mo();
    expect(screen.queryByRole("button", { name: /^Chi phiếu/ })).toBeNull();
  });
});
