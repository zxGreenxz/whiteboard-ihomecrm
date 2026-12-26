import { ShieldAlert } from "lucide-react";
import { memo } from "react";

import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { NetworkBuilding } from "@/lib/network-center/contracts";
import { rateText } from "@/lib/network-center/model";
import { NetworkPage } from "./NetworkPage";

export function ClientsTab({ site, isDemo = true }: { site: NetworkBuilding; isDemo?: boolean }) {
  return <ClientList clients={site.clients} activeClients={site.activeClients} isDemo={isDemo} />;
}

const ClientList = memo(function ClientList({ clients, activeClients, isDemo }: Pick<NetworkBuilding, "clients" | "activeClients"> & { isDemo: boolean }) {
  return (
    <section className="nc-panel">
      <div className="nc-panel-heading"><h3>Thiết bị kết nối</h3><strong>{clients.length} {isDemo ? "dòng mẫu" : "dòng đã tải"} / {activeClients} đang kết nối</strong></div>
      {clients.length ? (
        <NetworkPage items={clients}>{(rows) => (
          <Table phoneCards>
            <TableCaption className="sr-only">Danh sách thiết bị đang kết nối</TableCaption>
            <TableHeader><TableRow><TableHead scope="col">Thiết bị</TableHead><TableHead scope="col">Người dùng / phiên{isDemo ? " demo" : ""}</TableHead><TableHead scope="col">Địa chỉ{isDemo ? " mô phỏng" : ""}</TableHead><TableHead scope="col">MAC{isDemo ? " mô phỏng" : ""}</TableHead><TableHead scope="col">Kiểu</TableHead><TableHead scope="col">Gợi ý khu</TableHead><TableHead scope="col">RX / TX</TableHead><TableHead scope="col">Cảnh báo</TableHead></TableRow></TableHeader>
            <TableBody>{rows.map((client) => (
              <TableRow key={client.id}>
                <TableHead scope="row"><strong>{client.hostname}</strong></TableHead>
                <TableCell><code>{client.userIdentity}</code><br /><small>{client.sessionIdentity}</small></TableCell>
                <TableCell>{client.address}</TableCell>
                <TableCell>{client.macAddress}</TableCell>
                <TableCell>{client.connection.toUpperCase()}</TableCell>
                <TableCell>{client.roomHint}</TableCell>
                <TableCell>{rateText(client.rxMbps, client.txMbps, " / ")}</TableCell>
                <TableCell>{client.randomizedMac ? <span className="nc-inline-icon"><ShieldAlert /> MAC ngẫu nhiên</span> : "Không"}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        )}</NetworkPage>
      ) : <p className="nc-empty-copy">Chưa có dữ liệu thiết bị kết nối.</p>}
      <p className="nc-footnote">{isDemo
        ? "Bảng chỉ là mẫu; tên, phiên và khu vực đều là định danh mô phỏng, không dùng dữ liệu cư dân thật."
        : "Mỗi lần tải hiển thị tối đa 100 client mới nhất; liên kết phòng/khách thuê chỉ xuất hiện trong phạm vi quyền hiện tại."}</p>
    </section>
  );
});
