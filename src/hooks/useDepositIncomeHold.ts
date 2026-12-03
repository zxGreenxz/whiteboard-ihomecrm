import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';

const snapshot = z.object({ hold: z.object({
  id: z.string().uuid(), revision: z.number().int().positive(), payer: z.string().nullable(),
  hold_until: z.string().nullable(), intended_move_in_on: z.string().nullable(),
  received_amount:z.number().nonnegative().nullable().optional(),
  topup_due_on: z.string().nullable(), deposit_target: z.number().nullable(),
}).nullable() });

type ReceiptAccess = { canRead: boolean; accountId: string | null | undefined };

export function useDepositIncomeHold(roomId?: string | null, enabled = true, receiptAccess?: ReceiptAccess) {
  const canRead = receiptAccess?.canRead ?? true;
  const accountId = receiptAccess?.accountId || null;
  const { selectedOrganizationId } = useOrganization();
  const query = useQuery({
    queryKey: ['deposit-income-hold', selectedOrganizationId, roomId, ...(receiptAccess ? [accountId] : [])],
    enabled: !!roomId && !!selectedOrganizationId && enabled && canRead,
    queryFn: async () => {
      if (!selectedOrganizationId || !roomId) throw new Error('Chọn phòng để nhận cọc.');
      type ReadWithAccount = (name: 'get_deposit_income_hold_v2', args: {p_organization_id: string; p_room_id: string; p_account_id: string | null}) =>
        PromiseLike<{data: unknown; error: {message: string} | null}>;
      const client = supabase as unknown as { rpc: ReadWithAccount };
      const args = { p_organization_id: selectedOrganizationId, p_room_id: roomId };
      const { data, error } = receiptAccess
        ? await client.rpc('get_deposit_income_hold_v2', { ...args, p_account_id: accountId })
        : await supabase.rpc('get_deposit_income_hold_v1', args);
      if (error) throw error;
      return snapshot.parse(data).hold;
    },
  });
  // A refetch can replace a hold while someone is entering money. Pin the first
  // resolved destination, including an empty room, until this form or room changes.
  const key = enabled && roomId && selectedOrganizationId ? selectedOrganizationId + '/' + roomId : null;
  // Rechecking access (e.g. changing cashbook) pauses reads without changing the pinned destination.
  const current = key && canRead && query.isSuccess ? query.data : undefined;
  const [first, setFirst] = useState<{key: string | null; hold: typeof query.data}>({key, hold: current});
  if (first.key !== key || (first.hold === undefined && current !== undefined)) {
    setFirst({key, hold: current});
  }
  const destinationChanged = first.key === key && first.hold !== undefined && current !== undefined &&
    (first.hold?.id ?? null) !== (current?.id ?? null);
  return { ...query, data: !canRead ? undefined : destinationChanged ? first.hold : query.data, destinationChanged };
}
