// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { banDocAi, dongAi, duLieu, phieu, quyetDinh, viec, viecGan } from "@/lib/materials/__tests__/mauKhoVatTu";
import { buildReceiptDraft } from "@/lib/materials/receiptDraft";
import type { FlowVoucher, ReceiptDraft, ReceiptDraftLine } from "@/types/materialFlow";
import { summary } from "../InboxUtils";
import MaterialFlowInbox from "../MaterialFlowInbox";
import { daDoc, datLaiMayChu, giuCuaGhi, hien, mayChu } from "./mayChuKhoGia";

vi.mock("@/lib/materials/flowApi", async () => (await import("./mayChuKhoGia")).flowApiGia);
vi.mock("@/contexts/OrganizationContext", async () => (await import("./mayChuKhoGia")).congTyGia);
vi.mock("@/hooks/materials/useMaterialVoucherAi", async () => (await import("./mayChuKhoGia")).aiGia);
vi.mock("@/hooks/materials/useMaterialFlow", async (original) => ({
  ...(await original<typeof import("@/hooks/materials/useMaterialFlow")>()),
  useMaterialFlowAccess: (await import("./mayChuKhoGia")).quyenGia,
}));
vi.mock("sonner", async () => (await import("./mayChuKhoGia")).thongBaoGia);
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useIncomeExpenseTypes", () => ({ useIncomeExpenseTypes: () => ({ data: [{ id: "loai-nuoc" }] }) }));
vi.mock("@/hooks/useJobTypes", () => ({ useJobTypes: () => ({ data: [{ id: "loai-sua" }] }) }));
vi.mock("../MaterialFlowSettingsDialog", () => ({ default: () => null }));
vi.mock("../VoucherReceiptDialog", async () => ({ default: (await import("./mayChuKhoGia")).BangNhapKhoGia }));
vi.mock("../MaterialJobsToAnswer", () => ({ default: () => <h3>Việc cần trả lời</h3> }));

