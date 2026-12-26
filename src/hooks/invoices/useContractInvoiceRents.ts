import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const rents = z.record(z.string().min(1), z.number().finite().nonnegative());
const client = supabase as unknown as {
  rpc(name: 'contract_rents_for_month_v1', args: { p_building_id: string; p_billing_month: string }):
    PromiseLike<{ data: unknown; error: {code?: string} | null }>;
};

export function useContractInvoiceRents(buildingId: string, month: string, enabled: boolean) {
  return useQuery({
    queryKey: ['contract-invoice-rents', buildingId, month],
    enabled: enabled && !!buildingId && /^\d{4}-(0[1-9]|1[0-2])$/.test(month),
    staleTime: 0,
    retry: false,
    queryFn: async (): Promise<Record<string, number>> => {
      const { data, error } = await client.rpc('contract_rents_for_month_v1', {
        p_building_id: buildingId, p_billing_month: month,
      });
      // Chỉ bản máy chủ chưa có cả hàm và lịch áp giá mới được dùng giá hợp đồng.
      if (error?.code === 'PGRST202') return {};
      if (error) throw error;
      return rents.parse(data);
    },
  });
}
