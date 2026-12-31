// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MaterialReceiptHost from "../MaterialReceiptHost";
import { phieu } from "@/lib/materials/__tests__/mauKhoVatTu";
import { requestMaterialReceipt } from "@/lib/materials/receiptRequest";
import { datLaiMayChu, hien, mayChu } from "./mayChuKhoGia";

vi.mock("@/lib/materials/flowApi", async () => (await import("./mayChuKhoGia")).flowApiGia);
vi.mock("@/contexts/OrganizationContext", async () => (await import("./mayChuKhoGia")).congTyGia);
vi.mock("@/hooks/materials/useMaterialFlow", async original => ({
  ...(await original<typeof import("@/hooks/materials/useMaterialFlow")>()),
  useMaterialFlowAccess: (await import("./mayChuKhoGia")).quyenGia,
}));
vi.mock("sonner", async () => (await import("./mayChuKhoGia")).thongBaoGia);
vi.mock("../VoucherReceiptDialog", async () => ({ default: (await import("./mayChuKhoGia")).BangNhapKhoGia }));

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe("khung tự mở bảng Nhập kho", () => {
  it("giữ danh sách đang mở và đợi yêu cầu mới tới lúc đóng", async () => {
    mayChu.phieu = [phieu(), phieu({ id: "pc-2" })];
    hien(<MaterialReceiptHost formClosed />);
    await act(async () => {
      requestMaterialReceipt({ voucherIds: ["pc-1"] });
    });
    const dialog = await screen.findByRole("dialog", { name: "Nhập kho" });
    expect(dialog.textContent).toContain("Đang mở pc-1");

    await act(async () => {
      requestMaterialReceipt({ voucherIds: ["pc-2"] });
    });
    expect(screen.getByRole("dialog", { name: "Nhập kho" }).textContent).toContain("Đang mở pc-1");

    fireEvent.click(within(dialog).getByRole("button", { name: "Đóng bảng giả" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Nhập kho" })).toBeNull());
    await act(async () => {
      requestMaterialReceipt({ voucherIds: ["pc-2"] });
    });
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Nhập kho" }).textContent).toContain("Đang mở pc-2"));
  });
});
