import type { z } from 'zod';
import type { VacantRoomNote } from '@/hooks/reports/types';
import type { incomeInvoice, incomeRoom, ProfitIncomeIssue } from './profitIncomeReview';
import { formatISODateVN, monthEndOf } from './vnDate';
import { vacancyNoteText } from './vacancyReason';

export interface RoomReviewSources {
  rooms?: readonly z.infer<typeof incomeRoom>[];
  invoices?: readonly z.infer<typeof incomeInvoice>[];
  notes?: ReadonlyMap<string, VacantRoomNote>;
  debtComplete: boolean;
}

type Reminder = { buildingId: string; feeCategory: string; dueDay: number | null };

type IncomeRow = {
  roomId?: string | null;
  buildingId?: string | null;
  invoiceId?: string | null;
  debtInvoiceMonth?: number;
  amount: number;
};

/** Phiếu phân bổ theo kỳ hoá đơn đã được máy chủ chọn tháng, trừ thu nợ cũ có debtInvoiceMonth.
 * Ngày phiếu không cho biết kỳ hoá đơn nên luôn cần đối chiếu với danh sách của tháng. */
export function incomeRoomsForPeriod(rows: readonly IncomeRow[], period: string, invoices: RoomReviewSources['invoices'],
  accrualMode = false) {
  const month = period.slice(0, 7);
  const byId = new Map(invoices?.map(i => [i.id, i]));
  const anyIncomeRooms = new Set<string>();
  const invoicedIncomeRooms = new Set<string>();
  for (const row of rows) {
    if (!row.roomId || row.debtInvoiceMonth || !(row.amount > 0)) continue;
    if (row.invoiceId) {
      const invoice = byId.get(row.invoiceId);
      if (!invoice && !accrualMode) continue;
      if (invoice && (invoice.billing_month !== month || invoice.room_id !== row.roomId || invoice.building_id !== row.buildingId)) continue;
      invoicedIncomeRooms.add(row.roomId);
    }
    anyIncomeRooms.add(row.roomId);
  }
  return { anyIncomeRooms, invoicedIncomeRooms };
}

/** Chỉ dùng cho thông báo trên báo cáo. Khi chốt luôn kiểm đủ, không phụ thuộc lịch nhắc. */
export function roomReminder(period: string, today: string, rules: readonly Reminder[] | undefined,
  buildingId: string, category: 'invoice' | 'meter') {
  const end = monthEndOf(period);
  const day = rules?.find(r => r.buildingId === buildingId && r.feeCategory === category)?.dueDay;
  const due = day && Number.isInteger(day) && day >= 1 && day <= 31
    ? end.slice(0, 8) + String(Math.min(day, Number(end.slice(-2)))).padStart(2, '0') : null;
  const action = category === 'invoice' ? 'lập hoá đơn' : 'ghi chỉ số';
  const alert = today > (due ?? end);
  const timing = due ? `Hạn ${action} ${formatISODateVN(due)}` : rules ? 'Chưa cài lịch' : 'Chưa kiểm được lịch';
  const label = alert ? 'Thiếu' : due ? (category === 'invoice' ? 'Chưa đến hạn lập' : 'Chưa đến hạn ghi') : 'Chưa ghi nhận';
  return { alert, timing, label, due };
}

export interface RoomReviewItem {
  key: string;
  buildingId: string;
  roomId?: string;
  roomName?: string;
  invoiceId?: string;
  number?: string | null;
  amount?: number;
  overdue?: boolean;
  dueDate?: string | null;
  label: string;
  detail: string;
}

