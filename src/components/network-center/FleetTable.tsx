import { ChevronRight } from "lucide-react";
import { memo, useCallback, useEffect, useRef, type MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { SkeletonBar } from "@/components/loading/LoadingState";

import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { backupAgeText, hasFirmwareDrift, loadText, pendingFleetCounts, rateText, summarizeAruba, type FleetDetailState } from "@/lib/network-center/model";
import { useFleetCards } from "./networkViewport";
import { NetworkStatus } from "./NetworkStatus";
import { PortLights } from "./RouterFaceplate";

const openIncidentCount = (site: NetworkBuilding) =>
  site.incidents.filter((incident) => incident.status !== "resolved").length;

/** Từ 80% trở lên là lúc router bắt đầu đáng để ý; dưới mức đó thanh giữ màu trung tính. */
function LoadBar({ percent }: { percent: number | null }) {
  if (percent === null) return null;
  return (
    <span className="nc-load" data-high={percent >= 80 || undefined} aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </span>
  );
}

const buildingHref = (site: NetworkBuilding) => `/network-center/buildings/${site.buildingId}`;

export interface FleetViewport {
  deferred?: ReadonlySet<string>;
  showRows?: (ids: string[]) => void;
}

export const FleetTable = memo(function FleetTable({ fleet, deferred, showRows, ...state }: { fleet: NetworkBuilding[] } & FleetDetailState & FleetViewport) {
  const cards = useFleetCards();
  const container = useRef<HTMLDivElement>(null);
  // Không đăng ký lại observer khi số liệu một dòng đổi nhưng các hàng vẫn như cũ.
  const rowIds = showRows ? fleet.map(site => site.buildingId).join(",") : "";
  useEffect(() => {
    if (!showRows || typeof IntersectionObserver !== "function") return;
    if (!container.current || !rowIds) { showRows([]); return; }
    const nearby = new Map<string, Element>();
    let initial = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      // Lần đầu ưu tiên từ trên xuống. Khi cuộn dừng, đọc hàng ở giữa màn hình
      // trước khoảng đệm hai đầu. Chỉ đo các hàng ở gần, mỗi hàng một lần.
      const center = window.innerHeight / 2;
      const ranked = Array.from(nearby, ([id, element]) => {
        const rect = element.getBoundingClientRect();
        return { id, distance: Math.abs((rect.top + rect.bottom) / 2 - center) };
      });
      ranked.sort((a, b) => a.distance - b.distance);
      showRows(ranked.map(row => row.id));
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = entry.target.getAttribute("data-building-id");
        if (!id) continue;
        if (entry.isIntersecting) nearby.set(id, entry.target);
        else nearby.delete(id);
      }
      // Trang vừa mở cần dữ liệu ngay. Khi cuộn nhanh bỏ qua những vùng lướt qua.
      clearTimeout(timer);
      if (initial) { initial = false; showRows([...nearby.keys()]); }
      else timer = setTimeout(publish, 110);
    }, { rootMargin: "200px 0px" });
    container.current.querySelectorAll("[data-building-id]").forEach(row => observer.observe(row));
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [cards, rowIds, showRows]);
  const navigate = useNavigate();
  // Bấm chỗ nào trên dòng cũng mở toà. Bàn phím và trình đọc màn hình dùng liên kết ở tên toà;
  // bấm đúng liên kết, giữ phím mở tab mới, hoặc đang bôi đen chữ thì để trình duyệt tự xử lý.
  const openRow = useCallback((event: MouseEvent<HTMLTableRowElement>, site: NetworkBuilding) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest("a")) return;
    if (window.getSelection()?.toString()) return;
    navigate(buildingHref(site));
  }, [navigate]);

  if (!fleet.length) {
    return <div className="nc-no-results">Không có toà nhà khớp bộ lọc hiện tại. Bấm “Đặt lại” để xem tất cả.</div>;
  }

  const rows = fleet.map((site) => (
    <FleetRow
      key={site.buildingId}
      site={site}
      cards={cards}
      loading={Boolean(state.loadingFleetDetailIds?.has(site.buildingId))}
      deferred={Boolean(deferred?.has(site.buildingId))}
      incidentCount={pendingFleetCounts(site, state)?.openIncidents}
      openRow={openRow}
    />
  ));
  if (cards) return <div ref={container} className="nc-mobile-cards">{rows}</div>;

  return (
    <div ref={container} className="nc-desktop-table">
      <Table>
        <TableCaption className="sr-only">Trạng thái mạng theo từng toà nhà</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Toà nhà</TableHead>
            <TableHead scope="col">Sức khoẻ</TableHead>
            <TableHead scope="col">Cổng / WAN</TableHead>
            <TableHead scope="col">CPU / RAM</TableHead>
            <TableHead scope="col">Client</TableHead>
            <TableHead scope="col">Aruba</TableHead>
            <TableHead scope="col">Sự cố</TableHead>
            <TableHead scope="col">Backup</TableHead>
            <TableHead scope="col">Firmware</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{rows}</TableBody>
      </Table>
    </div>
  );
});

