import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const id = z.guid();
const version = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.iso.datetime({ offset: true });
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/);
const candidate = z.object({
  reports: z.int().positive().optional(), usedVoucherId: id.optional(), groupId: id.optional(),
  members: z.array(z.object({ txId: id, rev: z.int(), dupState: z.string(), at: time })).optional(),
  amount: z.string().regex(/^[1-9]\d{0,17}$/), at: time, basis: z.enum(['bank', 'occurred']).optional(),
  txId: id.optional(), voucherId: id.optional(), book: id.optional(), day: z.iso.date().optional(),
  payerName: z.string().max(100).optional(), delta: z.string().optional(),
  version: version.optional(), selectable: z.boolean().optional(), used: z.boolean().optional(),
});
export const matchSchema = z.object({
  method: z.string().nullish(),
  state: z.enum(['suggested', 'review', 'review_held', 'used', 'linked', 'not_seen',
    'unavailable', 'not_applicable', 'no_voucher']),
  candidates: z.array(candidate),
  reasons: z.array(z.string()), missing: z.array(z.string()), conflicts: z.array(z.string()),
  coverage: z.object({
    mapped: z.boolean(), covered: z.boolean(), firstDay: z.iso.date().nullable(),
    estimated: z.boolean(), from: z.iso.date(), to: z.iso.date(),
    missing: z.array(z.object({ from: time, to: time })),
  }).nullable(),
  byBillTime: z.object({ day: z.iso.date(), slip: clock, bank: clock }).optional(),
  link: z.object({ id, rev: z.int(), txId: id, voucherId: id, confirmedBy: id, confirmedAt: time, forgotten: z.boolean() }).nullable(),
  version: version.nullish(),
});
export type Match = z.infer<typeof matchSchema>;
const detailLine = z.object({
  defaults: z.object({ days: z.literal([0, 1, 3]), delta: z.literal([0, 1000, 5000, 10000]) }).optional(),
  voucherId: id.optional(), tenderId: id.nullish(), match: matchSchema, proofIds: z.array(id),
  canConfirm: z.boolean(), canUnlink: z.boolean(), canForget: z.boolean().nullable(),
});
export type DetailLine = z.infer<typeof detailLine>;
export type Collection = { invoiceId: string; collectionId: string };
export type Preview = {
  invoiceId: string; accountId: string; method: 'TK' | 'TT'; day: string;
  amount: string; expectedPaid: string; lineKey: string;
};
export type Confirm = {
  voucherId: string; txId: string; version: string; days: 0 | 1 | 3;
  delta: 0 | 1000 | 5000 | 10000; reason?: 'verified_independently' | 'bank_reference' | 'receipt_checked';
};
export type SettingChange = { rev: number; enabled?: boolean; confirmEnabled?: boolean; aiEnabled?: boolean; autoBill?: boolean };
const settings = z.object({
  autoBill: z.boolean().optional(),
  enabled: z.boolean(), canManage: z.boolean(), confirmEnabled: z.boolean(), aiEnabled: z.boolean(), rev: z.int().nonnegative(),
});
export type Settings = z.infer<typeof settings>;
export class BankError extends Error {
  constructor(readonly code: string) { super('Chưa thực hiện được yêu cầu đối soát.'); }
}

// Giới hạn phần chưa có trong generated types vào một chỗ. Không đưa lỗi PostgREST hay dữ liệu thô vào toast/log.
type Name = 'ai' | 'vouchers' | 'incoming' | 'duplicates' | 'link_action' | 'settings' | 'preview' | 'detail' | 'confirm' | 'map' | 'sources';
type Transport = (name: string, args: object) => {
  abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: { code?: string } | null; status?: number }>;
};
export async function readBank<T>(name: Name, args: object, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) throw new BankError('cancelled');
  signal?.addEventListener('abort', cancel);
  const timer = setTimeout(cancel, 30000);
  try {
    const rpc = (supabase.rpc as unknown as Transport).bind(supabase);
    const { data, error, status } = await rpc('bank_rec_' + name + '_v1', args).abortSignal(controller.signal);
    // Một phản hồi 401/403 không có mã PostgREST vẫn là lỗi quyền, không phải lỗi mạng.
    if ((name === 'vouchers' || name === 'incoming') && (status === 401 || status === 403)) throw new BankError('42501');
    if (controller.signal.aborted) throw new BankError('timeout');
    if (error) throw new BankError(error.code || 'network');
    const response = z.object({ ok: z.literal(true), data: schema }).safeParse(data);
    if (!response.success) throw new BankError('invalid');
    return response.data.data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export const bank = {
  flags: (o: string) => readBank('settings', { o, q: null, x: null },
    z.object({ enabled: z.boolean(), aiEnabled: z.boolean().optional(), canManage: z.boolean().optional(),
      autoBill: z.boolean().optional(), confirmEnabled: z.boolean().optional() })),
  enabled: async (o: string) => (await bank.flags(o)).enabled,
  settings: (o: string, q: string | null = null, x: SettingChange | null = null) => readBank('settings', { o, q, x }, settings),
  preview: (o: string, x: Preview, signal: AbortSignal) =>
    readBank('preview', { o, x }, z.object({ match: matchSchema, version }), signal),
  detail: (o: string, x: Collection | { voucherId: string; days?: number; delta?: number }, signal?: AbortSignal) =>
    readBank('detail', { o, x }, z.object({ lines: z.array(detailLine).min(1) }), signal),
  confirm: (o: string, q: string, x: Confirm) =>
    readBank('confirm', { o, q, x }, z.object({ linkId: id, rev: z.int(), state: z.string(), replayed: z.boolean() })),
};
