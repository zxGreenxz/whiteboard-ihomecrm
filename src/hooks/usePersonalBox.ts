import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteBoxItem, listBox, openShared, sendBoxItem, shareBoxItem, signBoxFiles, type BoxFile } from "@/lib/personalBox";

const KEY = "personal-box";

export const useBoxItems = (userId: string | undefined, limit: number) =>
  useQuery({
    queryKey: [KEY, userId, "items", limit],
    queryFn: () => listBox(limit),
    enabled: Boolean(userId),
    // Gửi từ máy khác cùng nick thì máy này tự thấy.
    refetchInterval: 20_000, refetchOnWindowFocus: true, placeholderData: keepPreviousData,
    meta: { errorDisplay: "inline" },
  });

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

function useBoxMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: [KEY], predicate: (query) => query.queryKey[2] === "items" }),
  });
}
export const useSendBoxItem = () => useBoxMutation(sendBoxItem);
export const useDeleteBoxItem = () => useBoxMutation(deleteBoxItem);
export const useShareBoxItem = () => useBoxMutation((input: { id: string; days: number | null }) => shareBoxItem(input.id, input.days));

export const useOpenShared = () =>
  useMutation({ meta: { handlesFeedback: true }, mutationFn: (input: { code: string; password: string }) => openShared(input.code, input.password) });
