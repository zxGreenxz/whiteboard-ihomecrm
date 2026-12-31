// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VoucherReceiptDialog from "../VoucherReceiptDialog";
import { phieu } from "@/lib/materials/__tests__/mauKhoVatTu";
import { datLaiMayChu, hien, mayChu } from "./mayChuKhoGia";

vi.mock("@/lib/materials/flowApi", async () => (await import("./mayChuKhoGia")).flowApiGia);
vi.mock("@/contexts/OrganizationContext", async () => (await import("./mayChuKhoGia")).congTyGia);
vi.mock("@/hooks/materials/useMaterialVoucherAi", async () => (await import("./mayChuKhoGia")).aiGia);
vi.mock("@/hooks/materials/useMaterialFlow", async original => ({
  ...(await original<typeof import("@/hooks/materials/useMaterialFlow")>()),
  useMaterialFlowAccess: (await import("./mayChuKhoGia")).quyenGia,
}));
vi.mock("sonner", async () => (await import("./mayChuKhoGia")).thongBaoGia);

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe("quyền trong bảng Nhập kho", () => {
  it("khóa phiếu mới, không gọi AI và nói rõ quyền nhập", async () => {
    mayChu.phieu = [phieu()];
    mayChu.quyen.canCreate = false;
    hien(<VoucherReceiptDialog voucherIds={["pc-1"]} open onOpenChange={() => undefined} />);

    const dialog = await screen.findByRole("dialog", { name: "Nhập kho" });
    await waitFor(() => expect(dialog.textContent).toContain("Tài khoản này chưa có quyền nhập kho."));
    expect(mayChu.goi.docAi).toEqual([]);
    expect(screen.getByLabelText("Số lượng").hasAttribute("disabled")).toBe(true);
  });
});
