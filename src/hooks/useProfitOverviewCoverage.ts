// =============================================================================
// useProfitOverviewCoverage — dữ liệu phần đối chiếu của tab Tổng quan (rà 21/10, F18/F20).
//
// LN "hiện tại" lấy từ useFaMonthlyPnl(..., accrual = true) — CÙNG RPC
// fa_monthly_pnl_accrual với useMonthlyBuildingProfit (hook LN theo toà của chốt LN)
// nhưng GIỮ hạt tháng × toà và GIỮ dòng toà ảo, đủ để dựng ma trận và dòng chi phí
// chung trong MỘT lần gọi cho cả năm (useMonthlyBuildingProfit gộp hết về 1 dòng/toà).
// Cơ sở: dồn tích theo kỳ phân bổ, phiếu đã duyệt và từ kỳ 12/2026 cả phiếu chi Chưa chi, chỉ KQKD, trước
// lương điều hành.
//
// Phạm vi = công ty đang chọn: RLS cho siêu quản trị thấy toà mọi công ty (gồm DEMO),
// nên KHÔNG gọi RPC với danh sách toà rỗng (rỗng = mọi toà). Chưa chọn công ty / công ty
// không có toà ⇒ không gọi, màn báo rõ.
// =============================================================================

import { useMemo } from 'react';
import type { RegionQuery } from '@/components/errors/QueryRegion';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useBuildings } from '@/hooks/useBuildings';
import { useFaMonthlyPnl } from '@/hooks/useFinancialAnalysis';
import { useOverviewSettlements } from '@/hooks/useLockedProfitSplit';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import { orgBuildingsOf } from '@/lib/profitReportScope';
import { monthEndOf, vnTodayISO } from '@/lib/vnDate';
import {
  buildProfitCoverage,
  coverageMonths,
  type CoverageSnapshotRow,
  type ProfitCoverage,
  type ScopedBuildingRow,
} from '@/lib/profitOverviewCoverage';

const canViewBuilding = (perms: PermsLike, id: string) =>
  canUse(perms, 'shareholder_profit', 'view', id) &&
  canUse(perms, 'shareholder_profit', 'view_building_totals', id);

const pad2 = (n: number): string => String(n).padStart(2, '0');

export interface ProfitOverviewCoverageData {
  coverage: ProfitCoverage | null;
  months: number[];
  today: { year: number; month: number };
  /** Đã chọn công ty (chưa chọn thì không gọi gì). */
  organizationSelected: boolean;
  /** Có ít nhất một toà thật được phép xem. */
  hasBuildings: boolean;
  /** Nguồn cho QueryRegion của khối đối chiếu (chỉ nguồn đang chạy). */
  regionQueries: readonly RegionQuery[];
}

export function useProfitOverviewCoverage(
  year: number,
  monthFilter: number | null,
  snapshots: readonly CoverageSnapshotRow[] | undefined,
): ProfitOverviewCoverageData {
  const { selectedOrganizationId } = useOrganization();
  const permissions = useMyPermissions();
  const perms = permissions.isError || permissions.isPlaceholderData ? undefined : permissions.data;
  const buildingsQuery = useBuildings({ includeVirtual: true, enabled: !!selectedOrganizationId });
  const buildings: ScopedBuildingRow[] | undefined =
    buildingsQuery.isError || buildingsQuery.isPlaceholderData || buildingsQuery.isFetching || buildingsQuery.fetchStatus === 'paused'
      ? undefined : buildingsQuery.data;
  const orgBuildings = useMemo(
    () => orgBuildingsOf(buildings ?? [], selectedOrganizationId).filter(b => !b.deleted_at && canViewBuilding(perms, b.id)),
    [buildings, selectedOrganizationId, perms],
  );
  const orgIds = useMemo(() => orgBuildings.map((b) => b.id).sort(), [orgBuildings]);
  const realBuildings = useMemo(
    () => orgBuildings.filter((b) => !b.is_virtual).map((b) => ({ id: b.id, name: (b.name ?? '').trim() || '—' })),
    [orgBuildings],
  );

  const [todayYear, todayMonth] = vnTodayISO().split('-').map(Number);
  const months = useMemo(
    () => coverageMonths(year, monthFilter, { year: todayYear, month: todayMonth }),
    [year, monthFilter, todayYear, todayMonth],
  );
  const enabled = months.length > 0 && realBuildings.length > 0;
  const from = enabled ? `${year}-${pad2(months[0])}-01` : null;
  const to = enabled ? `${year}-${pad2(months[months.length - 1])}-01` : null;
  const accrualQuery = useFaMonthlyPnl(from ?? undefined, to ? monthEndOf(to) : undefined, orgIds, true);
  const settlementQuery = useOverviewSettlements(selectedOrganizationId, from, to);
  const accrual = accrualQuery.isError || accrualQuery.isPlaceholderData ? undefined : accrualQuery.data;
  const verified = settlementQuery.isError || settlementQuery.isPlaceholderData || settlementQuery.isFetching || settlementQuery.fetchStatus === 'paused'
    ? undefined : settlementQuery.data;
  const confirmedBuildings = useMemo(() => {
    const active = new Set(verified?.buildings.map(b => b.id));
    return realBuildings.filter(b => active.has(b.id));
  }, [realBuildings, verified]);

  const coverage = useMemo(() => {
    if (!months.length || !selectedOrganizationId || !buildings || !perms || !snapshots) return null;
    // Nếu chỉ còn lịch sử ngoài danh mục, vẫn báo kỳ chưa xác minh mà không gọi RPC với phạm vi rỗng.
    if (enabled && (!accrual || !verified)) return null;
    const inOrg = new Set([...confirmedBuildings, ...orgBuildings.filter(b => b.is_virtual)].map(b => b.id));
    const real = new Set(realBuildings.map(b => b.id));
    const listed = new Set(buildings.filter(b => b.organization_id && !b.deleted_at).map(b => b.id));
    const result = buildProfitCoverage({
      year,
      months,
      buildings: confirmedBuildings,
      // Lịch sử toà đã xoá cũng phải đúng công ty và quyền xem từng toà.
      snapshots: snapshots.filter(s => s.organization_id === selectedOrganizationId &&
        (real.has(s.building_id) || (!listed.has(s.building_id) && canViewBuilding(perms, s.building_id))),
      ),
      accrual: enabled && accrual ? accrual.filter(row => inOrg.has(row.building_id)) : [],
      settlements: verified?.settlements ?? [],
    });
    return enabled || result.unverifiedNote ? result : null;
  }, [enabled, selectedOrganizationId, snapshots, accrual, verified, orgBuildings, realBuildings, confirmedBuildings, buildings, perms, year, months]);

  const queries: RegionQuery[] = [permissions, buildingsQuery];
  if (enabled) queries.push(accrualQuery, settlementQuery);
  return {
    coverage,
    months,
    today: { year: todayYear, month: todayMonth },
    organizationSelected: !!selectedOrganizationId,
    hasBuildings: confirmedBuildings.length > 0,
    // Không để QueryRegion báo đang hiển thị số cũ khi chưa xác định được phạm vi chốt.
    regionQueries: queries.map(q => q.isError ? { ...q, data: undefined } : q),
  };
}
