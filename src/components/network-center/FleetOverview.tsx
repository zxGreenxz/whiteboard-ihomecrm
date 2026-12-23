import { AlertTriangle, Bell } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { FleetFilters as FilterState } from "@/lib/network-center/contracts";
import { deriveFleetView, summarizeFleet } from "@/lib/network-center/model";
import { Button } from "@/components/ui/button";
import { FleetFilters } from "./FleetFilters";
import { FleetTable } from "./FleetTable";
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
function fleetHeadline(fleet: NetworkCenterController["fleet"]): string {
  const { offline, degraded } = summarizeFleet(fleet);
  // Toà chưa từng có router cũng mang trạng thái "Mất kết nối"; nói tách ra để không đọc thành sự cố.
  const unprovisioned = fleet.filter((site) => site.router.lifecycleStatus === "UNPROVISIONED").length;
  const problems = [
    offline > 0 ? `${offline} toà mất kết nối${unprovisioned > 0 ? ` (${unprovisioned} chưa nối router)` : ""}` : "",
    degraded > 0 ? `${degraded} toà suy giảm` : "",
  ].filter(Boolean);
  return problems.length
    ? `${problems.join(", ")} trong ${fleet.length} toà đang theo dõi.`
    : `Cả ${fleet.length} toà đang hoạt động tốt.`;
}

export function FleetOverview({ controller }: { controller: NetworkCenterController }) {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const view = useMemo(() => deriveFleetView(controller.fleet, filters), [controller.fleet, filters]);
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
          <p className="nc-eyebrow">{fleetHeadline(controller.fleet)}{controller.isDemo ? " Mọi số liệu đều là mô phỏng." : ""}</p>
        </div>
        <div className="nc-heading-actions">
          <Button asChild variant="outline"><Link to="/network-center/camera-alerts" className="nc-link-button"><Bell aria-hidden="true" />Cảnh báo camera</Link></Button>
        </div>
      </section>

      {detailFailures.length > 0 ? (
        <section className="nc-notice" role="alert">
          <AlertTriangle aria-hidden="true" />
          <h3>Chưa tải được chi tiết {detailFailures.length} toà nhà</h3>
          <p>Các số khác vẫn đúng. Riêng sự cố và cổng giao tiếp của những toà này đang thiếu; bấm “Làm mới” để thử lại.</p>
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
        onReset={() => setFilters(EMPTY_FILTERS)}
      />

      <div className="nc-fleet-layout">
        <IncidentRail
          incidents={view.incidents}
          totalCount={view.openIncidentCount}
          buildingNames={buildingNames}
          rolloutStates={rolloutStates}
          canExecute={controller.canExecute}
          disabledReason={controller.executeDisabledMessage}
          onAcknowledge={controller.acknowledgeIncident}
        />
        <section className="nc-panel nc-fleet-panel" aria-labelledby="fleet-title">
          <div className="nc-panel-heading">
            <h2 id="fleet-title">Danh sách toà nhà</h2>
          </div>
          <FleetTable fleet={view.fleet} />
        </section>
      </div>
    </div>
  );
}