const chac = () => phieu({ jobs: [viecGan()] });
const nhap = (changes: Partial<ReceiptDraft> = {}): ReceiptDraft => ({
  ...buildReceiptDraft(chac(), duLieu(), null), ...changes,
});
const dong = (changes: Partial<ReceiptDraftLine>): ReceiptDraftLine => ({
  ...nhap().lines[0]!, ...changes,
});
const deCho = () => daDoc(chac(), banDocAi({
  doc_kind: "shopee_order", delivery: "not_arrived", expected_on: "2027-01-03", document_total: 80_000,
  lines: [dongAi({ source: "image", material_id: "xa-chen", quantity: 1, line_total: 80_000 })],
}));
const mo = (...vouchers: FlowVoucher[]) => {
  mayChu.phieu = vouchers;
  return hien(<MaterialFlowInbox />);
};
const nut = (name: string) => screen.findByRole("button", { name });

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe("Nhập nhanh ở tab Cần ghi", () => {
  it("báo lỗi đúng hàng, không để lọt lỗi bất đồng bộ và thử lại cùng mã", async () => {
    mayChu.loiGhi = ["Phiếu đang bận."];
    mo(chac());
    fireEvent.click(await nut("Nhập kho"));
    const hang = within(screen.getByRole("listitem"));
    expect((await hang.findByRole("alert")).textContent).toBe("Phiếu đang bận.");
    fireEvent.click(hang.getByRole("button", { name: "Nhập kho" }));
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    expect(mayChu.goi.nhap).toHaveLength(2);
    expect(mayChu.goi.nhap[1]?.request_id).toBe(mayChu.goi.nhap[0]?.request_id);
  });

  it("khoá nút Đang ghi và xoá lỗi ngay khi thử lại", async () => {
    mayChu.loiGhi = ["Tạm thời chưa ghi được."];
    mo(chac());
    fireEvent.click(await nut("Nhập kho"));
    await screen.findByRole("alert");
    const tha = giuCuaGhi();
    try {
      fireEvent.click(await nut("Nhập kho"));
      const dangGhi = screen.getByRole("button", { name: "Đang ghi…" });
      expect(dangGhi.hasAttribute("disabled")).toBe(true);
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(dangGhi);
    } finally {
      await act(async () => tha());
    }
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    expect(mayChu.goi.nhap).toHaveLength(2);
  });

  it("danh mục lỗi chỉ báo một lần ở đầu tab và tải lại được", async () => {
    mayChu.loiDanhMuc = ["Chưa tải được danh mục vật tư."];
    mo(chac(), phieu({ id: "pc-2", code: "PC-2", name: "mua vòi nước bồn rửa" }));
    await screen.findByText(chac().name);
    const loi = await screen.findByRole("alert");
    expect(loi.textContent).toContain("Chưa tải được danh mục vật tư.");
    expect(loi.closest("li")).toBeNull();
    expect(screen.queryAllByText(/Đang dựng bản nháp/)).toHaveLength(0);
    fireEvent.click(within(loi).getByRole("button", { name: "Thử lại" }));
    await nut("Nhập kho");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Tóm tắt trên phiếu", () => {
  const den = dong({ material_id: "bong-den", quantity: 2, use: { target: "PLACE", quantity: 2 } });
  const day = dong({ material_id: "day-sen", quantity: 1.5, use: { target: "PLACE", quantity: 1.5 } });
  const trong = dong({ material_id: null, source_text: "  ", use: null });

  it("chung nơi dùng chỉ ghi một lần, bỏ dòng trống và viết số lẻ bằng dấu phẩy", () => {
    const draft = nhap({ lines: [den, trong, day] });
    expect(summary(draft, duLieu(), phieu({ room_name: "302" }))).toBe("bóng đèn ×2 · dây sen ×1,5, dùng tại 302");
    expect(summary(draft, duLieu(), phieu({ room_name: null }))).toBe("bóng đèn ×2 · dây sen ×1,5, dùng tại 12AB");
    expect(summary(nhap({ lines: [trong] }), duLieu(), chac())).toBe("");
  });

  it("khác nơi thì từng món có nơi dùng riêng, kể cả việc không có phòng", () => {
    const draft = nhap({ lines: [den, { ...day, use: null }, dong({})] });
    const voucher = phieu({ jobs: [viecGan({ room_name: null })] });
    expect(summary(draft, duLieu(), voucher)).toBe("bóng đèn ×2, dùng tại G03 · dây sen ×1,5, cất kho · bộ xả bồn rửa chén ×1, dùng cho 12AB");
  });
});

describe("Quyết định tại hàng và nhập nhiều phiếu", () => {
  it("để chờ hàng về giữ nháp, ngày giao và hoàn tác được", async () => {
    mo(deCho());
    const cho = await nut("Để chờ hàng về");
    expect(screen.queryByRole("button", { name: /phiếu chắc chắn/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Kiểm tra" })).toBeTruthy();
    fireEvent.click(cho);
    await nut("Hàng đã về");
    expect(mayChu.goi.quyet).toMatchObject([{
      voucher_ids: ["pc-1"], state: "WAITING", expected_on: "2027-01-03", draft: { suggested: "waiting" },
    }]);
    expect(screen.getByText(/dự kiến 03\/01\/2027/)).toBeTruthy();
    expect(mayChu.thongBao[0]?.nut?.label).toBe("Hoàn tác");
    act(() => mayChu.thongBao[0]?.nut?.onClick());
    await nut("Để chờ hàng về");
    expect(mayChu.goi.nhap).toHaveLength(0);
  });

  it("không phải vật tư cho kiểm tra hoặc bỏ qua một chạm", async () => {
    mo(phieu({ name: "Tiền công sửa điện", review: quyetDinh({ draft: nhap({ suggested: "skip", sure: false }) }) }));
    const boQua = await nut("Không phải vật tư");
    fireEvent.click(await nut("Kiểm tra"));
    const bang = await screen.findByRole("dialog", { name: "Nhập kho" });
    expect(mayChu.goi.quyet).toHaveLength(0);
    fireEvent.click(within(bang).getByRole("button", { name: "Đóng bảng giả" }));
    fireEvent.click(boQua);
    await screen.findByText("Không còn phiếu hay việc nào cần ghi.");
    expect(mayChu.goi.quyet).toMatchObject([{ voucher_ids: ["pc-1"], state: "SKIP", draft: null }]);
    expect(mayChu.goi.nhap).toHaveLength(0);
    expect(mayChu.thongBao[0]?.nut?.label).toBe("Hoàn tác");
  });

  it("hỏi đúng số món và tiền, loại nháp chờ hoặc bỏ qua dù còn cờ chắc chắn", async () => {
    const lines = [
      dong({ key: "den", material_id: "bong-den", line_total: 28_000, use: null }),
      dong({ key: "day", material_id: "day-sen", line_total: 33_000, use: null }),
    ];
    mo(
      chac(),
      phieu({ id: "pc-2", total_amount: 62_000, review: quyetDinh({ draft: nhap({ lines, outside_amount: 1_000 }) }) }),
      phieu({ id: "pc-3", review: quyetDinh({ draft: nhap({ suggested: "waiting", sure: true }) }) }),
      phieu({ id: "pc-4", review: quyetDinh({ draft: nhap({ suggested: "skip", sure: true }) }) }),
    );
    fireEvent.click(await nut("Nhập 2 phiếu chắc chắn"));
    const hop = await screen.findByRole("alertdialog");
    expect(hop.textContent).toContain("3 món");
    expect(hop.textContent).toContain("142.000 đ");
    expect(mayChu.goi.nhap).toHaveLength(0);
    fireEvent.click(within(hop).getByRole("button", { name: "Nhập 2 phiếu" }));
    await waitFor(() => expect(mayChu.thongBao[0]?.chu).toBe("Đã nhập 2 phiếu"));
    expect(mayChu.goi.nhap.map((p) => p.voucher_id)).toEqual(["pc-1", "pc-2"]);
    expect(mayChu.goi.quyet).toHaveLength(0);
  });
});

describe("Bố cục tab Cần ghi", () => {
  it("ba danh sách có số đếm, nhóm việc tự vẽ tiêu đề", async () => {
    mayChu.viec = [viec()];
    mo(
      phieu({ id: "pc-2", issue: "CANCELLED", name: "Phiếu đã huỷ" }),
      chac(),
      phieu({ id: "pc-3", name: "Đơn đang giao", review: quyetDinh({ state: "WAITING" }) }),
    );
    const viecDaXong = await screen.findByRole("heading", { name: "Việc cần trả lời" });
    expect(viecDaXong.parentElement).toBe(screen.getByTestId("material-flow-inbox"));
    const nhom = screen.getAllByRole("heading", { level: 3 });
    expect(nhom.map((h) => h.textContent)).toEqual([
      "Có vấn đề · 1", "Phiếu chi chưa nhập · 1", "Chờ hàng về · 1", "Việc cần trả lời",
    ]);
    expect(nhom[0]?.querySelector("svg")).toBeTruthy();
    expect(screen.getAllByRole("list")).toHaveLength(3);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("nhập trước AI, bánh răng đứng riêng bên phải và ảnh chỉ có biểu tượng", async () => {
    mo(chac());
    const chinh = await nut("Nhập 1 phiếu chắc chắn");
    const ai = await nut("Đọc 1 phiếu bằng AI");
    const caiDat = await nut("Cài đặt kho vật tư");
    expect(chinh.nextElementSibling).toBe(ai);
    expect(chinh.parentElement?.nextElementSibling).toBe(caiDat);
    expect(chinh.parentElement?.classList.contains("flex-col")).toBe(true);
    expect(caiDat.classList.contains("shrink-0")).toBe(true);
    for (const button of [chinh, ai]) expect(button.classList.contains("w-full")).toBe(true);
    const anh = await nut("Xem ảnh");
    expect(anh.textContent).toBe("");
    expect(anh.querySelector("svg")).toBeTruthy();
    expect(anh.classList.contains("size-11")).toBe(true);
    expect((await nut("Nhập kho")).classList.contains("flex-1")).toBe(true);
  });

  it("khi trống, câu báo hết việc nằm cùng hàng với bánh răng", async () => {
    mo();
    const cau = await screen.findByText("Không còn phiếu hay việc nào cần ghi.");
    expect(cau.parentElement?.nextElementSibling).toBe(await nut("Cài đặt kho vật tư"));
    expect(screen.queryByRole("list")).toBeNull();
  });
});
