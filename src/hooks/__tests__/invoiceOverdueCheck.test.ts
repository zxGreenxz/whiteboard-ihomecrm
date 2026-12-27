// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoicesPage from "@/pages/invoices/InvoicesPage";

const h = vi.hoisted(() => ({
  actor: "actor", org: "org", read: vi.fn(), write: vi.fn(), retry: vi.fn(),
  visible: undefined as boolean | undefined, debts: vi.fn(), table: vi.fn(),
}));
vi.mock("@/hooks/useContractDebts", () => ({ useContractDebts: h.debts }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: h.actor } }) }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: h.org }) }));
vi.mock("@/hooks/useInvoices", () => {
  const mutation = () => ({ mutate: h.write, mutateAsync: h.write });
  return {
    useInvoices: h.read, useCancelInvoice: mutation, useBulkCancelInvoices: mutation,
    useRestoreInvoice: mutation, useForceCancelInvoice: mutation,
    // Bắt hồi quy nếu trang đấu nối lại tác vụ cũ khi mount/đổi công ty.
    useCheckOverdueInvoices: mutation,
  };
});
vi.mock("@/hooks/useInvoiceLosses", () => ({ useInvoiceLosses: () => ({ data: { latest: {} }, isSuccess: true }) }));
vi.mock("@/components/invoices/InvoiceLoss", () => ({ InvoiceLossReportButton: () => null }));
vi.mock("@/hooks/use-mobile", () => ({ usePhoneViewport: () => false }));
vi.mock("@/hooks/useMyContext", () => ({ useMyContext: () => ({ data: { isSuper: true } }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock("@/lib/permissionPages", () => ({ canUse: () => true }));
vi.mock("@/hooks/useRoomIdsByCode", () => ({ useRoomIdsByCode: () => ({}) }));
vi.mock("@/hooks/useInvoiceRefundable", () => ({ useInvoiceRefundable: () => ({}) }));
vi.mock("@/hooks/usePersistedState", () => ({ usePersistedState: (_: string, value: unknown) => [value, vi.fn()] }));
vi.mock("@/lib/openedWith", () => ({ useOpenedOnce: () => null }));
vi.mock("@/lib/deferDialog", () => ({ deferDialog: () => () => null }));
vi.mock("@/components/layout/MainLayout", () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/invoices/InvoiceStatsSummary", () => ({ default: () => null }));
vi.mock("@/components/invoices/InvoiceListFilters", () => ({ default: () => null }));
vi.mock("@/components/invoices/InvoiceListToolbar", () => ({ default: () => null }));
vi.mock("@/components/invoices/InvoiceRoundingReportButton", () => ({ default: () => null }));
vi.mock("@/components/invoices/invoiceListColumns", () => ({
  useInvoiceColumnVisibility: () => ({ visibility: h.visible === undefined ? {} : { no_cong_don: h.visible } }),
}));
vi.mock("@/components/invoices/InvoiceListTable", () => ({ default: (props: unknown) => {
  h.table(props);
  return "Danh sách TEST";
} }));

beforeEach(() => {
  h.actor = "actor";
  h.org = "org";
  h.visible = undefined;
  h.debts.mockReturnValue({});
  h.read.mockReturnValue({ data: { data: [], count: 0 }, refetch: h.retry });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Nợ cộng dồn trên danh sách", () => {
  const invoice = { id: "i", organization_id: "org", contract_id: "c", status: "APPROVED", paid_amount: 0, total_amount: 20 };
  it("ẩn cột thì chỉ đọc trước cờ cho người có quyền thu, không tải nợ", () => {
    h.read.mockReturnValue({ data: { data: [invoice], count: 1 } });
    render(createElement(InvoicesPage));
    expect(h.debts).toHaveBeenLastCalledWith("org", ["c"], false, true);
  });
  it.each(["loading", "refreshing", "failed", "refreshFailed"])("không hiện số cũ khi %s", state => {
    h.visible = true;
    h.read.mockReturnValue({ data: { data: [invoice], count: 1 } });
    h.debts.mockReturnValue({ [state]: true, rows: [] });
    const page = render(createElement(InvoicesPage));
    expect(h.debts).toHaveBeenLastCalledWith("org", ["c"], true, true);
    expect(h.table.mock.lastCall?.[0].contractDebts).toBeNull();
    h.debts.mockReturnValue({ rows: [] });
    page.rerender(createElement(InvoicesPage));
    expect(h.table.mock.lastCall?.[0].contractDebts).toEqual([]);
  });
  it("tắt thu theo hợp đồng, trang có hai công ty dùng số tiền của từng tờ", () => {
    h.visible = true;
    h.read.mockReturnValue({ data: { data: [invoice, { ...invoice, id: "j", contract_id: "d", organization_id: "other" }], count: 2 } });
    render(createElement(InvoicesPage));
    expect(h.debts).toHaveBeenLastCalledWith("org", ["c", "d"], false, false);
    expect(h.table.mock.lastCall?.[0].contractDebts).toBeUndefined();
  });
});

describe("Mở danh sách chỉ đọc, lịch máy chủ chịu trách nhiệm quá hạn", () => {
  it.each(["+07:00", "+09:00"])("mở hai tab qua nửa đêm và sau 10 phút ở %s", offset => {
    vi.useFakeTimers();
    for (const when of ["2026-12-31T23:58", "2027-01-01T00:02", "2027-01-01T00:14"]) {
      vi.setSystemTime(new Date(when + offset));
      render(createElement(InvoicesPage));
    }
    expect(h.read.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(h.write).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("invoices:overdue-checked-at:actor:org")).toBeNull();
  });

  it("đổi tài khoản, công ty và mất phiên không kích hoạt ghi", () => {
    const page = render(createElement(InvoicesPage));
    h.org = "org2";
    page.rerender(createElement(InvoicesPage));
    h.actor = "other";
    page.rerender(createElement(InvoicesPage));
    h.actor = "";
    page.rerender(createElement(InvoicesPage));
    expect(h.read.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(h.write).not.toHaveBeenCalled();
  });

  it.each(["42501", "PGRST202", "offline"])("đọc lỗi %s chỉ thử đọc lại, không tự ghi dự phòng", code => {
    h.read.mockReturnValue({ isError: true, error: { code }, refetch: h.retry });
    render(createElement(InvoicesPage));
    fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(h.retry).toHaveBeenCalledOnce();
    expect(h.write).not.toHaveBeenCalled();
  });

  it("có hóa đơn chưa thu và thu một phần đã đến hạn vẫn chỉ hiển thị", () => {
    const data = ["APPROVED", "PARTIAL_PAID"].map((status, i) => ({
      id: String(i), status, paid_amount: i * 2000000, total_amount: 5000000, due_date: "2020-01-01",
    }));
    h.read.mockReturnValue({ data: { data, count: data.length } });
    render(createElement(InvoicesPage));
    expect(screen.getByText("Danh sách TEST")).toBeTruthy();
    expect(h.write).not.toHaveBeenCalled();
  });

  it.each(["hooks/useInvoices.ts", "pages/invoices/InvoicesPage.tsx", "pages/invoices/InvoicesMobilePage.tsx"])(
    "%s không còn lệnh quét, RPC hay cập nhật OVERDUE trực tiếp", path => {
      const source = readFileSync("src/" + path, "utf8");
      expect(source).not.toMatch(/mark_overdue_invoices_v1|invoice_overdue_tick_v1|checkOverdueOnce|useCheckOverdueInvoices/);
      expect(source).not.toMatch(/\.update\(\s*\{[^}]*status\s*:\s*["']OVERDUE["']/);
    },
  );
});
