import { expect, it, vi } from 'vitest';
import { useRecordContractCommissionEvent } from '../useContractCommissionFollowup';

const invalidated = vi.hoisted(() => [] as unknown[]);
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => options, useMutation: (options: unknown) => options,
  useQueryClient: () => ({ invalidateQueries: async ({ queryKey }: { queryKey: unknown }) => { invalidated.push(queryKey); } }),
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

it('ghi nhận hoa hồng xong thì làm mới cả phép đối chiếu của Báo cáo Lợi Nhuận', async () => {
  await (useRecordContractCommissionEvent() as unknown as { onSettled: () => Promise<unknown> }).onSettled();
  expect(invalidated).toEqual([['contract-commission-followups'], ['contract-settlement', 'profit-commission-checks']]);
});
