import { AlertTriangle, Bell, Camera, CheckCheck, Clock3, HardDrive, Radio, RefreshCw, ShieldAlert } from "lucide-react";
import { lazy, memo, Suspense, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { LoadingState } from "@/components/loading/LoadingState";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isTemporaryCameraError, useBuildingCameras } from "@/hooks/network-center/useBuildingCameras";
import { useCameraChannelAlertActions } from "@/hooks/network-center/useCameraAlerts";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import { cameraAlertFailure } from "@/lib/network-center/cameraAlertForm";
import { canUse } from "@/lib/permissionCheck";
import { cameraRecorderStatus, type CameraChannelMuteInput, type CameraEvent, type CameraIncident, type CameraRecorder } from "@/lib/network-center/cameraContracts";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { NetworkCenterRepositoryError } from "@/lib/network-center/supabaseRepository";
import { CameraChannelAlertMenu, CameraChannelMuteBadge, type CameraChannelMute } from "./CameraChannelAlertMenu";

const CameraLiveWall = lazy(() => import("./CameraLiveWall"));
const CameraArchivePanel = lazy(() => import("./CameraArchivePanel"));
const CameraSharePanel = lazy(() => import("./CameraSharePanel"));

const stateLabels: Record<string, string> = {
  ONLINE: "Đầu ghi kết nối", OFFLINE: "Mất kết nối đến đầu ghi", UNKNOWN: "Chưa xác định",
  AUTH_DENIED: "Không đăng nhập được đầu ghi", STALE: "Dữ liệu đã cũ", DISABLED: "Tạm dừng theo dõi",
  CONNECTED: "Có kết nối", DISCONNECTED: "Mất kết nối", EMPTY: "Kênh chưa gắn camera",
  NORMAL: "Bình thường", ERROR: "Có lỗi", MISSING: "Không có ổ cứng",
};
const stateLabel = (value: string) => stateLabels[value] ?? value;
const eventClock = new Intl.DateTimeFormat("vi-VN", {
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
});
const timeLabel = (value: string) => eventClock.format(new Date(value));
const gigabytes = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const bytesLabel = (value?: number) => value === undefined ? "Chưa đo được" : `${gigabytes.format(value / 1_000_000_000)} GB`;

function StateBadge({ state, historical = false }: { state: string; historical?: boolean }) {
  const tone = historical || ["UNKNOWN", "EMPTY", "DISABLED"].includes(state) ? "neutral"
    : ["ONLINE", "CONNECTED", "NORMAL"].includes(state) ? "good"
      : state === "STALE" ? "warn" : "bad";
  return <span className={`nc-status nc-status-${tone}`}>{stateLabel(state)}</span>;
}

