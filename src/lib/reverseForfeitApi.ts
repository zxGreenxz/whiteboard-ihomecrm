import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';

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
export type ReverseForfeitInput = Database['public']['Functions']['reverse_contract_forfeit_v1']['Args'];

export async function reverseForfeit(input: ReverseForfeitInput): Promise<ReverseForfeitReceipt> {
  const { data, error } = await supabase.rpc('reverse_contract_forfeit_v1', input);
  if (error) throw error;
  const parsed = schema.safeParse(data);
  if (!parsed.success || parsed.data.contractId !== input.p_contract_id || parsed.data.checkOnly !== input.p_check_only) {
    throw new Error('Không đọc được kết quả lùi bỏ cọc.');
  }
  return parsed.data;
}
