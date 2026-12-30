import { useQuery } from '@tanstack/react-query';
import { readContractExitCases } from '@/hooks/useContractExitCases';
import type { PendingReturn } from '@/lib/profitPendingReturns';
import { NO_BUILDING_ID } from '@/lib/profitReportScope';

// Cùng quyền xem hợp đồng và khoá làm mới với danh sách Chờ quyết toán.
// Đọc theo các toà đang xem, không hỏi từng hoá đơn hay tải hồ sơ đã chốt.
export function useProfitPendingReturns(organizationId: string | null, buildingIds: readonly string[]) {
  const ids = [...new Set(buildingIds)].filter(id => id !== NO_BUILDING_ID).sort();
  return useQuery({
    queryKey: ['contract-exit-cases', organizationId, 'profit-pending', ids],
    enabled: !!organizationId && ids.length > 0,
    meta: { label: 'hồ sơ trả phòng chờ quyết toán' },
    refetchInterval: 60_000,
    retry: false,
    queryFn: async () => {
      if (!organizationId || !ids.length) throw new Error('Chưa xác định phạm vi toà nhà');
      const result = new Map<string, PendingReturn>();
      let offset = 0;
      for (;;) {
        const page = await readContractExitCases({ state: 'PENDING', buildingIds: ids, limit: 100, offset }, organizationId);
        for (const item of page.items) {
          if (item.organization_id !== organizationId || !ids.includes(item.building_id) || item.state !== 'PENDING') continue;
          result.set(item.contract_id, {
            roomId: item.room_at_handover_id, month: item.actual_move_out_on.slice(0, 7), kind: item.current_kind,
            caseId: item.id, version: item.version, moveOutOn: item.actual_move_out_on,
          });
        }
        offset += page.items.length;
        if (offset >= page.total) return result;
        if (!page.items.length) throw new Error('Chưa tải đủ hồ sơ chờ quyết toán');
      }
    },
  });
}
