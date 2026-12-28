import type { VacantRoomNote } from '@/hooks/reports/types';
import type { ProfitReportInvoices } from '@/hooks/useProfitReportInvoices';
import type { ExitKind } from './contractExitCases';
import { EXIT_KIND_LABELS } from './contractExitLabels';

export interface PendingReturn {
  roomId: string;
  month: string;
  kind: ExitKind;
}

export function pendingReturnLabel(pending: PendingReturn | undefined, roomId: string | null | undefined, month: string) {
  return pending && pending.roomId === roomId && pending.month === month
    ? `Trả Phòng - ${EXIT_KIND_LABELS[pending.kind]} - Chờ Quyết Toán`
    : undefined;
}

export interface ReturnRow {
  invoiceId?: string | null;
  roomId?: string | null;
  endedNote?: VacantRoomNote;
  pendingReturn?: string;
  isMissingInvoice?: boolean;
}

/** Chỉ thay dòng hiển thị. Nếu chưa có dòng thu, giữ ghi chú của đúng hợp đồng
 * và số còn phải thu, thay cảnh báo "chưa thanh lý" bằng trạng thái thực tế. */
export function withPendingReturns<T extends ReturnRow>(
  rows: T[], month: string, monthly: ProfitReportInvoices['monthly'] | undefined,
  pending: ReadonlyMap<string, PendingReturn> | undefined, isLiquidation: (row: T) => boolean,
): T[] {
  if (!pending?.size) return rows;
  const marked = new Set<string>();
  const invoices = rows.map(row => {
    const invoice = row.invoiceId && monthly?.get(row.invoiceId);
    if (!invoice || invoice.month !== month || isLiquidation(row)) return row;
    const label = pendingReturnLabel(pending.get(invoice.contractId), row.roomId, invoice.month);
    if (!label) return row;
    marked.add(invoice.contractId);
    return { ...row, pendingReturn: label };
  });
  return invoices.flatMap(row => {
    const id = row.endedNote?.contractId;
    if (!id) return [row];
    const label = pendingReturnLabel(pending.get(id), row.roomId, month);
    if (!label) return [row];
    return marked.has(id) ? [] : [{ ...row, pendingReturn: label, isMissingInvoice: false }];
  });
}
