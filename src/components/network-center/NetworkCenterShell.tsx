import { ArrowLeft, Building2, RefreshCw } from "lucide-react";
import { memo, useMemo, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { PhysicalBuildingRecord } from "@/lib/network-center/contracts";
import type { NetworkCenterMode } from "@/lib/network-center/runtime";
import { NetworkStatus } from "./NetworkStatus";

interface NetworkCenterShellProps {
  buildings: PhysicalBuildingRecord[];
  selectedBuildingId?: string;
  canExecute: boolean;
  canExecuteBuilding: (buildingId: string) => boolean;
  mode: NetworkCenterMode;
  /** Nạp lại mọi truy vấn Network Center — xem `refreshAll` của controller. */
  onRefresh: () => void | Promise<void>;
  /** Có truy vấn nào đang chạy không (khoá nút + quay icon). */
  isRefreshing: boolean;
  children: ReactNode;
}

export function NetworkCenterShell({
  buildings,
  selectedBuildingId,
  canExecute,
  canExecuteBuilding,
  mode,
  onRefresh,
  isRefreshing,
  children,
}: NetworkCenterShellProps) {
  const selectedBuilding = buildings.find(
    (building) => building.id === selectedBuildingId,
  );
  const rolloutStatus = selectedBuilding?.rolloutState;
  const fleetFullyExecutable = useMemo(() =>
    !selectedBuildingId && canExecute && buildings.every(
      (building) => building.rolloutState === "EXECUTE" && canExecuteBuilding(building.id),
    ), [buildings, canExecute, canExecuteBuilding, selectedBuildingId]);
  const statusLabel = rolloutStatus === "READ_ONLY"
    ? "Chỉ đọc"
    : rolloutStatus === "OFF"
      ? "Đã tắt"
      : !selectedBuildingId && canExecute && !fleetFullyExecutable
        ? "Theo từng toà"
        : undefined;

  return (
    <div className="network-center nc-app">
      <header className="nc-header">
        <div className="nc-header-brand">
          <Link to="/" className="nc-back-link">
            <ArrowLeft aria-hidden="true" />
            Về CRM
          </Link>
          <h1>Trung tâm mạng</h1>
        </div>

        <div className="nc-header-tools">
          <BuildingPicker buildings={buildings} selectedBuildingId={selectedBuildingId} />
          <NetworkStatus
            kind={canExecute && (selectedBuildingId
              ? rolloutStatus === "EXECUTE"
              : fleetFullyExecutable)
              ? "execute"
              : "view-only"}
            label={statusLabel}
          />
          <p className="nc-data-source" data-demo={mode === "demo" || undefined}>{mode === "demo" ? "Dữ liệu mô phỏng" : "Dữ liệu trực tiếp"}</p>
          {/* Router được hỏi thăm 30 phút một lần (migration 20260830165629) và
              sự kiện realtime còn bị gom 5 giây, nên đây là đường tắt cho người
              muốn số liệu ngay. */}
          {/* `isRefreshing` bật cả khi truy vấn tự chạy nền (realtime, hỏi thăm định kỳ), nên
              nút giữ nguyên chữ "Làm mới": chỉ biểu tượng quay + khoá nút, không chữ "Đang nạp…"
              (chủ chốt 02/10/2026 — làm mới dữ liệu đang hiển thị không hiện chữ chờ). */}
          <button
            type="button"
            className="nc-refresh-button"
            onClick={() => { void onRefresh(); }}
            disabled={isRefreshing}
            aria-busy={isRefreshing}
            title="Nạp lại số liệu Trung tâm mạng"
          >
            <RefreshCw aria-hidden="true" className={isRefreshing ? "nc-refresh-spinning" : undefined} />
            Làm mới
          </button>
        </div>
      </header>
      <main className="nc-main">{children}</main>
    </div>
  );
}

const BuildingPicker = memo(function BuildingPicker({ buildings, selectedBuildingId }: Pick<NetworkCenterShellProps, "buildings" | "selectedBuildingId">) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const switchBuilding = (buildingId: string) => {
    const tab = searchParams.get("tab");
    const suffix = location.pathname.includes("/buildings/") && tab
      ? `?tab=${encodeURIComponent(tab)}`
      : "";
    navigate(`/network-center/buildings/${buildingId}${suffix}`);
  };

  return (
    <div className="nc-building-picker">
      <Select value={selectedBuildingId ?? ""} onValueChange={switchBuilding}>
        <SelectTrigger aria-label="Chuyển toà nhà">
          <Building2 aria-hidden="true" />
          <SelectValue placeholder="Chọn toà nhà" />
        </SelectTrigger>
        <SelectContent className="network-center nc-select-content">
          <SelectGroup>
            {buildings.map((building) => (
              <SelectItem key={building.id} value={building.id}>{building.name}</SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
});