export function buildRoomReview(period: string, today: string, rules: readonly Reminder[] | undefined,
  issues: readonly ProfitIncomeIssue[], source: RoomReviewSources, invoicedIncomeRooms?: ReadonlySet<string>) {
  const end = monthEndOf(period);
  const rooms = new Map(source.rooms?.map(r => [r.id, r]));
  const invoices = new Map(source.invoices?.map(i => [i.id, i]));
  const missing: RoomReviewItem[] = [];
  const drafts: RoomReviewItem[] = [];
  const waiting: RoomReviewItem[] = [];
  const debt: RoomReviewItem[] = [];
  const adjustment: RoomReviewItem[] = [];
  const handover: RoomReviewItem[] = [];
  const meter: RoomReviewItem[] = [];
  const vacant: RoomReviewItem[] = [];
  const futureBilling: RoomReviewItem[] = [];

  for (const note of source.notes?.values() ?? []) {
    const { roomId, roomName, buildingId } = note;
    if (rooms.get(roomId)?.building_id !== buildingId) continue;
    const ref = { key: roomId, buildingId, roomId, roomName };
    if (note.kind === 'vacant') {
      const detail = vacancyNoteText(note.reason, note.vacantSince, today < end ? today : end);
      vacant.push({ ...ref, label: 'Trống cuối kỳ', detail: note.vacantSince && note.vacantSince > today
        ? `${detail} · Theo hồ sơ từ ${formatISODateVN(note.vacantSince)}` : detail });
    } else if (note.kind === 'active' && note.invoiceState === 'none' && !invoicedIncomeRooms?.has(roomId)) {
      const due = roomReminder(period, today, rules, buildingId, 'invoice');
      (due.alert ? missing : waiting).push({ ...ref, label: `${due.label} hoá đơn tiền phòng`, detail: due.timing });
    }
  }
  // Đã ở nhưng chưa đến kỳ thu. Hiện ngày bắt đầu và ngày tính tiền riêng, không tạo cảnh báo.
  for (const room of source.rooms ?? []) {
    for (const c of room.contracts) {
      if (!c.start_billing_date || c.start_billing_date <= end || c.start_date > end ||
          c.status === 'DRAFT' || (c.status !== 'ACTIVE' && (c.actual_end_date ?? c.end_date) < end)) continue;
      futureBilling.push({ key: c.id, roomId: room.id, roomName: room.name, buildingId: room.building_id,
        label: 'Chưa đến kỳ tính tiền',
        detail: `Bắt đầu ở ${formatISODateVN(c.start_date)} · Tính tiền từ ${formatISODateVN(c.start_billing_date)}` });
    }
  }

  // Hoá đơn đã lập, chưa duyệt không phải khoản nợ có thể thu.
  for (const inv of invoices.values()) {
    if (inv.status !== 'DRAFT' && inv.status !== 'PENDING_APPROVAL') continue;
    const room = rooms.get(inv.room_id);
    drafts.push({
      key: inv.id, buildingId: inv.building_id, invoiceId: inv.id, number: inv.invoice_number,
      ...(room && room.building_id === inv.building_id && { roomId: room.id, roomName: room.name }),
      label: inv.status === 'DRAFT' ? 'Hoá đơn nháp' : 'Hoá đơn chờ duyệt',
      detail: 'Chưa tính vào số còn phải thu.',
    });
  }

  // Dùng nguyên số nợ thực và khóa từng hoá đơn của bộ kiểm trước chốt. Không cộng lại remaining_amount.
  for (const item of issues) {
    const inv = item.invoiceId && invoices.get(item.invoiceId);
    if (item.kind === 'debt' && inv && item.amount && item.amount > 0) {
      const partial = inv.status === 'PARTIAL_PAID' || inv.paid_amount > 0;
      debt.push({ ...item, label: partial ? 'Thu một phần' : 'Chưa thu', number: inv.invoice_number,
        overdue: inv.status === 'OVERDUE' || inv.is_overdue === true, dueDate: inv.due_date,
        detail: inv.due_date ? `Hạn thanh toán ${formatISODateVN(inv.due_date)}` : 'Chưa có hạn thanh toán' });
    } else if (item.kind === 'adjustment' && inv) {
      adjustment.push({ ...item, number: inv.invoice_number });
    } else if (item.kind === 'return') {
      handover.push(item);
    } else if (item.kind === 'meter') {
      const due = roomReminder(period, today, rules, item.buildingId, 'meter');
      const type = item.what ? ' ' + item.what : '';
      (due.alert ? meter : waiting).push({ ...item, label: `${due.label} chỉ số${type}`, detail: due.timing });
    }
  }
  debt.sort((a, b) => Number(b.overdue) - Number(a.overdue) ||
    (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
  const debtRooms = debt.every(i => i.roomId) ? new Set(debt.map(i => i.roomId)).size : null;
  return { missing, waiting, drafts, debt, adjustment, handover, meter, vacant, futureBilling, debtRooms,
    outstanding: debt.reduce((sum, row) => sum + (row.amount ?? 0), 0),
    overdue: debt.filter(r => r.overdue).length, debtComplete: source.debtComplete };
}
