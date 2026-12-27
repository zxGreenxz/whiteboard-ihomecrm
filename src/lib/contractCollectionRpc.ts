import { supabase } from '@/integrations/supabase/client';
import { z } from 'zod';
import type { ContractDebt } from './contractCollection';

const debtSchema = z.object({
  contract_id: z.string(), invoice_id: z.string(), billing_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  total_amount: z.number().finite(), paid_amount: z.number().finite(),
  outstanding: z.number().finite().positive(), deposit_remaining: z.number().finite().nonnegative(),
});

export async function collectionByContract(org?: string | null) {
  if (!org) return false;
  const { data, error } = await supabase.rpc('get_contract_collection_flags_v1');
  if (error && error.code !== 'PGRST202' && error.code !== '42883') throw error;
  return !error && Array.isArray(data) && data.some(row => row?.organization_id === org && row.enabled === true);
}

// undefined là công tắc tắt. Mảng rỗng nghĩa là đã bật và không còn tờ nào có thể thu.
export async function readContractDebts(org: string | null | undefined, ids: readonly (string | null | undefined)[]) {
  const keys = [...new Set(ids.filter((id): id is string => !!id))];
  if (!keys.length || !(await collectionByContract(org))) return undefined;
  return readEnabledContractDebts(keys);
}

export async function readEnabledContractDebts(keys: string[]) {
  const { data, error } = await supabase.rpc('contract_collection_debts_v1', { p_contract_ids: keys });
  if (error) throw error;
  const rows: ContractDebt[] = z.array(debtSchema).parse(data);
  if (rows.some(row => !keys.includes(row.contract_id) || row.deposit_remaining > row.outstanding) ||
      new Set(rows.map(row => row.invoice_id)).size !== rows.length) {
    throw new Error('Danh sách công nợ vừa đổi. Tải lại trước khi thu.');
  }
  return rows;
}

export async function contractDuplicate(id: string, day: string, gross: number) {
  const { data, error } = await supabase.rpc('contract_receipt_status_v1', { p_invoice_id: id, p_day: day, p_amount: gross });
  if (error) throw error;
  return z.object({ duplicate: z.boolean() }).parse(data).duplicate
    ? 'Hợp đồng đã có một lần thu cùng ngày và số tiền này. Chỉ tiếp tục nếu đây là khoản khách vừa trả thêm.'
    : null;
}

export async function findContractReceipt(invoiceId: string, key: string) {
  const { data, error } = await supabase.rpc('contract_receipt_status_v1', { p_invoice_id: invoiceId, p_request_key: key });
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw error;
  return data;
}
