// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LeadReceipt } from "../LeadReceipt";

const mocks = vi.hoisted(() => ({ receipt: vi.fn(), settlements: vi.fn() }));
vi.mock("@/hooks/useLeads", () => ({ useLeadDepositReceipt: mocks.receipt }));
vi.mock("@/hooks/useReservationSettlement", () => ({ useReservationSettlements: mocks.settlements }));

const ready = (data: unknown) => ({ data, status: "success", fetchStatus: "idle", isError: false, isLoading: false });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("không suy ra đã thu tiền từ trạng thái chuyển đổi", () => {
  mocks.receipt.mockReturnValue(ready(null));
  mocks.settlements.mockReturnValue(ready(null));
  render(<LeadReceipt leadId="lead" />);
  expect(screen.getByText(/Chưa xác minh/)).toBeTruthy();
  expect(mocks.settlements).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
});

it("phiếu huỷ không được trình bày là đã duyệt hoặc đã hoàn", () => {
  mocks.receipt.mockReturnValue(ready({ id: "a", code: "PT01", approval_status: "CANCELLED" }));
  mocks.settlements.mockReturnValue(ready(null));
  render(<LeadReceipt leadId="lead" />);
  expect(screen.getByText("PT01").parentElement?.textContent).toContain("Đã huỷ");
  expect(mocks.settlements).toHaveBeenCalledWith({ sourceVoucherId: "a", enabled: false });
});

it.each([
  ["PENDING", "Chờ hoàn cọc"],
  ["PAID", "Đã hoàn cọc"],
  ["NOT_REQUIRED", "Đã quyết toán, không phải hoàn"],
])("chỉ đọc trạng thái %s của phiếu cọc đã liên kết", (refundState, label) => {
  mocks.receipt.mockReturnValue(ready({ id: "a", code: "PT01", approval_status: "APPROVED" }));
  mocks.settlements.mockReturnValue(ready({ rows: [
    { sourceVoucherId: "b", refundState: "PAID", refundVoucherId: "wrong" },
    { sourceVoucherId: "a", refundState, refundVoucherId: refundState === "PAID" ? "PC01" : null },
  ] }));
  render(<LeadReceipt leadId="lead" />);
  expect(mocks.settlements).toHaveBeenCalledWith({ sourceVoucherId: "a", enabled: true });
  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.queryByText(/wrong/)).toBeNull();
  expect(Boolean(screen.queryByText(/PC01/))).toBe(refundState === "PAID");
});
