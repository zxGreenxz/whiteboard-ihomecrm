import { diffDaysISO } from './vnDate';

// Chỉ suy cờ hiển thị. Lịch máy chủ chịu trách nhiệm ghi trạng thái.
export type InvoiceDueFields = {
  due_date: string | null;
  business_date?: string | null;
  status: string;
  total_amount: number | null;
  paid_amount: number | null;
};

// Ngày của tổ chức đến từ cùng phản hồi với hóa đơn. Bản RPC cũ chỉ có trạng thái.
export function publicInvoiceOverdue(invoice: InvoiceDueFields): boolean {
  // Cùng điều kiện với public.is_overdue trên hóa đơn công khai đã phát hành.
  if (!invoice.due_date || ['PAID', 'CANCELLED'].includes(invoice.status)
    || (invoice.paid_amount ?? 0) >= (invoice.total_amount ?? 0)) return false;
  if (!invoice.business_date) return invoice.status === 'OVERDUE';
  return (diffDaysISO(invoice.business_date, invoice.due_date) ?? 0) > 0;
}
