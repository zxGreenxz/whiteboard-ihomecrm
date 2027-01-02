import { useEffect } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { deleteBoxItem, listBox, openShared, sendBoxItem, shareBoxItem, signBoxFiles, type BoxFile } from "@/lib/personalBox";
import { createBurstScheduler } from "@/lib/realtime/burstScheduler";
import { subscribeResilient } from "@/lib/realtime/subscribeResilient";

const KEY = "personal-box";
const topic = (userId: string) => `${KEY}-${userId}`;
const CHANGED = "changed";

function refreshItems(client: QueryClient, userId: string) {
  const queryKey = [KEY, userId, "items"];
  // Khi chưa có dữ liệu, invalidate một mình sẽ dùng lại lượt đọc bắt đầu trước thay đổi.
  void client.cancelQueries({ queryKey, type: "active", predicate: (query) => query.state.data === undefined });
  return client.invalidateQueries({ queryKey });
}

export function useBoxItems(userId: string, limit: number) {
  const client = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    const refresh = () => { void refreshItems(client, userId); };
    const burst = createBurstScheduler({ debounceMs: 150, maxWaitMs: 800, flush: refresh });
    const stop = subscribeResilient({
      id: KEY, topic: topic(userId), broadcastOnly: true, resyncOnFirstReady: true,
      bind: (channel) => channel.on("broadcast", { event: CHANGED }, burst.poke),
      onResync: () => { burst.cancel(); refresh(); },
    });
    return () => { burst.dispose(); stop(); };
  }, [client, userId]);

  return useQuery({
    queryKey: [KEY, userId, "items", limit],
    queryFn: () => listBox(limit),
    enabled: Boolean(userId),
    // Khi quay lại xem luôn đọc mới. Vẫn kiểm định kỳ nếu máy gửi dùng bản cũ hoặc mất tín hiệu.
    staleTime: 0, refetchInterval: 20_000, refetchOnWindowFocus: true, placeholderData: keepPreviousData,
    meta: { errorDisplay: "inline" },
  });
}

/** Link tạm của các tệp, ký lại trước khi hết hạn 1 giờ. */
export const useBoxFileUrls = (scope: string | undefined, files: BoxFile[], session?: string) => {
  const paths = files.map((file) => file.path);
  return useQuery({
    queryKey: [KEY, scope, "urls", paths],
    queryFn: () => signBoxFiles(paths, session),
    enabled: Boolean(scope) && paths.length > 0,
    // Rời màn quá 5 phút thì ký lại: giữ link lâu như các màn khác là quay lại gặp link đã hết hạn.
    staleTime: 45 * 60_000, refetchInterval: 45 * 60_000, gcTime: 5 * 60_000,
    meta: { errorDisplay: "inline" },
  });
};

// Broadcast công khai chỉ báo cần đọc lại. Không gửi nội dung, đường dẫn, ID mục hay mã chia sẻ.
async function notifyOtherDevices(userId: string) {
  const channel = supabase.getChannels().find((c) => c.subTopic === topic(userId));
  if (!channel) return;
  const status = await channel.send({ type: "broadcast", event: CHANGED, payload: {} });
  if (status !== "ok") console.warn("[luu-tru] Chưa báo được cho máy khác", status);
}

function useBoxMutation<TInput, TResult>(userId: string, mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn,
    onSuccess: () => {
      void notifyOtherDevices(userId).catch(() => console.warn("[luu-tru] Chưa báo được cho máy khác"));
    },
    onSettled: () => refreshItems(queryClient, userId),
  });
}
export const useSendBoxItem = (userId: string) => useBoxMutation(userId, sendBoxItem);
export const useDeleteBoxItem = (userId: string) => useBoxMutation(userId, deleteBoxItem);
export const useShareBoxItem = (userId: string) => useBoxMutation(userId, (input: { id: string; days: number | null }) => shareBoxItem(input.id, input.days));

export const useOpenShared = () =>
  useMutation({ meta: { handlesFeedback: true }, mutationFn: (input: { code: string; password: string }) => openShared(input.code, input.password) });
