// =============================================================================
// profitReportReads — đọc các gói một-lệnh của Báo cáo Lợi Nhuận (migration 20261222172435).
//
// Máy chủ trả DỮ LIỆU THÔ theo RLS của người gọi; ở đây chỉ kiểm hình dạng và kiểm ĐỦ. Thiếu một phiếu / một hạng
// mục là THROW: báo cáo tiền không được cộng thiếu mà vẫn trông như thật. Luật tính nằm ở nơi dùng.
// =============================================================================
import { z } from 'zod';
import type { RoomNoteInput } from '@/lib/vacantRoomNotes';

const id = z.string().guid();
const text = z.string().nullable();
/** numeric của Postgres: số, hoặc chuỗi số. Thiếu / sai thì không qua, không thành 0. */
const money = z
  .union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)])
  .transform(Number)
  .pipe(z.number().finite());

const accrualItemSchema = z.object({
  id,
  income_expense_type_id: id,
  type_name: z.string(),
  category: text,
  is_deposit: z.boolean(),
  accounting_class: text,
  amount: money,
  quantity: money,
  unit_price: money,
  start_date: text,
  end_date: text,
});
const accrualVoucherSchema = z.object({
  /** INVOICE = theo tháng hoá đơn; PERIOD = có hạng mục thuộc tháng; DATED = chỉ vì ngày phiếu trong tháng. */
  branch: z.enum(['INVOICE', 'PERIOD', 'DATED']),
  id,
  organization_id: id,
  code: text,
  name: z.string(),
  type: z.enum(['INCOME', 'EXPENSE']),
  voucher_date: z.string(),
  approval_status: z.enum(['UNAPPROVED', 'APPROVED', 'CANCELLED']),
  business_result_accounting: z.boolean().nullable(),
  building_id: id.nullable(),
  building_name: text,
  room_id: id.nullable(),
  room_name: text,
  invoice_id: id.nullable(),
  total_amount: money,
  expected_item_count: z.number().int().nonnegative(),
  items_complete: z.boolean(),
  issues: z.array(z.string()),
  items: z.array(accrualItemSchema),
});
const accrualMonthSchema = z.object({
  month: z.string(),
  expected: z.number().int().nonnegative(),
  rows: z.array(accrualVoucherSchema),
});
export type AccrualVoucherItem = z.infer<typeof accrualItemSchema>;
export type AccrualVoucher = z.infer<typeof accrualVoucherSchema>;

/** Phiếu của tháng, mới trước (ngày phiếu giảm dần, rồi id). Thiếu phiếu, thiếu hạng mục hoặc thiếu tên toà ⇒ ném lỗi. */
export function parseAccrualMonthVouchers(data: unknown, month: string): AccrualVoucher[] {
  const parsed = accrualMonthSchema.safeParse(data);
  if (!parsed.success || parsed.data.month !== month) throw new Error('Không tải đủ dữ liệu báo cáo. Vui lòng thử lại.');
  const { rows, expected } = parsed.data;
  if (rows.length !== expected || new Set(rows.map((v) => v.id)).size !== expected) {
    throw new Error('Không tải đủ phiếu cho báo cáo. Vui lòng thử lại.');
  }
  for (const v of rows) {
    if (!v.items_complete || v.issues.length > 0 || v.items.length !== v.expected_item_count
      || new Set(v.items.map((i) => i.id)).size !== v.items.length
      || (v.building_id !== null && !v.building_name)
      || (v.branch === 'INVOICE') !== (v.invoice_id !== null)) {
      throw new Error('Không tải đủ chi tiết phiếu cho báo cáo. Vui lòng thử lại.');
    }
  }
  return rows.sort((a, b) => (a.voucher_date === b.voucher_date ? (a.id < b.id ? -1 : 1) : a.voucher_date > b.voucher_date ? -1 : 1));
}

const roomsSchema = z.object({
  rooms: z.array(z.object({ id, name: text, status: text, building_id: id, building_name: text.transform((v) => v ?? '') })),
  contracts: z.array(z.object({
    id, room_id: id.nullable(), status: z.string(), start_date: text, start_billing_date: text, end_date: text,
    actual_end_date: text, contract_number: text,
  })),
  invoices: z.array(z.object({
    id, contract_id: id, status: z.string(), kind: text, total_amount: money.nullable(), paid_amount: money.nullable(),
    remaining_amount: money.nullable(), is_overdue: z.boolean().nullable(),
  })),
  terminations: z.array(z.object({
    contract_id: id, termination_type: text, termination_date: text, actual_move_out_date: text, status: text,
  })),
  transfers: z.array(z.object({ old_room_id: id.nullable(), transfer_type: text, transfer_date: text, status: text })),
});

/** Dữ liệu thô cho buildVacantRoomNotes. Thiếu một nhóm ⇒ ném lỗi, không hiểu thành "chưa có hoá đơn". */
export function parseProfitReportRooms(data: unknown): RoomNoteInput {
  const parsed = roomsSchema.safeParse(data);
  if (!parsed.success) throw new Error('Không tải đủ dữ liệu phòng của báo cáo. Vui lòng thử lại.');
  // tsconfig không strict nên zod suy cột nullable thành tuỳ chọn; schema đã bắt buộc có mặt.
  return parsed.data as RoomNoteInput;
}
