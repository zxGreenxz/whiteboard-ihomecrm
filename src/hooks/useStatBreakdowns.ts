import {financialReadNumber,financialReadRows} from '@/lib/financialReadValidation';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { getSessionUser } from '@/lib/authSession';
import { invoiceRoomIds } from '@/lib/invoiceReadArgs';
import type { InvoiceStatisticsFilters } from '@/hooks/useInvoices';

// =============================================
// Chi tiết cho 2 thẻ thống kê (mở modal khi bấm):
//  - Tiền thối: get_change_breakdown_v2 (theo sổ quỹ × kỳ)
//  - Cọc đã thu: get_deposit_breakdown_v2 (theo toà → phòng, đủ/thiếu)
// Cùng scope (building/billing_month) như get_invoice_statistics_v2.
// =============================================

export interface ChangeBreakdownRow {
  account_id: string | null;
  account_name: string;
  billing_month: string;
  building_name: string | null;
  room_name: string | null;
  payer_name: string;
  voucher_date: string;
  change_amount: number;
  code: string | null;
}

const ROOM_BATCH = 50; // Tránh URL quá dài với bộ lọc PostgREST .in().

/** RPC tiền thối không trả room_id. Danh sách dài chỉ cần một lượt RPC
 * theo các toà có phòng được chọn, rồi khớp đúng cặp tên thay vì tích chéo. */
async function breakdownRoomScope(ids: string[], buildingIds?: string[]) {
  const buildings = new Set<string>();
  const pairs = new Set<string>();
  const names = new Set<string>();
  for (let i = 0; i < ids.length; i += ROOM_BATCH) {
    const batch = ids.slice(i, i + ROOM_BATCH);
    const { data, error } = await supabase.from('rooms')
      .select('id, name, building_id, building:buildings(name)').in('id', batch);
    if (error) throw error;
    const rooms = financialReadRows(data);
    if (rooms.length !== batch.length) throw new Error('Chưa đọc đủ các phòng đã chọn. Hãy chọn lại phòng.');
    for (const room of rooms) {
      if (buildingIds?.length && !buildingIds.includes(room.building_id)) continue;
      if (!room.building?.name) throw new Error('Chưa đọc được tên toà của phòng đã chọn.');
      buildings.add(room.building_id);
      names.add(room.name);
      pairs.add(JSON.stringify([room.building.name, room.name]));
    }
  }
  return { buildings: [...buildings], names: [...names], pairs };
}

function breakdownFilters(filters?: InvoiceStatisticsFilters) {
  const roomIds = [...new Set(invoiceRoomIds(filters))].sort();
  return {
    roomIds,
    key: { ...filters, room_id: undefined, room_ids: roomIds },
  };
}

export const useChangeBreakdown = (
  filters?: InvoiceStatisticsFilters,
  enabled = true,
) => {
  const { roomIds, key } = breakdownFilters(filters);
  return useQuery({
    meta:{feedback:"inline"},
    queryKey: ['change-breakdown', key],
    enabled,
    // Mở lại dialog cùng bộ lọc trong 60s → dùng cache, không chạy lại RPC.
    staleTime: 60_000,
    queryFn: async (): Promise<ChangeBreakdownRow[]> => {
      const user = await getSessionUser();
      if (!user) throw new Error('Not authenticated');
      // RPC chỉ trả tên, có thể trùng nhau. Lọc theo ID ngay trong RPC, tối đa
      // ba phòng đồng thời khi mở hộp. Lỗi một phòng thì không hiện tổng thiếu.
      const scope = roomIds.length > 20 ? await breakdownRoomScope(roomIds, filters?.building_ids) : null;
      const load = async (roomId?: string) => {
        const query = supabase.rpc('get_change_breakdown_v2', {
          p_building_id: filters?.building_id,
          p_room_id: roomId,
          p_status: filters?.status,
          p_start_date: filters?.start_date,
          p_end_date: filters?.end_date,
          p_billing_month: filters?.billing_month,
          p_payment_status: filters?.payment_status,
          p_building_ids: scope?.buildings ?? (filters?.building_ids?.length ? filters.building_ids : undefined),
        });
        const { data, error } = await (scope ? query.in('room_name', scope.names) : query);
        if (error) throw error;
        return financialReadRows(data).filter(row =>
          !scope || scope.pairs.has(JSON.stringify([row.building_name, row.room_name])));
      };
      if (scope && !scope.buildings.length) return [];
      const rows = scope || !roomIds.length ? await load() : [];
      for (let i = 0; !scope && i < roomIds.length; i += 3) {
        const batch = await Promise.all(roomIds.slice(i, i + 3).map(load));
        rows.push(...batch.flat());
      }
      return rows.map((r) => ({
        account_id: r.account_id ?? null,
        account_name: r.account_name ?? '(chưa gán sổ thối)',
        billing_month: r.billing_month ?? '',
        building_name: r.building_name ?? null,
        room_name: r.room_name ?? null,
        payer_name: r.payer_name ?? '',
        voucher_date: r.voucher_date,
        change_amount: financialReadNumber(r.change_amount),
        code: r.code ?? null,
      }));
    },
  });
};

