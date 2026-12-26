import { networkFeedback } from "@/lib/network-center/feedback";
import { Check, CheckCircle2 } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";

import type { NetworkIncident, NetworkRolloutState } from "@/lib/network-center/contracts";
import { ExecuteButton } from "./ExecuteGuard";
import { NetworkStatus } from "./NetworkStatus";
import { LoadingState } from "@/components/loading/LoadingState";

interface IncidentRailProps {
  incidents: NetworkIncident[];
  /** Tổng sự cố đang mở; danh sách chỉ giữ các sự cố ưu tiên nhất. */
  totalCount: number;
  loading?: boolean;
  partial?: boolean;
  buildingNames: Map<string, string>;
  rolloutStates: Map<string, NetworkRolloutState>;
  canExecuteBuilding: (buildingId: string) => boolean;
  disabledReason: string;
  onAcknowledge: (buildingId: string, incidentId: string) => Promise<void>;
}

export function IncidentRail({ incidents, totalCount, loading, partial, buildingNames, rolloutStates, canExecuteBuilding, disabledReason, onAcknowledge }: IncidentRailProps) {
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState("");
  const acknowledge = async (buildingId: string, incidentId: string) => {
    if (inFlight.current.has(incidentId)) return;
    inFlight.current.add(incidentId);
    setPending(new Set(inFlight.current));
    setError("");
    try {
      await onAcknowledge(buildingId, incidentId);
    } catch (caught) {
      setError(networkFeedback(caught, `xác nhận sự cố ${incidents.find(item => item.id === incidentId)?.title ?? "đã chọn"} tại ${buildingNames.get(buildingId) ?? "tòa nhà"}`).description);
    } finally {
      inFlight.current.delete(incidentId);
      setPending(new Set(inFlight.current));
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
                    canExecute={canExecuteBuilding(incident.buildingId)}
                    rolloutState={rolloutStates.get(incident.buildingId) ?? "OFF"}
                    disabledReason={disabledReason}
                    variant="outline"
                    size="sm"
                    disabled={pending.has(incident.id)}
                    onClick={() => void acknowledge(incident.buildingId, incident.id)}
                  >
                    <Check data-icon="inline-start" aria-hidden="true" /> {pending.has(incident.id) ? "Đang xác nhận…" : "Xác nhận"}
                  </ExecuteButton>
                ) : <NetworkStatus kind={incident.status} />}
              </div>
            </article>
          ))}
        </div>
      ) : loading ? <LoadingState label="Chi tiết sự cố" variant="detail" rows={2} />
        : partial ? <p className="nc-empty-copy">Chưa có đủ chi tiết sự cố cho tất cả các toà.</p>
        : <p className="nc-empty-copy"><CheckCircle2 aria-hidden="true" /><span>Không có sự cố đang mở.</span></p>}
    </aside>
  );
}
