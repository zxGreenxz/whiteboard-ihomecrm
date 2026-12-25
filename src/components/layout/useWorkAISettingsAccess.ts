import { useQuery } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { readWorkAI } from '@/lib/workAI';
import { vnTodayISO } from '@/lib/vnDate';

// Cờ chung có thể đến từ một công ty đã tạm dừng, không còn trong danh bạ.
// Luôn xác nhận với màn AI theo công ty đã chọn. Chỉ cache boolean.
export function useWorkAISettingsAccess(userId: string | undefined, owner: boolean) {
  const { selectedOrganizationId: org, isLoading, isError } = useOrganization();
  const ready = owner && !!userId && !!org && !isLoading && !isError;
  const access = useQuery({
    queryKey: ['work-ai-settings-owner', org, userId],
    enabled: ready,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      if (!org) return false;
      const board = await readWorkAI(org, vnTodayISO(), 1);
      if (!board || typeof board !== 'object' || !('owner' in board) || typeof board.owner !== 'boolean') {
        throw new Error('Chưa xác định được quyền cài đặt AI công việc.');
      }
      return board.owner;
    },
  });
  return ready && access.isSuccess && access.data === true;
}
