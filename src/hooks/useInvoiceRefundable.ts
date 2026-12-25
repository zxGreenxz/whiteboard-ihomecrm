import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { readsBetweenBatches } from '@/lib/moneyBatch';
import { docConHoanDuoc } from '@/lib/invoiceRefundable';

/**
 * Số còn hoàn được của các hoá đơn thu vượt. Danh sách rỗng thì không hỏi máy chủ. Khoá gốc `invoice-refundable` nằm trong
 * bản đồ realtime nên làm mới cùng lúc với hoá đơn và phiếu.
 */
export function useInvoiceRefundable(ids: readonly string[]) {
  const danhSach = useMemo(() => [...new Set(ids.filter(Boolean))].sort(), [ids]);
  return useQuery({
    meta: { errorDisplay: 'inline', label: 'số tiền còn hoàn được của hoá đơn' },
    queryKey: ['invoice-refundable', danhSach.join(',')],
    enabled: danhSach.length > 0 && readsBetweenBatches,
    staleTime: 30_000,
    queryFn: () => docConHoanDuoc(danhSach),
  });
}
