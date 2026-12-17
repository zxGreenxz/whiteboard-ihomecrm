// Dữ liệu nhật ký cuộc gọi từ máy nhân viên. Máy chủ tự kiểm quyền từng hàm.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { callLogDocSchema, callLogSetResultSchema, callLogSettingsSchema } from "@/lib/staffCallLog";

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
type KetQuaRpc = Promise<{ data: unknown; error: unknown }>;
const db = supabase as unknown as { rpc(fn: string, args?: Record<string, unknown>): KetQuaRpc };

async function unwrap(call: KetQuaRpc): Promise<unknown> {
  const { data, error } = await call;
  if (error) throw error;
  return data;
}

/** `userId` null: chủ/super admin nhận cả công ty, người khác nhận phần của chính mình. */
export function useStaffCallLogs(range: { from: string; to: string }, userId: string | null, enabled = true) {
  return useQuery({
    queryKey: ["staff-call-log", "calls", range.from, range.to, userId],
    queryFn: async () => callLogDocSchema.parse(await unwrap(db.rpc("staff_call_logs_v1", {
      p_from: range.from, p_to: range.to, p_user: userId,
    }))),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/** Chỉ gọi khi máy chủ đã báo người này quản lý được (`can_manage`): người khác nhận 42501. */
export function useCallLogSettings(enabled: boolean) {
  return useQuery({
    queryKey: ["staff-call-log", "settings"],
    queryFn: async () => callLogSettingsSchema.parse(await unwrap(db.rpc("staff_call_log_settings_get_v1"))),
    enabled,
    staleTime: 30_000,
  });
}

export function useSetCallLogEnabled() {
  const client = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (enabled: boolean) =>
      callLogSetResultSchema.parse(await unwrap(db.rpc("staff_call_log_settings_set_v1", { p_enabled: enabled }))),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["staff-call-log"] });
    },
  });
}