const FleetRow = memo(function FleetRow({ site, cards, loading, deferred, incidentCount, openRow }: {
  site: NetworkBuilding;
  cards: boolean;
  loading: boolean;
  deferred: boolean;
  incidentCount?: number;
  openRow: (event: MouseEvent<HTMLTableRowElement>, site: NetworkBuilding) => void;
}) {
  const incidents = incidentCount ?? openIncidentCount(site);
  const aruba = summarizeAruba(site);
  const drifted = hasFirmwareDrift(site);
  const wanUnknown = deferred || loading || site.detailError || !site.router.id || site.router.wanStatus === "unknown";
  const wan = loading ? <SkeletonBar className="ld-appear w-24" />
    : wanUnknown ? <span aria-label="Chưa có số liệu WAN">—</span>
      : <><strong>{site.router.wanStatus.toUpperCase()}</strong> {rateText(site.router.downloadMbps, site.router.uploadMbps)}</>;
  if (!cards) return (
    <TableRow data-building-id={site.buildingId} onClick={(event) => openRow(event, site)}>
      <TableHead scope="row">
        <Link className="nc-building-link" to={buildingHref(site)}>
          <strong>{site.buildingName}</strong>
          <span>{site.router.identity} · {site.router.model}</span>
        </Link>
      </TableHead>
      <TableCell><NetworkStatus kind={site.health} /></TableCell>
      <TableCell>
        <PortLights interfaces={site.interfaces} />
        <span className="nc-wan" data-down={(!wanUnknown && site.router.wanStatus === "down") || undefined}>
          {wan}
        </span>
      </TableCell>
      <TableCell>
        <span className="nc-figure">{loadText(site.router.cpuPercent, site.router.memoryPercent)}</span>
        <span className="nc-load-pair"><LoadBar percent={site.router.cpuPercent} /><LoadBar percent={site.router.memoryPercent} /></span>
      </TableCell>
      <TableCell><span className="nc-figure">{site.activeClients}</span></TableCell>
      <TableCell><span className="nc-figure">{aruba.online === null ? "—" : aruba.online}/{aruba.total}</span></TableCell>
      <TableCell><span className="nc-figure" data-alert={incidents > 0 || undefined}>{incidents}</span></TableCell>
      <TableCell><NetworkStatus kind={site.backupStatus} label={backupAgeText(site.backupAgeHours)} /></TableCell>
      <TableCell>
        <span className="nc-figure">{site.router.firmware}</span>
        {drifted ? <small>Chuẩn {site.router.targetFirmware}</small> : null}
      </TableCell>
    </TableRow>
  );

  return (
    <article className="nc-mobile-site" data-building-id={site.buildingId} data-router={Boolean(site.router.id) || undefined}>
      <div className="nc-mobile-site-heading">
        <h3>
          <Link className="nc-card-link" to={buildingHref(site)} aria-label={`Mở ${site.buildingName}`}>
            {site.buildingName} <ChevronRight aria-hidden="true" />
          </Link>
        </h3>
        <NetworkStatus kind={site.health} />
        <p>{site.router.identity} · {site.router.model}</p>
      </div>
      <PortLights interfaces={site.interfaces} />
      <dl className="nc-mobile-site-grid">
        <div><dt>WAN</dt><dd>{wan}</dd></div>
        <div><dt>Firmware</dt><dd>{site.router.firmware}{drifted && ` · Chuẩn ${site.router.targetFirmware}`}</dd></div>
        <div><dt>CPU / RAM</dt><dd>{loadText(site.router.cpuPercent, site.router.memoryPercent)}</dd></div>
        <div><dt>Backup</dt><dd>{backupAgeText(site.backupAgeHours)}{site.backupStatus === "stale" && site.backupAgeHours >= 0 ? ", cũ" : ""}</dd></div>
        <div><dt>Client / Aruba</dt><dd>{site.activeClients} · {aruba.online === null ? "—" : aruba.online}/{aruba.total}</dd></div>
        <div><dt>Sự cố</dt><dd>{incidents} đang mở</dd></div>
      </dl>
    </article>
  );
});
