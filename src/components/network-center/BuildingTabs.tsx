import {
  Archive,
  Cctv,
  EthernetPort,
  History,
  LayoutDashboard,
  Network,
  ScrollText,
  Settings,
  Siren,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { Fragment, useEffect, useRef, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { NETWORK_CENTER_TABS, isNetworkCenterTab, type NetworkCenterTab } from "@/lib/network-center/model";
import { AuditTab } from "./tabs/AuditTab";
import { BackupsTab } from "./tabs/BackupsTab";
import { ChangesTab } from "./tabs/ChangesTab";
import { CamerasTab } from "./tabs/CamerasTab";
import { ClientsTab } from "./tabs/ClientsTab";
import { ConfigurationTab } from "./tabs/ConfigurationTab";
import { IncidentsTab } from "./tabs/IncidentsTab";
import { InterfacesTab } from "./tabs/InterfacesTab";
import { OverviewTab } from "./tabs/OverviewTab";
import { SettingsTab } from "./tabs/SettingsTab";
import { TopologyTab } from "./tabs/TopologyTab";

/** `group` chỉ ghi ở mục đầu nhóm: chia 11 mục thành ba cụm việc cho dễ tìm. */
const TAB_DISPLAY: Record<NetworkCenterTab, { icon: typeof Network; group?: string }> = {
  overview: { icon: LayoutDashboard, group: "Theo dõi" },
  interfaces: { icon: EthernetPort },
  clients: { icon: Users },
  topology: { icon: Network },
  cameras: { icon: Cctv },
  incidents: { icon: Siren },
  configuration: { icon: SlidersHorizontal, group: "Thay đổi router" },
  backups: { icon: Archive },
  changes: { icon: History },
  audit: { icon: ScrollText, group: "Quản trị" },
  settings: { icon: Settings },
};

/** Khớp mốc 1023px trong networkCenter.css: rộng thì thanh dọc, hẹp thì hàng cuộn ngang. */
const WIDE_NAV = "(min-width: 1024px)";
const matchWideNav = () => typeof window.matchMedia === "function" && window.matchMedia(WIDE_NAV).matches;
const subscribeWideNav = (onChange: () => void) => {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(WIDE_NAV);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

export function BuildingTabs({ site, controller }: { site: NetworkBuilding; controller: NetworkCenterController }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const activeTab = isNetworkCenterTab(requestedTab) ? requestedTab : "overview";
  // Hướng của thanh quyết định phím mũi tên: dọc dùng ↑ ↓, ngang dùng ← →.
  const wideNav = useSyncExternalStore(subscribeWideNav, matchWideNav, () => false);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const shownTab = useRef(activeTab);
  const openIncidents = site.incidents.filter((incident) => incident.status !== "resolved").length;

  // Hàng ngang: đưa mục đang mở vào giữa, và canh lại khi chữ đổi bề rộng (phông tải xong,
  // xoay máy). Chỉ đổi scrollLeft; scrollIntoView sẽ kéo luôn cả trang xuống.
  useEffect(() => {
    const scroller = scrollerRef.current;
    const tab = scroller?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    if (!scroller || !tab || wideNav) return;
    const center = () => { scroller.scrollLeft = tab.offsetLeft - (scroller.clientWidth - tab.offsetWidth) / 2; };
    center();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(center);
    observer.observe(tab);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [activeTab, wideNav]);

  // Đang cuộn sâu mà đổi mục: về đầu mục mới, thay vì rơi vào giữa trang.
  useEffect(() => {
    if (shownTab.current === activeTab) return;
    shownTab.current = activeTab;
    const root = rootRef.current;
    if (root && root.getBoundingClientRect().top < 0) root.scrollIntoView({ block: "start" });
  }, [activeTab]);

  const changeTab = (tab: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    setSearchParams(next, { replace: true });
  };

  return (
    <Tabs ref={rootRef} value={activeTab} onValueChange={changeTab} activationMode="manual" orientation={wideNav ? "vertical" : "horizontal"} className="nc-tabs">
      <div className="nc-tab-scroll" ref={scrollerRef}>
        <TabsList aria-label="Khu chức năng toà nhà">
          {NETWORK_CENTER_TABS.map((tab) => {
            const { icon: Icon, group } = TAB_DISPLAY[tab.value];
            return (
              <Fragment key={tab.value}>
                {group ? <span className="nc-tab-group" aria-hidden="true">{group}</span> : null}
                <TabsTrigger value={tab.value}>
                  <Icon aria-hidden="true" />
                  {tab.label}
                  {tab.value === "incidents" && openIncidents > 0
                    ? <span className="nc-tab-count" aria-hidden="true">{openIncidents}</span>
                    : null}
                </TabsTrigger>
              </Fragment>
            );
          })}
        </TabsList>
      </div>
      <TabsContent value="overview"><OverviewTab site={site} controller={controller} /></TabsContent>
      <TabsContent value="interfaces"><InterfacesTab site={site} isDemo={controller.isDemo} /></TabsContent>
      <TabsContent value="clients"><ClientsTab site={site} isDemo={controller.isDemo} /></TabsContent>
      <TabsContent value="topology"><TopologyTab site={site} controller={controller} isDemo={controller.isDemo} /></TabsContent>
      <TabsContent value="cameras"><CamerasTab key={`${controller.actor.id}:${site.buildingId}`} site={site} controller={controller} /></TabsContent>
      <TabsContent value="incidents"><IncidentsTab site={site} controller={controller} /></TabsContent>
      <TabsContent value="configuration"><ConfigurationTab site={site} controller={controller} /></TabsContent>
      <TabsContent value="backups"><BackupsTab site={site} controller={controller} /></TabsContent>
      <TabsContent value="changes"><ChangesTab site={site} isDemo={controller.isDemo} /></TabsContent>
      <TabsContent value="audit"><AuditTab site={site} isDemo={controller.isDemo} /></TabsContent>
      <TabsContent value="settings"><SettingsTab site={site} controller={controller} /></TabsContent>
    </Tabs>
  );
}
