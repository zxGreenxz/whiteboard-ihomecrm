import { Eye, Network } from "lucide-react";
import { memo, useRef } from "react";

import { LoadingState } from "@/components/loading/LoadingState";
import { Button } from "@/components/ui/button";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { NetworkStatus } from "../NetworkStatus";

type TopologyController = Pick<
  NetworkCenterController,
  | "arubaNodes"
  | "hasNextArubaPage"
  | "isLoadingAruba"
  | "isLoadingMoreAruba"
  | "arubaPageError"
  | "loadMoreAruba"
  | "retryAruba"
  | "isFirstPageAruba"
  | "firstPageAruba"
  | "isLoadingH196a"
  | "isLoadingMoreH196a"
  | "h196aPageError"
  | "hasNextH196aPage"
  | "loadMoreH196a"
  | "retryH196a"
  | "isFirstPageH196a"
  | "firstPageH196a"
>;

export function TopologyTab({
  site,
  controller,
  isDemo = true,
}: {
  site: NetworkBuilding;
  controller?: TopologyController;
  isDemo?: boolean;
}) {
  const uplink = site.interfaces.find((networkInterface) => networkInterface.role === "uplink");
  const arubaNodes = controller?.arubaNodes ?? site.arubaNodes;
  const h196aNodes = site.h196aNodes;
  const showAruba = arubaNodes.length > 0 || controller?.isLoadingAruba || controller?.arubaPageError
    || controller?.isFirstPageAruba === false;
  const showH196a = h196aNodes.length > 0 || controller?.isLoadingH196a || controller?.h196aPageError
    || controller?.isFirstPageH196a === false;
  return (
    <div className="nc-tab-stack">
      <div className="nc-locked-note nc-display-note"><Eye /><p><strong>Thiết bị nhánh dưới chỉ dùng để theo dõi.</strong> Màn hình không có thao tác cấu hình, khởi động lại hoặc dữ liệu đăng nhập cho Aruba và H196A.</p></div>
      <section className="nc-topology nc-topology-full" aria-labelledby="topology-title">
        <div className="nc-panel-heading"><h3 id="topology-title">Aruba & sơ đồ</h3><NetworkStatus kind={site.health} /></div>
        <div className="nc-router-node"><Network /><strong>{site.router.identity}</strong><span>{isDemo ? "Gateway mô phỏng" : "Gateway đang theo dõi"}</span></div>
        <div className="nc-node-connector" aria-hidden="true" />
        <div className="nc-switch-node" data-uplink-status={uplink?.status ?? "missing"}>
          <strong>Switch phân phối</strong>
          {uplink ? (
            <>
              <span>Cổng uplink được bảo vệ</span>
              <span>{uplink.name}</span>
              {uplink.status === "unknown" ? <span>Chưa rõ kết nối</span> : <NetworkStatus kind={uplink.status === "up" ? "online" : "offline"} label={uplink.status.toUpperCase()} />}
            </>
          ) : <span>Chưa có cổng uplink</span>}
        </div>
        {showAruba ? (
          <DevicePage name="Aruba" count={arubaNodes.length} total={site.arubaTotal} controller={controller}>
            <ArubaList arubaNodes={arubaNodes} />
          </DevicePage>
        ) : null}
        {showH196a ? (
          <DevicePage name="H196A" count={h196aNodes.length} total={site.h196aTotal} controller={controller}>
            <H196aList h196aNodes={h196aNodes} />
          </DevicePage>
        ) : null}
        {!showAruba && !showH196a ? <p className="nc-empty-copy">Chưa phát hiện thiết bị Wi-Fi nào dưới router này.</p> : null}
      </section>
    </div>
  );
}

