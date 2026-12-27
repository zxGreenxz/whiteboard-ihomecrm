// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReservationPendingRefundList } from "../ReservationPendingRefundList";

const state = vi.hoisted(() => ({ perms: undefined as unknown }));
const row = (id: string, buildingId: string, buildingName: string) => ({ id, buildingId, buildingName, voucherCode: `PT-${id}`, payerName: "Khách Demo", roomName: "101", refundRemaining: 500_000 });
vi.mock("@/hooks/useReservationSettlement", () => ({
  useInfiniteReservationSettlements: () => ({ data: { pages: [{ rows: [row("A", "toa-a", "Toà A"), row("B", "toa-b", "Toà B")] }] }, isLoading: false, error: null }),
}));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: state.perms }) }));
vi.mock("../ReservationRefundDialog", () => ({ ReservationRefundDialog: () => null }));

const theCua = (ma: string) => within(screen.getByText(ma).parentElement!.parentElement!);
beforeEach(() => { state.perms = undefined; });
afterEach(cleanup);

describe("ReservationPendingRefundList: quyền hoàn tiền theo toà", () => {
  it("đủ hai quyền máy chủ đòi thì có nút Hoàn tiền", () => {
    state.perms = { deposits: { refund: true }, income_expenses: { approve: true } };
    render(<ReservationPendingRefundList />);
    expect(screen.getAllByRole("button", { name: "Hoàn tiền" })).toHaveLength(2);
  });
  it("thiếu quyền thì nêu đúng quyền còn thiếu thay cho nút biến mất", () => {
    state.perms = { deposits: { refund: true }, income_expenses: { view: true } };
    render(<ReservationPendingRefundList />);
    expect(screen.queryByRole("button", { name: "Hoàn tiền" })).toBeNull();
    expect(screen.getAllByText("Bạn chưa hoàn tiền được: cần quyền «Duyệt phiếu thu chi» ở toà này.")).toHaveLength(2);
  });
  it("quyền chỉ có ở một toà thì chỉ khoản của toà đó mở được", () => {
    const chiToaA = { org_wide: false, building_ids: ["toa-a"] };
    state.perms = { deposits: { refund: { org_wide: true, building_ids: [] } }, income_expenses: { approve: chiToaA } };
    render(<ReservationPendingRefundList />);
    expect(theCua("PT-A").getByRole("button", { name: "Hoàn tiền" })).toBeTruthy();
    expect(theCua("PT-B").queryByRole("button", { name: "Hoàn tiền" })).toBeNull();
    expect(theCua("PT-B").getByText(/«Duyệt phiếu thu chi» ở toà này/)).toBeTruthy();
  });
  it("chưa đọc xong quyền thì chưa nói thiếu quyền", () => {
    render(<ReservationPendingRefundList />);
    expect(screen.queryByText(/Bạn chưa hoàn tiền được/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Hoàn tiền" })[0]).toHaveProperty("disabled", true);
  });
});
