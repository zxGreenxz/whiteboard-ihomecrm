// Người phụ trách và bên vệ sinh theo toà (migration 20261218092726). Chỉ chủ công ty đổi được; máy chủ kiểm quyền
// và phiên bản (PT409) ở list_building_duties_v1 / set_building_duty_v1 / rename_cleaning_crew_v1.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { useOrganization } from "@/contexts/OrganizationContext";
import { supabase } from "@/integrations/supabase/client";
import { actionErrorMessage } from "@/lib/actionFeedback";

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
type KetQuaRpc = Promise<{ data: unknown; error: unknown }>;
const db = supabase as unknown as { rpc(fn: string, args?: Record<string, unknown>): KetQuaRpc };

const uuid = z.string().uuid();
const buildingDutySchema = z.object({
  building_id: uuid,
  building_name: z.string(),
  manager_user_id: uuid.nullable(),
  cleaning_crew_id: uuid.nullable(),
  excluded: z.boolean(),
  excluded_reason: z.string().nullable(),
  version: z.number().int().nonnegative(),
  updated_at: z.string().nullable(),
});
const crewSchema = z.object({
  id: uuid,
  code: z.string().nullable(),
  display_name: z.string(),
  is_active: z.boolean(),
  version: z.number().int().positive(),
});
const personSchema = z.object({ user_id: uuid, name: z.string().nullable(), team: z.boolean() });
export const buildingDutiesSchema = z.object({
  organization_id: uuid,
  can_edit: z.boolean(),
  buildings: z.array(buildingDutySchema),
  crews: z.array(crewSchema),
  people: z.array(personSchema),
});
export type BuildingDuties = z.infer<typeof buildingDutiesSchema>;
export type BuildingDuty = z.infer<typeof buildingDutySchema>;

export const buildingDutyKeys = {
  all: ["building-duties"] as const,
  list: (org: string | null | undefined) => ["building-duties", org ?? null] as const,
};

/** `enabled`: chỉ tải khi chủ mở mục cài đặt. Luôn đọc mới (phiên bản dùng cho PT409). */
export function useBuildingDuties(enabled: boolean) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: buildingDutyKeys.list(org),
    enabled: enabled && !!org,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await db.rpc("list_building_duties_v1", { p_org: org });
      if (error) throw error;
      const parsed = buildingDutiesSchema.parse(data);
      if (parsed.organization_id !== org) throw new Error("Sai công ty");
      return parsed;
    },
  });
}

export function buildingDutyErrorMessage(error: unknown, fallback: string): string {
  const { code, hint, message } = (error ?? {}) as { code?: string; hint?: string; message?: unknown };
  if (code === "22023" && hint === "building_duty_invalid" && typeof message === "string" && message.trim()) return message;
  if (code === "PT409") return "Vừa có người đổi mục này ở nơi khác. Đã tải lại bản mới — kiểm lại rồi lưu lần nữa.";
  if (code === "42501") return "Chỉ chủ công ty được đổi người phụ trách và bên vệ sinh.";
  return actionErrorMessage(error, fallback);
}

export type SetBuildingDutyArgs = {
  buildingId: string;
  managerUserId: string | null;
  crewId: string | null;
  excluded: boolean;
  reason: string | null;
  expectedVersion: number;
};

export function useSetBuildingDuty() {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (args: SetBuildingDutyArgs) => {
      const { data, error } = await db.rpc("set_building_duty_v1", {
        p_building: args.buildingId,
        p_manager: args.managerUserId,
        p_crew: args.crewId,
        p_excluded: args.excluded,
        p_reason: args.reason?.trim() || null,
        p_expected_version: args.expectedVersion,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => toast.success("Đã lưu."),
    onError: (e) => toast.error(buildingDutyErrorMessage(e, "Không lưu được người phụ trách toà.")),
    // Lỗi phiên bản cũng tải lại để lần bấm sau dùng phiên bản mới.
    onSettled: () => {
      // «N tòa phụ trách» trên thẻ Cả đội đếm từ bảng này và không có tín hiệu realtime. Không đợi nó: form đóng ngay.
      void qc.invalidateQueries({ queryKey: ["staff-day"] });
      return qc.invalidateQueries({ queryKey: buildingDutyKeys.all });
    },
  });
}

export function useRenameCleaningCrew() {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (args: { crewId: string; displayName: string; expectedVersion: number }) => {
      const { data, error } = await db.rpc("rename_cleaning_crew_v1", {
        p_crew: args.crewId,
        p_display_name: args.displayName.trim(),
        p_expected_version: args.expectedVersion,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => toast.success("Đã đổi tên bên vệ sinh."),
    onError: (e) => toast.error(buildingDutyErrorMessage(e, "Không đổi được tên bên vệ sinh.")),
    onSettled: () => qc.invalidateQueries({ queryKey: buildingDutyKeys.all }),
  });
}
