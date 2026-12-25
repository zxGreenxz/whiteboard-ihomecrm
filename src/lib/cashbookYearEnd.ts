// Chốt sổ cuối năm: ngày chốt, dòng nào gửi được, câu lỗi từng dòng. Mọi phép tính tiền nằm ở máy chủ.
//
// Hai hàm máy chủ chưa có trong types.ts lúc viết (migration 20261225065658 chưa lên production) nên ép kiểu tại chỗ gọi và
// đọc kết quả qua zod. Sau gen:types thì bỏ `as never`.
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { periodBlockMessage } from '@/lib/cashbookClosing';
import { readableServerText } from '@/lib/profitLedger/errors';

const rowSchema = z.object({
  cashbook_id: z.string(),
  cashbook_name: z.string(),
  bank_name: z.string().nullable(),
  holder_name: z.string().nullable(),
  /** OPEN: chưa ai gửi số; PENDING: người giữ đã gửi, chờ chủ chốt; CLOSED: đã chốt. */
  state: z.enum(['OPEN', 'PENDING', 'CLOSED']),
  system_balance: z.number(),
  counted_balance: z.number().nullable(),
  /** Có thu chi mới sau khi người giữ gửi số nên số đó không còn dùng được. */
  stale: z.boolean(),
  can_enter: z.boolean(),
  can_close: z.boolean(),
});
export type ClosingSheetRow = z.infer<typeof rowSchema>;

const receiptSchema = z.object({ cashbook_id: z.string(), status: z.enum(['PENDING', 'CONFIRMED']) });

/** Mục này chỉ hiện quanh cuối năm: từ 25/12 tới hết 31/01, lúc máy chủ còn cho chốt lùi về 31/12. */
export function yearEndClosingDate(today: string): string | null {
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  if (month === 12 && day >= 25) return `${year}-12-31`;
  if (month === 1) return `${year - 1}-12-31`;
  return null;
}

/** Số sẽ gửi cho dòng này; null là dòng không có gì để gửi. `typed` undefined là người dùng chưa đụng ô nhập. */
export function amountToSend(row: ClosingSheetRow, typed: number | null | undefined): number | null {
  if (row.state === 'CLOSED') return null;
  const sent = row.state === 'PENDING' && !row.stale ? row.counted_balance : null;
  if (row.can_enter && typed !== undefined) {
    if (typed === null || !Number.isFinite(typed)) return null;
    return !row.can_close && typed === sent ? null : typed;
  }
  return row.can_close ? sent : null;
}

/** Câu máy chủ đã viết cho người bấm thì hiện nguyên. Còn lại là chưa rõ kết quả: gửi lại cùng số không lập thêm gì. */
export function closingErrorText(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const text = typeof message === 'string' && typeof code === 'string' && code !== ''
    ? periodBlockMessage(message) ?? readableServerText(message)
    : null;
  return text ?? 'Chưa rõ kết quả. Bấm lại lần nữa, sổ đã ghi rồi thì không ghi thêm.';
}

export async function fetchClosingSheet(organizationId: string, closedThrough: string): Promise<ClosingSheetRow[]> {
  const { data, error } = await supabase.rpc('cashbook_closing_sheet_v1' as never,
    { p_organization_id: organizationId, p_closed_through: closedThrough } as never);
  if (error) throw error;
  return z.array(rowSchema).parse(data);
}

export interface ClosingItem {
  cashbookId: string;
  amount: number;
  /** Số trên máy lúc người bấm nhập số thật: máy chủ từ chối nếu từ đó tới giờ sổ có thu chi mới. */
  seenBalance: number;
}

export async function submitClosing({ cashbookId, amount, seenBalance }: ClosingItem, closedThrough: string) {
  const { data, error } = await supabase.rpc('cashbook_closing_submit_v1' as never, {
    p_cashbook: cashbookId, p_closed_through: closedThrough, p_counted_balance: amount, p_system_balance: seenBalance,
  } as never);
  if (error) throw error;
  return receiptSchema.parse(data);
}
