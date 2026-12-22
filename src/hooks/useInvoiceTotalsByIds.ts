// =============================================
// useInvoiceTotalsByIds — lấy GỌN tổng/đã trả/còn lại + tên của nhiều hoá đơn theo id.
// Dùng cho báo cáo gộp khoản thu theo hoá đơn (note thiếu/thừa so với HĐ) và tên hiển thị
// của phiếu thu theo hoá đơn (src/lib/voucherDisplayName.ts — Báo cáo LN, Thu chi).
// Chỉ cần vài cột số, không kéo cả quan hệ như useInvoice. Tách khỏi useInvoices.ts (23/10/2026)
// để trang Thu chi dùng được mà không kéo cả module hoá đơn vào chunk của trang.
// =============================================
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { financialReadRows } from '@/lib/financialReadValidation';
import { invoiceTotalLiteOf, type InvoiceLiteRow, type InvoiceTotalLite } from '@/lib/invoiceReportRows';

export const useInvoiceTotalsByIds = (ids: string[]) => {
  // Dedupe + sort để queryKey ổn định (không refetch oan khi thứ tự đổi).
  const sortedIds = Array.from(new Set(ids.filter(Boolean))).sort();
  return useQuery({
    queryKey: ['invoice-totals-by-ids', sortedIds],
    enabled: sortedIds.length > 0,
    queryFn: async (): Promise<Map<string, InvoiceTotalLite>> => {
      const map = new Map<string, InvoiceTotalLite>();
      // Chunk để tránh URL .in() quá dài (PostgREST 400 khi danh sách id lớn).
      const CHUNK = 200;
      for (let i = 0; i < sortedIds.length; i += CHUNK) {
        const slice = sortedIds.slice(i, i + CHUNK);
        const { data, error } = await supabase
          .from('invoices')
          .select(
            `id, total_amount, paid_amount, remaining_amount,
             kind, billing_month, notes, issue_date,
             contract:contracts!invoices_contract_id_fkey (start_billing_date),
             invoice_items (type, from_date)`,
          )
          .in('id', slice)
          .is('deleted_at', null);
        if (error) throw error;
        for (const row of financialReadRows(data as unknown as InvoiceLiteRow[] | null)) {
          map.set(row.id, invoiceTotalLiteOf(row));
        }
      }
      return map;
    },
  });
};
