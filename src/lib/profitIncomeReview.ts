import { z } from 'zod';
import type { VacantRoomNote } from '@/hooks/reports/types';
import type { MeterFact, ReadingFact } from '@/hooks/useBangChinhFund';
import { EXIT_KIND_LABELS } from './contractExitLabels';
import { financialReadNumber } from './financialReadValidation';
import type { PendingReturn } from './profitPendingReturns';
import { formatISODayMonth, monthEndOf } from './vnDate';

export interface ProfitIncomeIssue {
  buildingId: string;
  key: string;
  label: string;
  detail: string;
  roomId?: string;
  roomName?: string;
  invoiceId?: string;
  contractId?: string;
  /** Công nợ: số còn phải thu. */
  amount?: number;
  /** Công tơ: loại chỉ số còn thiếu. */
  what?: string;
  /** Số liệu không nằm trong phần chữ. Đổi thì lần xác nhận trước hết hiệu lực. */
  basis?: string;
  kind: 'rent' | 'debt' | 'return' | 'adjustment' | 'meter';
}

const id = z.string().min(1);
const day = z.iso.date();
const amount = z.union([z.number(), z.string()]).transform(financialReadNumber);
const scopedRow = z.object({ id, organization_id: id, building_id: id });
const termination = z.object({
  id: id.optional(), updated_at: id.optional(),
  actual_move_out_date: day, status: id, approved_at: id.nullable(),
  prorated_rent: amount.nullable(), outstanding_debt: amount.nullable(),
});

export const incomeRoom = scopedRow.extend({
  name: z.string(),
  contracts: z.array(z.object({
    id, status: z.enum(['DRAFT', 'ACTIVE', 'EXTENDED', 'TRANSFERRED', 'TERMINATED', 'EXPIRED']),
    signed_date: day.nullable(), start_date: day, start_billing_date: day.nullable(),
    end_date: day, actual_end_date: day.nullable(), expected_move_out_date: day.nullable(),
    rent_price: amount,
    contract_terminations: z.union([termination, termination.array()]).nullable()
      .transform(rows => rows === null ? [] : Array.isArray(rows) ? rows : [rows]),
  })),
});

// Cả hai truy vấn chỉ nhúng dòng RENT. Mảng rỗng khác với quan hệ không tải được.
export const rentInvoice = scopedRow.extend({
  contract_id: id, billing_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  invoice_items: z.array(z.object({ id: id.optional(), amount: amount.optional(), type: z.literal('RENT'), from_date: day.nullable(), to_date: day.nullable() })
    .refine(item => !item.from_date || !item.to_date || item.from_date <= item.to_date)),
});
export const incomeInvoice = rentInvoice.extend({
  room_id: id, kind: id, status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PARTIAL_PAID', 'OVERDUE', 'PAID']),
  invoice_number: z.string().nullish(), due_date: day.nullish(), is_overdue: z.boolean().nullish(),
  adjustment_review_status: z.enum(['NONE', 'PENDING', 'CHECKED']), adjustment_revision: z.number().int(),
  remaining_amount: amount.nullable(), total_amount: amount, paid_amount: amount,
});

type Room = z.infer<typeof incomeRoom>;
type Lease = Room['contracts'][number];
type Invoice = z.infer<typeof incomeInvoice>;
type RentInvoice = z.infer<typeof rentInvoice>;
type Span = { first: number; last: number };

function daysInPeriod(start: string, end: string, from: string, to: string): Span | undefined {
  const first = from > start ? from : start;
  const last = to < end ? to : end;
  if (first > last) return;
  return { first: Number(first.slice(-2)), last: Number(last.slice(-2)) };
}

