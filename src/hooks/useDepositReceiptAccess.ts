import { queryOptions, useQuery } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';

export const depositReceiptDeniedMessage =
  'Bạn cần quyền xem tòa và lập phiếu tại tòa này để thu cọc. Hãy chọn tòa khác hoặc liên hệ người phụ trách.';

export async function fetchDepositReceiptAccess(organizationId: string, buildingId: string, accountId: string | null): Promise<boolean> {
  type Read = (name: 'can_create_deposit_income_v1', args: {
    p_organization_id: string; p_building_id: string; p_account_id?: string;
  }) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  const client = supabase as unknown as { rpc: Read };
  const { data, error } = await client.rpc('can_create_deposit_income_v1', {
    p_organization_id: organizationId,
    p_building_id: buildingId,
    ...(accountId ? { p_account_id: accountId } : {}),
  });
  if (error) throw error;
  if (typeof data !== 'boolean') throw new TypeError('Chưa xác nhận được quyền thu cọc.');
  return data;
}

export function depositReceiptAccessQueryOptions(
  organizationId: string | null | undefined,
  buildingId: string | null | undefined,
  accountId: string | null | undefined,
) {
  return queryOptions({
    queryKey: ['deposit-receipt-access', organizationId, buildingId, accountId || null],
    enabled: !!organizationId && !!buildingId,
    queryFn: async () => {
      if (!organizationId || !buildingId) throw new Error('Chọn tổ chức và tòa nhà để kiểm quyền thu cọc.');
      return fetchDepositReceiptAccess(organizationId, buildingId, accountId || null);
    },
    retry: false,
  });
}

export function useDepositReceiptAccess(
  enabled: boolean,
  buildingId: string | null | undefined,
  accountId: string | null | undefined,
  buildingVisible: boolean | undefined,
) {
  const { selectedOrganizationId } = useOrganization();
  const options = depositReceiptAccessQueryOptions(selectedOrganizationId, buildingId, accountId);
  const query = useQuery({ ...options, enabled: enabled && buildingVisible === true && !!selectedOrganizationId && !!buildingId });
  let message: string | null = null;
  if (enabled && buildingId) {
    if (buildingVisible === false) message = depositReceiptDeniedMessage;
    else if (query.isError || !selectedOrganizationId) message = 'Chưa xác nhận được quyền thu cọc tại tòa này.';
    else if (buildingVisible === undefined || query.isPending || query.isFetching) message = 'Đang kiểm tra quyền thu cọc tại tòa này…';
    else if (query.data !== true) message = depositReceiptDeniedMessage;
  }
  return { canSubmit: !enabled || (!!buildingId && message === null), message, retry: query.isError ? query.refetch : undefined };
}
