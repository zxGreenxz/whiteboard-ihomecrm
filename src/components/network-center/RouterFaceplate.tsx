import { Link } from "react-router-dom";

import type { InterfaceRecord } from "@/lib/network-center/contracts";
import { describeFaceplate, type FaceplatePort } from "@/lib/network-center/portFaceplate";

const ROLE_LABEL: Record<FaceplatePort["role"], string> = { wan: "WAN", uplink: "Uplink", lan: "LAN" };
/** Đủ cho router 10 cổng + SFP; nhiều hơn thì ghi "+n" để hàng trong bảng không vỡ. */
const COMPACT_LIMIT = 12;

const portClass = (port: FaceplatePort) =>
  `nc-port nc-port-${port.isUp ? "up" : "down"}${port.role === "lan" ? "" : " nc-port-trunk"}`;

/** Dải đèn cổng thu nhỏ trong danh sách toà nhà. */
export function PortLights({ interfaces }: { interfaces: InterfaceRecord[] }) {
  const { ports, upCount } = describeFaceplate(interfaces);
  if (!ports.length) return null;
  const down = ports.filter((port) => !port.isUp).map((port) => port.name);
  const summary = `${upCount}/${ports.length} cổng có kết nối${down.length ? `. Không có kết nối: ${down.join(", ")}` : ""}`;
  return (
    <span className="nc-port-lights" role="img" aria-label={summary} title={summary}>
      {ports.slice(0, COMPACT_LIMIT).map((port) => <span key={port.id} className={portClass(port)} />)}
      {ports.length > COMPACT_LIMIT ? <span className="nc-port-more">+{ports.length - COMPACT_LIMIT}</span> : null}
    </span>
  );
}

/** Mặt cổng router ở đầu trang một toà: thấy ngay cổng nào đang tắt dù đang mở tab nào. */
export function RouterFaceplate({ interfaces, interfacesHref }: { interfaces: InterfaceRecord[]; interfacesHref: string }) {
  const { ports, upCount, virtualCount } = describeFaceplate(interfaces);
  if (!ports.length) return null;
  return (
    <section className="nc-faceplate-row" aria-label="Mặt cổng router">
      <ul className="nc-faceplate">
        {ports.map((port) => (
          <li key={port.id} className={portClass(port)} title={`${port.name}: ${port.isUp ? "có kết nối" : "không có kết nối"}`}>
            <span className="nc-port-socket" aria-hidden="true" />
            <strong>{port.label}</strong>
            <span className="nc-port-role">{port.role === "lan" ? "" : ROLE_LABEL[port.role]}</span>
            <span className="sr-only">{port.isUp ? "có kết nối" : "không có kết nối"}</span>
          </li>
        ))}
      </ul>
      <div className="nc-faceplate-summary">
        <p><strong>{upCount}/{ports.length}</strong> cổng có kết nối{virtualCount > 0 ? `, thêm ${virtualCount} giao diện ảo` : ""}</p>
        <Link to={interfacesHref}>Xem từng cổng</Link>
      </div>
    </section>
  );
}
