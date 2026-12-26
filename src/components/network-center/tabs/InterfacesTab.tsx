import { LockKeyhole } from "lucide-react";
import { memo } from "react";

import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { isAccessPort, rateText } from "@/lib/network-center/model";
import { NetworkStatus } from "../NetworkStatus";
import { NetworkPage } from "./NetworkPage";

export function InterfacesTab({ site, isDemo = true }: { site: NetworkBuilding; isDemo?: boolean }) {
  return <InterfaceList interfaces={site.interfaces} isDemo={isDemo} />;
}

const InterfaceList = memo(function InterfaceList({ interfaces, isDemo }: Pick<NetworkBuilding, "interfaces"> & { isDemo: boolean }) {
  return (
    <section className="nc-panel">
      <div className="nc-panel-heading"><h3>Cổng giao tiếp</h3><span>WAN/uplink được bảo vệ khỏi thao tác ghi</span></div>
      {interfaces.length ? (
        <NetworkPage items={interfaces} pageSize={32}>{(rows) => (
          <Table phoneCards>
            <TableCaption className="sr-only">Trạng thái và lưu lượng từng cổng MikroTik</TableCaption>
            <TableHeader><TableRow><TableHead scope="col">Cổng</TableHead><TableHead scope="col">Vai trò</TableHead><TableHead scope="col">Link</TableHead><TableHead scope="col">RX / TX</TableHead><TableHead scope="col">Sử dụng</TableHead><TableHead scope="col">Error / Discard</TableHead><TableHead scope="col">Bảo vệ</TableHead></TableRow></TableHeader>
            <TableBody>{rows.map((item) => (
              <TableRow key={item.id}>
                <TableHead scope="row"><strong>{item.name}</strong></TableHead>
                <TableCell>{item.role.toUpperCase()}</TableCell>
                <TableCell>{item.status === "unknown" ? "Chưa rõ" : <NetworkStatus kind={item.status === "up" ? "online" : "offline"} label={item.status.toUpperCase()} />}</TableCell>
                <TableCell>{rateText(item.rxMbps, item.txMbps, " / ")}</TableCell>
                <TableCell>{item.utilizationPercent === null ? "—" : <><progress max={100} value={item.utilizationPercent} aria-label={`Sử dụng ${item.name}`} /> {item.utilizationPercent}%</>}</TableCell>
                <TableCell>{item.errors ?? "—"} / {item.discards ?? "—"}</TableCell>
                <TableCell>{!isAccessPort(item) ? <span className="nc-inline-icon"><LockKeyhole /> Đã khoá</span> : item.status === "up" ? (isDemo ? "Cho phép mô phỏng tắt/bật" : "Cổng truy cập đang hoạt động") : "Cần có kết nối để thao tác"}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        )}</NetworkPage>
      ) : <p className="nc-empty-copy">Chưa có dữ liệu cổng giao tiếp.</p>}
    </section>
  );
});
