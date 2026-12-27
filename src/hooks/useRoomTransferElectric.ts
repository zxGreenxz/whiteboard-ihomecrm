import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { transferMeters, transferCharges } from '@/lib/roomTransferElectric';

function missingRpc(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'PGRST202';
}

type Result = PromiseLike<{ data: unknown; error: unknown }>;
const client = supabase as unknown as {
  rpc(name: 'room_transfer_meters_v1', args: { p_contract_id: string }): Result;
  rpc(name: 'room_transfer_electric_charges_v1', args: { p_building_id: string; p_contract_id?: string }): Result;
  rpc(name: 'correct_room_transfer_electric_v1', args: {
    p_charge_id: string; p_expected: number; p_current: number; p_reason: string;
  }): Result;
};

export function useTransferMeters(contractId: string) {
  return useQuery({
    queryKey: ['room-transfer-meters', contractId],
    queryFn: async () => {
      const { data, error } = await client.rpc('room_transfer_meters_v1', { p_contract_id: contractId });
      // null là máy chủ cũ, [] là phòng không có đồng hồ trên máy chủ mới.
      if (missingRpc(error)) return null;
      if (error) throw error;
      return transferMeters.parse(data);
    },
  });
}

export function useTransferCharges(buildingId: string, enabled: boolean, contractId?: string) {
  return useQuery({
    queryKey: ['room-transfer-electric', buildingId, contractId],
    enabled: enabled && !!buildingId,
    queryFn: async () => {
      const { data, error } = await client.rpc('room_transfer_electric_charges_v1', {
        p_building_id: buildingId, ...(contractId ? { p_contract_id: contractId } : {}),
      });
      if (missingRpc(error)) return [];
      if (error) throw error;
      return transferCharges.parse(data);
    },
  });
}

export async function correctTransferReading(id: string, expected: number, current: number, reason: string) {
  const { error } = await client.rpc('correct_room_transfer_electric_v1', {
    p_charge_id: id, p_expected: expected, p_current: current, p_reason: reason,
  });
  if (error) throw error;
}
