import { formatISODateVN, vnTodayISO } from '@/lib/vnDate';
import type { Payment } from '@/types/invoice';

export function reversalLabel(payment: Pick<Payment, 'reversed_at' | 'reversal'>) {
  if (!payment.reversed_at) return null;
  const date = payment.reversal?.reversal_date || vnTodayISO(new Date(payment.reversed_at));
  return `Đã đảo ${formatISODateVN(date)} · ${payment.reversal?.reversal_reason || 'Chưa có lý do'}`;
}
