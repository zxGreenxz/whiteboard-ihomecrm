import { networkFeedback } from "@/lib/network-center/feedback";
import { Check, CheckCircle2 } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import type { NetworkIncident, NetworkRolloutState } from "@/lib/network-center/contracts";
import { INCIDENT_RAIL_CAPACITY } from "@/lib/network-center/model";
import { ExecuteButton } from "./ExecuteGuard";
import { NetworkStatus } from "./NetworkStatus";
import { LoadingState } from "@/components/loading/LoadingState";

const useCommitEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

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
  // Danh sách ban đầu có thể vượt số thẻ hiển thị. Tránh để các nút đổi chỗ
  // theo từng phản hồi. Không giấu thẻ đã thấy, sự cố nghiêm trọng hoặc
  // kết quả của những tòa khác khi có một tòa lỗi hay phản hồi chậm.
  const [initialRanking, setInitialRanking] = useState(() =>
    Boolean(loading && !incidents.length && totalCount > INCIDENT_RAIL_CAPACITY));
  const ranking = initialRanking && loading && !partial && totalCount > INCIDENT_RAIL_CAPACITY;
  useEffect(() => {
    if (!initialRanking) return;
    if (!ranking) { setInitialRanking(false); return; }
    const timer = setTimeout(() => setInitialRanking(false), 800);
    return () => clearTimeout(timer);
  }, [initialRanking, ranking]);
  const cards = ranking ? incidents.filter(item => item.severity === "critical") : incidents;
  const countLabel = loading && cards.length > 0
    ? `${cards.length}/${totalCount} sự cố · Đang tải`
    : totalCount > cards.length && cards.length > 0
      ? `${cards.length} ưu tiên trong ${totalCount} sự cố` : `${totalCount} sự cố`;
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState("");
  // Dữ liệu một tòa về không cần dựng lại nút của bảy tòa còn lại.
  // Khi bấm vẫn phải dùng hàm kiểm tra quyền của lần hiển thị mới nhất.
  const latestAcknowledge = useRef(onAcknowledge);
  useCommitEffect(() => { latestAcknowledge.current = onAcknowledge; }, [onAcknowledge]);
  const acknowledge = useCallback(async ({ buildingId, id: incidentId, title }: NetworkIncident, buildingName: string | undefined) => {
    if (inFlight.current.has(incidentId)) return;
    inFlight.current.add(incidentId);
    setPending(new Set(inFlight.current));
    setError("");
    try {
      await latestAcknowledge.current(buildingId, incidentId);
    } catch (caught) {
      setError(networkFeedback(caught, `xác nhận sự cố ${title} tại ${buildingName ?? "tòa nhà"}`).description);
    } finally {
      inFlight.current.delete(incidentId);
      setPending(new Set(inFlight.current));
    }
  }, []);
  return (
    <aside className="nc-panel nc-incident-rail" aria-labelledby="incident-rail-title"
      data-has-incidents={totalCount > 0 || undefined}>
      <div className="nc-panel-heading">
        <h2 id="incident-rail-title">Cần xử lý</h2>
        {totalCount > 0 ? <span>{countLabel}</span> : null}
      </div>
      {error ? <p className="nc-form-error" role="alert">{error}</p> : null}
      {cards.length ? (
        <div className="nc-incident-list">
          {cards.map((incident) => (
            <IncidentCard key={incident.id} incident={incident}
              buildingName={buildingNames.get(incident.buildingId)}
              rolloutState={rolloutStates.get(incident.buildingId) ?? "OFF"}
              canExecute={canExecuteBuilding(incident.buildingId)} disabledReason={disabledReason}
              pending={pending.has(incident.id)} onAcknowledge={acknowledge} />
          ))}
        </div>
      ) : loading ? <LoadingState label={ranking ? "Xếp ưu tiên sự cố" : "Chi tiết sự cố"} variant="detail" rows={2} />
        : partial ? <p className="nc-empty-copy">Chưa có đủ chi tiết sự cố cho tất cả các toà.</p>
        : <p className="nc-empty-copy"><CheckCircle2 aria-hidden="true" /><span>Không có sự cố đang mở.</span></p>}
    </aside>
  );
}

const IncidentCard = memo(function IncidentCard({
  incident, buildingName, rolloutState, canExecute, disabledReason, pending, onAcknowledge,
}: {
  incident: NetworkIncident;
  buildingName: string | undefined;
  rolloutState: NetworkRolloutState;
  canExecute: boolean;
  disabledReason: string;
  pending: boolean;
  onAcknowledge: (incident: NetworkIncident, buildingName: string | undefined) => Promise<void>;
}) {
  return (
    <article className="nc-incident-card">
      <div className="nc-incident-meta">
        <strong>{buildingName}</strong>
        <NetworkStatus kind={incident.severity} />
      </div>
      <h3>{incident.title}</h3>
      <p>{incident.detail}</p>
      <div className="nc-incident-actions">
        <Link to={`/network-center/buildings/${incident.buildingId}?tab=incidents`}>Xem sự cố</Link>
        {incident.status === "open" ? (
          <ExecuteButton
            canExecute={canExecute}
            rolloutState={rolloutState}
            disabledReason={disabledReason}
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => void onAcknowledge(incident, buildingName)}
          >
            <Check data-icon="inline-start" aria-hidden="true" /> {pending ? "Đang xác nhận…" : "Xác nhận"}
          </ExecuteButton>
        ) : <NetworkStatus kind={incident.status} />}
      </div>
    </article>
  );
});