function DevicePage({ name, count, total, controller, children }: {
  name: "Aruba" | "H196A";
  count: number;
  total?: number;
  controller?: TopologyController;
  children: React.ReactNode;
}) {
  const start = useRef<HTMLDivElement>(null);
  const aruba = name === "Aruba";
  const loading = aruba ? controller?.isLoadingAruba : controller?.isLoadingH196a;
  const loadingMore = aruba ? controller?.isLoadingMoreAruba : controller?.isLoadingMoreH196a;
  const hasNext = aruba ? controller?.hasNextArubaPage : controller?.hasNextH196aPage;
  const isFirst = aruba ? controller?.isFirstPageAruba : controller?.isFirstPageH196a;
  const error = aruba ? controller?.arubaPageError : controller?.h196aPageError;
  const navigate = async (load: () => Promise<void>) => {
    await load();
    if (start.current && start.current.getBoundingClientRect().top < 0) {
      start.current.scrollIntoView({ block: "start" });
    }
  };

  return (
    <>
      <div ref={start} className="nc-branch-connector scroll-mt-24" aria-hidden="true" />
      {count > 0 ? children : loading ? (
        <LoadingState label={`danh sách ${name}`} variant="cards" rows={3} className="px-[18px] pb-6" />
      ) : null}
      {error ? <p className="nc-empty-copy" role="alert">{error}</p> : null}
      {controller && !loading ? (
        <div className="nc-heading-actions">
          <strong aria-live="polite">
            {name === "H196A" ? "H196A · " : ""}Đang hiển thị {count}
            {total !== undefined ? ` · Tổng ${Math.max(total, count)}` : null}
          </strong>
          {isFirst === false && (
            <Button type="button" variant="outline" disabled={loadingMore}
              onClick={() => void navigate(aruba ? controller.firstPageAruba : controller.firstPageH196a)}>
              Về trang đầu {name}
            </Button>
          )}
          {error ? (
            <Button type="button" variant="outline" disabled={loadingMore}
              onClick={() => void navigate(aruba ? controller.retryAruba : controller.retryH196a)}>
              Thử lại {name}
            </Button>
          ) : hasNext ? (
            <Button type="button" variant="outline" disabled={loadingMore}
              onClick={() => void navigate(aruba ? controller.loadMoreAruba : controller.loadMoreH196a)}>
              {loadingMore ? `Đang tải ${name}…` : `Xem trang ${name} tiếp theo`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

const ArubaList = memo(function ArubaList({ arubaNodes }: Pick<NetworkBuilding, "arubaNodes">) {
  return (
    <div className="nc-aruba-nodes nc-aruba-nodes-full">
      {arubaNodes.map((node) => (
        <article className={`nc-aruba-node nc-node-${node.status}`} key={node.id}>
          <strong>{node.name}</strong>
          <span>{node.address}</span>
          <span>Nhánh AP qua {node.uplink}</span>
          <NetworkStatus kind={node.status === "online" ? "online" : node.status === "offline" ? "offline" : "degraded"} label={node.status === "online" ? "Online" : node.status === "slow" ? "Chậm" : "Offline"} />
        </article>
      ))}
    </div>
  );
});

const H196aList = memo(function H196aList({ h196aNodes }: Pick<NetworkBuilding, "h196aNodes">) {
  return (
    <div className="nc-aruba-nodes nc-aruba-nodes-full" aria-label="Router H196A">
      {h196aNodes.map((node) => (
        <article className={`nc-aruba-node nc-node-${node.status === "online" ? "online" : node.status === "offline" ? "offline" : "slow"}`} key={node.id}>
          <strong>{node.name}</strong>
          <span>{node.address}</span>
          <span>
            {node.bridgePort
              ? `Gián tiếp qua DHCP · cổng ${node.bridgePort}`
              : "Gián tiếp qua DHCP"}
          </span>
          <NetworkStatus
            kind={node.status === "online" ? "online" : node.status === "offline" ? "offline" : "degraded"}
            label={node.status === "online"
              ? "Online"
              : node.status === "offline"
                ? `Offline (${node.absentPolls} lượt vắng)`
                : node.status === "stale" ? "Im lặng" : "Chưa đo được"}
          />
        </article>
      ))}
    </div>
  );
});
