import { ChevronRight } from "lucide-react";
import type { MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";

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
import { backupAgeText, summarizeAruba } from "@/lib/network-center/model";
import { NetworkStatus } from "./NetworkStatus";
import { PortLights } from "./RouterFaceplate";

const openIncidentCount = (site: NetworkBuilding) =>
  site.incidents.filter((incident) => incident.status !== "resolved").length;

/** Từ 80% trở lên là lúc router bắt đầu đáng để ý; dưới mức đó thanh giữ màu trung tính. */
function LoadBar({ percent }: { percent: number }) {
  return (
    <span className="nc-load" data-high={percent >= 80 || undefined} aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </span>
  );
}

const buildingHref = (site: NetworkBuilding) => `/network-center/buildings/${site.buildingId}`;

export function FleetTable({ fleet }: { fleet: NetworkBuilding[] }) {
  const navigate = useNavigate();
  // Bấm chỗ nào trên dòng cũng mở toà. Bàn phím và trình đọc màn hình dùng liên kết ở tên toà;
  // bấm đúng liên kết, giữ phím mở tab mới, hoặc đang bôi đen chữ thì để trình duyệt tự xử lý.
  const openRow = (event: MouseEvent<HTMLTableRowElement>, site: NetworkBuilding) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest("a")) return;
    if (window.getSelection()?.toString()) return;
    navigate(buildingHref(site));
  };

  if (!fleet.length) {
    return <div className="nc-no-results">Không có toà nhà khớp bộ lọc hiện tại. Bấm “Đặt lại” để xem tất cả.</div>;
  }

  return (
    <>
      <div className="nc-desktop-table">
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
          <TableBody>
            {fleet.map((site) => {
              const incidents = openIncidentCount(site);
              const aruba = summarizeAruba(site);
              const drifted = site.router.firmware !== site.router.targetFirmware;
              return (
                <TableRow key={site.buildingId} onClick={(event) => openRow(event, site)}>
                  <TableHead scope="row">
                    <Link className="nc-building-link" to={buildingHref(site)}>
                      <strong>{site.buildingName}</strong>
                      <span>{site.router.identity} · {site.router.model}</span>
                    </Link>
                  </TableHead>
                  <TableCell><NetworkStatus kind={site.health} /></TableCell>
                  <TableCell>
                    <PortLights interfaces={site.interfaces} />
                    <span className="nc-wan" data-down={site.router.wanStatus === "down" || undefined}>
                      <strong>{site.router.wanStatus.toUpperCase()}</strong> {site.router.downloadMbps}/{site.router.uploadMbps} Mbps
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="nc-figure">{site.router.cpuPercent}% / {site.router.memoryPercent}%</span>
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
            })}
          </TableBody>
        </Table>
      </div>

      <div className="nc-mobile-cards">
        {fleet.map((site) => {
          const aruba = summarizeAruba(site);
          return (
            <article className="nc-mobile-site" key={site.buildingId}>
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
                <div><dt>WAN</dt><dd>{site.router.wanStatus.toUpperCase()} · {site.router.downloadMbps}/{site.router.uploadMbps} Mbps</dd></div>
                <div><dt>Firmware</dt><dd>{site.router.firmware}</dd></div>
                <div><dt>CPU / RAM</dt><dd>{site.router.cpuPercent}% / {site.router.memoryPercent}%</dd></div>
                <div><dt>Backup</dt><dd>{backupAgeText(site.backupAgeHours)}{site.backupStatus === "stale" && site.backupAgeHours >= 0 ? ", cũ" : ""}</dd></div>
                <div><dt>Client / Aruba</dt><dd>{site.activeClients} · {aruba.online === null ? "—" : aruba.online}/{aruba.total}</dd></div>
                <div><dt>Sự cố</dt><dd>{openIncidentCount(site)} đang mở</dd></div>
              </dl>
            </article>
          );
        })}
      </div>
    </>
  );
}
