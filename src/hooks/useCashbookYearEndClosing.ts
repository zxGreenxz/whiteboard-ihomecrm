import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invalidateCashbookClosing } from '@/hooks/useCashbookClosing';
import { closingErrorText, fetchClosingSheet, submitClosing, type ClosingItem } from '@/lib/cashbookYearEnd';

export function useClosingSheet(organizationId: string | null, closedThrough: string, enabled: boolean) {
  return useQuery({
    meta: { errorDisplay: 'inline', label: 'bảng chốt sổ cuối năm' },
    queryKey: ['cashbook-closing-sheet', organizationId, closedThrough],
    enabled: enabled && !!organizationId,
    // Số trên máy phải là số lúc mở bảng: máy chủ từ chối nếu người bấm đang nhìn số cũ.
    staleTime: 0,
    // Người giữ sổ gửi số thì chủ công ty đang mở bảng phải thấy.
    refetchInterval: 30_000,
    queryFn: () => fetchClosingSheet(organizationId as string, closedThrough),
  });
}

export interface ClosingBatchResult {
  done: string[];
  failed: Record<string, string>;
}

/** Gửi lần lượt từng sổ. Sổ nào hỏng thì ghi lại câu lỗi của sổ đó rồi đi tiếp. */
export function useSubmitClosings(closedThrough: string, onProgress: (cashbookId: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (items: ClosingItem[]): Promise<ClosingBatchResult> => {
      const result: ClosingBatchResult = { done: [], failed: {} };
      for (const item of items) {
        onProgress(item.cashbookId);
        try {
          await submitClosing(item, closedThrough);
          result.done.push(item.cashbookId);
        } catch (error) {
          result.failed[item.cashbookId] = closingErrorText(error);
        }
      }
      return result;
    },
    // Chờ bảng đọc lại xong mới mở nút, để người bấm nhìn đúng trạng thái mới.
    onSettled: () => invalidateCashbookClosing(qc),
  });
}
