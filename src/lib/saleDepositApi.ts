import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const roomsSchema = z.array(z.object({
  name: z.string(), code: z.string(),
  tiers: z.array(z.object({ min_months: z.number(), max_months: z.number(), rate_percent: z.number() })),
  rooms: z.array(z.object({ id: z.string().uuid(), code: z.string(), status: z.enum(['free', 'soon', 'pass']) })),
}));
export type DepositBuilding = z.infer<typeof roomsSchema>[number];
export type DepositRoom = DepositBuilding['rooms'][number];
const inbox = z.object({
  more: z.boolean(),
  nextOffset: z.number().int().optional(),
  items: z.array(z.object({ id: z.string(), createdAt: z.string(), room: z.string(), building: z.string() })),
});
const entry = z.object({
  amount: z.string().regex(/^[1-9]\d{0,14}$/),
  customer: z.string(), customerPhone: z.string(), identity: z.string(), topup: z.string(), moveIn: z.string(),
  bank: z.string(), account: z.string(), holder: z.string(), note: z.string(),
});

export class DepositApiError extends Error {
  constructor(public status: number) { super('Không thể xử lý giấy cọc.'); }
}

async function invoke(body: FormData | Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke('sale-deposit-inbox', { body });
  if (error) throw new DepositApiError(error.context instanceof Response ? error.context.status : 0);
  return data;
}

export async function roomsForDeposit(token: string) {
  return roomsSchema.parse(await invoke({ action: 'rooms', token }));
}

export async function submitSaleDeposit(token: string, requestId: string, values: z.infer<typeof entry> & {
  roomId: string; files: File[]; transfers: File[]; qr?: File;
}) {
  const form = new FormData();
  form.set('action', 'submit');
  form.set('token', token);
  form.set('roomId', values.roomId);
  form.set('requestId', requestId);
  for (const [key, value] of Object.entries(entry.parse(values))) form.set(key, value);
  for (const file of values.files) form.append('proofs', file, 'proof');
  for (const file of values.transfers) form.append('transfers', file, 'receipt');
  if (values.qr) form.set('qr', values.qr, 'qr');
  const receipt = z.object({ received: z.literal(true), requestId: z.string() }).parse(await invoke(form));
  if (receipt.requestId !== requestId) throw new DepositApiError(502);
}

export async function listSaleDeposits(orgId: string, offset: number) {
  return inbox.parse(await invoke({ action: 'list', orgId, offset }));
}

export async function readSaleDeposit(orgId: string, id: string) {
  const form = await invoke({ action: 'read', orgId, id });
  if (!(form instanceof FormData)) throw new DepositApiError(502);
  const proofs = z.array(z.instanceof(Blob)).min(1).parse(form.getAll('proofs'));
  const transfers = z.array(z.instanceof(Blob)).parse(form.getAll('transfers'));
  const qr = z.instanceof(Blob).nullable().parse(form.get('qr'));
  return { ...entry.parse(Object.fromEntries(form)), proofs, transfers, qr };
}
