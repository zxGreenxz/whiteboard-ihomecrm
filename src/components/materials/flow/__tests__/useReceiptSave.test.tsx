// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { materialFlowKeys } from "@/hooks/materials/useMaterialFlow";
import { phieu, viecGan } from "@/lib/materials/__tests__/mauKhoVatTu";
import type { LineUse, ReceiptDraft, ReceiptDraftLine } from "@/types/materialFlow";
import { useReceiptSave } from "../useReceiptSave";
import { datLaiMayChu, giuCuaGhi, mayChu } from "./mayChuKhoGia";

vi.mock("@/lib/materials/flowApi", async () => (await import("./mayChuKhoGia")).flowApiGia);
vi.mock("@/contexts/OrganizationContext", async () => (await import("./mayChuKhoGia")).congTyGia);
vi.mock("sonner", async () => (await import("./mayChuKhoGia")).thongBaoGia);

const voucher = phieu({ room_name: "302", jobs: [viecGan({ title: "sửa vòi" })] });
const line = (id: string, amount: number, use: LineUse | null): ReceiptDraftLine => ({
  key: id, material_id: id, new_material: null, source_text: id, origin: "manual", match: "manual",
  confidence: 1, quantity: 1, quantity_guessed: false, line_total: amount, amount_estimated: false, use,
});
const draft: ReceiptDraft = {
  lines: [line("xa-chen", 80_000, null)], outside_amount: 0, vendor_name: null, purchase_date: voucher.voucher_date,
  notes: null, suggested: "receive", sure: true, reasons: [],
};

function setup(canDelete = true) {
  const client = new QueryClient();
  mayChu.phieu = [structuredClone(voucher)];
  const { result } = renderHook(() => useReceiptSave({ canDelete }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { client, result };
}

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe("ghi kho từ phiếu chi", () => {
  it("gỡ khi đã có danh mục trong bộ nhớ đệm, chỉ báo thành công một lần", async () => {
    const { result, client } = setup();
    const key = materialFlowKeys.match(mayChu.caiDat.organization_id);
    await act(async () => {
      await result.current.save(voucher, draft, { notify: false });
    });
    client.setQueryData(key, mayChu.danhMuc);
    await act(async () => {
      const removed = await result.current.remove({ voucherId: voucher.id, purchaseId: "pn-1" });
      expect(removed.purchase_id).toBe("pn-1");
    });
    expect(mayChu.goi.go).toEqual([{ voucherId: voucher.id, purchaseId: "pn-1" }]);
    expect(client.getQueryData(key)).toBe(mayChu.danhMuc);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(mayChu.thongBao.map(t => t.chu)).toEqual(["Đã gỡ vật tư khỏi kho."]);
  });

  it("nêu đủ công việc và phòng, mỗi nơi một lần", async () => {
    const { result } = setup(false);
    const job = { target: "JOB", job_id: "cv-1", quantity: 1 } as const;
    const lines = [
      line("xa-chen", 40_000, job),
      line("bang-keo", 10_000, { target: "PLACE", quantity: 1 }),
      line("t-cau", 30_000, job),
    ];
    await act(async () => {
      await result.current.save(voucher, { ...draft, lines });
    });
    expect(mayChu.thongBao[0]).toMatchObject({ moTa: "Đã ghi dùng cho việc «sửa vòi», tại 302", nut: null });
  });

  it.each(["RECEIVE", "WAITING", "SKIP"] as const)("bấm Hoàn tác hai lần sau %s chỉ gửi một lần", async state => {
    const { result } = setup();
    await act(async () => {
      if (state === "RECEIVE") await result.current.save(voucher, draft);
      else await result.current.decide(voucher, state, draft, null);
    });
    const button = mayChu.thongBao[0]?.nut;
    expect(button?.label).toBe("Hoàn tác");
    const release = giuCuaGhi();
    try {
      await act(async () => {
        button?.onClick();
        button?.onClick();
      });
      await waitFor(() => expect(result.current.busy).toBe(true));
    } finally {
      release();
    }
    await waitFor(() => expect(result.current.busy).toBe(false));
    if (state === "RECEIVE") expect(mayChu.goi.go).toEqual([{ voucherId: voucher.id, purchaseId: "pn-1" }]);
    else expect(mayChu.goi.quyet.slice(1)).toEqual([{ voucher_ids: [voucher.id], state: null }]);
  });

  it("để chờ hàng về: lưu đủ bản nháp, không kèm số chỉ để màn hình nhớ", async () => {
    const { result } = setup();
    const saved = line("xa-chen", 80_000, { target: "PLACE", quantity: 1 });
    await act(async () => {
      await result.current.decide(voucher, "WAITING", { ...draft, lines: [{ ...saved, use_wanted: 3 }] }, "2027-01-08");
    });
    expect(mayChu.goi.quyet).toStrictEqual([
      { voucher_ids: [voucher.id], state: "WAITING", expected_on: "2027-01-08", draft: { ...draft, lines: [saved] } },
    ]);
  });

  it("gửi lại cùng nội dung giữ mã yêu cầu, đổi bản nháp thì đổi mã", async () => {
    const { result } = setup();
    mayChu.loiGhi = ["Mất mạng.", "Mất mạng."];
    await act(async () => {
      await expect(result.current.save(voucher, draft)).rejects.toThrow("Mất mạng.");
      await expect(result.current.save(voucher, { ...draft })).rejects.toThrow("Mất mạng.");
      await result.current.save(voucher, { ...draft, notes: "Đã kiểm" });
    });
    const [first, second, third] = mayChu.goi.nhap;
    expect(second.request_id).toBe(first.request_id);
    expect(third.request_id).not.toBe(first.request_id);
    expect(mayChu.thongBao[0]?.moTa).toBe("");
  });
});
