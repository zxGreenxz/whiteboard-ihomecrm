import {confirmedRecordId,recordWriteMessage} from '@/lib/recordWriteOutcome';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import { toast } from 'sonner';
import { friendlyError } from '@/lib/friendlyError';
import { useOrganization } from '@/contexts/OrganizationContext';
import { withOrg } from '@/lib/orgPayload';
import type { Material, MaterialWithCategory } from '@/types/material';
import type { MaterialFormValues } from '@/lib/materialValidation';

interface MaterialFilters {
  search?: string;
  categoryId?: string | null;
  onlyLowStock?: boolean;
}

const KEY_LIST = (f: MaterialFilters) => ['materials', 'list', f] as const;

export const useMaterials = (filters: MaterialFilters = {}, options?: { refetchInterval?: number }) => {
  return useQuery({
    refetchInterval: options?.refetchInterval,
    queryKey: KEY_LIST(filters),
    queryFn: async (): Promise<MaterialWithCategory[]> => {
      // PHÂN TRANG: lọc `search`/`onlyLowStock` chạy CLIENT-SIDE bên dưới, nên
      // dòng bị PostgREST cắt ở mốc 1000 không bao giờ lọt vào kết quả tìm kiếm —
      // gõ đúng tên vật tư mà "không tìm thấy". `name` không duy nhất → tiebreaker `id`.
      // hermes-parity:begin w2c-materials — Hermes chép vùng này (public.materials_items_v1)
      const all = await fetchAllRows((from, to) => {
        let query = supabase
          .from('materials' as any)
          .select('*, category:material_categories(*)')
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true });

        if (filters.categoryId) query = query.eq('category_id', filters.categoryId);

        return query.range(from, to);
      }, { label: 'materials' });

      if (all === null) {
        // fetchAllRows trả null = lỗi query (đã console.error). Ném để vào isError,
        // không biến lỗi thành danh sách rỗng (Contract §14, plan C).
        throw new Error('useMaterials: không tải được dữ liệu');
      }
      let rows = all as unknown as MaterialWithCategory[];

      if (filters.search?.trim()) {
        const q = filters.search.trim().toLowerCase();
        rows = rows.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            (r.code?.toLowerCase().includes(q) ?? false) ||
            (r.description?.toLowerCase().includes(q) ?? false)
        );
      }
      if (filters.onlyLowStock) {
        rows = rows.filter((r) => Number(r.on_hand) <= Number(r.reorder_level));
      }
      // hermes-parity:end w2c-materials
      return rows;
    },
  });
};

export const useMaterial = (id: string | null | undefined) => {
  return useQuery({
    queryKey: ['materials', 'detail', id],
    queryFn: async (): Promise<MaterialWithCategory | null> => {
      if (!id) return null;
      const { data, error } = await supabase
        .from('materials' as any)
        .select('*, category:material_categories(*)')
        .eq('id', id)
        .maybeSingle();
      if (error) {
        // maybeSingle(): 0 dòng trả data=null KHÔNG kèm lỗi → có lỗi là hỏng thật.
        console.error('useMaterial error:', error);
        throw error;
      }
      return (data as unknown as MaterialWithCategory) ?? null;
    },
    enabled: !!id,
  });
};

export const useCreateMaterial = () => {
  const qc = useQueryClient();
  const { selectedOrganizationId } = useOrganization();
  return useMutation({
    onSettled: () => void qc.invalidateQueries({ queryKey: ['material-flow'] }),
    mutationFn: async (input: MaterialFormValues): Promise<Material> => {
      const { data, error } = await supabase
        .from('materials' as any)
        .insert(withOrg({
          code: input.code?.trim() || null,
          name: input.name.trim(),
          category_id: input.category_id || null,
          unit: input.unit.trim(),
          image_url: input.image_url?.trim() || null,
          description: input.description?.trim() || null,
          reorder_level: input.reorder_level ?? 0,
        }, selectedOrganizationId))
        .select()
        .single();
      if (error) {
        throw error;
      }
      confirmedRecordId(data,'tạo vật tư');
      return data as unknown as Material;
    },
    onSuccess: material => {
      qc.invalidateQueries({ queryKey: ['materials'] });
      toast.success(`Đã tạo vật tư ${material.name}`);
    },
    onError: error => { toast.error(recordWriteMessage(error,'tạo vật tư')); },
  });
};

export const useUpdateMaterial = () => {
  const qc = useQueryClient();
  return useMutation({
    onSettled: () => void qc.invalidateQueries({ queryKey: ['material-flow'] }),
    mutationFn: async ({ id, updates }: { id: string; updates: Partial<MaterialFormValues> }) => {
      const payload: Record<string, unknown> = {};
      if (updates.code !== undefined) payload.code = updates.code?.trim() || null;
      if (updates.name !== undefined) payload.name = updates.name.trim();
      if (updates.category_id !== undefined) payload.category_id = updates.category_id || null;
      if (updates.unit !== undefined) payload.unit = updates.unit.trim();
      if (updates.image_url !== undefined) payload.image_url = updates.image_url?.trim() || null;
      if (updates.description !== undefined) payload.description = updates.description?.trim() || null;
      if (updates.reorder_level !== undefined) payload.reorder_level = updates.reorder_level;

      const { data, error } = await supabase
        .from('materials' as any)
        .update(payload)
        .eq('id', id)
        .select()
        .single();
      if (error) {
        throw error;
      }
      confirmedRecordId(data,'cập nhật vật tư',id);
      return data as unknown as Material;
    },
    onSuccess: material => {
      qc.invalidateQueries({ queryKey: ['materials'] });
      toast.success(`Đã cập nhật vật tư ${material.name}`);
    },
    onError: error => { toast.error(recordWriteMessage(error,'cập nhật vật tư')); },
  });
};

export const useSoftDeleteMaterial = () => {
  const qc = useQueryClient();
  return useMutation({
    onSettled: () => void qc.invalidateQueries({ queryKey: ['material-flow'] }),
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .from('materials' as any)
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', id)
        .select('id')
        .single();
      if (error) {
        throw error;
      }
      confirmedRecordId(data,'xóa vật tư',id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['materials'] });
      toast.success('Đã xoá vật tư');
    },
    onError: error => { toast.error(recordWriteMessage(error,'xóa vật tư')); },
  });
};
