import type { BuildingLite } from "@/lib/buildingGroups";
import type { ManagerSalaryRule, ProfitManager } from "@/hooks/useProfitManagers";
import type { BuildingShareholder, Shareholder } from "@/hooks/useShareholders";
import type { Tables } from "@/integrations/supabase/types";
import { shareholderOrganizationId as rowOrganizationId } from "@/lib/profitLedger/selfView";
import { orgBuildingsOf } from "@/lib/profitReportScope";

type Building = BuildingLite & Pick<Tables<"buildings">, "id" | "name" | "organization_id" | "is_virtual" | "deleted_at">;
type Rule = ManagerSalaryRule & { mixedModels: boolean };
interface PoolRule {
  building_id: string;
  from_month: string;
  share_percent: number;
  retained_percent: number;
}

const basisPoints = (percent: number) => Math.round(percent * 100);

// house_pool_state_v1 chỉ trả tỷ lệ, không trả danh tính hai người góp.
// Kiểm phần trăm theo quy tắc, việc xác nhận đúng hai người thuộc về bước xem trước.
function poolBreakdown(rule: PoolRule, holders: { percent: number }[], assigned: number) {
  const each = basisPoints(rule.share_percent);
  const retained = basisPoints(rule.retained_percent);
  const hasPair = holders.filter(h => basisPoints(h.percent) === each).length >= 2;
  return {
    each: each / 100,
    contribution: 2 * each / 100,
    direct: hasPair ? (assigned - 2 * each) / 100 : null,
    retained: retained / 100,
    difference: (assigned + retained - 10_000) / 100,
    invalid: !hasPair || assigned + retained !== 10_000,
  };
}

export function shareConfigSummary(input: {
  organizationId: string;
  period: string;
  poolRules: readonly PoolRule[] | undefined;
  buildings: Building[];
  shareholders: Shareholder[];
  shares: BuildingShareholder[];
  managers: ProfitManager[];
  rules: ManagerSalaryRule[];
  // Chưa đọc được mô hình khác với đã xác nhận không có tòa vận hành hộ.
  operatedIds: ReadonlySet<string> | undefined;
}) {
  const { organizationId, operatedIds } = input;
  const buildings = orgBuildingsOf(input.buildings, organizationId).filter(b => !b.is_virtual && !b.deleted_at);
  const buildingNames = new Map(buildings.map(b => [b.id, b.name]));
  // Các hook đọc select * có organization_id dù kiểu hồ sơ cũ chưa khai báo.
  const inCompany = (person: Shareholder | ProfitManager) =>
    !person.deleted_at && rowOrganizationId(person) === organizationId;
  const shareholders = input.shareholders.filter(inCompany);
  const managers = input.managers.filter(inCompany);
  const holderById = new Map(shareholders.map(s => [s.id, s]));
  const managerById = new Map(managers.map(m => [m.id, m]));
  const sharesByShareholder = new Map<string, BuildingShareholder[]>();
  const activeByBuilding = new Map<string, { name: string; percent: number }[]>();
  for (const share of input.shares) {
    const holder = holderById.get(share.shareholder_id);
    if (!holder || !buildingNames.has(share.building_id) || rowOrganizationId(share) !== organizationId) continue;
    const saved = sharesByShareholder.get(holder.id) ?? [];
    saved.push(share);
    sharesByShareholder.set(holder.id, saved);
    if (!holder.is_active) continue;
    const active = activeByBuilding.get(share.building_id) ?? [];
    active.push({ name: holder.name, percent: share.percent });
    activeByBuilding.set(share.building_id, active);
  }

  const poolByBuilding = new Map<string, PoolRule>();
  for (const rule of input.poolRules ?? []) {
    if (rule.from_month > input.period || !buildingNames.has(rule.building_id)) continue;
    const previous = poolByBuilding.get(rule.building_id);
    if (!previous || rule.from_month > previous.from_month) poolByBuilding.set(rule.building_id, rule);
  }

  // Bắt đầu từ danh sách tòa để giữ cả tòa 0%. Cộng theo 0,01% như cột percent.
  const rows = buildings.map(({ id, name }) => {
    const holders = activeByBuilding.get(id) ?? [];
    const assigned = holders.reduce((sum, h) => sum + basisPoints(h.percent), 0);
    const operated = operatedIds?.has(id);
    const rule = operated === false && poolByBuilding.get(id);
    const pool = rule ? poolBreakdown(rule, holders, assigned) : undefined;
    return { id, name, holders, total: assigned / 100, operated, pool };
  });
  const eligible = rows.filter(row => row.operated === false);
  const over = eligible.filter(row => row.total > 100);
  const invalid = eligible.filter(row => row.total <= 100 && row.pool?.invalid);
  const under = eligible.filter(row => row.total < 100 && !row.pool?.invalid);
  const full = eligible.filter(row => row.total === 100 && !row.pool?.invalid);

  const rulesByManager = new Map<string, Rule[]>();
  let activeRuleCount = 0;
  for (const rule of input.rules) {
    const manager = managerById.get(rule.manager_id);
    if (!manager || rule.organization_id !== organizationId) continue;
    const ids = rule.building_ids.filter(id => buildingNames.has(id));
    if (!ids.length) continue;
    const active = manager.is_active && rule.is_active;
    if (active) activeRuleCount++;
    const mixedModels = active && rule.basis === "TOTAL_GROUP" && !!operatedIds
      && ids.some(id => operatedIds.has(id)) && ids.some(id => !operatedIds.has(id));
    const rules = rulesByManager.get(manager.id) ?? [];
    rules.push({ ...rule, building_ids: ids, mixedModels });
    rulesByManager.set(manager.id, rules);
  }
  return {
    scope: { organizationId, buildings },
    shareholders, managers, sharesByShareholder, rulesByManager, activeRuleCount, buildingNames,
    rows: operatedIds ? [...over, ...invalid, ...under, ...full, ...rows.filter(row => row.operated)] : rows,
    eligible: eligible.length, invalid: invalid.length, over: over.length, under: under.length, full: full.length,
  };
}
