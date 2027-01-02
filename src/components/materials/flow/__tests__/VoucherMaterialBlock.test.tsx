// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phieu, quyetDinh } from "@/lib/materials/__tests__/mauKhoVatTu";
import type { FlowReceipt, FlowVoucher } from "@/types/materialFlow";
import VoucherMaterialBlock from "../VoucherMaterialBlock";
import { datLaiMayChu, giuCuaGhi, hien, mayChu } from "./mayChuKhoGia";

vi.mock("@/lib/materials/flowApi", async () => (await import("./mayChuKhoGia")).flowApiGia);
vi.mock("@/contexts/OrganizationContext", async () => (await import("./mayChuKhoGia")).congTyGia);
vi.mock("@/hooks/materials/useMaterialFlow", async original => ({
  ...(await original<typeof import("@/hooks/materials/useMaterialFlow")>()),
  useMaterialFlowAccess: (await import("./mayChuKhoGia")).quyenGia,
}));
vi.mock("sonner", async () => (await import("./mayChuKhoGia")).thongBaoGia);
vi.mock("../VoucherReceiptDialog", async () => ({ default: (await import("./mayChuKhoGia")).BangNhapKhoGia }));

const receipt: FlowReceipt = {
  purchase_id: "pn-1", code: "PN-1", purchase_date: "2026-12-31", vendor_name: null, notes: null,
  outside_amount: 0, voucher_total: 80_000, created_by_name: null, created_at: "2026-12-31T05:00:00Z",
  lines: [{
    id: "d-1", material_id: "day", material_name: "dây điện", unit: "m", quantity: 2.5, unit_price: 32_000,
    line_total: 80_000, source_text: null, used_quantity: 2.5, used_added: 2.5,
    used_job_id: null, used_job_title: null, used_at_place: true,
  }],
};

async function showBlock(values: Partial<FlowVoucher>) {
  mayChu.phieu = [phieu({ room_name: "302", ...values })];
  hien(<VoucherMaterialBlock voucherId="pc-1" typeIds={["loai-nuoc"]} />);
  return within(await screen.findByTestId("voucher-material-block"));
}

async function openRemoval() {
  const block = await showBlock({ approval_status: "CANCELLED", issue: "CANCELLED", receipt });
  fireEvent.click(block.getByRole("button", { name: "Gỡ khỏi kho" }));
  return within(await screen.findByRole("alertdialog"));
}

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe("Kho vật tư trong phiếu chi", () => {
  it.each([
    ["2027-01-03", "Hàng chưa về, dự kiến 03/01/2027"],
    [null, "Hàng chưa về"],
  ])("chờ hàng với ngày dự kiến %s có một nút Hàng đã về", async (expected_on, message) => {
    const block = await showBlock({ review: quyetDinh({ state: "WAITING", expected_on }) });
    expect(block.getByText(String(message))).toBeTruthy();
    expect(block.getAllByRole("button")).toHaveLength(1);
    const button = block.getByRole("button", { name: "Hàng đã về" });
    expect(button.classList.contains("w-full")).toBe(true);
    expect(button.classList.contains("h-11")).toBe(true);
  });

  it("ghi số lượng lẻ và phòng dùng ngay khi đã nhập", async () => {
    const block = await showBlock({ receipt });
    expect(block.getByText("dây điện ×2,5 · dùng tại 302")).toBeTruthy();
    expect(block.queryByText(/Phiếu chi đổi từ/)).toBeNull();
  });

  it("phiếu đổi tiền hiện hai số tiền và Sửa lại mở đúng phiếu", async () => {
    const block = await showBlock({ receipt, issue: "AMOUNT_CHANGED", total_amount: 90_000 });
    expect(block.getByText("Phiếu chi đổi từ 80.000 đ thành 90.000 đ")).toBeTruthy();
    expect(block.queryByRole("button", { name: "Gỡ khỏi kho" })).toBeNull();
    fireEvent.click(block.getByRole("button", { name: "Sửa lại" }));
    expect((await screen.findByRole("dialog", { name: "Nhập kho" })).textContent).toContain("Đang mở pc-1");
  });

  it("không có quyền sửa thì vẫn thấy cảnh báo nhưng không thể Sửa lại", async () => {
    mayChu.quyen.canEdit = false;
    const block = await showBlock({ receipt, issue: "AMOUNT_CHANGED", total_amount: 90_000 });
    expect(block.getByText(/Phiếu chi đổi từ/)).toBeTruthy();
    expect(block.getByRole("button", { name: "Sửa lại" }).hasAttribute("disabled")).toBe(true);
  });

  it("đang gỡ thì khoá cả hai nút, gỡ thành công mới đóng", async () => {
    const dialog = await openRemoval();
    const confirm = dialog.getByRole("button", { name: "Gỡ khỏi kho" });
    const cancel = dialog.getByRole("button", { name: "Huỷ" });
    const release = giuCuaGhi();
    try {
      fireEvent.click(confirm);
      await waitFor(() => expect(mayChu.goi.go).toHaveLength(1));
      expect(screen.queryByRole("alertdialog")).not.toBeNull();
      expect(confirm.hasAttribute("disabled")).toBe(true);
      expect(cancel.hasAttribute("disabled")).toBe(true);
      fireEvent.click(confirm);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(screen.queryByRole("alertdialog")).not.toBeNull();
    } finally {
      release();
    }
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mayChu.goi.go).toHaveLength(1);
    expect(mayChu.thongBao.map(t => t.chu)).toEqual(["Đã gỡ vật tư khỏi kho."]);
    await waitFor(() => expect(screen.queryByTestId("voucher-material-block")).toBeNull());
  });

  it("gỡ hỏng báo lỗi ngay trong hộp, cho thử lại và xoá lỗi khi đóng", async () => {
    mayChu.loiGhi = ["Kho đang bận."];
    const dialog = await openRemoval();
    fireEvent.click(dialog.getByRole("button", { name: "Gỡ khỏi kho" }));
    await waitFor(() => expect(mayChu.goi.go).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).not.toBeNull();
    expect((await dialog.findByRole("alert")).textContent).toBe("Kho đang bận.");
    expect(mayChu.thongBao).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Huỷ" }));
    fireEvent.click(screen.getByRole("button", { name: "Gỡ khỏi kho" }));
    const reopened = within(await screen.findByRole("alertdialog"));
    expect(reopened.queryByRole("alert")).toBeNull();
    fireEvent.click(reopened.getByRole("button", { name: "Gỡ khỏi kho" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mayChu.goi.go).toHaveLength(2);
  });
});
