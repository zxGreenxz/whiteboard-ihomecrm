import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUserId } from "@/lib/authSession";
import { notifyActionError } from "@/lib/actionFeedback";
import {
  NOTIFICATION_EVENT_KEYS, NotificationSettingsReceiptError, parseNotificationPreferences,
  preferencePatch, verifyPreferences, type MyNotificationPreferences, type NotificationEventKey,
  type NotificationPreferenceChange,
} from "./useNotificationSettings";

export type NotificationMember = MyNotificationPreferences & { id: string; name: string; activeDevices?: number };
export const memberKey = (org: string, actor: string) => ["notification-members", org, actor] as const;
const envelope = z.object({
  organization_id: z.string(), actor_id: z.string(),
  members: z.array(z.object({
    user_id: z.string().uuid(), name: z.string().trim().min(1),
    active_devices: z.number().int().nonnegative().optional(),
  }).passthrough()),
});

export function readMember(data: unknown, org: string, id: string) {
  const result = parseNotificationPreferences(data, org, id);
  // Web có thể lên trước SQL. Chỉ máy chủ cũ mới thiếu đồng thời cả hai chuông.
  const beforeRealtime = !result.prefs.SALE_DEPOSIT_INBOX && !result.prefs.BANK_INCOMING;
  for (const key of NOTIFICATION_EVENT_KEYS) {
    if (beforeRealtime && (key === "SALE_DEPOSIT_INBOX" || key === "BANK_INCOMING")) continue;
    const pref = result.prefs[key];
    if (pref?.updatedAt === undefined || pref.companyEnabled === undefined)
      throw new NotificationSettingsReceiptError();
  }
  return result;
}

export function useNotificationMembers(org: string, actor: string) {
  return useQuery({
    queryKey: memberKey(org, actor),
    enabled: !!actor && !!org,
    meta: { label: "thông báo của thành viên", errorDisplay: "inline" },
    retry: false,
    queryFn: async (): Promise<NotificationMember[]> => {
      const { data, error } = await supabase.rpc("list_notification_members_v1", { p_organization_id: org });
      if (error) throw error;
      const result = envelope.safeParse(data);
      if (!result.success || result.data.organization_id !== org || result.data.actor_id !== actor)
        throw new NotificationSettingsReceiptError();
      const seen = new Set([actor]);
      return result.data.members.map(row => {
        if (seen.has(row.user_id)) throw new NotificationSettingsReceiptError();
        seen.add(row.user_id);
        return { id: row.user_id, name: row.name, activeDevices: row.active_devices, ...readMember(row, org, row.user_id) };
      });
    },
  });
}

export class MemberChangedError extends Error {
  constructor() { super("Tuỳ chọn vừa được sửa trên thiết bị khác. Đọc lại trước khi tiếp tục."); }
}

export function useSetMemberNotificationPreference(org: string, actor: string, member: NotificationMember) {
  const client = useQueryClient();
  const key = memberKey(org, actor);
  return useMutation({
    mutationFn: async (change: NotificationPreferenceChange) => {
      if (!org || !actor || actor === member.id || await getSessionUserId() !== actor)
        throw new Error("Tài khoản đã thay đổi. Tải lại trang trước khi lưu.");
      const patch = preferencePatch(change);
      const expected: Record<string, string | null> = {};
      for (const event of Object.keys(patch)) {
        const version = member.prefs[event as NotificationEventKey]?.updatedAt;
        if (version === undefined) throw new NotificationSettingsReceiptError();
        expected[event] = version;
      }
      const { data, error } = await supabase.rpc("set_member_notification_preferences_v1", {
        p_organization_id: org, p_user_id: member.id, p_prefs: patch, p_expected: expected,
      });
      if (error && typeof error === "object" && "code" in error && error.code === "PT409")
        throw new MemberChangedError();
      if (error) throw error;
      if (!data || typeof data !== "object" || !("actor_id" in data) || data.actor_id !== actor)
        throw new NotificationSettingsReceiptError();
      return verifyPreferences(readMember(data, org, member.id), patch);
    },
    onSuccess: async saved => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<NotificationMember[]>(key, rows =>
        rows?.map(row => row.id === member.id ? { ...row, ...saved } : row));
    },
    onError: (e: Error) => {
      if (e instanceof MemberChangedError) {
        toast.warning(member.name + " · " + e.message);
        void client.invalidateQueries({ queryKey: key });
      } else notifyActionError(e, "Không lưu được tuỳ chọn của " + member.name);
    },
  });
}
