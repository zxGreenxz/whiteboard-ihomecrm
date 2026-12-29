import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import type { OcrScanner } from '@/lib/ocr/types';
import type { Scope } from './queries';
import { BankError, readBank } from './service';
import { readBillClock, readBillTime, type BillClock, type BillStamp } from './billTime';

const proof = z.object({
  id: z.guid(),
  bucket: z.enum(['payment-receipts', 'income-expense-attachments']),
  path: z.string().min(1).max(1024).regex(/^[^\\?#%]+[.](png|jpg|jpeg|webp)$/i)
    .refine(s => s.split('/').every(part => !!part && part !== '.' && part !== '..')),
});
export const batch = z.object({
  key: z.string().regex(/^[0-9a-f]{64}$/),
  day: z.iso.date(),
  amount: z.string().regex(/^[1-9]\d{0,17}$/),
  minutes: z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)).min(1).max(12),
  items: z.array(proof).min(1).max(5),
});
export type Batch = z.infer<typeof batch>;
type Item = Batch['items'][number];
type Outcome = 'review' | 'linked' | 'different' | 'unclear';
export type BillState = Outcome | 'reading' | 'error';

async function digest(data: ArrayBuffer | string) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), n => n.toString(16).padStart(2, '0')).join('');
}

async function evidence(voucherId: string, result: BillStamp, source: Blob) {
  // Không đưa ảnh, tên, số tài khoản đầy đủ hay văn bản OCR vào RPC/cache.
  const [accountTag, payerTag, photo] = await Promise.all([
    digest('MB:' + result.account), digest(result.payer), source.arrayBuffer().then(digest),
  ]);
  return { voucherId, amount: result.amount, at: result.at, status: result.status, bank: 'MB',
    tail: result.account.slice(-4), accountTag, payerTag, photo };
}

async function session(scope: Scope, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await supabase.auth.getSession();
  signal.throwIfAborted();
  if (error || data.session?.user.id !== scope.actor) throw new BankError('42501');
}

async function photoOf(item: Item, signal: AbortSignal) {
  const options = { cache: 'no-store', signal, redirect: 'error' } satisfies RequestInit;
  const { data, error } = await supabase.storage.from(item.bucket).download(item.path, {}, options);
  signal.throwIfAborted();
  if (error || !data) throw new BankError('network');
  if (!/^image\/(jpeg|png|webp)$/i.test(data.type) || !data.size || data.size > 12 * 1024 * 1024) return null;
  return data;
}

export async function pendingBills(scope: Scope, signal: AbortSignal) {
  await session(scope, signal);
  const result = await readBank('ai', { o: scope.org, x: { kind: 'bill_queue', actorId: scope.actor } },
    z.object({ rows: z.array(z.unknown()) }), signal);
  return result.rows.flatMap(row => {
    const parsed = batch.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

export async function compareBills(scope: Scope, group: Batch, reader: OcrScanner, signal: AbortSignal,
  show?: (id: string, clock: BillClock) => void): Promise<Outcome> {
  const bills: Awaited<ReturnType<typeof evidence>>[] = [];
  let blocked: Exclude<Outcome, 'linked'> | undefined;
  for (const item of group.items) {
    await session(scope, signal);
    const file = await photoOf(item, signal);
    if (!file) { blocked ??= 'unclear'; continue; }
    const scan = await reader.readText(file, { signal });
    signal.throwIfAborted();
    if (scan.status === 'image-invalid') { blocked ??= 'unclear'; continue; }
    if (scan.status !== 'lines') throw new BankError(scan.status);
    const clock = readBillClock(scan.lines, group.amount);
    if (clock) show?.(item.id, clock);
    // Đọc hết từng ảnh để hiện giờ trên đúng phiếu, dù một ảnh khác đã
    // loại cả nhóm. Gợi ý giờ không tham gia tạo bằng chứng tự ghép.
    const result = readBillTime(scan.lines, group);
    if (result.status !== 'success') { blocked ??= result.status; continue; }
    const minute = result.at.slice(11, 16);
    if (group.minutes.filter(m => m === minute).length !== 1) { blocked ??= 'different'; continue; }
    const current = await evidence(item.id, result, file);
    if (bills.some(b => b.photo === current.photo || b.at.slice(11, 16) === minute)) blocked = 'review';
    bills.push(current);
  }
  if (blocked || bills.length !== group.items.length) return blocked ?? 'review';
  await session(scope, signal);
  const result = await readBank('ai', {
    o: scope.org,
    x: { kind: 'bill_confirm', actorId: scope.actor, version: group.key, voucherId: group.items[0].id, bills },
  }, z.object({ state: z.enum(['linked', 'review']) }), signal);
  return result.state;
}
