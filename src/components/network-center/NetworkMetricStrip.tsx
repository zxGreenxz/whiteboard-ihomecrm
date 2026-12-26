import { AlertTriangle, CheckCircle2, CircleX, DatabaseBackup, ListFilter, Siren, Wrench, X } from "lucide-react";
import { memo } from "react";

import type { FleetFilters, FleetSummary } from "@/lib/network-center/contracts";

type FilterPatch = Pick<FleetFilters, "health" | "backup" | "focus">;

const metrics = [
  { key: "online", label: "Hoạt động tốt", icon: CheckCircle2, tone: "good", patch: { health: "online" } },
  { key: "degraded", label: "Suy giảm", icon: AlertTriangle, tone: "warn", patch: { health: "degraded" } },
  { key: "offline", label: "Mất kết nối", icon: CircleX, tone: "bad", patch: { health: "offline" } },
  { key: "openIncidents", label: "Sự cố đang mở", icon: Siren, tone: "bad", patch: { focus: "incidents" } },
  { key: "staleBackups", label: "Backup quá hạn", icon: DatabaseBackup, tone: "warn", patch: { backup: "stale" } },
  { key: "activeMaintenance", label: "Đang bảo trì", icon: Wrench, tone: "info", patch: { focus: "maintenance" } },
] as const satisfies ReadonlyArray<{
  key: keyof FleetSummary;
  label: string;
  icon: typeof CheckCircle2;
  tone: "good" | "warn" | "bad" | "info";
  patch: FilterPatch;
}>;

const isApplied = (filters: FleetFilters, patch: FilterPatch) =>
  Object.entries(patch).every(([key, value]) => filters[key as keyof FilterPatch] === value);

const cleared = (patch: FilterPatch): FilterPatch =>
  Object.fromEntries(Object.keys(patch).map((key) => [key, "all"]));

/** Sáu số đếm, mỗi số là một nút lọc: bấm để chỉ xem các toà đó, bấm lại để bỏ. */
export const NetworkMetricStrip = memo(function NetworkMetricStrip({ summary, filters, onChange }: {
  summary: FleetSummary;
  filters: FleetFilters;
  onChange: (filters: FleetFilters) => void;
}) {
  return (
    <section className="nc-kpis nc-fleet-kpis" aria-label="Chỉ số toàn hệ thống">
      {metrics.map((metric) => {
        const Icon = metric.icon;
        const applied = isApplied(filters, metric.patch);
        const Mark = applied ? X : ListFilter;
        const count = summary[metric.key];
        return (
          <article className={`nc-kpi nc-tone-${count > 0 ? metric.tone : "quiet"}`} key={metric.key}>
            <button
              type="button"
              className="nc-kpi-filter"
              aria-pressed={applied}
              title={applied ? `Bỏ lọc: ${metric.label}` : `Chỉ xem: ${metric.label}`}
              onClick={() => onChange({ ...filters, ...(applied ? cleared(metric.patch) : metric.patch) })}
            >
              <span className="nc-kpi-label"><Icon aria-hidden="true" /> {metric.label}</span>
              <strong>{count}</strong>
              <Mark className="nc-kpi-mark" aria-hidden="true" />
            </button>
          </article>
        );
      })}
    </section>
  );
}, (before, after) => before.filters === after.filters && before.onChange === after.onChange
  && metrics.every(({ key }) => before.summary[key] === after.summary[key]));
