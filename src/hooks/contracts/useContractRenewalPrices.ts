import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { financialReadRows } from '@/lib/financialReadValidation';

// Cùng nguồn với lịch sử hợp đồng. Dùng * để bản máy chủ cũ chưa có cột giá vẫn đọc được.
export function useContractRenewalPrices(contractId?: string) {
  return useQuery({
    queryKey: ['contract-history', contractId, 'renewal-prices'],
    enabled: !!contractId,
    queryFn: async () => {
      if (!contractId) return [];
      const {data, error} = await supabase.from('contract_extensions').select('*')
        .eq('contract_id', contractId).eq('status', 'COMPLETED');
      if (error) throw error;
      return financialReadRows(data);
    },
  });
}
