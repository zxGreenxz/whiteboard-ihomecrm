import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUserId } from "@/lib/authSession";
import { notificationGroups } from "@/lib/notifications/groups";
import { groupWindow, type BatchRow } from "@/lib/notifications/batch";
import {
  MY_NOTIFICATION_PREFS_KEY,
  NotificationSettingsReceiptError,
  verifyPreferences,
} from "./useNotificationSettings";
import { memberKey, readMember, MemberChangedError } from "./useNotificationMembers";

const envelope = z.object({ actor_id: z.string(), organization_id: z.string() });
function check<T extends z.ZodTypeAny>(schema: T, input: unknown, org: string, actor: string): z.infer<T> {
  const result = schema.safeParse(input);
  const identity = envelope.safeParse(input);
  if (!result.success || !identity.success || identity.data.actor_id !== actor || identity.data.organization_id !== org)
    throw new NotificationSettingsReceiptError();
  return result.data;
}
async function requireActor(actor: string) {
  if (!actor || (await getSessionUserId()) !== actor) throw new Error("Tài khoản đã thay đổi. Tải lại trang.");
}
const saved = envelope.extend({
  saved: z.array(z.object({ user_id: z.string().uuid() }).passthrough()),
});
const test = envelope.extend({
  user_id: z.string().uuid(),
  id: z.string().uuid(),
  push_state: z.enum(["QUEUED", "NO_DEVICE"]),
  quiet: z.boolean(),
});
const history = envelope.extend({
  has_more: z.boolean(),
  items: z.array(
    z.object({
      id: z.string().uuid(),
      user_id: z.string().uuid(),
      event: z.string(),
      created_at: z.string().refine((v) => Number.isFinite(Date.parse(v))),
      inbox: z.string().nullable(),
      push: z.string().nullable(),
    }),
  ),
});
type Cursor = { id: string; created_at: string };

export function useBatch(org: string, actor: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (changes: BatchRow[]) => {
      await requireActor(actor);
      if (!changes.length || changes.length > 100) throw new Error("Chọn tối đa 100 thành viên mỗi lần.");
      const { data, error } = await supabase.rpc("set_notification_batch_v1", {
        p_organization_id: org,
        p_changes: changes,
      });
      if (error?.code === "PT409") throw new MemberChangedError();
      if (error) throw error;
      const result = check(saved, data, org, actor);
      if (result.saved.length !== changes.length) throw new NotificationSettingsReceiptError();
      for (const change of changes) {
        const row = result.saved.find((r) => r.user_id === change.user_id);
        if (!row) throw new NotificationSettingsReceiptError();
        const prefs = verifyPreferences(readMember(row, org, change.user_id), change.prefs);
        for (const group of notificationGroups) {
          const requested = change.windows[group.id];
          if (!requested) continue;
          const stored = groupWindow(prefs, group);
          if (!stored?.updated_at || stored.start_min !== requested.start_min || stored.end_min !== requested.end_min)
            throw new NotificationSettingsReceiptError();
        }
      }
    },
    onError: (error: Error) =>
      toast.error(
        error instanceof MemberChangedError
          ? "Cài đặt vừa đổi. Chưa áp dụng lô này. Kiểm tra lại trước khi lưu."
          : "Chưa xác nhận được kết quả lưu. Hãy đọc lại cài đặt.",
      ),
    onSettled: async (_, __, changes) => {
      const queryKey = changes.some((c) => c.user_id === actor)
        ? MY_NOTIFICATION_PREFS_KEY(org)
        : memberKey(org, actor);
      await client.invalidateQueries({ queryKey });
    },
  });
}

export function useSendMemberTest(org: string, actor: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (user: string) => {
      await requireActor(actor);
      const { data, error } = await supabase.rpc("send_member_test_notification_v1", {
        p_organization_id: org,
        p_user_id: user,
      });
      if (error?.code === "PT429") throw new Error("Vui lòng chờ 60 giây giữa hai lần gửi thử.");
      if (error) throw new Error("Không gửi được thông báo thử. Kiểm tra quyền và người nhận.");
      const receipt = check(test, data, org, actor);
      if (receipt.user_id !== user) throw new NotificationSettingsReceiptError();
      return receipt;
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["notification-history", org, actor] }),
  });
}

export function useNotificationHistory(
  org: string,
  actor: string,
  user: string,
  filter: string,
  before: Cursor | null,
) {
  return useQuery({
    queryKey: ["notification-history", org, actor, user, filter, before],
    enabled: !!actor && !!org,
    staleTime: 0,
    retry: false,
    meta: { label: "lịch sử thông báo", errorDisplay: "inline" },
    queryFn: async () => {
      const { data, error } = await supabase.rpc("notification_member_history_v1", {
        p_organization_id: org,
        ...(user ? { p_user_id: user } : {}),
        p_filter: filter,
        ...(before ? { p_before: before } : {}),
      });
      if (error) throw error;
      const page = check(history, data, org, actor);
      if (page.items.some((item) => item.user_id === actor || (user && item.user_id !== user)))
        throw new NotificationSettingsReceiptError();
      return page;
    },
  });
}
