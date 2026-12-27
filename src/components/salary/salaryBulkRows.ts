// Ai vào đợt trả lương hàng loạt, dùng chung cho máy tính và điện thoại.
import type { SalaryPayRow } from "@/hooks/useSalaryPayment";
import { salaryPayableOf, type SalManager } from "@/lib/managerSalary";

export interface SalaryBulkRow { m: SalManager; amount: number }

/** Người còn tiền nhận, trừ người đang có phiếu lương chưa chi (`skipped`: số người bị bỏ qua vì thế). */
export function salaryBulkRows(managers: readonly SalManager[], waiting: ReadonlySet<string>): { rows: SalaryBulkRow[]; skipped: number; total: number } {
  const owed = managers.map((m) => ({ m, amount: salaryPayableOf(m) })).filter((r) => r.amount > 0);
  const rows = owed.filter((r) => !waiting.has(r.m.id));
  return { rows, skipped: owed.length - rows.length, total: rows.reduce((sum, r) => sum + r.amount, 0) };
}

export const salaryPayRow = ({ m, amount }: SalaryBulkRow): SalaryPayRow => ({ staffId: m.id, staffName: m.name, amount });

export const salarySkippedText = (skipped: number): string =>
  `Bỏ qua ${skipped} người đang có phiếu lương chưa chi. Chi hoặc huỷ phiếu đó trước.`;
