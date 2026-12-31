import {financialReadRows} from '@/lib/financialReadValidation';
// Đọc lịch sử sửa phiếu thu chi (income_expense_revisions, RLS cùng tầm nhìn phiếu). Phần ghi của mọi lần sửa phiếu nằm ở
// src/hooks/thu-chi/useThuChiSua.ts.

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { supabase } from "@/integrations/supabase/client";
import { incomeExpenseRevisionSchema, isVoucherEditRevision, type IncomeExpenseRevision } from "@/lib/incomeExpenseRevision";

const REVISION_COLUMNS =
  "id,income_expense_id,revision_no,kind,actor_id,actor_name,reason,changed_fields,before_snapshot,after_snapshot,created_at";

/**
 * Key của các màn đọc phiếu — sửa phiếu Chờ duyệt xong thì làm mới. Không làm mới
 * tồn quỹ (phiếu Chờ duyệt chưa ghi sổ) — đo TEST 25/09: làm mới dàn trải sau mỗi
 * lần Lưu làm các câu nặng (thống kê, tồn quỹ) chạy dồn một lúc.
 * ["income-expenses"] đã phủ cả danh sách lẫn thống kê (["income-expenses","stats",…]).
 */
export const VOUCHER_QUERY_KEYS = [
  ["commission-interventions"],
  ["income-expenses"],
  ["income-expense-batches"],
  ["voucher-with-batch"],
  ["income-expense"],
  ["ie-history"],
  ["voucher-change-log"],
  ["income-expense-revisions"],
  ["material-flow"],
  ["thu-chi-nut"],
] as const;

export function useIncomeExpenseRevisions(voucherId?: string | null, enabled = true) {
  return useQuery({
    queryKey: ["income-expense-revisions", voucherId],
    enabled: enabled && !!voucherId,
    queryFn: async (): Promise<IncomeExpenseRevision[]> => {
      if (!voucherId) return [];
      const { data, error } = await supabase
        .from("income_expense_revisions")
        .select(REVISION_COLUMNS)
        .eq("income_expense_id", voucherId)
        .order("revision_no", { ascending: true });
      if (error) throw error;
      return z.array(incomeExpenseRevisionSchema).parse(data);
    },
  });
}

export interface RevisionCounts {
  /** Số lần sửa nội dung phiếu, trước và sau khi vào sổ. */
  edit: number;
  /** Số lần đổi hình thức thu (kind COLLECTION_METHOD). */
  method: number;
}

/** Đếm lịch sử theo phiếu; phiếu chưa có dòng nào thì không có khoá. */
export function countRevisionsByVoucher(
  rows: { income_expense_id: string; kind: string }[],
): Record<string, RevisionCounts> {
  const out: Record<string, RevisionCounts> = {};
  for (const r of rows) {
    const c = (out[r.income_expense_id] ??= { edit: 0, method: 0 });
    if (isVoucherEditRevision(r)) c.edit += 1;
    else if (r.kind === "COLLECTION_METHOD") c.method += 1;
  }
  return out;
}

/**
 * Dấu "Đã sửa N lần" cho các phiếu đang hiện trên một trang danh sách.
 *
 * CỐ Ý là câu RIÊNG, không nhúng vào câu đọc danh sách: nhúng làm câu danh sách
 * chậm thêm ~0,7–1 giây (đo trên TEST 25/09 — RLS của bảng lịch sử tính theo từng
 * phiếu cha). Câu riêng chỉ đọc lịch sử của đúng các phiếu trên trang và không
 * chặn bảng hiện ra; dấu hiện sau một nhịp.
 */
export function useRevisionCounts(voucherIds: readonly string[]) {
  const ids = [...new Set(voucherIds)].sort();
  return useQuery({
    queryKey: ["income-expense-revisions", "counts", ids],
    enabled: ids.length > 0,
    staleTime: 30_000,
    queryFn: async (): Promise<Record<string, RevisionCounts>> => {
      const { data, error } = await supabase
        .from("income_expense_revisions")
        .select("income_expense_id,kind")
        .in("income_expense_id", ids);
      if (error) throw error;
      return countRevisionsByVoucher(financialReadRows(data));
    },
  });
}
