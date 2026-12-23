// @vitest-environment jsdom
// Báo cáo LN lúc chờ số (23/12/2026, chống nhảy trang): khối nào sẽ có khi số tới thì phải chiếm chỗ ngay từ đầu, khối
// về sau số chính không được chèn thêm vào giữa phần đang xem. Test này giữ phần KHUNG; độ xô lệch thật đo trên trình
// duyệt. Số liệu giả, tròn.
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccrualReportResult, AccrualReportRow } from "@/hooks/useAccrualReport";
import type { InvoiceAmountParts } from "@/lib/invoiceAmountParts";

type Nguon = { data?: unknown; isError?: boolean; isLoading?: boolean; isFetched?: boolean; failureCount?: number };
type Doc<T> = Nguon & { data?: T };
const h = vi.hoisted(() => ({
  /** Trạng thái query như TanStack trả: {} = đang tải lần đầu, có data = xong, isError = hỏng hẳn. */
  query: (d: { data?: unknown; isError?: boolean }) => ({
    refetch: vi.fn(), isError: false, isLoading: !d.data && !d.isError, isFetching: !d.data && !d.isError,
    isFetched: !!d.data || !!d.isError, failureCount: d.isError ? 1 : 0, isPlaceholderData: false, ...d,
  }),
  phone: false,
  phong: "all",
  loai: undefined as string | undefined,
  phanBo: true,
  side: "income" as "income" | "expense",
  chonToa: [] as string[],
  coToa: true,
  chinh: undefined as unknown,
  ghiChu: {} as Nguon,
  hoaDon: {} as Nguon,
  mucPhi: {} as Nguon,
  chuNha: {} as Nguon,
  tach: {} as Nguon & { isPlaceholderData?: boolean; isFetching?: boolean },
  sauChot: 0,
  sauThang: { isPending: true } as { data?: unknown; isPending: boolean; isPlaceholderData?: boolean },
}));

vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => h.phone }));
vi.mock("@/hooks/usePersistedState", () => ({
  usePersistedState: (key: string, fallback: unknown) => [
    key.endsWith(":month") ? "12-2026" : key.endsWith(":ym") ? { m: 12, y: 2026 }
      : key.endsWith(":buildingIds") ? h.chonToa : key.endsWith(":side") ? h.side : key.endsWith(":roomId") ? h.phong
      : key.endsWith(":voucherType") ? h.loai ?? fallback : key.endsWith(":accrualMode") ? h.phanBo : fallback,
    vi.fn(),
  ],
}));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org" }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: { __superadmin: true } }) }));
vi.mock("@/hooks/useBuildings", () => ({
  useBuildings: () => h.coToa
    ? { isSuccess: true, data: [{ id: "b1", name: "Toà A", organization_id: "org" }, { id: "b2", name: "Toà B", organization_id: "org" }] }
    : { isSuccess: false, data: undefined },
}));
vi.mock("@/hooks/useAccrualReport", () => ({
  useAccrualMonthReport: () => ({ data: h.chinh, isLoading: !h.chinh, isError: false, refetch: vi.fn() }),
}));
vi.mock("@/hooks/useProfitPostLock", () => ({
  useProfitPostLockReport: ({ accrual }: { accrual: unknown }) => ({
    accrual, isLoading: false, isError: false, entries: [], count: h.sauChot, income: 0, expense: 0, warnings: [],
  }),
}));
vi.mock("@/hooks/useProfitCashReport", () => ({
  useProfitCashReport: () => ({ isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("@/hooks/useInvoices", () => ({ useInvoice: () => ({}) }));
vi.mock("@/hooks/useProfitReportInvoices", () => ({ useProfitReportInvoices: () => h.query(h.hoaDon) }));
vi.mock("@/hooks/useReports", () => ({ useVacantRoomNotes: () => h.query(h.ghiChu) }));
vi.mock("@/hooks/useFeeConfigMatrix", () => ({ useFeeConfigMatrix: () => h.query(h.mucPhi) }));
vi.mock("@/hooks/useLandlordSettlement", () => ({ useLandlordIhomeProfit: () => h.query(h.chuNha) }));
vi.mock("@/hooks/useUiPreferences", () => ({
  useUiPrefBool: (_key: string, fallback: boolean) => fallback,
  useSetUiPreference: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useIncomeExpenseTypes", () => ({
  useHiddenInReportTypes: () => ({ data: [] }),
  useIncomeExpenseTypes: () => ({ data: [] }),
}));
vi.mock("@/hooks/useInvoiceAmountParts", () => ({
  useInvoiceAmountParts: () => h.query(h.tach),
}));
vi.mock("@/hooks/useFinancialAnalysis", () => ({ useFaMonthlyPnl: () => h.sauThang }));
vi.mock("@/components/invoices/PaymentsSummaryDialog", () => ({ default: () => null }));
vi.mock("@/components/invoices/InvoiceDetailModal", () => ({ default: () => null }));
vi.mock("@/components/income-expenses/IncomeExpenseForm", () => ({ default: () => null }));
vi.mock("@/components/reports/MissingExpenseSettingsDialog", () => ({ default: () => null }));
vi.mock("@/components/reports/ProfitVerificationBar", () => ({ default: () => null }));
vi.mock("@/components/reports/ProfitCommissionChecks", () => ({ default: () => <section data-testid="hoa-hong" /> }));
vi.mock("@/components/reports/ProfitPostLockNotice", () => ({ default: ({ count }: { count: number }) => count > 0 ? <i data-testid="chip-sau-chot" /> : null }));
vi.mock("@/components/reports/ProfitReportChecks", () => ({ default: () => <i data-testid="chip-bo-do" /> }));
vi.mock("@/components/reports/ProfitAlertsMobile", () => ({ default: () => null }));
vi.mock("@/components/buildings/BuildingFilterSelect", () => ({ BuildingFilterSelect: () => null }));
vi.mock("@/components/ui/searchable-select", () => ({ SearchableSelect: () => null }));
vi.mock("@/components/shareholders/profitMobileShared", async (thatRa) => ({
  ...(await thatRa<typeof import("@/components/shareholders/profitMobileShared")>()), MobileHeader: () => null,
}));

import ProfitDistributionContent from "../ProfitDistributionReport";
import { ProfitHubShell } from "../ProfitHubShell";

const dong = (over: Partial<AccrualReportRow>): AccrualReportRow => ({
  itemId: "i", voucherId: "v", voucherName: "Phiếu mẫu", voucherCode: null, buildingId: "b1", buildingName: "Toà A",
  voucherDate: "2026-12-05", roomName: "101", roomId: "r1", typeName: "Tiền phòng", category: null, typeId: null,
  startDate: "2026-12-01", endDate: "2026-12-31", income: 0, expense: 0, countsInBusinessResult: true,
  invoiceId: null, approvalStatus: "APPROVED", ...over,
});
const SO_CHINH: AccrualReportResult = {
  totalIncome: 6_000_000, totalExpense: 2_000_000, difference: 4_000_000, pendingIncome: 0, pendingExpense: 0, pendingCount: 0,
  rows: [
    dong({ itemId: "thu-hd", voucherId: "v1", income: 5_000_000, invoiceId: "hd1" }),
    dong({ itemId: "thu-khac", voucherId: "v2", income: 1_000_000, typeName: "Thu khác", roomName: "102", roomId: "r2" }),
    dong({ itemId: "chi", voucherId: "v3", expense: 2_000_000, typeName: "Tiền nhà", roomName: null, roomId: null }),
  ],
};
const PHAN_TACH: InvoiceAmountParts = {
  rent: 4_000_000, electric: 600_000, water: 200_000, service: 200_000, other: 0, discount: 0, debt: 0, rounding: 0,
  invoice_amount: 5_000_000, partial: false,
};
const xong = <T,>(data: T): Doc<T> => ({ data, isError: false });
const HOA_DON = xong({ totals: new Map(), firstDetails: new Map(), rentPeriods: new Map() });

/** Số chính và các nguồn hỏi song song đã về; phần tách, sáu tháng, bộ dò tuỳ từng ca. */
function soChinhVe() {
  h.chinh = SO_CHINH;
  h.ghiChu = xong(new Map());
  h.hoaDon = HOA_DON;
}
function tatCaVe() {
  soChinhVe();
  h.mucPhi = xong([]);
  h.chuNha = xong([]);
  h.tach = xong(new Map([["thu-hd", PHAN_TACH]]));
  h.sauThang = { data: [{ month: "2026-11-01", net: 2_000_000 }, { month: "2026-12-01", net: 3_000_000 }], isPending: false };
}
// dải hero thật: thẻ số và chip đi qua ProfitHubSlot
const trang = () => h.phone ? <ProfitDistributionContent />
  : <ProfitHubShell tabs={[]}><ProfitDistributionContent /></ProfitHubShell>;
const dem = (selector: string) => document.querySelectorAll(selector).length;

beforeEach(() => {
  Object.assign(h, {
    phone: false, side: "income", chonToa: [], coToa: true, phong: "all", loai: undefined, phanBo: true, sauChot: 0, chinh: undefined, ghiChu: {}, hoaDon: {}, mucPhi: {},
    chuNha: {}, tach: {}, sauThang: { isPending: true },
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Máy tính", () => {
  it("chưa có số nào: mọi khối đã có mặt, không có số 0 trông như số thật", () => {
    h.coToa = false;
    render(trang());
    for (const side of ["income", "expense"]) {
      expect(screen.getAllByTestId(`profit-wait-row-${side}`)).toHaveLength(6);
      expect(screen.getByTestId(`profit-categories-${side}`).textContent).toBe("Theo hạng mục");
      expect(screen.queryByTestId(`profit-count-${side}`)).toBeNull();
    }
    expect(dem(".ph-panel__scroll--wait")).toBe(2);
    expect(dem(".ph-panel__foot")).toBe(2);
    // dưới Doanh thu, Chi phí, Lợi nhuận: một dòng phụ; Lợi nhuận thêm dòng "Của iHome"
    expect(dem(".ph-kpi__sub")).toBe(3);
    expect(dem(".ph-kpi__ihome")).toBe(1);
    expect(dem(".min-h-\\[46px\\]")).toBe(1); // chỗ của khối hoa hồng
    const chu = [...document.querySelectorAll(".ph-kpis, .ph-panel")].map((el) => el.textContent).join(" ");
    expect(chu).not.toMatch(/0 khoản|0\s₫/);
    // khung chờ không có chữ (chữ "Đang tải…" chỉ cho trình đọc màn hình)
    for (const el of screen.getAllByText(/Đang tải/)) expect(el.className).toBe("sr-only");
  });

  it("số ở thẻ hiện ngay; dòng iHome và dòng so tháng trước chưa về thì vẫn giữ chỗ", () => {
    soChinhVe();
    const { rerender } = render(trang());
    const the = document.querySelectorAll(".ph-kpis .ph-kpi")[2] as HTMLElement;
    expect(the.textContent).toMatch(/4\.000\.000/);
    const chuaVe = [...the.children].map((el) => el.className.split(" ")[0]);
    tatCaVe();
    h.chuNha = xong([{ building_id: "b1", period_month: "2026-12-01", landlord_share: 0, status: "LOCKED" }]);
    rerender(trang());
    expect(the.textContent).toMatch(/so với T11\/2026/);
    // dòng so tháng trước vào đúng chỗ đã giữ; dòng iHome cũng vậy khi có toà vận hành
    expect(chuaVe.filter((c) => c === "ph-kpi__sub")).toHaveLength(1);
    expect(chuaVe.filter((c) => c === "ph-kpi__ihome")).toHaveLength(1);
    expect(the.querySelectorAll(".ph-kpi__sub")).toHaveLength(1);
  });

  it("sáu tháng còn là số của tháng trước (hook giữ tạm) thì không hiện phần trăm", () => {
    tatCaVe();
    h.sauThang = { ...h.sauThang, isPlaceholderData: true };
    const { rerender } = render(trang());
    expect(document.body.textContent).not.toMatch(/so với T/);
    h.sauThang = { ...h.sauThang, isPlaceholderData: false };
    rerender(trang());
    expect(document.body.textContent).toMatch(/▲ \+50,0% so với T11\/2026/);
  });

  it("phần tách chưa về: dòng hoá đơn đã có hình bảng cột và số tổng, bốn ô là vạch xám; về thì điền vào đúng ô", () => {
    soChinhVe();
    const { rerender } = render(trang());
    const [hoaDon, thuKhac] = screen.getAllByTestId("profit-income-row");
    expect(hoaDon.className).toContain("ph-row--parts");
    expect(within(hoaDon).getAllByTestId("income-part-wait")).toHaveLength(4);
    expect(hoaDon.textContent).toMatch(/5\.000\.000/);
    expect(within(thuKhac).queryByTestId("income-part-wait")).toBeNull(); // không gửi đi tách thì không chờ
    expect(screen.getByTestId("profit-categories-income").textContent).toBe("Theo hạng mục");
    const khung = { lop: hoaDon.className, cot: hoaDon.style.gridTemplateColumns, con: hoaDon.childElementCount };

    h.tach = xong(new Map([["thu-hd", PHAN_TACH]]));
    rerender(trang());
    const sau = screen.getAllByTestId("profit-income-row")[0];
    expect(within(sau).queryByTestId("income-part-wait")).toBeNull();
    expect(within(sau).getAllByTestId("income-part-cell")).toHaveLength(4);
    expect({ lop: sau.className, cot: sau.style.gridTemplateColumns, con: sau.childElementCount }).toEqual(khung);
    expect(screen.getByTestId("profit-categories-income").textContent).toMatch(/Theo hạng mục \(\d+\)/);
  });

  it("phần tách lỗi thì trả về danh sách cũ, không để vạch xám mãi", () => {
    soChinhVe();
    h.tach = { isError: true };
    render(trang());
    expect(screen.queryAllByTestId("income-part-wait")).toHaveLength(0);
    expect(screen.getAllByTestId("profit-income-row")[0].className).not.toContain("ph-row--parts");
    expect(screen.getByText(/Chưa tách được/)).toBeTruthy();
  });

  it.each([["ghi chú phòng", "ghiChu"], ["hoá đơn của tháng", "hoaDon"]] as const)(
    "%s chưa về: danh sách khoản thu đợi, số tổng và khoản chi vẫn hiện; lỗi thì thôi đợi", (_ten, nguon) => {
      soChinhVe();
      h[nguon] = {};
      const { rerender } = render(trang());
      expect(screen.queryAllByTestId("profit-income-row")).toHaveLength(0);
      expect(screen.getAllByTestId("profit-wait-row-income")).toHaveLength(6);
      expect(screen.getByTestId("profit-count-income").textContent).toBe("2 khoản");
      expect(screen.getAllByTestId("profit-expense-row")).toHaveLength(1);
      h[nguon] = { isError: true };
      rerender(trang());
      expect(screen.getAllByTestId("profit-income-row")).toHaveLength(2);
    });

  // Ba lúc không được bắt danh sách đợi: nguồn phụ vừa hỏng một lượt (đang thử lại), mất mạng giữa chừng, và đang tải lại sau
  // khi đã hỏng (danh sách đang xem không được biến mất).
  it.each([
    ["đang thử lại sau một lượt hỏng", { failureCount: 1 }],
    ["mất mạng, nằm chờ mạng", { isLoading: false }],
    ["đã hỏng, đang tải lại", { isFetched: true }],
  ] as const)("nguồn phụ %s: danh sách hiện, không đứng khung chờ", (_ten, trangThai) => {
    for (const nguon of ["ghiChu", "hoaDon"] as const) {
      soChinhVe();
      h[nguon] = { ...trangThai };
      render(trang());
      expect(screen.getAllByTestId("profit-income-row")).toHaveLength(2);
      cleanup();
    }
    soChinhVe();
    Object.assign(h, { chonToa: ["b1"], mucPhi: { ...trangThai }, chuNha: { ...trangThai } });
    render(trang());
    expect(screen.getAllByTestId("profit-expense-row").length).toBeGreaterThan(0);
  });

  it("nguồn phụ treo quá 8 giây thì hiện danh sách không có nó", () => {
    vi.useFakeTimers();
    soChinhVe();
    h.ghiChu = {};
    render(trang());
    act(() => { vi.advanceTimersByTime(7_900); });
    expect(screen.queryAllByTestId("profit-income-row")).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getAllByTestId("profit-income-row")).toHaveLength(2);
  });

  // Bộ lọc tắt bớt nguồn phụ: nguồn đang tắt đứng ở trạng thái chưa tải mãi, không được đợi nó.
  it.each([
    ["lọc một phòng", { phong: "r1" }, "profit-income-row"],
    ["chỉ khoản chi", { loai: "EXPENSE" }, "profit-expense-row"],
    ["chỉ khoản thu", { loai: "INCOME", chonToa: ["b1"] }, "profit-income-row"],
  ] as const)("%s: nguồn đang tắt không giữ danh sách lại", (_ten, loc, dongHien) => {
    soChinhVe();
    const tat = { isLoading: false };
    Object.assign(h, loc, { mucPhi: tat, chuNha: tat }, "loai" in loc && loc.loai === "INCOME" ? {} : { ghiChu: tat });
    render(trang());
    expect(screen.getAllByTestId(dongHien).length).toBeGreaterThan(0);
  });

  it("có phiếu mới trong tháng: phần tách cũ còn trùng dòng thì khối hạng mục giữ nguyên, không xoá trắng", () => {
    tatCaVe();
    const { rerender } = render(trang());
    const truoc = screen.getByTestId("profit-categories-income").textContent;
    expect(truoc).toMatch(/Theo hạng mục \(\d+\)/);
    h.tach = { data: h.tach.data, isPlaceholderData: true, isFetching: true, isFetched: false };
    rerender(trang());
    expect(screen.getByTestId("profit-categories-income").textContent).toBe(truoc);
    expect(screen.queryAllByTestId("income-part-wait")).toHaveLength(0);
    // số giữ tạm của tháng khác, không trùng dòng nào: vẫn vẽ vạch xám
    h.tach = { ...h.tach, data: new Map([["thang-khac", PHAN_TACH]]) };
    rerender(trang());
    expect(screen.getAllByTestId("income-part-wait")).toHaveLength(4);
  });

  it("chip phát sinh sau chốt và chip chờ duyệt hiện cùng số chính, không đợi bộ dò", () => {
    soChinhVe();
    h.sauChot = 1;
    h.chinh = { ...SO_CHINH, pendingCount: 2, pendingIncome: 3_000_000 };
    render(trang());
    expect(screen.queryByTestId("chip-bo-do")).toBeNull();
    expect(screen.getByTestId("chip-sau-chot")).toBeTruthy();
    expect(screen.getByText(/2 phiếu chờ duyệt/)).toBeTruthy();
  });

  it("chip cảnh báo đợi đủ nguồn rồi hiện một lượt; nguồn lỗi thì vẫn hiện", () => {
    tatCaVe();
    h.mucPhi = {};
    const { rerender } = render(trang());
    expect(screen.queryByTestId("chip-bo-do")).toBeNull();
    expect(dem(".ph-chips > .ph-chip--all")).toBe(1); // chip kiểm chứng luôn có, và báo giữ chỗ hai dòng
    h.mucPhi = { isError: true };
    rerender(trang());
    expect(screen.getByTestId("chip-bo-do")).toBeTruthy();
  });

  it("lọc một toà: không chừa chỗ dòng iHome, không chừa hai dòng chip; khoản chi đợi bộ dò chèn dòng thiếu phiếu", () => {
    h.chonToa = ["b1"];
    soChinhVe();
    const { rerender } = render(trang());
    expect(dem(".ph-kpi__ihome")).toBe(0);
    expect(dem(".ph-chip--all")).toBe(0);
    expect(dem(".ph-kpi__grow--all")).toBe(0);
    expect(screen.queryAllByTestId("profit-expense-row")).toHaveLength(0);
    h.mucPhi = xong([]);
    h.chuNha = xong([]);
    rerender(trang());
    expect(screen.getAllByTestId("profit-expense-row").length).toBeGreaterThan(1); // khoản thật + dòng "chưa có phiếu"
  });
});

describe("Điện thoại", () => {
  beforeEach(() => { h.phone = true; });

  it("chưa có số nào: sáu thẻ xám, khối hạng mục và chân thẻ tổng đã có mặt", () => {
    render(trang());
    expect(screen.getAllByTestId("profit-mobile-wait-row")).toHaveLength(6);
    expect(screen.getByTestId("profit-categories-income").textContent).toBe("Theo hạng mục");
    expect(screen.getByTestId("ihome-wait")).toBeTruthy();
  });

  it("lọc một toà thì không chừa chân thẻ cho dòng iHome", () => {
    h.chonToa = ["b1"];
    render(trang());
    expect(screen.queryByTestId("ihome-wait")).toBeNull();
  });

  it("phần tách chưa về: thẻ hoá đơn đã có khung bốn ô; về thì điền vào đúng ô", () => {
    soChinhVe();
    const { rerender } = render(trang());
    const [hoaDon, thuKhac] = screen.getAllByTestId("profit-mobile-row-income");
    expect(within(hoaDon).getAllByTestId("income-part-wait").map((el) => el.textContent)).toEqual(["Tiền phòng", "Điện", "Nước", "PDV"]);
    expect(within(thuKhac).queryByTestId("profit-mobile-parts")).toBeNull();
    const con = hoaDon.childElementCount;
    tatCaVe();
    rerender(trang());
    const sau = screen.getAllByTestId("profit-mobile-row-income")[0];
    expect(within(sau).getAllByTestId("income-part-cell")).toHaveLength(4);
    expect(sau.childElementCount).toBe(con);
  });

  it("ghi chú phòng chưa về thì danh sách khoản thu đợi, thẻ tổng vẫn có số", () => {
    soChinhVe();
    h.ghiChu = {};
    render(trang());
    expect(screen.queryAllByTestId("profit-mobile-row-income")).toHaveLength(0);
    expect(screen.getAllByTestId("profit-mobile-wait-row")).toHaveLength(6);
    expect(screen.getByText("LỢI NHUẬN").parentElement?.textContent).toMatch(/\d/);
  });

  it("bên khoản chi, lọc một toà: đợi bộ dò rồi mới hiện danh sách", () => {
    Object.assign(h, { side: "expense", chonToa: ["b1"] });
    soChinhVe();
    const { rerender } = render(trang());
    expect(screen.queryAllByTestId("profit-mobile-row-expense")).toHaveLength(0);
    h.mucPhi = xong([]);
    h.chuNha = xong([]);
    rerender(trang());
    expect(screen.getAllByTestId("profit-mobile-row-expense").length).toBeGreaterThan(1);
  });
});
