import { useQuery } from "@tanstack/react-query";
import { format, subMonths } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { getSessionUserId } from "@/lib/authSession";
import { financialReadNumber, financialReadRows } from "@/lib/financialReadValidation";
import { fetchAllRows } from "@/lib/supabaseFetchAll";

/** Hoá đơn còn phải thu: đúng ba trạng thái mà thẻ «Công nợ tổng» (get_dashboard_summary) đếm. */
export const OPEN_INVOICE_STATUSES = ["APPROVED", "PARTIAL_PAID", "OVERDUE"] as const;

export interface DebtData {
  /** Nhãn cột: «MM/yyyy»; «Cũ hơn» và «Sắp tới» là nợ có hạn ngoài sáu tháng, chỉ có khi lớn hơn 0. */
  month: string;
  debt: number;
}

interface OpenInvoice { id: string; due_date: string | null }
type EffectiveDebtRow = Database["public"]["Functions"]["invoice_effective_outstanding_v1"]["Returns"][number];

/**
 * Công nợ theo tháng đến hạn. CÙNG định nghĩa với thẻ «Công nợ tổng»: hoá đơn APPROVED/PARTIAL_PAID/OVERDUE, chưa xoá,
 * còn nợ, cộng NỢ THỰC (invoice_effective_outstanding_v1: nợ đã kéo sang hoá đơn sau chỉ tính một lần). Nợ có hạn
 * ngoài sáu tháng vào cột riêng ở hai đầu, nên tổng các cột luôn bằng thẻ.
 *
 * Trước 23/12/2026 biểu đồ cộng cả hoá đơn ĐÃ XOÁ và bỏ hoá đơn QUÁ HẠN.
 */
export const useDebtChart = (buildingId?: string | null) =>
  useQuery({
    queryKey: ["debt-chart", buildingId ?? null],
    meta: { label: "công nợ theo tháng", errorDisplay: "inline" },
    queryFn: async (): Promise<DebtData[]> => {
      if (!(await getSessionUserId())) throw new Error("Not authenticated");
      const invoices = financialReadRows(await fetchAllRows<OpenInvoice>((from, to) => {
        let query = supabase
          .from("invoices")
          .select("id, due_date")
          .in("status", [...OPEN_INVOICE_STATUSES])
          .is("deleted_at", null)
          .gt("remaining_amount", 0);
        if (buildingId) query = query.eq("building_id", buildingId);
        return query.order("id", { ascending: true }).range(from, to);
      }, { label: "debt-chart.invoices" }));

      const owed = new Map<string, number>();
      if (invoices.length > 0) {
        // Gửi CẢ tập: chia nhỏ đầu vào sẽ cắt liên kết nợ kéo giữa hai hoá đơn (cùng án lệ useUnpaidInvoices).
        const ids = invoices.map((row) => row.id);
        const rows = financialReadRows(await fetchAllRows<EffectiveDebtRow>((from, to) => supabase
          .rpc("invoice_effective_outstanding_v1", { p_invoice_ids: ids })
          .order("invoice_id").range(from, to), { label: "debt-chart.effective" }));
        for (const row of rows) owed.set(row.invoice_id, financialReadNumber(row.effective_outstanding));
        // Thiếu một dòng là cộng thiếu tiền: báo lỗi, không vẽ biểu đồ sai.
        if (owed.size !== ids.length || ids.some((id) => !owed.has(id))) throw new Error("Công nợ vừa thay đổi. Hãy tải lại biểu đồ.");
      }

      const now = new Date();
      const thisMonth = format(now, "yyyy-MM");
      const byMonth = new Map(Array.from({ length: 6 }, (_, i): [string, number] => [format(subMonths(now, 5 - i), "yyyy-MM"), 0]));
      let older = 0;
      let upcoming = 0;
      for (const invoice of invoices) {
        const debt = owed.get(invoice.id) ?? 0;
        if (debt <= 0) continue;
        // due_date là cột DATE «yyyy-MM-dd»: cắt chuỗi, không qua Date để khỏi lệch múi giờ.
        const month = invoice.due_date?.slice(0, 7) ?? "";
        const sum = byMonth.get(month);
        if (sum !== undefined) byMonth.set(month, sum + debt);
        else if (month > thisMonth) upcoming += debt;
        else older += debt;
      }
      return [
        ...(older > 0 ? [{ month: "Cũ hơn", debt: older }] : []),
        ...[...byMonth].map(([month, debt]) => ({ month: `${month.slice(5)}/${month.slice(0, 4)}`, debt })),
        ...(upcoming > 0 ? [{ month: "Sắp tới", debt: upcoming }] : []),
      ];
    },
  });
