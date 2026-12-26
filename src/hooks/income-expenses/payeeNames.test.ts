import { beforeEach, expect, it, vi } from "vitest";
import { hydratePayeeNames } from "./payeeNames";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => ({ select: () => ({ in: (_column: string, ids: string[]) => query(table, ids) }) }) },
}));

const rows: Record<string, unknown[]> = {
  profiles: [{ id: "nv-1", full_name: "Nhân Viên Mẫu" }],
  contracts: [{ id: "hd-1", tenant: { full_name: "Khách Thanh Lý" } }, { id: "hd-2", tenant: null }],
  invoices: [{ id: "hoa-don-1", contract: { tenant: { full_name: "Khách Hoá Đơn" } } }],
};
beforeEach(() => query.mockReset().mockImplementation(async (table: string) => ({ data: rows[table], error: null })));

const phieu = (p: Partial<Parameters<typeof hydratePayeeNames>[0][number]> = {}) => ({
  type: "EXPENSE" as const, payer_name: null, tenant_name: null, system_source: null, salary_staff_id: null, contract_id: null, invoice_id: null, ...p,
});

it("lương lấy tên nhân viên, hoàn khách lấy tên khách; cả trang mỗi bảng một lượt đọc", async () => {
  const named = await hydratePayeeNames([
    phieu({ salary_staff_id: "nv-1" }),
    phieu({ salary_staff_id: "nv-1" }),
    phieu({ system_source: "termination.refund", contract_id: "hd-1" }),
    phieu({ system_source: "invoice.refund", invoice_id: "hoa-don-1" }),
    phieu({ system_source: "customer_credit.refund", contract_id: "hd-1" }),
    phieu({ system_source: "termination.refund", contract_id: "hd-2" }),
    phieu({ system_source: "termination.refund", contract_id: "hd-1", tenant_name: "Khách Trên Phiếu" }),
  ]);
  expect(named.map((v) => v.payee_name)).toEqual([
    "Nhân Viên Mẫu", "Nhân Viên Mẫu", "Khách Thanh Lý", "Khách Hoá Đơn", "Khách Thanh Lý", undefined, "Khách Trên Phiếu",
  ]);
  expect(query.mock.calls).toEqual([["profiles", ["nv-1"]], ["contracts", ["hd-1", "hd-2"]], ["invoices", ["hoa-don-1"]]]);
});

it("phiếu đã ghi người nhận, phiếu thường và bút toán nội bộ không tốn lượt đọc nào", async () => {
  const vouchers = [
    phieu({ payer_name: "Tên ghi tay", salary_staff_id: "nv-1" }),
    phieu({ contract_id: "hd-1", tenant_name: "Khách" }),
    phieu({ system_source: "termination.offset", contract_id: "hd-1" }),
    { ...phieu({ contract_id: "hd-1", system_source: "termination.refund" }), type: "INCOME" as const },
  ];
  expect(await hydratePayeeNames(vouchers)).toEqual(vouchers);
  expect(query).not.toHaveBeenCalled();
});

it("đọc tên hỏng thì báo lỗi, không lặng lẽ để trống người nhận", async () => {
  query.mockResolvedValueOnce({ data: null, error: { message: "Failed to fetch" } });
  await expect(hydratePayeeNames([phieu({ salary_staff_id: "nv-1" })])).rejects.toThrow("Không tải được tên người nhận tiền. Hãy thử lại.");
});
