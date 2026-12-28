// =============================================
// useProfitReportInvoices — hoá đơn của cột Thu Báo cáo Lợi Nhuận trong MỘT lệnh: tên + còn thiếu, chi tiết hoá đơn
// tháng đầu, kỳ tiền phòng không đủ ngày. Trước 23/12/2026 là ba lần đọc cùng danh sách hoá đơn, phải chờ số chính.
//
// Chế độ phân bổ theo kỳ: khoản thu theo hoá đơn luôn thuộc hoá đơn của ĐÚNG tháng đang xem ⇒ lấy cả tháng của công ty,
// chạy song song với số chính và không phải đọc lại khi đổi toà. Chế độ theo ngày phiếu: theo danh sách id.
// =============================================
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { financialReadRows } from '@/lib/financialReadValidation';
import {
  firstInvoiceDetailOf, invoiceRentPeriodOf, invoiceTotalLiteOf,
  type FirstInvoiceDetail, type FirstInvoiceRow, type InvoiceLiteRow, type InvoiceRentPeriod, type InvoiceTotalLite,
} from '@/lib/invoiceReportRows';

export interface ProfitReportInvoices {
  monthly: Map<string, { contractId: string; month: string }>;
  totals: Map<string, InvoiceTotalLite>;
  firstDetails: Map<string, FirstInvoiceDetail>;
  rentPeriods: Map<string, InvoiceRentPeriod>;
}

export function useProfitReportInvoices(
  scope: { organizationId: string | null; month: string } | { invoiceIds: readonly string[] },
) {
  const byMonth = 'month' in scope;
  const ids = byMonth ? null : [...new Set(scope.invoiceIds.filter(Boolean))].sort();
  return useQuery({
    queryKey: byMonth
      ? ['profit-report-invoices', 'month', scope.organizationId, scope.month]
      : ['profit-report-invoices', 'ids', ids],
    meta: { label: 'hoá đơn của báo cáo lợi nhuận' },
    enabled: byMonth ? !!scope.organizationId && !!scope.month : !!ids?.length,
    queryFn: async (): Promise<ProfitReportInvoices> => {
      const { data, error } = await supabase.rpc('profit_report_invoices_v1',
        byMonth ? { p_organization_id: scope.organizationId ?? undefined, p_month: scope.month } : { p_invoice_ids: ids ?? undefined });
      if (error) throw error;
      const out: ProfitReportInvoices = { monthly: new Map(), totals: new Map(), firstDetails: new Map(), rentPeriods: new Map() };
      for (const row of financialReadRows(data as unknown as (InvoiceLiteRow & FirstInvoiceRow)[] | null)) {
        if (row.kind === 'MONTHLY' && row.contract?.id && row.billing_month) {
          out.monthly.set(row.id, { contractId: row.contract.id, month: row.billing_month });
        }
        out.totals.set(row.id, invoiceTotalLiteOf(row));
        const first = firstInvoiceDetailOf(row);
        if (first) out.firstDetails.set(row.id, first);
        const period = invoiceRentPeriodOf(row);
        if (period) out.rentPeriods.set(row.id, period);
      }
      return out;
    },
  });
}
