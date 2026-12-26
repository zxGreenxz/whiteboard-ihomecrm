import { networkFeedback } from "@/lib/network-center/feedback";
import { Check, X } from "lucide-react";
import { useRef, useState } from "react";

import { ExecuteButton } from "../ExecuteGuard";
import { MaintenanceDialog } from "../MaintenanceDialog";
import { NetworkStatus } from "../NetworkStatus";
import { NetworkPage } from "./NetworkPage";
import { maintenanceDisplay, networkDateTime } from "./networkDisplay";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { NetworkBuilding } from "@/lib/network-center/contracts";

export function IncidentsTab({ site, controller }: { site: NetworkBuilding; controller: NetworkCenterController }) {
  const maintenance = maintenanceDisplay(site.maintenance);
  const pending = useRef(false);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const run = async (key: string, operation: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setPendingKey(key);
    setError("");
    try {
      await operation();
    } catch (caught) {
      setError(networkFeedback(caught, `${key === "maintenance" ? "hủy lịch bảo trì" : "xác nhận sự cố"} tại ${site.buildingName}`).description);
    } finally {
      pending.current = false;
      setPendingKey(null);
    }
  };
  return (
    <div className="nc-tab-stack">
      <section className="nc-kpis nc-sla-kpis">
        <article className={`nc-kpi nc-tone-${site.uptimePercent === null ? "quiet" : "info"}`}>
          <span className="nc-kpi-label">{controller.isDemo ? "SLA mô phỏng" : "SLA ngày gần nhất"}</span>
          <strong>{site.uptimePercent === null ? "—" : `${site.uptimePercent}%`}</strong>
          <small>{site.uptimePercent === null ? "Chưa có số liệu" : controller.isDemo ? "Mức sẵn sàng mô phỏng" : "Mức sẵn sàng đo được"}</small>
        </article>
        <article className={`nc-kpi nc-tone-${site.mttrMinutes === null ? "quiet" : "info"}`}>
          <span className="nc-kpi-label">{controller.isDemo ? "MTTR mô phỏng" : "MTTR ngày gần nhất"}</span>
          <strong>{site.mttrMinutes === null ? "—" : `${site.mttrMinutes} phút`}</strong>
          <small>{site.mttrMinutes === null ? "Chưa có số liệu" : "Thời gian phục hồi trung bình"}</small>
        </article>
        <article className={`nc-kpi nc-tone-${maintenance ? "warn" : "quiet"}`}><span className="nc-kpi-label">Bảo trì</span><strong>{maintenance?.active ? "BẬT" : maintenance ? "SẮP TỚI" : "TẮT"}</strong><small>{maintenance?.reason ?? "Không có cửa sổ"}</small></article>
      </section>
      <section className="nc-panel">
        <div className="nc-panel-heading">
          <div><h3>Sự cố & SLA</h3><p className="nc-eyebrow">Dòng thời gian sự cố</p></div>
          <div className="nc-heading-actions">
            {maintenance ? (
              <ExecuteButton canExecute={controller.canExecute} rolloutState={site.rolloutState} disabledReason={controller.executeDisabledMessage} variant="outline" disabled={pendingKey !== null} onClick={() => void run("maintenance", () => controller.cancelMaintenance(site.buildingId, maintenance.id))}>
                <X data-icon="inline-start" /> {pendingKey === "maintenance" ? "Đang huỷ…" : "Huỷ bảo trì"}
              </ExecuteButton>
            ) : (
              <MaintenanceDialog buildingId={site.buildingId} buildingName={site.buildingName} canExecute={controller.canExecute} rolloutState={site.rolloutState} disabledReason={controller.executeDisabledMessage} isDemo={controller.isDemo} onCreate={(input) => controller.createMaintenance(site.buildingId, input)} />
            )}
          </div>
        </div>
        <p className="nc-footnote">{controller.isDemo
          ? "Xác nhận và bảo trì chỉ cập nhật dữ liệu mô phỏng cục bộ, không tác động hệ thống cảnh báo thật."
          : "Xác nhận và bảo trì được ghi audit ngay; lịch sử sự cố vẫn được giữ nguyên để tính SLA."}</p>
        {error ? <p className="nc-form-error" role="alert">{error}</p> : null}
        {maintenance ? (
          <div className="nc-maintenance-banner">
            <NetworkStatus kind="maintenance" label={maintenance.active ? "Đang bảo trì" : "Đã lên lịch"} />
            <strong>{maintenance.reason}</strong>
            <span>{maintenance.durationMinutes} phút · {maintenance.active ? "đến" : "từ"} {networkDateTime(maintenance.active ? maintenance.endsAt : maintenance.startsAt)}</span>
          </div>
        ) : null}
        {site.incidents.length ? (
          <NetworkPage items={site.incidents}>{(rows) => (
            <ol className="nc-incident-timeline">
              {rows.map((incident) => (
                <li key={incident.id}>
                  <div className="nc-incident-meta"><NetworkStatus kind={incident.severity} /><NetworkStatus kind={incident.status} /></div>
                  <h4>{incident.title}</h4><p>{incident.detail}</p><time>{networkDateTime(incident.openedAt)}</time>
                  {incident.status === "open" ? (
                    <ExecuteButton canExecute={controller.canExecute} rolloutState={site.rolloutState} disabledReason={controller.executeDisabledMessage} variant="outline" size="sm" disabled={pendingKey !== null} onClick={() => void run(incident.id, () => controller.acknowledgeIncident(site.buildingId, incident.id))}>
                      <Check data-icon="inline-start" /> {pendingKey === incident.id ? "Đang xác nhận…" : "Xác nhận sự cố"}
                    </ExecuteButton>
                  ) : null}
                </li>
              ))}
            </ol>
          )}</NetworkPage>
        ) : <p className="nc-empty-copy">Không có sự cố đang mở.</p>}
      </section>
    </div>
  );
}