function CameraError({ error, retry }: { error: unknown; retry: () => void }) {
  const denied = error instanceof NetworkCenterRepositoryError && error.code === "42501";
  return (
    <div className="nc-locked-note nc-display-note" role="alert">
      {denied ? <ShieldAlert aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
      <p className="flex-1">{error instanceof NetworkCenterRepositoryError ? error.message : "Không thể tải dữ liệu camera. Vui lòng thử lại."}</p>
      {!denied && <Button type="button" variant="outline" onClick={retry}>Thử lại</Button>}
    </div>
  );
}

const incidentSeverityLabels: Record<CameraIncident["severity"], string> = { CRITICAL: "Nghiêm trọng", WARNING: "Cảnh báo", INFO: "Thông tin" };
const incidentStatusLabels: Record<CameraIncident["status"], string> = { OPEN: "Đang mở", ACKNOWLEDGED: "Đã biết", RECOVERING: "Đang hồi phục" };

/** Thao tác cảnh báo của tab: chỉ có khi người xem được phép (canEdit / được bấm "Đã biết"). */
interface CameraAlertControls {
  canEditChannels: boolean;
  canAcknowledge: boolean;
  isDemo: boolean;
  mutes: Map<string, CameraChannelMute>;
  setMute: (input: CameraChannelMuteInput) => Promise<unknown>;
  clearMute: (recorderId: string, channel: number) => Promise<unknown>;
  acknowledge: (incidentId: string) => Promise<unknown>;
}
const muteKey = (recorderId: string, channel: number) => `${recorderId}:${channel}`;

function CameraIncidentList({ incidents, label, controls }: { incidents: CameraIncident[]; label: string; controls: CameraAlertControls }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (incidents.length === 0) return null;
  const acknowledge = async (incidentId: string) => {
    if (pending) return;
    setError("");
    setPending(incidentId);
    try {
      await controls.acknowledge(incidentId);
    } catch (caught) {
      setError(cameraAlertFailure(caught, "ghi nhận sự cố", "Bạn không có quyền bấm “Đã biết” ở toà này.").text);
    } finally {
      setPending(null);
    }
  };
  return (
    <section className="nc-camera-alert" aria-label={label}>
      <h4 className="mb-2"><AlertTriangle aria-hidden="true" />{label} ({incidents.length})</h4>
      <ul className="space-y-2">
        {incidents.map((incident) => (
          <li key={incident.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={`nc-status nc-status-${incident.severity === "CRITICAL" ? "bad" : "warn"}`}>{incidentSeverityLabels[incident.severity]}</span>
            <strong className="min-w-0 break-words">{incident.title}</strong>
            <span>{incident.acknowledged_at ? "Đã biết" : incidentStatusLabels[incident.status]} · từ {timeLabel(incident.opened_at)}</span>
            {controls.canAcknowledge && !incident.acknowledged_at ? (
              <Button type="button" variant="outline" size="sm" disabled={pending !== null} onClick={() => void acknowledge(incident.id)}
                aria-label={`Đã biết: ${incident.title}`}>
                <CheckCheck className="mr-1 h-4 w-4" aria-hidden="true" />{pending === incident.id ? "Đang ghi…" : "Đã biết"}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {controls.canAcknowledge && incidents.some((incident) => !incident.acknowledged_at) ? <p className="mt-2 text-xs">Bấm “Đã biết” thì bản tin sáng thôi nhắc sự cố đó.</p> : null}
      {error ? <p className="nc-form-error mt-2" role="alert">{error}</p> : null}
    </section>
  );
}

const RecorderCard = memo(function RecorderCard({ recorder, status, incidents, controls }: {
  recorder: CameraRecorder; status: ReturnType<typeof cameraRecorderStatus>; incidents: CameraIncident[]; controls: CameraAlertControls;
}) {
  const snapshot = recorder.snapshot;
  const historical = status !== "ONLINE";
  const channels = new Map(snapshot?.channels.map((channel) => [channel.channel, channel]));
  // B1: ổ lỗi thì đầu ghi VẪN ONLINE — một badge nhỏ trong danh sách ổ là quá dễ bỏ sót.
  const failedDisks = (status === "ONLINE" || status === "STALE") && snapshot?.status === "ONLINE" ? snapshot.storage.filter((disk) => disk.state === "ERROR") : [];
  const failedSlots = failedDisks.map((disk) => disk.slot).join(", ");
  return (
    <section className="nc-panel" aria-label={recorder.display_name}>
      <div className="nc-panel-heading">
        <div><h3>{recorder.display_name}</h3><p className="nc-eyebrow">{recorder.vendor} · {recorder.model ?? "Chưa xác định model"}</p></div>
        <StateBadge state={status} />
      </div>
      <div className="nc-panel-body space-y-4">
        {failedDisks.length > 0 && (
          <div role="alert" className="nc-form-error flex items-start gap-2">
            <HardDrive className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            {historical ? (
              <p>Lần ghi nhận gần nhất, ổ cứng {failedSlots} báo lỗi. Bấm “Làm mới camera” để xem dữ liệu mới nhất.</p>
            ) : (
              <p>Ổ cứng {failedSlots} báo lỗi — đầu ghi có thể không lưu được video. Cần kiểm tra hoặc thay ổ.</p>
            )}
          </div>
        )}
        <CameraIncidentList incidents={incidents} label="Sự cố đang mở" controls={controls} />
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <p><Clock3 className="mr-1 inline h-4 w-4" aria-hidden="true" />Lần kiểm tra: {snapshot ? timeLabel(snapshot.checked_at) : "Chưa có dữ liệu"}</p>
          <p><Radio className="mr-1 inline h-4 w-4" aria-hidden="true" />{snapshot?.event_coverage === "EVENT_STREAM" ? "Luồng sự kiện" : "Theo lần kiểm tra"}</p>
        </div>
        {historical && snapshot && <p className="nc-locked-note nc-note-warn">Các kênh và ổ cứng bên dưới là lần ghi nhận gần nhất. Chưa thể kết luận trạng thái camera hiện tại.</p>}
        {snapshot?.issues.length ? <p className="text-sm" role="status">Một phần dữ liệu chưa thu thập được. Trạng thái chưa xác định cần được kiểm tra lại.</p> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Các kênh camera">
          {Array.from({ length: recorder.channel_count }, (_, index) => {
            const number = index + 1;
            const channel = channels.get(number);
            const mute = controls.mutes.get(muteKey(recorder.id, number));
            const channelLabel = channel?.name ? `Kênh ${number} “${channel.name}”` : `Kênh ${number}`;
            return (
              <article key={number} className="nc-camera-channel" aria-label={`${recorder.display_name} · ${channelLabel}`}>
                <div className="flex items-start gap-2"><Camera className="h-5 w-5 shrink-0" aria-hidden="true" /><strong className="break-words">{channel?.name || `Kênh ${number}`}</strong></div>
                {channel?.name && <span className="text-sm">Kênh {number}</span>}
                <StateBadge state={channel?.state ?? "UNKNOWN"} historical={historical} />
                {mute ? <CameraChannelMuteBadge mute={mute} /> : null}
                {/* Máy chủ chỉ nhận kênh có trong trạng thái đầu ghi. */}
                {controls.canEditChannels && channel ? (
                  <CameraChannelAlertMenu
                    recorderId={recorder.id} channel={number} channelLabel={channelLabel} mute={mute} isDemo={controls.isDemo}
                    onSet={controls.setMute} onClear={() => controls.clearMute(recorder.id, number)}
                  />
                ) : null}
              </article>
            );
          })}
        </div>
        <div className="nc-camera-storage">
          <h4 className="mb-3 flex items-center gap-2"><HardDrive className="h-5 w-5" aria-hidden="true" />Lưu trữ tại đầu ghi</h4>
          {!snapshot?.storage.length ? <p>Chưa có dữ liệu ổ cứng.</p> : <ul className="space-y-3">
            {snapshot.storage.map((disk) => <li key={disk.slot} className="flex flex-wrap items-center gap-3"><strong>Ổ {disk.slot}</strong><StateBadge state={disk.state} historical={historical} /><span>Đã dùng {bytesLabel(disk.usedBytes)} / Tổng {bytesLabel(disk.totalBytes)}</span></li>)}
          </ul>}
        </div>
      </div>
    </section>
  );
});

/** Sự cố và trạng thái tắt báo đọc riêng: lỗi của chúng hiện một lần, tại chỗ. */
function CameraAlertDataError({ errors, retry }: { errors: Error[]; retry: () => void }) {
  const messages = [...new Set(errors.map((error) => error instanceof NetworkCenterRepositoryError ? error.message : "Không thể tải cảnh báo camera. Vui lòng thử lại."))];
  return (
    <div className="nc-locked-note nc-display-note" role="alert">
      <AlertTriangle aria-hidden="true" />
      <p className="flex-1">Chưa đọc được sự cố hoặc cách báo của kênh: {messages.join(" ")}</p>
      <Button type="button" variant="outline" onClick={retry}>Thử lại</Button>
    </div>
  );
}

const EventRow = memo(function EventRow({ event, name = "Đầu ghi đã lưu trong lịch sử" }: { event: CameraEvent; name?: string }) {
  return <TableRow>
    <TableHead scope="row">{timeLabel(event.observed_at)}</TableHead>
    <TableCell>{name}{event.channel !== null ? ` · Kênh ${event.channel}` : ""}{event.slot !== null ? ` · Ổ ${event.slot}` : ""}</TableCell>
    <TableCell>{event.previous_state ? `${stateLabel(event.previous_state)} → ` : ""}{stateLabel(event.state)}{event.code ? <small className="block">{event.code}{event.action ? ` · ${event.action}` : ""}</small> : null}</TableCell>
  </TableRow>;
});

const RecorderPlayers = memo(function RecorderPlayers({ recorder, refreshKey, actorId, organizationId, buildingName }: {
  recorder: CameraRecorder; refreshKey: number; actorId: string; organizationId: string; buildingName: string;
}) {
  return <Suspense fallback={<LoadingState label="trình xem camera" variant="cards" rows={1} />}>
    {recorder.enabled && <>
      <CameraLiveWall recorder={recorder} refreshKey={refreshKey} />
      <CameraArchivePanel recorder={recorder} buildingName={buildingName} />
    </>}
    <CameraSharePanel recorder={recorder} buildingName={buildingName} scope={{ actorId, organizationId, buildingId: recorder.building_id }} />
  </Suspense>;
});

const noIncidents: CameraIncident[] = [];

export function CamerasTab({ site, controller }: {
  site: NetworkBuilding;
  controller: Pick<NetworkCenterController, "actor" | "physicalBuildings" | "canView" | "mode" | "isDemo"> & Partial<Pick<NetworkCenterController, "permissionsQuery">>;
}) {
  const organizationId = controller.physicalBuildings.find((building) => building.id === site.buildingId)?.organizationId ?? "";
  const cameras = useBuildingCameras({
    actorId: controller.actor.id, organizationId, buildingId: site.buildingId,
    canView: controller.canView, mode: controller.mode,
  });
  const { snapshotQuery, eventsQuery, incidentsQuery, mutesQuery } = cameras;
  const { setMute: { mutateAsync: setMute }, clearMute: { mutateAsync: clearMute }, acknowledge: { mutateAsync: acknowledge } } =
    useCameraChannelAlertActions(controller.mode, cameras.key);
  const [refreshKey, setRefreshKey] = useState(0);
  const recorderNames = useMemo(() => new Map(cameras.recorders.map((recorder) => [recorder.id, recorder.display_name])), [cameras.recorders]);
  const eventRows = useMemo(() => cameras.events.map((event) =>
    <EventRow key={event.id} event={event} name={recorderNames.get(event.recorder_id)} />), [cameras.events, recorderNames]);
  const incidentsByRecorder = useMemo(() => {
    const groups = new Map<string | null, CameraIncident[]>();
    for (const incident of cameras.incidents) {
      const id = incident.recorder_id && recorderNames.has(incident.recorder_id) ? incident.recorder_id : null;
      const rows = groups.get(id);
      if (rows) rows.push(incident); else groups.set(id, [incident]);
    }
    return groups;
  }, [cameras.incidents, recorderNames]);
  // "Đã biết": chủ công ty/superadmin, hoặc network_center.execute ở đúng toà này (máy chủ kiểm lại).
  const canAcknowledge = cameras.canEditAlerts || canUse(controller.permissionsQuery?.data, "network_center", "execute", site.buildingId);
  const controls = useMemo<CameraAlertControls>(() => ({
    canEditChannels: cameras.canEditAlerts, canAcknowledge, isDemo: controller.isDemo,
    mutes: new Map(cameras.mutes.map((mute) => [muteKey(mute.recorderId, mute.channel), mute])),
    setMute, clearMute: (recorderId, channel) => clearMute({ recorderId, channel }), acknowledge,
  }), [cameras.canEditAlerts, canAcknowledge, controller.isDemo, cameras.mutes, setMute, clearMute, acknowledge]);
  if (!controller.canView) return <p role="alert" className="nc-empty-copy">Bạn không có quyền xem camera của tòa nhà này.</p>;
  if (!cameras.enabled) return <p role="alert" className="nc-empty-copy">Chưa xác định được phạm vi camera của tòa nhà.</p>;
  const keepSnapshot = snapshotQuery.isError && snapshotQuery.data !== undefined && isTemporaryCameraError(snapshotQuery.error);
  const refetchAll = () => {
    void snapshotQuery.refetch({ cancelRefetch: false });
    void cameras.refreshEvents();
    void incidentsQuery.refetch({ cancelRefetch: false });
    void mutesQuery.refetch({ cancelRefetch: false });
  };
  if (cameras.blockingError || (snapshotQuery.isError && !keepSnapshot)) return <CameraError error={cameras.blockingError ?? snapshotQuery.error} retry={refetchAll} />;
  if (snapshotQuery.isPending) return <LoadingState label="trạng thái camera" variant="cards" rows={4} />;
  const alertErrors = [incidentsQuery.isError ? incidentsQuery.error : null, mutesQuery.isError ? mutesQuery.error : null]
    .filter((error): error is Error => error !== null);

  return (
    <div className="nc-tab-stack">
      {keepSnapshot && <div className="space-y-2"><CameraError error={snapshotQuery.error} retry={() => void snapshotQuery.refetch()} /><p className="text-sm">Đang giữ trạng thái ghi nhận trước đó. Đoạn đang xem và video đã cắt vẫn được giữ trong trang này.</p></div>}
      <div className="nc-panel-heading">
        <div><h3>Camera · {site.buildingName}</h3><p className="nc-eyebrow">{controller.isDemo ? "Dữ liệu DEMO · mô phỏng" : "Lấy mẫu mỗi 30 phút. Bấm Làm mới camera để đọc mẫu mới nhất đã nhận."}</p></div>
        <div className="nc-heading-actions">
          <Button asChild variant="outline"><Link to="/network-center/camera-alerts" className="nc-link-button"><Bell className="mr-2 h-4 w-4" aria-hidden="true" />Cài đặt cảnh báo</Link></Button>
          <Button variant="outline" disabled={snapshotQuery.isFetching || eventsQuery.isFetching} onClick={() => { setRefreshKey((value) => value + 1); refetchAll(); }}><RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Làm mới camera</Button>
        </div>
      </div>
      {alertErrors.length > 0 && !cameras.blockingError ? <CameraAlertDataError errors={alertErrors} retry={() => {
        if (incidentsQuery.isError) void incidentsQuery.refetch({ cancelRefetch: false });
        if (mutesQuery.isError) void mutesQuery.refetch({ cancelRefetch: false });
      }} /> : null}
      <CameraIncidentList incidents={incidentsByRecorder.get(null) ?? noIncidents} label="Sự cố camera đang mở của tòa nhà" controls={controls} />
      {controller.isDemo ? <p className="nc-locked-note">DEMO chỉ mô phỏng trạng thái; không kết nối video thật.</p> : cameras.recorders.map((recorder) =>
        <RecorderPlayers key={`${controller.actor.id}:${organizationId}:${site.buildingId}:${recorder.id}`} recorder={recorder}
          refreshKey={refreshKey} actorId={controller.actor.id} organizationId={organizationId} buildingName={site.buildingName} />)}
      {cameras.recorders.length === 0 ? <section className="nc-panel nc-panel-body"><h3>Chưa cấu hình đầu ghi</h3><p>Tòa nhà chưa có đầu ghi được đăng ký theo dõi.</p></section>
        : cameras.recorders.map((recorder) => <RecorderCard key={recorder.id} recorder={recorder} status={cameraRecorderStatus(recorder, cameras.now)}
          controls={controls} incidents={incidentsByRecorder.get(recorder.id) ?? noIncidents} />)}
      <section className="nc-panel" aria-labelledby="camera-events-title">
        <div className="nc-panel-heading"><div><h3 id="camera-events-title">Sự kiện camera</h3><p className="nc-eyebrow">Lịch sử đã nhận</p></div></div>
        <p className="nc-panel-body text-sm">Theo lần kiểm tra chỉ ghi nhận thay đổi đã quan sát. Luồng sự kiện ghi nhận thông báo đầu ghi gửi đến; không đảm bảo lấy lại mọi sự kiện trong thời gian mất kết nối.</p>
        {eventsQuery.isPending ? <LoadingState label="lịch sử camera" variant="table" rows={3} /> : null}
        {eventsQuery.isError ? <CameraError error={eventsQuery.error} retry={() => void eventsQuery.refetch()} /> : null}
        {cameras.events.length > 0 ? <Table phoneCards>
          <TableCaption className="sr-only">Lịch sử sự kiện camera của tòa nhà</TableCaption>
          <TableHeader><TableRow><TableHead scope="col">Thời điểm ghi nhận</TableHead><TableHead scope="col">Thiết bị</TableHead><TableHead scope="col">Sự kiện</TableHead></TableRow></TableHeader>
          <TableBody>{eventRows}</TableBody>
        </Table> : !eventsQuery.isPending && !eventsQuery.isError ? <p className="nc-empty-copy">Chưa nhận được sự kiện camera.</p> : null}
        {eventsQuery.hasNextPage && !eventsQuery.isError ? <div className="nc-panel-body"><Button variant="outline" disabled={eventsQuery.isFetching} onClick={() => void eventsQuery.fetchNextPage()}>Xem sự kiện cũ hơn</Button></div> : null}
      </section>
    </div>
  );
}