function billableSpan(c: Lease, start: string, end: string, today: string): Span | undefined {
  if (c.status === 'DRAFT' || !c.signed_date || c.signed_date > today || c.rent_price <= 0) return;
  if ((c.status === 'TERMINATED' || c.status === 'TRANSFERRED') && !c.actual_end_date) return;
  const first = c.start_billing_date && c.start_billing_date > c.start_date ? c.start_billing_date : c.start_date;
  const planned = c.expected_move_out_date && c.expected_move_out_date < c.end_date ? c.expected_move_out_date : c.end_date;
  const last = c.actual_end_date ?? planned;
  return daysInPeriod(start, end, first, last);
}

function exemptFromMissingRent(c: Lease, month: string) {
  return c.status === 'TERMINATED' && c.actual_end_date?.slice(0, 7) === month && c.contract_terminations.some(t =>
    t.status === 'COMPLETED' && t.approved_at && t.actual_move_out_date === c.actual_end_date &&
    t.prorated_rent === 0 && t.outstanding_debt === 0);
}

// Cùng cách trừ ngày với Dự kiến. Không gộp min/max vì có thể bỏ sót khoảng trống giữa hai hoá đơn.
function rentCoverage(invoices: readonly RentInvoice[], start: string, end: string) {
  const covered = new Map<string, Map<number, Map<string, Set<string>>>>();
  const wholeMonth = { first: 1, last: Number(end.slice(-2)) };
  for (const inv of invoices) {
    const days = covered.get(inv.contract_id) ?? new Map<number, Map<string, Set<string>>>();
    for (const item of inv.invoice_items) {
      const span = item.from_date && item.to_date
        ? daysInPeriod(start, end, item.from_date, item.to_date)
        : inv.billing_month === start.slice(0, 7) ? wholeMonth : undefined;
      if (!span) continue;
      const evidence = JSON.stringify([inv.id, inv.billing_month, item.id, item.amount]);
      for (let d = span.first; d <= span.last; d++) {
        const ids = days.get(d) ?? new Map<string, Set<string>>();
        const lines = ids.get(inv.id) ?? new Set<string>();
        lines.add(evidence);
        ids.set(inv.id, lines);
        days.set(d, ids);
      }
    }
    covered.set(inv.contract_id, days);
  }
  return covered;
}

// Ngày chưa tính có thể giữ nguyên khi thay hoá đơn. Chỉ so các ngày liên quan đến việc đang rà.
function rentBasis(lease: Lease, span: Span, billed: Map<number, Map<string, Set<string>>> | undefined, overlap: boolean) {
  const lines = new Map<string, number[]>();
  for (let day = span.first; day <= span.last; day++) {
    const invoices = billed?.get(day);
    if (!invoices || (overlap && invoices.size < 2)) continue;
    for (const items of invoices.values()) {
      for (const evidence of items) {
        const days = lines.get(evidence) ?? [];
        days.push(day);
        lines.set(evidence, days);
      }
    }
  }
  return JSON.stringify([lease.rent_price, [...lines].sort(([a], [b]) => a.localeCompare(b))]);
}

function dayRanges(span: Span, matches: (d: number) => boolean) {
  const ranges: string[] = [];
  for (let d = span.first; d <= span.last; d++) {
    if (!matches(d)) continue;
    const from = d;
    while (d < span.last && matches(d + 1)) d++;
    ranges.push(from === d ? String(d) : `${from}–${d}`);
  }
  return ranges.join(', ');
}

interface IncomeReviewData {
  period: string;
  today: string;
  rooms?: readonly Room[];
  invoices?: readonly Invoice[];
  effectiveDebt?: ReadonlyMap<string, number>;
  otherRent?: readonly RentInvoice[];
  rentBuildingIds: readonly string[];
  pending?: ReadonlyMap<string, PendingReturn>;
  notes?: ReadonlyMap<string, VacantRoomNote>;
  meters?: { meters: readonly MeterFact[]; readings: readonly ReadingFact[] };
  meterBuildingIds: readonly string[];
}

