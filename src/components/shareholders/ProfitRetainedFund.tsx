import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { ProfitMonthly } from "@/hooks/useShareholderProfit";
import { inOverviewPeriod } from "@/lib/profitLedger/overviewFlows";
import { periodLabel } from "@/lib/profitLedger/selfView";
import { DELETED_BUILDING_NAME } from "@/lib/profitOverviewCoverage";
import { cn, formatCurrency } from "@/lib/utils";

type FundRow = Pick<ProfitMonthly, "organization_id" | "building_id" | "period_month" | "unallocated_disposition"> & {
  unallocated_profit: number;
};
type Building = { id: string; name: string; organization_id?: string | null };
type MonthGroup = {
  total: number;
  entries: { id: string; name: string; amount: number; legacy: boolean }[];
};

interface Props {
  /** Chỉ các bản chốt giữ lại được phép xem chi tiết. */
  rows: readonly FundRow[];
  buildings: readonly Building[];
  year: number;
  monthFilter: number | null;
}

function Amount({ value }: { value: number }) {
  return <span className={cn("shrink-0 tabular-nums", value < 0 && "text-red-700")}>{formatCurrency(value)}</span>;
}

export function ProfitRetainedFund({ rows, buildings, year, monthFilter }: Props) {
  const { total, months } = useMemo(() => {
    const names = new Map(buildings.map(b => [`${b.organization_id}:${b.id}`, b.name]));
    const groups = new Map<string, MonthGroup>();
    let total = 0;
    for (const row of rows) {
      if (!inOverviewPeriod(row.period_month, year, monthFilter)) continue;
      const group: MonthGroup = groups.get(row.period_month) ?? { total: 0, entries: [] };
      const amount = row.unallocated_profit;
      const name = names.get(`${row.organization_id}:${row.building_id}`) ?? DELETED_BUILDING_NAME;
      group.entries.push({ id: row.building_id, name, amount, legacy: row.unallocated_disposition === "LEGACY_RETAINED_UNALLOCATED" });
      group.total += amount;
      total += amount;
      groups.set(row.period_month, group);
    }
    for (const group of groups.values()) group.entries.sort((a, b) => a.name.localeCompare(b.name, "vi"));
    return { total, months: [...groups].sort(([a], [b]) => b.localeCompare(a)) };
  }, [rows, buildings, year, monthFilter]);

  const scope = monthFilter === null ? `năm ${year}` : `T${monthFilter}/${year}`;
  return (
    <Collapsible className="overflow-hidden rounded-xl border bg-white text-[13px] text-slate-800">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-3 text-left font-bold hover:bg-slate-50 sm:px-4">
        <span className="min-w-0 flex-1">Quỹ lợi nhuận <span className="font-medium text-slate-600">· {scope}</span></span>
        <Amount value={total} />
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="max-h-[55vh] overflow-y-auto border-t px-3 pb-3 sm:px-4">
        <p className="my-2 text-xs leading-relaxed text-slate-600">
          Lãi giữ lại sau phân bổ làm tăng quỹ, lỗ làm giảm quỹ. Quỹ lợi nhuận tách biệt với sổ góp và số dư tiền thực tế.
          Chi tiết chỉ gồm các tòa được phép xem và bỏ qua tháng vận hành hộ chủ nhà.
        </p>
        {!months.length && <p className="m-0">Không có phần lợi nhuận giữ lại trong {scope}.</p>}
        {months.map(([period, group]) => (
          <div key={period}>
            {monthFilter === null && (
              <div className="flex justify-between gap-2 rounded-md bg-slate-50 px-2 py-1.5 font-semibold">
                <span>Tháng {periodLabel(period)}</span>
                <Amount value={group.total} />
              </div>
            )}
            <dl className="m-0 divide-y">
              {group.entries.map(entry => (
                <div key={entry.id} className="flex items-baseline justify-between gap-2 px-2 py-2">
                  <dt className="min-w-0 break-words">
                    {entry.name}
                    {entry.legacy && <span className="ml-1 text-xs text-slate-500">· chốt cũ</span>}
                  </dt>
                  <dd className="m-0"><Amount value={entry.amount} /></dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
