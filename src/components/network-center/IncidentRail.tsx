import { networkFeedback } from "@/lib/network-center/feedback";
import { Check, CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import type { NetworkIncident, NetworkRolloutState } from "@/lib/network-center/contracts";
import { ExecuteButton } from "./ExecuteGuard";
import { NetworkStatus } from "./NetworkStatus";

interface IncidentRailProps {
  incidents: NetworkIncident[];
  /** Tổng sự cố đang mở; danh sách chỉ giữ các sự cố ưu tiên nhất. */
  totalCount: number;
  buildingNames: Map<string, string>;
  rolloutStates: Map<string, NetworkRolloutState>;
  canExecute: boolean;
  disabledReason: string;
  onAcknowledge: (buildingId: string, incidentId: string) => Promise<void>;
}

export function IncidentRail({ incidents, totalCount, buildingNames, rolloutStates, canExecute, disabledReason, onAcknowledge }: IncidentRailProps) {
  const [pendingIncidentId, setPendingIncidentId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const acknowledge = async (buildingId: string, incidentId: string) => {
    setPendingIncidentId(incidentId);
    setError("");
    try {
      await onAcknowledge(buildingId, incidentId);
    } catch (caught) {
      setError(networkFeedback(caught, `xác nhận sự cố ${incidents.find(item => item.id === incidentId)?.title ?? "đã chọn"} tại ${buildingNames.get(buildingId) ?? "tòa nhà"}`).description);
    } finally {
      setPendingIncidentId(null);
    }
  };
  return (
    <aside className="nc-panel nc-incident-rail" aria-labelledby="incident-rail-title">
      <div className="nc-panel-heading">
        <h2 id="incident-rail-title">Cần xử lý</h2>
        {incidents.length ? (
          <span>{totalCount > incidents.length ? `${incidents.length} ưu tiên trong ${totalCount} sự cố` : `${incidents.length} sự cố`}</span>
        ) : null}
      </div>
      {error ? <p className="nc-form-error" role="alert">{error}</p> : null}
      {incidents.length ? (
        <div className="nc-incident-list">
          {incidents.map((incident) => (
            <article className="nc-incident-card" key={incident.id}>
              <div className="nc-incident-meta">
                <strong>{buildingNames.get(incident.buildingId)}</strong>
                <NetworkStatus kind={incident.severity} />
              </div>
              <h3>{incident.title}</h3>
              <p>{incident.detail}</p>
              <div className="nc-incident-actions">
                <Link to={`/network-center/buildings/${incident.buildingId}?tab=incidents`}>Xem sự cố</Link>
                {incident.status === "open" ? (
                  <ExecuteButton
                    canExecute={canExecute}
                    rolloutState={rolloutStates.get(incident.buildingId) ?? "OFF"}
                    disabledReason={disabledReason}
                    variant="outline"
                    size="sm"
                    disabled={pendingIncidentId === incident.id}
                    onClick={() => void acknowledge(incident.buildingId, incident.id)}
                  >
                    <Check data-icon="inline-start" aria-hidden="true" /> {pendingIncidentId === incident.id ? "Đang xác nhận…" : "Xác nhận"}
                  </ExecuteButton>
                ) : <NetworkStatus kind={incident.status} />}
              </div>
            </article>
          ))}
        </div>
      ) : <p className="nc-empty-copy"><CheckCircle2 aria-hidden="true" /><span>Không có sự cố đang mở.</span></p>}
    </aside>
  );
}
