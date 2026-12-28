// Thời hạn kiểm tra nhà (FULL) đặt riêng từng quản lý (migration 20261228223614). Chỉ chủ công ty đọc và đổi được; máy chủ kiểm
// quyền, giới hạn số ngày và số đang xem (PT409).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { useOrganization } from "@/contexts/OrganizationContext";
import { supabase } from "@/integrations/supabase/client";
import { actionErrorMessage } from "@/lib/actionFeedback";

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
const db = supabase as unknown as {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: unknown }>;
};

const listSchema = z.object({
  organization_id: z.string().uuid(),
  default_days: z.number().int(),
  min_days: z.number().int(),
  max_days: z.number().int(),
  people: z.array(
    z.object({ user_id: z.string().uuid(), name: z.string(), buildings: z.number().int(), days: z.number().int() }),
  ),
});
const savedSchema = z.object({ days: z.number().int(), moved: z.number().int() });
export type FullCyclePerson = z.infer<typeof listSchema>["people"][number];

export function useFullCycleDays() {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ["full-cycle-days", org],
    enabled: !!org,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await db.rpc("get_full_cycle_days_v1", { p_org: org });
      if (error) throw error;
      const parsed = listSchema.parse(data);
      if (parsed.organization_id !== org) throw new Error("Sai công ty");
      return parsed;
    },
  });
}

function saveError(error: unknown): string {
  const { code, hint, message } = (error ?? {}) as { code?: string; hint?: string; message?: unknown };
  if (code === "PT409") return "Thời hạn này vừa được đổi ở nơi khác. Đã tải số mới, kiểm lại rồi lưu lần nữa.";
  if (code === "42501") return "Chỉ chủ công ty đổi được thời hạn kiểm tra nhà.";
  if (code === "55P03" || code === "40P01") return "Đang có người thao tác việc kiểm tra nhà. Đợi vài giây rồi lưu lại.";
  if (code === "22023" && hint === "full_cycle_days_invalid" && typeof message === "string") return message + ".";
  return actionErrorMessage(error, "Chưa lưu được thời hạn kiểm tra nhà.");
}

export function useSetFullCycleDays() {
  const qc = useQueryClient();
  const { selectedOrganizationId: org } = useOrganization();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async ({ person, days }: { person: FullCyclePerson; days: number }) => {
      const { data, error } = await db.rpc("set_full_cycle_days_v1", {
        p_org: org,
        p_user: person.user_id,
        p_days: days,
        p_expected_days: person.days,
      });
      if (error) throw error;
      return savedSchema.parse(data);
    },
    onSuccess: ({ days, moved }, { person }) =>
      toast.success(`Đã đặt ${person.name}: ${days} ngày.` + (moved ? ` ${moved} việc kiểm tra nhà đang mở đã theo hạn mới.` : "")),
    onError: (error) => toast.error(saveError(error)),
    onSettled: () => {
      for (const key of ["staff-day", "v5-my-missions", "v5-my-day-summary", "jobs"]) void qc.invalidateQueries({ queryKey: [key] });
      return qc.invalidateQueries({ queryKey: ["full-cycle-days"] });
    },
  });
}
