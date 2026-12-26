import { AlertTriangle, Bell } from "lucide-react";
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { FleetFilters as FilterState } from "@/lib/network-center/contracts";
import { deriveFleetView, pendingFleetCounts, type FleetDetailState } from "@/lib/network-center/model";
import { Button } from "@/components/ui/button";
import { FleetFilters } from "./FleetFilters";
import { FleetTable, type FleetViewport } from "./FleetTable";
import { IncidentRail } from "./IncidentRail";
import { NetworkMetricStrip } from "./NetworkMetricStrip";

const EMPTY_FILTERS: FilterState = {
  search: "",
  health: "all",
  severity: "all",
  backup: "all",
  firmware: "all",
  focus: "all",
};

/** Một câu trả lời thẳng "mạng các toà có ổn không", luôn tính trên toàn bộ toà chứ không theo bộ lọc. */
function fleetHeadline(fleet: NetworkCenterController["fleet"], state: FleetDetailState): string {
  let offline = 0, degraded = 0, unprovisioned = 0, incidents = 0;
  for (const site of fleet) {
    if (site.router.lifecycleStatus === "UNPROVISIONED") unprovisioned++;
    else if (site.health === "offline") offline++;
    else if (site.health === "degraded") degraded++;
    incidents += pendingFleetCounts(site, state)?.openIncidents
      ?? site.incidents.reduce((n, item) => n + Number(item.status !== "resolved"), 0);
  }
  const problems = [
    offline > 0 ? `${offline} toà mất kết nối` : "",
    degraded > 0 ? `${degraded} toà suy giảm` : "",
    unprovisioned > 0 ? `${unprovisioned} toà chưa nối router` : "",
  ].filter(Boolean);
  if (problems.length) return `${problems.join(", ")} trong ${fleet.length} toà đang theo dõi.`;
  return incidents
    ? `Cả ${fleet.length} toà có kết nối. Còn ${incidents} sự cố đang mở.`
    : `Cả ${fleet.length} toà đang hoạt động tốt.`;
}

export function FleetOverview({ controller, showRows }: { controller: NetworkCenterController } & Pick<FleetViewport, "showRows">) {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const resetFilters = useCallback(() => setFilters(EMPTY_FILTERS), []);
  const { fleet, fleetCountsById, loadingFleetDetailIds, isLoadingFleetDetails } = controller;
  const headline = useMemo(() => fleetHeadline(fleet, { fleetCountsById, loadingFleetDetailIds }),
    [fleet, fleetCountsById, loadingFleetDetailIds]);
  const applied = useDeferredValue(filters);
  const view = useMemo(
    () => deriveFleetView(fleet, applied, Date.now(), { fleetCountsById, loadingFleetDetailIds }),
    [fleet, applied, fleetCountsById, loadingFleetDetailIds],
  );
  // Không chờ thông tin cổng của tòa đã biết không có sự cố.
  const loadingIncidents = useMemo(() => {
    if (!isLoadingFleetDetails) return false;
    for (const id of loadingFleetDetailIds) {
      if (fleetCountsById.get(id)?.openIncidents !== 0) return true;
    }
    return false;
  }, [fleetCountsById, isLoadingFleetDetails, loadingFleetDetailIds]);
  // Toà nào có RPC chi tiết hỏng thật thì phải nói ra: hàng vẫn là số liệu thật
  // của RPC hạm đội, nhưng sự cố/cổng giao tiếp của toà đó đang thiếu.
  const detailFailures = useMemo(
    () => controller.fleet.filter((site) => Boolean(site.detailError)),
    [controller.fleet],
  );
  const buildingNames = useMemo(
    () => new Map(view.fleet.map((site) => [site.buildingId, site.buildingName])),
    [view.fleet],
  );
  const rolloutStates = useMemo(
    () => new Map(view.fleet.map((site) => [site.buildingId, site.rolloutState])),
    [view.fleet],
  );

  return (
    <div className="nc-page-stack">
      <section className="nc-page-heading">
        <div>
          <h2>Bảng điều hành mạng</h2>
          <p className="nc-eyebrow">{headline}{controller.isDemo ? " Mọi số liệu đều là mô phỏng." : ""}</p>
        </div>
        <div className="nc-heading-actions">
          <Button asChild variant="outline"><Link to="/network-center/camera-alerts" className="nc-link-button"><Bell aria-hidden="true" />Cảnh báo camera</Link></Button>
        </div>
      </section>

      {detailFailures.length > 0 ? (
        <section className="nc-notice" role="alert">
          <AlertTriangle aria-hidden="true" />
          <h3>Chưa tải được chi tiết {detailFailures.length} toà nhà</h3>
          <p>Thiếu chi tiết sự cố và cổng giao tiếp. Bộ lọc mức sự cố có thể thiếu kết quả. Bấm “Làm mới” để thử lại.</p>
          <ul className="nc-detail-failures">
            {detailFailures.map((site) => (
              <li key={site.buildingId}>
                <strong>{site.buildingName}</strong>: {site.detailError}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <NetworkMetricStrip summary={view.summary} filters={filters} onChange={setFilters} />
      <FleetFilters
        filters={filters}
        resultCount={view.fleet.length}
        totalCount={controller.fleet.length}
        onChange={setFilters}
        onReset={resetFilters}
      />

      <div className="nc-fleet-layout" aria-busy={filters !== applied || isLoadingFleetDetails}>
        <IncidentRail
          incidents={view.incidents}
          totalCount={view.openIncidentCount}
          loading={loadingIncidents}
          partial={detailFailures.length > 0}
          buildingNames={buildingNames}
          rolloutStates={rolloutStates}
          canExecuteBuilding={controller.canExecuteBuilding}
          disabledReason={controller.executeDisabledMessage}
          onAcknowledge={controller.acknowledgeIncident}
        />
        <section className="nc-panel nc-fleet-panel" aria-labelledby="fleet-title">
          <div className="nc-panel-heading">
            <h2 id="fleet-title">Danh sách toà nhà</h2>
          </div>
          <FleetTable fleet={view.fleet} fleetCountsById={fleetCountsById} loadingFleetDetailIds={loadingFleetDetailIds}
            deferred={controller.deferredFleetDetailIds} showRows={controller.mode === "production" ? showRows : undefined} />
        </section>
      </div>
    </div>
  );
}
