// Hộp chờ quyết của chủ (migration 20261218103101). Chỉ chủ công ty đọc / xử lý được; máy chủ kiểm quyền (42501) và
// phiên bản (PT409 — việc vừa được xử lý ở nơi khác, hoặc updated_at khác bản đang xem).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useOrganization } from "@/contexts/OrganizationContext";
import { supabase } from "@/integrations/supabase/client";
import {
  heldJobErrorMessage,
  heldJobResultSchema,
  ownerReviewQueueSchema,
  type HeldJobAction,
} from "@/lib/heldJobs";

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
type KetQuaRpc = Promise<{ data: unknown; error: unknown }>;
const db = supabase as unknown as { rpc(fn: string, args?: Record<string, unknown>): KetQuaRpc };

export const ownerReviewKeys = {
  all: ["owner-review"] as const,
  list: (org: string | null | undefined) => ["owner-review", org ?? null] as const,
};

/** `enabled`: chỉ khi người xem là chủ công ty (cờ hiển thị; máy chủ vẫn gác 42501). */
export function useOwnerReviewQueue(enabled: boolean) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ownerReviewKeys.list(org),
    enabled: enabled && !!org,
    staleTime: 0,
    refetchInterval: 60_000,
    retry: (count, error) => (error as { code?: string } | null)?.code !== "42501" && count < 1,
    queryFn: async () => {
      const { data, error } = await db.rpc("owner_review_queue_v1", { p_org: org });
      if (error) throw error;
      const parsed = ownerReviewQueueSchema.parse(data);
      if (parsed.organization_id !== org) throw new Error("Sai công ty");
      return parsed;
    },
  });
}

export type HandleHeldJobArgs = {
  jobId: string;
  action: HeldJobAction;
  note?: string | null;
  expectedUpdatedAt: string;
};

export function useHandleHeldJob() {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (args: HandleHeldJobArgs) => {
      const { data, error } = await db.rpc("owner_handle_held_job_v1", {
        p_job: args.jobId,
        p_action: args.action,
        p_note: args.note?.trim() || null,
        p_expected_updated_at: args.expectedUpdatedAt,
      });
      if (error) throw error;
      const parsed = heldJobResultSchema.parse(data);
      if (parsed.job_id !== args.jobId || parsed.action !== args.action) throw new Error("Chưa có biên nhận");
      return parsed;
    },
    onError: (e) => toast.error(heldJobErrorMessage(e, "Chưa xử lý được việc này.")),
    // Lỗi phiên bản cũng tải lại để lần bấm sau dùng bản mới; Hôm nay của người nhận đổi theo.
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ownerReviewKeys.all }),
        qc.invalidateQueries({ queryKey: ["jobs"] }),
        qc.invalidateQueries({ queryKey: ["day-work"] }),
        qc.invalidateQueries({ queryKey: ["staff-day"] }),
      ]),
  });
}
