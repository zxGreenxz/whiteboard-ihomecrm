import { supabase } from '@/integrations/supabase/client';
import { isConfirmedFinancialRejection } from '@/lib/financialWorkflow';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { readableServerText } from '@/lib/profitLedger/errors';
import { type buildCustomerCreditRefundArgs, readCustomerCreditRefund } from '@/lib/customerCreditRpc';

type Args = ReturnType<typeof buildCustomerCreditRefundArgs>;

export async function refundCustomerCredit(args: Args) {
  // S0 bỏ ép kiểu khi đã sinh lại types.ts cho RPC mới.
  const api = supabase as unknown as {
    rpc(name: 'refund_customer_credit_v1', input: Args): PromiseLike<{ data: unknown; error: unknown }>;
  };
  const { data, error } = await api.rpc('refund_customer_credit_v1', args);
  if (error && typeof error === 'object' && 'code' in error && 'message' in error && typeof error.message === 'string'
      && ['22023', '42501', 'P0002', '55000', 'PT409', '23505'].includes(String(error.code)) && isConfirmedFinancialRejection(error)) {
    const message = readableServerText(error.message, 600);
    if (message) throw new FinancialWorkflowError(message, 'failure', [], error);
  }
  if (error) throw error;
  return readCustomerCreditRefund(data, args.p_expected_amount);
}
