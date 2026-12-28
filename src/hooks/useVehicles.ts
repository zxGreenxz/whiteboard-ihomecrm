import { loadRecordCreate } from '@/lib/beforeWrite';
import { confirmedRecordId, recordWriteMessage, repeatableWrite, settleZeroRowDelete } from '@/lib/recordWriteOutcome';
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUser } from "@/lib/authSession";
import { toast } from "sonner";
import type {
  Vehicle,
  VehicleWithRelations,
  VehicleFilters,
  VehicleFormData,
} from "@/types/vehicle";
import type { PaginatedData } from "@/hooks/usePagination";
import { useOrganization } from "@/contexts/OrganizationContext";
import { withOrg } from "@/lib/orgPayload";
import { friendlyError } from "@/lib/friendlyError";

// Re-export for backward compatibility
export type { VehicleWithRelations } from "@/types/vehicle";

// =============================================
// useVehicles - Query vehicles with filters, joins, and pagination
// Requirements: 8.2, 8.3, 8.5
// =============================================

export const useVehicles = (
  filters?: VehicleFilters,
  pagination?: { page: number; pageSize: number },
  // options.enabled: dialog mounted-sẵn gate fetch khi đóng (default true).
  options?: { enabled?: boolean }
) => {
  return useQuery({
    enabled: options?.enabled ?? true,
    queryKey: ["vehicles", filters, pagination],
    queryFn: async (): Promise<PaginatedData<VehicleWithRelations>> => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      // hermes-parity:begin w2c-vehicles — Hermes chép vùng này (public.vehicles_list_v1)
      let query = (supabase
        .from("vehicles")
        .select(
          `
          *,
          customer:customers!vehicles_customer_id_fkey (
            id, full_name, phone
          ),
          building:buildings!vehicles_building_id_fkey (
            id, name
          ),
          room:rooms!vehicles_room_id_fkey (
            id, name
          )
        `,
          { count: "exact" }
        ) as any)
        .is("deleted_at", null)
        .order("created_at", { ascending: false });

      // Search by license_plate, vehicle_name, owner_name, or related customer's full_name
      if (filters?.search) {
        const search = filters.search.trim();
        if (search) {
          // PostgREST .or() can't OR across the parent table and an embedded table directly,
          // so look up matching customer IDs first then include them in the OR clause.
          const { data: matchedCustomers, error: customerReadError } = await supabase
            .from("customers")
            .select("id")
            .ilike("full_name", `%${search}%`)
            .is("deleted_at", null);

          if(customerReadError)throw customerReadError;
          if(!Array.isArray(matchedCustomers))throw new Error('Chưa tải được khách hàng để tìm phương tiện.');
          const orParts = [
            `license_plate.ilike.%${search}%`,
            `vehicle_name.ilike.%${search}%`,
            `owner_name.ilike.%${search}%`,
          ];
          const customerIds = (matchedCustomers || []).map((c: any) => c.id);
          if (customerIds.length > 0) {
            orParts.push(`customer_id.in.(${customerIds.join(",")})`);
          }

          query = query.or(orParts.join(","));
        }
      }

      // Filter by vehicle type
      if (filters?.vehicle_type) {
        query = query.eq("vehicle_type", filters.vehicle_type);
      }

      // Filter by building
      if (filters?.building_id) {
        query = query.eq("building_id", filters.building_id);
      }

      // Filter by room — hỗ trợ nhiều phòng cùng tên (gộp mọi toà)
      if (filters?.room_ids?.length) {
        query = query.in("room_id", filters.room_ids);
      } else if (filters?.room_id) {
        query = query.eq("room_id", filters.room_id);
      }

      // Filter by customer
      if (filters?.customer_id) {
        query = query.eq("customer_id", filters.customer_id);
      }

      // Filter by contract
      if (filters?.contract_id) {
        query = query.eq("contract_id", filters.contract_id);
      }

      // Filter by vehicle_name (dòng xe)
      if (filters?.vehicle_name) {
        query = query.eq("vehicle_name", filters.vehicle_name);
      }

      // Filter by color
      if (filters?.color) {
        query = query.eq("color", filters.color);
      }

      // Apply pagination
      if (pagination?.page && pagination?.pageSize) {
        const offset = (pagination.page - 1) * pagination.pageSize;
        query = query.range(offset, offset + pagination.pageSize - 1);
      }
      // hermes-parity:end w2c-vehicles

      const { data, error, count } = await query;
      if (error) {
        console.error("useVehicles error:", error);
        throw error;
      }

      if(!Array.isArray(data))throw new Error('Chưa tải được danh sách phương tiện.');
      return {
        data: data as VehicleWithRelations[],
        count: count || 0,
      };
    },
  });
};

// =============================================
// useDistinctVehicleValues - distinct vehicle_name & color for filter dropdowns
// =============================================

