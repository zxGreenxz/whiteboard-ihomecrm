import type { ManagerSalaryRule, ProfitManager } from "@/hooks/useProfitManagers";
import type { BuildingShareholder, Shareholder } from "@/hooks/useShareholders";
import type { Tables } from "@/integrations/supabase/types";
import { shareholderOrganizationId as rowOrganizationId } from "@/lib/profitLedger/selfView";
import { orgBuildingsOf } from "@/lib/profitReportScope";

type Building = Pick<Tables<"buildings">, "id" | "name" | "organization_id" | "is_virtual" | "deleted_at">;
type Rule = ManagerSalaryRule & { mixedModels: boolean };

export function shareConfigSummary(input: {
  organizationId: string;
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

  // Bắt đầu từ danh sách tòa để giữ cả tòa 0%. Cộng theo 0,01% như cột percent.
  const rows = buildings.map(({ id, name }) => {
    const holders = activeByBuilding.get(id) ?? [];
    const total = holders.reduce((sum, h) => sum + Math.round(h.percent * 100), 0) / 100;
    return { id, name, holders, total, operated: operatedIds?.has(id) };
  });
  const eligible = rows.filter(row => row.operated === false);
  const over = eligible.filter(row => row.total > 100);
  const under = eligible.filter(row => row.total < 100);
  const full = eligible.filter(row => row.total === 100);

  const rulesByManager = new Map<string, Rule[]>();
  let activeRuleCount = 0;
  for (const rule of input.rules) {
    // useManagerSalaries chỉ trả mã quản lý và các mã tòa, không trả mã công ty.
    const manager = managerById.get(rule.manager_id);
    if (!manager) continue;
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
    shareholders, managers, sharesByShareholder, rulesByManager, activeRuleCount, buildingNames,
    rows: operatedIds ? [...over, ...under, ...full, ...rows.filter(row => row.operated)] : rows,
    eligible: eligible.length, over: over.length, under: under.length, full: full.length,
  };
}
