import { supabase } from "@/integrations/supabase/client";

const rpc = supabase as unknown as {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { code?: string } | null }>;
};

export async function readWorkAI(org: string, day: string, days: number) {
  const { data, error } = await rpc.rpc("work_ai_board_v1", { p_org: org, p_day: day, p_days: days });
  if (error) throw error;
  return data;
}

export async function changeWorkAI(org: string, action: string, options: Record<string, unknown>) {
  const { data, error } = await rpc.rpc("work_ai_action_v1", {
    p_org: org,
    p_action: action,
    p_options: options,
  });
  if (error) throw error;
  return data;
}

export async function countWorkAI(org: string) {
  const { data, error } = await rpc.rpc("work_ai_unread_v1", { p_org: org });
  if (error || typeof data !== "number" || !Number.isInteger(data) || data < 0)
    throw Error("Chưa xác định số gợi ý");
  return data;
}

export async function countPendingPhotos(org: string) {
  const { data, error } = await rpc.rpc("work_ai_pending_photos_v1", { p_org: org });
  if (error) throw error;
  if (typeof data !== "number" || !Number.isInteger(data) || data < 0) throw Error("Chưa xác định số ảnh");
  return data;
}