export const useDistinctVehicleValues = (vehicleType?: VehicleFilters["vehicle_type"]) => {
  return useQuery({
    queryKey: ["vehicles", "distinct", vehicleType ?? "ALL"],
    queryFn: async (): Promise<{ vehicleNames: string[]; colors: string[] }> => {
      let q = (supabase
        .from("vehicles")
        .select("vehicle_name, color") as any).is("deleted_at", null);
      if (vehicleType) q = q.eq("vehicle_type", vehicleType);

      const { data, error } = await q;
      if (error) {
        console.error("useDistinctVehicleValues error:", error);
        throw error;
      }

      if(!Array.isArray(data))throw new Error('Chưa tải được bộ lọc phương tiện.');
      const names = new Set<string>();
      const colors = new Set<string>();
      for (const row of (data || []) as Array<{ vehicle_name: string | null; color: string | null }>) {
        if (row.vehicle_name && row.vehicle_name.trim()) names.add(row.vehicle_name.trim());
        if (row.color && row.color.trim()) colors.add(row.color.trim());
      }
      return {
        vehicleNames: Array.from(names).sort((a, b) => a.localeCompare(b, "vi")),
        colors: Array.from(colors).sort((a, b) => a.localeCompare(b, "vi")),
      };
    },
  });
};

// =============================================
// useVehicle - Single vehicle query with relations
// =============================================

export const useVehicle = (id: string) => {
  return useQuery({
    queryKey: ["vehicles", id],
    queryFn: async (): Promise<VehicleWithRelations | null> => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("vehicles")
        .select(
          `
          *,
          customer:customers!vehicles_customer_id_fkey (
            id, full_name, phone
          ),
          building:buildings!vehicles_building_id_fkey (
            id, name
          ),
          room:rooms!vehicles_room_id_fkey (
            id, name
          )
        `
        )
        .eq("id", id)
        .single();

      if (error) {
        console.error("useVehicle error:", error);
        throw error;
      }

      if(!data?.id || data.id!==id)throw new Error('Chưa xác nhận được thông tin phương tiện.');
      return data as unknown as VehicleWithRelations;
    },
    enabled: !!id,
  });
};

// =============================================
// useCreateVehicle - Insert mutation
// Requirements: 9.5
// =============================================

/** Đợt 9: so trường đã gửi với dòng đọc lại. Bỏ `user_id` (máy chủ có thể đặt). */
const canonical = (value: unknown): string => JSON.stringify(value ?? null, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const sentFieldsMatch = (saved: Record<string, unknown>, sent: Record<string, unknown>) => Object.keys(sent).every(key => key === 'user_id' || canonical(saved[key]) === canonical(sent[key]));
/**
 * Khoá nhận ra «cùng một xe đang thêm» giữa hai lần bấm: biển số bỏ dấu cách, gạch, chấm, chữ hoa (không biển số thì loại +
 * tên + màu), kèm khách. `vehicles` không có ràng buộc duy nhất theo biển số (đo production đợt 8).
 */
function vehicleCreateKey(data: VehicleFormData): string {
  const text = (value: unknown) => (typeof value === 'string' ? value.normalize('NFKC').toUpperCase().replace(/[\s.\-_/]+/g, '') : '');
  const plate = text(data.license_plate);
  return `${plate ? `p:${plate}` : `x:${text(data.vehicle_type)}|${text(data.vehicle_name)}|${text(data.color)}`}|k:${data.customer_id ?? ''}`;
}

/**
 * Đợt 9 (luật 5): thêm xe không giữ dấu «chờ đối chiếu» nào. Mã xe do trình duyệt sinh (`createRecordOnce`; `vehicles` nhận
 * `id`, không trigger nào gán `id` — production 26/11/2026): kết quả chưa rõ báo «bấm lại», lần bấm lại cùng biển số (+ khách)
 * gửi ĐÚNG mã cũ nên khoá chính chặn xe thứ hai. Dấu bản trước (khoá chung `create`, công ty đang chọn) gỡ sau lần thêm xong.
 */
export const useCreateVehicle = () => {
  const queryClient = useQueryClient();
  const { selectedOrganizationId } = useOrganization();

  return useMutation({
    meta:{handlesFeedback:true},
    mutationFn: async (formData: VehicleFormData) => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const payload = withOrg({ ...formData, user_id: user.id } as Record<string, unknown>, selectedOrganizationId);
      const created = await repeatableWrite('thêm phương tiện', async () => {
        const { createRecordOnce } = await loadRecordCreate('thêm phương tiện');
        const { row } = await createRecordOnce<Vehicle>({
          table: 'vehicles', userId: user.id, organizationId: payload.organization_id,
          matchKeys: [vehicleCreateKey(formData)],
          payload, operation: 'thêm phương tiện',
          sameAs: saved => sentFieldsMatch(saved, payload), describe: saved => `Phương tiện ${String(saved.license_plate || saved.vehicle_name || '')}`.trim(),
        });
        return row;
      });
      try { const { forgetLegacyPending } = await import('@/lib/legacyPendingExit'); await forgetLegacyPending({ namespace: 'vehicle-create', businessKey: 'create' }); }
      catch { /* Dấu bản trước không còn chặn gì; gỡ hỏng thì lần thêm sau gỡ lại. */ }
      return created;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vehicles"] });
      toast.success("Đã thêm phương tiện");
    },
    onError: (error: unknown) => {
      queryClient.invalidateQueries({queryKey:['vehicles']});
      toast.error(recordWriteMessage(error,'thêm phương tiện'));
      console.error("Error creating vehicle:", error);
    },
  });
};

