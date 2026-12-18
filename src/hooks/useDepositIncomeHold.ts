import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import { depositOccupancySchema } from '@/lib/depositPassNotice';

const snapshot = z.object({ hold: z.object({
  id: z.string().uuid(), revision: z.number().int().positive(), payer: z.string().nullable(),
  hold_until: z.string().nullable(), intended_move_in_on: z.string().nullable(),
  received_amount:z.number().nonnegative().nullable().optional(),
  topup_due_on: z.string().nullable(), deposit_target: z.number().nullable(),
}).nullable(), occupancy: depositOccupancySchema.nullish() });

export function useDepositIncomeHold(roomId?: string | null, enabled = true) {
  const { selectedOrganizationId } = useOrganization();
  const query = useQuery({
    queryKey: ['deposit-income-hold', selectedOrganizationId, roomId],
    enabled: !!roomId && !!selectedOrganizationId && enabled,
    queryFn: async () => {
      if (!selectedOrganizationId || !roomId) throw new Error('Chọn phòng để nhận cọc.');
      type Read = (name: 'get_deposit_income_hold_v1', args: {p_organization_id: string; p_room_id: string}) =>
        PromiseLike<{data: unknown; error: {message: string} | null}>;
      const client = supabase as unknown as { rpc: Read };
      const { data, error } = await client.rpc('get_deposit_income_hold_v1', {p_organization_id:selectedOrganizationId,p_room_id:roomId});
      if (error) throw error;
      return snapshot.parse(data);
    },
  });
  // A refetch can replace a hold while someone is entering money. Pin the first
  // resolved destination, including an empty room, until this form or room changes.
  const key = enabled && roomId && selectedOrganizationId ? selectedOrganizationId + '/' + roomId : null;
  const current = key && query.isSuccess ? query.data?.hold : undefined;
  const [first, setFirst] = useState<{key: string | null; hold: typeof current}>({key, hold: current});
  if (first.key !== key || (first.hold === undefined && current !== undefined)) {
    setFirst({key, hold: current});
  }
  const destinationChanged = first.key === key && first.hold !== undefined && current !== undefined &&
    (first.hold?.id ?? null) !== (current?.id ?? null);
  const occupancy = !destinationChanged && current === null ? query.data?.occupancy : null;
  return { ...query, data: destinationChanged ? first.hold : query.data?.hold, destinationChanged, occupancy };
}
