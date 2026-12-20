import { useQuery } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';

type SupplierOption = { id: string; name: string };

/** Danh sách để chọn mới. Tên cũ của chứng từ đọc từ quan hệ supplier ngay trên chứng từ. */
export function useSuppliersList(enabled = true) {
  const { selectedOrganizationId } = useOrganization();
  return useQuery({
    queryKey: ['suppliers', 'active', selectedOrganizationId],
    enabled: enabled && !!selectedOrganizationId,
    staleTime: 0,
    queryFn: async () => {
      if (!selectedOrganizationId) throw new Error('Chưa chọn công ty.');
      // hermes-parity:begin w2d-suppliers — cùng phạm vi với public.suppliers_list_v1
      const data = await fetchAllRows<SupplierOption>((from, to) => supabase
        .from('suppliers')
        .select('id,name')
        .eq('organization_id', selectedOrganizationId)
        .is('deleted_at', null)
        .order('name').order('id')
        .range(from, to), { label: 'suppliers.active' });
      // hermes-parity:end w2d-suppliers
      if (!data || data.some(s => !s?.id || typeof s.name !== 'string')) {
        throw new Error('Chưa xác nhận được danh sách nhà cung cấp. Tải lại để kiểm tra.');
      }
      return data;
    },
  });
}

export function supplierUnavailable(suppliers: SupplierOption[], selected?: string | null, original?: string | null) {
  return !!selected && selected !== original && !suppliers.some(s => s.id === selected);
}

export function historicalSupplierLabel(suppliers: SupplierOption[], selected: string | undefined, original: string | null, supplier?: SupplierOption | null) {
  if (!selected || selected !== original || suppliers.some(s => s.id === selected)) return undefined;
  return `${supplier?.id === selected ? supplier.name : 'Nhà cung cấp đã lưu'} (ngoài danh sách hiện tại)`;
}
