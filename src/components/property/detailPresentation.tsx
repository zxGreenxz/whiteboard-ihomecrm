import type { ReactNode } from 'react';
import { InlineSkeleton } from '@/components/loading/LoadingState';
import { Badge, type BadgeProps } from '@/components/ui/badge';

// Tạo một lần cho cả bảng. Giữ nguyên cách Intl xử lý đầu vào của hai trang.
const propertyCurrency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
export const formatCurrency = (amount: number) => propertyCurrency.format(amount);

export function tabCount(query: { data: unknown; isError: boolean }, count: number, label: string): ReactNode {
  if (query.isError) return '…';
  if (query.data === undefined) return <InlineSkeleton label={label} width="1.25rem" />;
  return count;
}

type Status = readonly [label: string, variant: NonNullable<BadgeProps['variant']>];

const contracts = new Map<string, Status>([
  ['DRAFT', ['Nháp', 'outline']],
  ['ACTIVE', ['Đang hoạt động', 'default']],
  ['EXTENDED', ['Đã gia hạn', 'secondary']],
  ['TRANSFERRED', ['Đã chuyển nhượng', 'secondary']],
  ['TERMINATED', ['Đã thanh lý', 'destructive']],
  ['EXPIRED', ['Hết hạn', 'destructive']],
]);

const invoices = new Map<string, Status>([
  ['DRAFT', ['Nháp', 'outline']],
  ['PENDING_APPROVAL', ['Chờ duyệt', 'outline']],
  ['APPROVED', ['Đã duyệt', 'secondary']],
  ['PARTIAL_PAID', ['Đã thu một phần', 'secondary']],
  ['PAID', ['Đã thanh toán', 'default']],
  ['OVERDUE', ['Quá hạn', 'destructive']],
  ['CANCELLED', ['Đã hủy', 'destructive']],
  ['SENT', ['Đã gửi', 'secondary']],
  ['PARTIAL', ['Thanh toán một phần', 'secondary']],
]);

function statusBadge(values: ReadonlyMap<string, Status>, status: string) {
  const value = values.get(status);
  return <Badge variant={value?.[1] ?? 'outline'}>{value?.[0] ?? status}</Badge>;
}

export const getContractStatusBadge = (status: string) => statusBadge(contracts, status);
export const getInvoiceStatusBadge = (status: string) => statusBadge(invoices, status);