// =============================================
// useUpdateVehicle - Update mutation
// Requirements: 9.8
// =============================================

export const useUpdateVehicle = () => {
  const queryClient = useQueryClient();

  return useMutation({
    meta:{handlesFeedback:true},
    // Đợt 8 (luật 5): đặt giá trị theo mã, chạy lại cho cùng kết quả: không giữ dấu «chờ đối chiếu»; kết quả chưa rõ báo
    // rõ và cho lưu lại. Khớp 0 dòng (RLS, xe đã mất) là PGRST116: từ chối rõ.
    mutationFn: async ({
      id,
      data: formData,
    }: {
      id: string;
      data: Partial<VehicleFormData>;
    }) => {
      const vehicle = await repeatableWrite('cập nhật phương tiện', async () => {
        const { data, error } = await supabase
          .from("vehicles")
          .update(formData as any)
          .eq("id", id)
          .select()
          .single();

        if (error) throw error;
        confirmedRecordId(data,'cập nhật phương tiện',id);
        return data as unknown as Vehicle;
      });
      try { const { forgetLegacyPending } = await import('@/lib/legacyPendingExit'); await forgetLegacyPending({ namespace: 'vehicle-update', businessKey: id }, { organizationId: 'actor-scope' }); }
      catch { /* Dấu bản trước không còn chặn gì; gỡ hỏng thì lần ghi sau gỡ lại. */ }
      return vehicle;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["vehicles"] });
      if (data?.id) {
        queryClient.invalidateQueries({ queryKey: ["vehicles", data.id] });
      }
      toast.success("Đã cập nhật phương tiện");
    },
    onError: (error: unknown) => {
      queryClient.invalidateQueries({queryKey:['vehicles']});
      toast.error(recordWriteMessage(error,'cập nhật phương tiện'));
      console.error("Error updating vehicle:", error);
    },
  });
};

// =============================================
// useDeleteVehicle - Soft-delete mutation
// Requirements: 12.2
// =============================================

export const useDeleteVehicle = () => {
  const queryClient = useQueryClient();

  return useMutation({
    meta:{handlesFeedback:true},
    // Đợt 8 (luật 5): xoá mềm theo mã lặp lại được, không giữ dấu. Chỉ xoá xe còn sống: lần bấm lại sau một lần mất phản
    // hồi khớp 0 dòng (không đổi giờ xoá), đọc lại thấy đã xoá ⇒ thành công «đã xoá trước đó»; còn nguyên ⇒ máy chủ không
    // cho xoá (RLS) ⇒ báo không có quyền.
    mutationFn: async (id: string): Promise<{ id: string; alreadyDeleted?: boolean }> => {
      const result = await repeatableWrite('xoá phương tiện', async () => {
        const { data, error } = await supabase
          .from("vehicles")
          .update({ deleted_at: new Date().toISOString() } as any)
          .eq("id", id).is('deleted_at', null).select('id');

        if (error) throw error;
        if (Array.isArray(data) && data.length === 0) {
          await settleZeroRowDelete('xoá phương tiện', () => supabase.from('vehicles').select('id, deleted_at').eq('id', id).maybeSingle());
          return { id, alreadyDeleted: true };
        }
        confirmedRecordId(Array.isArray(data) && data.length === 1 ? data[0] : null,'xoá phương tiện',id);
        return { id };
      });
      try { const { forgetLegacyPending } = await import('@/lib/legacyPendingExit'); await forgetLegacyPending({ namespace: 'vehicle-delete', businessKey: id }, { organizationId: 'actor-scope' }); }
      catch { /* Dấu bản trước không còn chặn gì; gỡ hỏng thì lần xoá sau gỡ lại. */ }
      return result;
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["vehicles"] });
      toast.success(result.alreadyDeleted ? 'Phương tiện đã được xoá trước đó.' : "Đã xóa phương tiện");
    },
    onError: (error: unknown) => {
      queryClient.invalidateQueries({queryKey:['vehicles']});
      toast.error(recordWriteMessage(error,'xoá phương tiện'));
      console.error("Error deleting vehicle:", error);
    },
  });
};
