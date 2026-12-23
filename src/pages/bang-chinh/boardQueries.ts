/** Hai truy vấn nhẹ chỉ Bảng chính cần. Các số khác dùng lại hook sẵn có của từng trang. */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import { isEffectiveTermination } from '@/lib/contractLifecycle';
import { useDepositRefundsForfeits } from '@/hooks/useDepositDashboard';
import { monthRange, shiftMonth } from './format';
import type { ForfeitFact } from './metrics';
import type { BoardScope } from './types';

/** Số phòng có hợp đồng ký mới của năm tháng TRƯỚC tháng đang xem. */
export function useRentedRoomsTrend(scope: BoardScope, enabled = true) {
  const ids = [...scope.scopeIds].sort();
  return useQuery({
    // Gốc «contracts» để ký, sửa hay thanh lý ở máy khác đều làm mới biểu đồ này.
    queryKey: ['contracts', 'rented-trend', scope.organizationId, ids, scope.month],
    enabled: enabled && !!scope.organizationId && ids.length > 0,
    staleTime: 60_000,
    meta: { errorDisplay: 'inline', label: 'số phòng cho thuê các tháng trước' },
    queryFn: async (): Promise<{ month: string; rooms: number }[]> => {
      const [from] = monthRange(shiftMonth(scope.month, -5));
      const [until] = monthRange(scope.month);
      const rows = await fetchAllRows<{ id: string; room_id: string | null; signed_date: string | null }>(
        (first, last) => supabase
          .from('contracts')
          .select('id, room_id, signed_date, rooms!inner(building_id)')
          .eq('organization_id', scope.organizationId)
          .in('rooms.building_id', ids)
          .is('deleted_at', null)
          .gte('signed_date', from)
          .lt('signed_date', until)
          .order('id', { ascending: true })
          .range(first, last),
        { label: 'bang-chinh.rented-trend', throwOnError: true },
      );
      if (rows === null) throw new Error('Chưa đọc đủ hợp đồng các tháng trước.');
      const byMonth = new Map<string, Set<string>>();
      for (const row of rows) {
        const month = row.signed_date?.slice(0, 7);
        if (!month) continue;
        const rooms = byMonth.get(month) ?? new Set<string>();
        rooms.add(row.room_id ?? row.id);
        byMonth.set(month, rooms);
      }
      return [...byMonth].map(([month, rooms]) => ({ month, rooms: rooms.size }));
    },
  });
}

/** Khách bỏ cọc của tháng đang xem và tháng trước: bỏ hợp đồng, và bỏ giữ chỗ có giữ lại tiền. */
export function useBoardForfeits(scope: BoardScope, enabled = true) {
  const contracts = useDepositRefundsForfeits();
  const ids = [...scope.scopeIds].sort();
  const holds = useQuery({
    queryKey: ['reservation-settlements', 'bang-chinh', scope.organizationId, ids, scope.month],
    enabled: enabled && !!scope.organizationId && ids.length > 0,
    meta: { errorDisplay: 'inline', label: 'giữ chỗ bị bỏ cọc' },
    queryFn: async (): Promise<ForfeitFact[]> => {
      const [from] = monthRange(shiftMonth(scope.month, -1));
      const [, until] = monthRange(scope.month);
      const { data, error } = await supabase
        .from('reservation_deposit_settlements')
        .select(`id, building_id, retained_amount, settlement_date, source_voucher_id,
          buildings!reservation_deposit_settlements_building_id_fkey(name),
          rooms!reservation_deposit_settlements_room_id_fkey(name),
          income_expenses!reservation_deposit_settlements_source_voucher_id_fkey(payer_name)`)
        .eq('organization_id', scope.organizationId)
        .in('building_id', ids)
        .gt('retained_amount', 0)
        .gte('settlement_date', from)
        .lt('settlement_date', until)
        .order('settlement_date', { ascending: false })
        .limit(500);
      if (error) throw error;
      return data.map((row) => ({
        id: `giu-cho:${row.id}`, roomName: row.rooms?.name ?? null, buildingId: row.building_id,
        buildingName: row.buildings?.name ?? '', customer: row.income_expenses?.payer_name?.trim() || 'Khách giữ chỗ',
        date: row.settlement_date, kept: row.retained_amount, voucherId: row.source_voucher_id,
      }));
    },
  });
  const inScope = new Set(ids);
  const signed: ForfeitFact[] | undefined = contracts.data?.filter((row) => row.kind === 'FORFEIT'
    && isEffectiveTermination(row.status) && inScope.has(row.building_id)).map((row) => ({
    id: `hop-dong:${row.id}`, roomName: row.room_name, buildingId: row.building_id, buildingName: row.building_name,
    customer: row.customer_name, date: row.termination_date, kept: row.total_deposit, contractId: row.contract_id,
  }));
  return { contracts, holds, facts: signed && holds.data ? [...signed, ...holds.data] : null };
}
