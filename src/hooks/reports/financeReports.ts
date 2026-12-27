import { financialReadNumber } from '@/lib/financialReadValidation';
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
import { differenceInDays } from "date-fns";

function summaryNumber(value:unknown):number {
  if(value===null || value===undefined || value==='' || !['number','string'].includes(typeof value) || !Number.isFinite(Number(value))) throw new TypeError('Chưa xác nhận được số liệu tổng hợp báo cáo');
  return Number(value);
}
// ==================== FINANCE REPORTS ====================

/**
 * Get deposits report
 * Returns list of customer deposits
 */
export function useDepositsReport() {
  return useQuery({
    meta:{errorDisplay:"inline",label:"báo cáo tài chính"},
    queryKey: ["reports", "deposits"],
    queryFn: async () => {
      // PAGED: bảng deposits tích luỹ → phân trang (deposit_date + id tiebreaker).
      const data = await fetchAllRows<any>(
        (from, to) => supabase
          .from("deposits")
          .select(`
            *,
            tenant:tenants!deposits_tenant_id_fkey (
              id,
              full_name,
              phone,
              email
            ),
            room:rooms!deposits_room_id_fkey (
              id,
              name,
              building:buildings!rooms_building_id_fkey (id, name)
            )
          `)
          .is("deleted_at", null)
          .order("deposit_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
        { label: "reports.deposits" },
      );
      if (data === null) throw new Error("Lỗi tải danh sách tiền cọc");

      return data.map((deposit: any) => ({
        ...deposit,
        amount: financialReadNumber(deposit.amount),
        tenants: deposit.tenant,
        rooms: deposit.room ? { room_number: deposit.room.name, buildings: deposit.room.building } : null,
        leads: deposit.tenant,
        days_held: differenceInDays(new Date(), new Date(deposit.deposit_date)),
      }));
    },
  });
}

/** Tổng BC tiền cọc — RPC SQL aggregate (miễn nhiễm cap-1000). */
export function useDepositsReportSummary(status?: string, buildingIds?: string[]) {
  return useQuery({
    meta:{errorDisplay:"inline",label:"báo cáo tài chính"},
    queryKey: ["reports", "deposits", "summary", status ?? null, buildingIds ?? []],
    queryFn: async (): Promise<{ total: number; count: number; holdingTotal: number; inInvoiceTotal: number }> => {
      const { data, error } = await supabase.rpc("get_deposits_report_summary", {
        p_status: status && status !== "all" ? status : undefined,
        p_building_ids: buildingIds && buildingIds.length ? buildingIds : undefined,
      });
      if (error) throw error;
      const d = (data ?? {}) as any;
      return {
        total: summaryNumber(d.total),
        count: summaryNumber(d.count),
        holdingTotal: summaryNumber(d.holding_total),
        inInvoiceTotal: summaryNumber(d.in_invoice_total),
      };
    },
  });
}