// Nguồn chưa đọc được là undefined. Chỉ kết luận "thiếu" khi có đủ các nguồn đối chiếu.
export function buildProfitIncomeIssues(data: IncomeReviewData): ProfitIncomeIssue[] {
  const { period, today, rooms, invoices, otherRent, pending, notes, meters } = data;
  const month = period.slice(0, 7);
  const end = monthEndOf(period);
  const monthLabel = `${month.slice(5)}/${month.slice(0, 4)}`;
  const byRoom = new Map(rooms?.map(r => [r.id, r]));
  const rentBuildings = new Set(data.rentBuildingIds);
  const issues = new Map<string, ProfitIncomeIssue>();
  const add = (kind: ProfitIncomeIssue['kind'], buildingId: string, id: string, room: Room | undefined,
    label: string, detail: string, links?: Pick<ProfitIncomeIssue, 'invoiceId' | 'contractId' | 'amount' | 'what' | 'basis'>) => {
    const key = `${month}:${buildingId}:${kind}:${id}`;
    const location = room?.building_id === buildingId ? { roomId: room.id, roomName: room.name } : {};
    issues.set(key, { key, kind, buildingId, label, detail, ...location, ...links });
  };

  const monthly = invoices?.filter(inv => inv.billing_month === month);
  for (const inv of monthly ?? []) {
    const room = byRoom.get(inv.room_id);
    const links = { invoiceId: inv.id };
    const remaining = data.effectiveDebt?.get(inv.id);
    if (remaining !== undefined && remaining > 0 && ['APPROVED', 'OVERDUE', 'PARTIAL_PAID'].includes(inv.status)) {
      const partial = inv.status === 'PARTIAL_PAID' || inv.paid_amount > 0;
      add('debt', inv.building_id, inv.id, room, partial ? 'Còn nợ sau khi thu một phần' : 'Nợ chưa thu',
        `Hoá đơn kỳ ${monthLabel} còn phải thu ${remaining.toLocaleString('vi-VN')} đ.`, { ...links, amount: remaining });
    }
    if (inv.adjustment_review_status === 'PENDING') {
      add('adjustment', inv.building_id, inv.id, room, 'Điều chỉnh hoá đơn chờ rà',
        `Bản sửa hoá đơn kỳ ${monthLabel} chưa được xác nhận kiểm tra.`,
        { ...links, basis: `${inv.adjustment_revision}:${inv.total_amount}` });
    }
  }

  if (rooms && monthly && otherRent) {
    const covered = rentCoverage([...monthly, ...otherRent], period, end);
    const withoutRent = new Map(monthly.filter(inv => !inv.invoice_items.length &&
      (inv.kind === 'MONTHLY' || inv.kind === 'FIRST')).map(inv => [inv.contract_id, inv.id]));
    for (const room of rooms) {
      if (!rentBuildings.has(room.building_id)) continue;
      for (const c of room.contracts) {
        const span = billableSpan(c, period, end, today);
        if (!span) continue;
        const billed = covered.get(c.id);
        const duplicate = dayRanges(span, d => (billed?.get(d)?.size ?? 0) > 1);
        if (duplicate) {
          add('rent', room.building_id, `${c.id}:overlap`, room, 'Trùng ngày tính tiền thuê',
            `Nhiều hoá đơn cùng tính tiền thuê ngày ${duplicate} tháng ${monthLabel}.`,
            { contractId: c.id, basis: rentBasis(c, span, billed, true) });
        }
        if (exemptFromMissingRent(c, month)) continue;
        const days = dayRanges(span, d => !billed?.has(d));
        if (!days) continue;
        const invoiceId = withoutRent.get(c.id);
        add('rent', room.building_id, c.id, room, invoiceId ? 'Cần rà dòng tiền thuê' : 'Chưa thấy tiền thuê đủ kỳ',
          `Chưa thấy dòng tiền thuê cho ngày ${days} tháng ${monthLabel}.${invoiceId ? ' Kiểm tra khoản miễn giảm trên hoá đơn.' : ''}`,
          { contractId: c.id, invoiceId, basis: rentBasis(c, span, billed, false) });
      }
    }
  }

  if (pending) {
    function returnBasis(room: Room, contractId: string, item?: PendingReturn) {
      const c = room.contracts.find(lease => lease.id === contractId);
      const terms = c?.contract_terminations.map(t => JSON.stringify([
        t.id, t.updated_at, t.actual_move_out_date, t.status, t.approved_at, t.prorated_rent, t.outstanding_debt,
      ])).sort();
      return JSON.stringify([item?.caseId, item?.version, item?.moveOutOn, item?.kind,
        c?.actual_end_date, c?.rent_price, terms]);
    }
    for (const [contractId, item] of pending) {
      const room = byRoom.get(item.roomId);
      if (!room || item.month !== month) continue;
      add('return', room.building_id, contractId, room, 'Trả phòng chờ quyết toán',
        `${EXIT_KIND_LABELS[item.kind]} trong tháng ${monthLabel}.`, { contractId, basis: returnBasis(room, contractId, item) });
    }
    function addTermination(room: Room, contractId: string, endedOn: string, missing: boolean) {
      const item = pending?.get(contractId);
      if (item?.roomId === room.id && item.month === month) return;
      add('return', room.building_id, contractId, room,
        missing ? 'Chưa có biên bản thanh lý' : 'Thanh lý chưa hoàn tất',
        `Hợp đồng kết thúc ngày ${formatISODayMonth(endedOn)}.`, { contractId, basis: returnBasis(room, contractId) });
    }
    for (const note of notes?.values() ?? []) {
      if (note.kind !== 'ended_unsettled' || !note.contractId || !rentBuildings.has(note.buildingId)) continue;
      const room = byRoom.get(note.roomId);
      if (room?.building_id !== note.buildingId || note.endedOn?.slice(0, 7) !== month) continue;
      addTermination(room, note.contractId, note.endedOn, !!note.missingTermination);
    }
    // Ghi chú phòng chỉ xét hợp đồng kết thúc trước ngày cuối tháng. Áp cùng quy tắc cho ngày còn lại.
    const invoiced = new Set(monthly?.map(inv => inv.contract_id));
    for (const room of rooms ?? []) {
      if (!rentBuildings.has(room.building_id)) continue;
      for (const c of room.contracts) {
        if (c.status !== 'TERMINATED' && c.status !== 'EXPIRED') continue;
        if ((c.actual_end_date ?? c.end_date) !== end || (c.start_billing_date ?? c.start_date) > end) continue;
        const terms = c.contract_terminations.filter(t => t.status !== 'CANCELLED');
        if (terms.length && (!monthly || invoiced.has(c.id) ||
            terms.some(t => t.status === 'APPROVED' || t.status === 'COMPLETED'))) continue;
        addTermination(room, c.id, end, !terms.length);
      }
    }
  }

  if (meters) {
    const recorded = new Set(meters.readings.map(r => r.meterId));
    const meterNames: Record<string, string> = { ELECTRICITY: 'điện', WATER: 'nước', GAS: 'gas' };
    for (const meter of meters.meters) {
      if (recorded.has(meter.id) || !data.meterBuildingIds.includes(meter.buildingId) ||
          (meter.installationDate && meter.installationDate > end)) continue;
      const type = meterNames[meter.type] ?? '';
      add('meter', meter.buildingId, meter.id, byRoom.get(meter.roomId ?? ''),
        today <= end ? 'Chưa thấy chỉ số công tơ' : 'Thiếu chỉ số công tơ',
        `Công tơ${type ? ' ' + type : ''} chưa có chỉ số kỳ ${monthLabel}.${today <= end ? ' Có thể chưa đến ngày ghi.' : ''}`, { what: type });
    }
  }
  return [...issues.values()];
}
