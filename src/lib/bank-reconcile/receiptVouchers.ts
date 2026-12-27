import { supabase } from '@/integrations/supabase/client';
import type { ReceiptNotice } from './collection';

// V5 gộp các dòng tiền của mọi phần vào một mảng, không có mã phiếu hiển thị.
// Đọc đúng các phiếu vừa ghi dưới RLS. Không ghép theo vị trí hay số tiền.
export async function readReceiptVouchers(org: string, notice: ReceiptNotice, signal: AbortSignal) {
  const { data, error } = await supabase.from('income_expenses')
    .select('id,code,invoice_id,payment_collection_id,total_amount,invoice:invoices!income_expenses_invoice_id_fkey(invoice_number,billing_month)')
    .eq('organization_id', org).eq('type', 'INCOME').is('deleted_at', null)
    .in('id', notice.voucherIds).abortSignal(signal);
  if (error) throw error;
  return notice.parts.flatMap(part => (data ?? []).flatMap(row => {
    if (row.payment_collection_id !== part.collectionId || row.invoice_id !== part.invoiceId ||
        !(part.voucherIds ?? notice.voucherIds).includes(row.id) || !row.code || !Number.isFinite(row.total_amount)) return [];
    return [{ id: row.id, code: row.code, collectionId: part.collectionId,
      invoice: row.invoice?.invoice_number, month: row.invoice?.billing_month, amount: row.total_amount }];
  }));
}
