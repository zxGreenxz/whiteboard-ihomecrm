import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const amount = z.number().nonnegative().finite();
const schema = z.object({
  contractId: z.string().guid(),
  snapshotId: z.string().guid(),
  immediate: z.boolean(),
  checkOnly: z.boolean(),
  deposit: amount,
  revenue: amount,
  credit: amount,
  debts: z.array(z.object({ id: z.string().guid(), code: z.string().nullable(), due: amount })),
});
export type ReverseForfeitReceipt = z.infer<typeof schema>;
export type ReverseForfeitInput = { p_contract_id: string; p_check_only: boolean; p_reason: string | null; p_key: string | null };

export async function reverseForfeit(input: ReverseForfeitInput): Promise<ReverseForfeitReceipt> {
  // S0 bỏ ép kiểu sau khi sinh lại types.ts cho RPC lùi bỏ cọc.
  const api = supabase as unknown as {
    rpc(name: 'reverse_contract_forfeit_v1', args: ReverseForfeitInput): PromiseLike<{ data: unknown; error: unknown }>;
  };
  const { data, error } = await api.rpc('reverse_contract_forfeit_v1', input);
  if (error) throw error;
  const parsed = schema.safeParse(data);
  if (!parsed.success || parsed.data.contractId !== input.p_contract_id || parsed.data.checkOnly !== input.p_check_only) {
    throw new Error('Không đọc được kết quả lùi bỏ cọc.');
  }
  return parsed.data;
}
