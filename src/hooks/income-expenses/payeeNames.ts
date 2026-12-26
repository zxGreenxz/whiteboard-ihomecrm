import { supabase } from "@/integrations/supabase/client";
import type { IncomeExpenseWithRelations } from "./types";

type PayeeVoucher = Pick<
  IncomeExpenseWithRelations,
  "type" | "payer_name" | "tenant_name" | "system_source" | "salary_staff_id" | "contract_id" | "invoice_id"
>;

/** Tiền trả lại khách: phiếu thanh lý mang mã hợp đồng, phiếu hoàn hoá đơn mang mã hoá đơn. */
const isCustomerRefund = (v: PayeeVoucher) =>
  v.type === "EXPENSE" && /^(termination|invoice|customer_credit)\.refund/.test(v.system_source ?? "");

async function namesById(ids: Set<string>, read: (chunk: string[]) => PromiseLike<{ data: { id: string; name: string | null }[]; error: unknown }>) {
  const names = new Map<string, string>();
  const all = [...ids];
  for (let start = 0; start < all.length; start += 100) {
    const { data, error } = await read(all.slice(start, start + 100));
    if (error) throw new Error("Không tải được tên người nhận tiền. Hãy thử lại.");
    for (const row of data) if (row.name) names.set(row.id, row.name);
  }
  return names;
}

/**
 * Phiếu lương và phiếu hoàn khách do máy lập, để trống ô người nhận. Tra tên theo lô cho cả trang: lương theo nhân viên,
 * hoàn khách theo khách của hợp đồng hoặc hoá đơn. Phiếu thường không tốn thêm lượt đọc nào.
 */
export async function hydratePayeeNames<T extends PayeeVoucher>(vouchers: T[]): Promise<(T & { payee_name?: string | null })[]> {
  const staffIds = new Set<string>(), contractIds = new Set<string>(), invoiceIds = new Set<string>();
  const missing = vouchers.filter((v) => !v.payer_name?.trim());
  for (const v of missing) {
    if (v.salary_staff_id) staffIds.add(v.salary_staff_id);
    else if (!isCustomerRefund(v) || v.tenant_name) continue;
    else if (v.contract_id) contractIds.add(v.contract_id);
    else if (v.invoice_id) invoiceIds.add(v.invoice_id);
  }
  const [staff, contracts, invoices] = await Promise.all([
    namesById(staffIds, async (ids) => {
      const { data, error } = await supabase.from("profiles").select("id,full_name").in("id", ids);
      return { data: (data ?? []).map((row) => ({ id: row.id, name: row.full_name })), error };
    }),
    namesById(contractIds, async (ids) => {
      const { data, error } = await supabase.from("contracts")
        .select("id,tenant:tenants!contracts_tenant_id_fkey(full_name)").in("id", ids);
      return { data: (data ?? []).map((row) => ({ id: row.id, name: row.tenant?.full_name ?? null })), error };
    }),
    namesById(invoiceIds, async (ids) => {
      const { data, error } = await supabase.from("invoices")
        .select("id,contract:contracts!invoices_contract_id_fkey(tenant:tenants!contracts_tenant_id_fkey(full_name))").in("id", ids);
      return { data: (data ?? []).map((row) => ({ id: row.id, name: row.contract?.tenant?.full_name ?? null })), error };
    }),
  ]);
  const payeeOf = (v: T): string | null => {
    if (v.salary_staff_id) return staff.get(v.salary_staff_id) ?? null;
    if (!isCustomerRefund(v)) return null;
    return v.tenant_name ?? contracts.get(v.contract_id ?? "") ?? invoices.get(v.invoice_id ?? "") ?? null;
  };
  const named = new Set(missing);
  return vouchers.map((v) => {
    const payee = named.has(v) ? payeeOf(v) : null;
    return payee ? { ...v, payee_name: payee } : v;
  });
}
