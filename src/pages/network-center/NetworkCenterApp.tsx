import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Route, Routes, useMatch, useSearchParams } from "react-router-dom";

import { FleetOverview } from "@/components/network-center/FleetOverview";
import { NetworkCenterShell } from "@/components/network-center/NetworkCenterShell";
import {
  NetworkCenterEmpty,
  NetworkCenterError,
  NetworkCenterLoading,
  NetworkCenterNotFound,
  NetworkCenterSectionLoading,
} from "@/components/network-center/NetworkCenterStates";
import { useNetworkCenter } from "@/hooks/network-center/useNetworkCenter";
import { resolveNetworkCenterTab } from "@/lib/network-center/model";
import "./networkCenter.css";

// Mã của màn toà nhà được tải song song với dữ liệu chi tiết.
const BuildingRoute = lazy(() => import("@/components/network-center/BuildingWorkspace"));

// Cài đặt cảnh báo camera cấp công ty: chunk riêng, chỉ tải khi mở trang.
const CameraAlertSettingsRoute = lazy(() => import("@/components/network-center/camera-alerts/CameraAlertSettingsRoute"));

const NO_ROWS: ReadonlySet<string> = new Set();

export default function NetworkCenterApp() {
  const buildingMatch = useMatch("/network-center/buildings/:buildingId");
  const alertsMatch = useMatch("/network-center/camera-alerts");
  const [params] = useSearchParams();
  const fleetRoute = Boolean(useMatch("/network-center"));
  const tab = buildingMatch ? resolveNetworkCenterTab(params.get("tab"))
    : alertsMatch ? "camera-alerts" : fleetRoute ? undefined : "not-found";
  const [nearby, setNearby] = useState(NO_ROWS);
  const showRows = useCallback((ids: string[]) => {
    setNearby(current => current.size === ids.length && ids.every(id => current.has(id)) ? current : new Set(ids));
  }, []);
  useEffect(() => { if (!fleetRoute) setNearby(NO_ROWS); }, [fleetRoute]);
  const visible = typeof IntersectionObserver === "function" ? nearby : undefined;
  const controller = useNetworkCenter(buildingMatch?.params.buildingId, tab, visible);
  // React.lazy nạp mã trong lúc chờ dữ liệu và chuyển lỗi tải sang biên lỗi của trang.
  if (buildingMatch && controller.fleetQuery.isLoading && controller.buildingQuery.isLoading) {
    return <Suspense fallback={<NetworkCenterLoading />}><BuildingRoute controller={controller} /></Suspense>;
  }

  if (
    controller.authQuery.isLoading
    || controller.buildingsQuery.isLoading
    || controller.permissionsQuery.isLoading
    || controller.fleetQuery.isLoading
  ) {
    return <NetworkCenterLoading />;
  }
  if (
    controller.authQuery.isError
    || controller.buildingsQuery.isError
    || controller.permissionsQuery.isError
    || controller.fleetQuery.isError
  ) {
    return <NetworkCenterError retry={() => {
      if (controller.authQuery.isError) void controller.authQuery.refetch();
      if (controller.buildingsQuery.isError) void controller.buildingsQuery.refetch();
      if (controller.permissionsQuery.isError) void controller.permissionsQuery.refetch();
      if (controller.fleetQuery.isError && controller.canView) void controller.fleetQuery.refetch();
    }} />;
  }
  if (!controller.availableBuildings.length) return <NetworkCenterEmpty />;

  return (
    <NetworkCenterShell
      buildings={controller.availableBuildings}
      selectedBuildingId={buildingMatch?.params.buildingId}
      canExecute={controller.canExecute}
      canExecuteBuilding={controller.canExecuteBuilding}
      mode={controller.mode}
      onRefresh={controller.refreshAll}
      isRefreshing={controller.isRefreshing}
    >
      {/* Đã xác định trang danh sách ở trên. Giữ ngữ cảnh định tuyến ổn định
          để cập nhật một tòa không dựng lại liên kết của mọi tòa khác. */}
      {fleetRoute ? <FleetOverview key={controller.actor.id} controller={controller} showRows={showRows} /> : (
        <Routes>
          <Route path="buildings/:buildingId" element={<Suspense fallback={<NetworkCenterSectionLoading />}><BuildingRoute controller={controller} /></Suspense>} />
          <Route path="camera-alerts" element={<Suspense fallback={<NetworkCenterSectionLoading />}><CameraAlertSettingsRoute controller={controller} /></Suspense>} />
          <Route path="*" element={<NetworkCenterNotFound />} />
        </Routes>
      )}
    </NetworkCenterShell>
  );
}