export interface DepositBreakdownRow {
  building_id: string | null;
  building_name: string | null;
  room_id: string | null;
  room_name: string | null;
  contract_id: string | null;
  contract_number: string | null;
  total_deposit: number | null;
  deposit_paid: number | null;
  deposit_remaining: number | null;
  deposit_debt_mode: string | null;
  voucher_id: string;
  code: string | null;
  voucher_date: string;
  amount: number;
  account_name: string;
  notes: string | null;
  // Hoá đơn mà khoản cọc được thu kèm (chỉ có khi phiếu cọc tách ra từ HĐ gộp cọc).
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_total: number | null;
}

export const useDepositBreakdown = (
  filters?: InvoiceStatisticsFilters,
  enabled = true,
) => {
  const { roomIds, key } = breakdownFilters(filters);
  return useQuery({
    meta:{feedback:"inline"},
    queryKey: ['deposit-breakdown', key],
    enabled,
    // Mở lại dialog cùng bộ lọc trong 60s → dùng cache, không chạy lại RPC.
    staleTime: 60_000,
    queryFn: async (): Promise<DepositBreakdownRow[]> => {
      const user = await getSessionUser();
      if (!user) throw new Error('Not authenticated');
      const scope = roomIds.length > ROOM_BATCH ? await breakdownRoomScope(roomIds, filters?.building_ids) : null;
      if (scope && !scope.buildings.length) return [];
      const query = supabase.rpc('get_deposit_breakdown_v2', {
        p_building_id: filters?.building_id,
        p_room_id: roomIds.length === 1 ? roomIds[0] : undefined,
        p_start_date: filters?.start_date,
        p_end_date: filters?.end_date,
        p_billing_month: filters?.billing_month,
        p_building_ids: scope?.buildings ?? (filters?.building_ids?.length ? filters.building_ids : undefined),
      });
      // Lọc trên PostgREST nếu danh sách ngắn. Danh sách dài lọc tại web để URL không vượt giới hạn.
      const { data, error } = await (!scope && roomIds.length > 1 ? query.in('room_id', roomIds) : query);
      if (error) throw error;
      const selected = new Set(roomIds);
      return financialReadRows(data).filter(r => !scope || selected.has(r.room_id)).map((r) => ({
        building_id: r.building_id ?? null,
        building_name: r.building_name ?? '—',
        room_id: r.room_id ?? null,
        room_name: r.room_name ?? '—',
        contract_id: r.contract_id ?? null,
        contract_number: r.contract_number ?? null,
        total_deposit: r.total_deposit != null ? financialReadNumber(r.total_deposit) : null,
        deposit_paid: r.deposit_paid != null ? financialReadNumber(r.deposit_paid) : null,
        deposit_remaining: r.deposit_remaining != null ? financialReadNumber(r.deposit_remaining) : null,
        deposit_debt_mode: r.deposit_debt_mode ?? null,
        voucher_id: r.voucher_id,
        code: r.code ?? null,
        voucher_date: r.voucher_date,
        amount: financialReadNumber(r.amount),
        account_name: r.account_name ?? '',
        notes: r.notes ?? null,
        invoice_id: r.invoice_id ?? null,
        invoice_number: r.invoice_number ?? null,
        invoice_total: r.invoice_total != null ? financialReadNumber(r.invoice_total) : null,
      }));
    },
  });
};
