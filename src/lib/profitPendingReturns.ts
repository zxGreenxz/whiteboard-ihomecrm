import type { VacantRoomNote } from '@/hooks/reports/types';
import type { ProfitReportInvoices } from '@/hooks/useProfitReportInvoices';
import type { ExitKind } from './contractExitCases';
import { EXIT_KIND_LABELS } from './contractExitLabels';

export interface PendingReturn {
  roomId: string;
  month: string;
  kind: ExitKind;
  caseId?: string;
  version?: number;
  moveOutOn?: string;
}

export function pendingReturnLabel(pending: PendingReturn | undefined, roomId: string | null | undefined, month: string) {
  return pending && pending.roomId === roomId && pending.month === month
    ? `Trả Phòng - ${EXIT_KIND_LABELS[pending.kind]} - Chờ Quyết Toán`
    : undefined;
}

export interface ReturnRow {
  invoiceId?: string | null;
  roomId?: string | null;
  returnNote?: VacantRoomNote;
  pendingReturn?: string;
  isMissingInvoice?: boolean;
}

/** Chế độ thực thu đọc theo ID. Hoá đơn chưa thu đồng nào chỉ có trong ghi chú phòng. */
export function profitRowInvoiceIds(rows: readonly ReturnRow[]): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.invoiceId) ids.add(row.invoiceId);
    if (row.returnNote?.invoiceState === 'unpaid') {
      for (const id of row.returnNote.invoiceIds ?? []) ids.add(id);
    }
  }
  return [...ids];
}

// Trả đúng ngày cuối tháng vẫn được xếp vào nhóm phủ hết kỳ. Ghi chú có thể
// gộp nhiều hoá đơn, chỉ gắn nhãn khi tất cả thuộc cùng hợp đồng và kỳ đang xem.
function noteContractId(note: VacantRoomNote, month: string, monthly: ProfitReportInvoices['monthly'] | undefined) {
  if (note.kind === 'ended_unsettled') return note.contractId;
  if (note.kind !== 'active' || note.invoiceState !== 'unpaid' || !note.invoiceIds?.length || !monthly) return;
  const first = monthly.get(note.invoiceIds[0]);
  if (first?.month !== month) return;
  if (note.invoiceIds.every(id => {
    const invoice = monthly.get(id);
    return invoice?.contractId === first.contractId && invoice.month === month;
  })) return first.contractId;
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
    const id = row.returnNote && noteContractId(row.returnNote, month, monthly);
    if (!id) return [row];
    const label = pendingReturnLabel(pending.get(id), row.roomId, month);
    if (!label) return [row];
    return marked.has(id) ? [] : [{ ...row, pendingReturn: label, isMissingInvoice: false }];
  });
}
