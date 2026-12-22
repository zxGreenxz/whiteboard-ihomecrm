// =============================================================================
// invoiceSummaryReads — đọc GỌN nhiều hoá đơn theo id cho ba hook: tổng tiền + tên (useInvoiceTotalsByIds), chi tiết
// tháng đầu (useFirstInvoiceDetails), kỳ tiền phòng (useInvoiceRentPeriods).
//
// Báo cáo Lợi Nhuận mở cả ba hook với CÙNG danh sách hoá đơn, tức hỏi một bảng ba lần. Ba yêu cầu phát trong cùng một
// nhịp nay gộp thành một lệnh lấy đủ cột (xem tickLoader). Màn chỉ dùng một hook vẫn chạy đúng câu đọc gọn của nó.
// =============================================================================
import { supabase } from '@/integrations/supabase/client';
import { createTickLoader } from '@/lib/tickLoader';

export type InvoiceSummaryNeed = 'totals' | 'first-month' | 'rent-period';

/** Chunk để tránh URL .in() quá dài (PostgREST 400 khi danh sách id lớn). */
const CHUNK = 200;

const readChunk = (need: InvoiceSummaryNeed | 'all', ids: string[]) => {
  switch (need) {
    case 'totals':
      return supabase.from('invoices').select(
        `id, total_amount, paid_amount, remaining_amount,
         kind, billing_month, notes, issue_date,
         contract:contracts!invoices_contract_id_fkey (start_billing_date),
         invoice_items (type, from_date)`,
      ).in('id', ids).is('deleted_at', null);
    case 'first-month':
      return supabase.from('invoices').select(
        `id, total_amount, paid_amount, notes,
         contract:contracts!invoices_contract_id_fkey (id, start_billing_date, total_deposit, deposit_paid),
         invoice_items (type, description, from_date, to_date, amount)`,
      ).in('id', ids).is('deleted_at', null);
    case 'rent-period':
      return supabase.from('invoices').select('id, billing_month, invoice_items (type, from_date, to_date)')
        .in('id', ids).is('deleted_at', null);
    case 'all':
      return supabase.from('invoices').select(
        `id, total_amount, paid_amount, remaining_amount,
         kind, billing_month, notes, issue_date,
         contract:contracts!invoices_contract_id_fkey (id, start_billing_date, total_deposit, deposit_paid),
         invoice_items (type, description, from_date, to_date, amount)`,
      ).in('id', ids).is('deleted_at', null);
  }
};

interface SummaryRequest {
  ids: string[];
  need: InvoiceSummaryNeed;
}

const load = createTickLoader<SummaryRequest, unknown[]>(
  ({ ids }) => ids.join(','),
  async (reqs) => {
    const ids = reqs[0]?.ids ?? [];
    const needs = new Set(reqs.map((r) => r.need));
    const need = needs.size === 1 ? reqs[0]?.need ?? 'all' : 'all';
    const pages: unknown[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await readChunk(need, ids.slice(i, i + CHUNK));
      if (error) throw error;
      pages.push(data);
    }
    return reqs.map(() => pages);
  },
);

/**
 * Các trang dòng hoá đơn thô, mỗi trang tối đa 200 id. Nơi gọi tự kiểm hình dòng (financialReadRows ném khi null) và
 * không sửa tại chỗ: mảng có thể đang dùng chung với hook khác.
 *
 * @param sortedIds đã bỏ trùng và sắp xếp — hai nơi hỏi cùng danh sách mới gộp được.
 */
export const readInvoiceSummaryPages = (sortedIds: string[], need: InvoiceSummaryNeed): Promise<unknown[]> =>
  load({ ids: sortedIds, need });
