import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";

import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { backupAgeText, isMaintenanceActive } from "@/lib/network-center/model";
import { BuildingTabs } from "./BuildingTabs";
import { NetworkCenterError, NetworkCenterLoading, NetworkCenterNotFound, NetworkCenterSectionLoading } from "./NetworkCenterStates";
import { NetworkStatus } from "./NetworkStatus";
import { RouterFaceplate } from "./RouterFaceplate";

export default function BuildingRoute({ controller }: { controller: NetworkCenterController }) {
  if (controller.fleetQuery.isLoading) return <NetworkCenterLoading />;
  if (controller.buildingQuery.isLoading) return <NetworkCenterSectionLoading />;
  if (controller.buildingQuery.isError) {
    return <NetworkCenterError retry={() => void controller.buildingQuery.refetch()} />;
  }
  const site = controller.selectedBuilding;
  if (!site) return <NetworkCenterNotFound building />;
  // Không mang bản nháp, kết quả lệnh hoặc phiên camera sang thiết bị khác khi đã có cache.
  return <BuildingWorkspace key={`${controller.actor.id}:${site.buildingId}:${site.router.id}`} site={site} controller={controller} />;
}

export function BuildingWorkspace({ site, controller }: { site: NetworkBuilding; controller: NetworkCenterController }) {
  return (
    <div className="nc-page-stack">
      <section className="nc-building-heading">
        <div>
          <div className="nc-breadcrumb">
            <Link to="/network-center" className="nc-inline-back"><ArrowLeft aria-hidden="true" /> Danh sách mạng</Link>
            <p className="nc-eyebrow">Không gian toà nhà / {controller.isDemo ? "dữ liệu mô phỏng" : "dữ liệu trực tiếp"}</p>
          </div>
          <h2>{site.buildingName}</h2>
          <p className="nc-building-subtitle">{site.router.identity} · {site.router.model} · RouterOS {site.router.firmware} · {site.router.lastSeenLabel}</p>
        </div>
        <div className="nc-building-statuses">
          <NetworkStatus kind={site.health} />
          <NetworkStatus kind={site.backupStatus} label={site.backupAgeHours < 0 ? "Backup chưa có" : `Backup ${backupAgeText(site.backupAgeHours)}`} />
          {isMaintenanceActive(site.maintenance) ? <NetworkStatus kind="maintenance" /> : null}
          <NetworkStatus
            kind={controller.canExecute && site.rolloutState === "EXECUTE" ? "execute" : "view-only"}
            label={site.rolloutState === "READ_ONLY"
              ? "Chỉ đọc"
              : site.rolloutState === "OFF"
                ? "Đã tắt"
                : undefined}
          />
        </div>
      </section>
      <RouterFaceplate interfaces={site.interfaces} interfacesHref={`/network-center/buildings/${site.buildingId}?tab=interfaces`} />
      <BuildingTabs site={site} controller={controller} />
    </div>
  );
}
