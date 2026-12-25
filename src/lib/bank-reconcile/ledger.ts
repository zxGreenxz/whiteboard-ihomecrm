import { z } from 'zod';
import { matchSchema, readBank, type Match } from './service';

const id = z.guid();
const money = z.string().regex(/^\d{1,18}$/);
const cursor = z.object({ token: z.string(), id, at: z.iso.datetime({ offset: true }) });
export type Cursor = z.infer<typeof cursor>;
const page = z.object({
  total: z.int(), byState: z.record(z.string(), z.int()), next: cursor.nullable(),
  coverage: z.object({ covered: z.boolean(), firstDay: z.iso.date().nullish(), estimated: z.boolean().optional() }),
});
const voucher = z.object({
  voucherId: id, code: z.string().nullable(), day: z.iso.date(), hasImage: z.boolean(), state: matchSchema.shape.state,
  amount: money, buildingId: id, accountId: id, method: z.string(), mapped: z.boolean(),
});
const hint = z.object({
  buildingId: id, roomId: id, roomName: z.string().nullable(), customerName: z.string().nullable(),
  invoiceId: id.nullable(), billingMonth: z.string().nullish(), contractId: id, canOpen: z.boolean(), count: z.int(), reason: z.string(),
});
const incoming = z.object({
  txId: id, amount: money, basis: z.enum(['bank', 'occurred']).optional(), at: z.iso.datetime({ offset: true }), payerName: z.string().nullable(),
  match: matchSchema, roomHints: z.array(hint),
});
export type RoomHint = z.infer<typeof hint>;
export type Incoming = z.infer<typeof incoming>;
export type VoucherRow = z.infer<typeof voucher>;
type Dates = { from: string; to: string; amount?: string };
export type VoucherFilter = Dates & {
  states: Match['state'][]; buildingIds?: string[]; accountId?: string; hasImage?: boolean;
};
export type IncomingFilter = Dates & { accountId: string; txId?: string };
export type LinkAction = {
  action: 'unlink' | 'forget'; linkId: string; rev: number;
  reason: 'wrong_pair' | 'wrong_payer' | 'duplicate' | 'receipt_changed' | 'privacy' | 'correction';
};
export type Partition = {
  groupIds: string[]; txRevs: Record<string, number>; partitions: string[][];
  reason: 'different_transactions' | 'same_transaction' | 'correction';
};

export const ledger = {
  vouchers: (o: string, f: VoucherFilter | { voucherIds: string[] }, c: Cursor | null, signal: AbortSignal) =>
    readBank('vouchers', { o, f, c, n: 'voucherIds' in f ? 100 : 50 }, page.extend({ rows: z.array(voucher) }), signal),
  incoming: (o: string, f: IncomingFilter, c: Cursor | null, signal: AbortSignal) =>
    readBank('incoming', { o, f: { ...f, state: 'no_voucher' }, c, n: 50 }, page.extend({ rows: z.array(incoming) }), signal),
  link: (o: string, q: string, x: LinkAction) => readBank('link_action', { o, q, x },
    z.object({ linkId: id, rev: z.int(), state: z.string(), replayed: z.boolean() })),
  duplicates: (o: string, q: string, x: Partition) => readBank('duplicates', { o, q, x },
    z.object({ groups: z.array(z.object({ groupId: id, txIds: z.array(id) })), replayed: z.boolean() })),
};
