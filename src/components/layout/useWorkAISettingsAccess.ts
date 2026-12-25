import { useQuery } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { readWorkAI } from '@/lib/workAI';
import { vnTodayISO } from '@/lib/vnDate';

// Cờ chủ công ty dùng chung đúng khi chỉ có một công ty. Với nhiều công ty,
// đối chiếu cờ owner của chính màn AI theo công ty đã chọn. Chỉ cache boolean.
export function useWorkAISettingsAccess(userId: string | undefined, owner: boolean) {
  const { selectedOrganizationId: org, isMultiOrg, isLoading, isError } = useOrganization();
  const ready = owner && !!userId && !!org && !isLoading && !isError;
  const access = useQuery({
    queryKey: ['work-ai-settings-owner', org, userId],
    enabled: ready && isMultiOrg,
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
  return ready && (!isMultiOrg || (access.isSuccess && access.data === true));
}
