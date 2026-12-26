import type { InterfaceRecord } from "./contracts";

/**
 * Cổng cắm dây trên thân router theo tên gốc RouterOS đặt: ether1, combo1, sfp1,
 * sfp-sfpplus1, sfp28-1, qsfp28-1-1. Khớp TRỌN tên: "ether1.20" hay "ether1-vlan20" là
 * VLAN chạy trên cổng 1, không phải một cổng nữa. Bridge, PPPoE, WireGuard… cũng chỉ có
 * trong phần mềm.
 */
const SOCKET_PATTERNS = [
  /^(ether|combo)(\d+)$/i,
  /^(sfp)(?:28|56|-sfpplus|plus)?-?(\d+)?$/i,
  // Một cổng QSFP tách được thành nhiều làn, nên số có thể gồm nhiều phần.
  /^(qsfp)(?:28|56(?:-dd)?|plus)?-?(\d+(?:-\d+)*)?$/i,
];
const SOCKET_ORDER = ["ether", "combo", "sfp", "qsfp"];
// Dùng chung bộ so sánh số cho cả hạm đội, kể cả cổng nhiều làn như 1-2 và 1-10.
const socketOrder = new Intl.Collator("en", { numeric: true });

export interface FaceplatePort {
  id: string;
  /** Chữ in ngắn dưới cổng: "1", "SFP1". */
  label: string;
  /** Tên người vận hành đặt, kèm tên gốc khi hai tên khác hẳn nhau. */
  name: string;
  role: InterfaceRecord["role"];
  isUp: boolean | null;
}

export interface RouterFaceplateView {
  ports: FaceplatePort[];
  upCount: number;
  /** Số giao diện không phải cổng cắm dây, để người xem biết danh sách đầy đủ còn dài hơn. */
  virtualCount: number;
}

/**
 * Xếp cổng theo đúng thứ tự trên thân router (ether1, ether2… rồi SFP), không theo
 * thứ tự máy chủ trả về. Nhận cổng bằng tên gốc, nên cổng đã đổi tên thành "WAN" hay
 * "Tang 1" vẫn đứng đúng chỗ. Không có tên gốc nào nhận ra được thì hiện mọi giao diện
 * theo tên, vì không có căn cứ để loại cái nào.
 */
export function describeFaceplate(interfaces: InterfaceRecord[]): RouterFaceplateView {
  const sockets: { item: InterfaceRecord; rank: number; position: string; label: string }[] = [];
  for (const item of interfaces) {
    const source = (item.key ?? item.name).trim();
    for (const pattern of SOCKET_PATTERNS) {
      const match = pattern.exec(source);
      if (!match?.[1]) continue;
      const kind = match[1].toLowerCase();
      const number = match[2] ?? "";
      sockets.push({
        item,
        rank: SOCKET_ORDER.indexOf(kind),
        position: number,
        label: kind === "ether" ? number : `${kind.toUpperCase()}${number}`,
      });
      break;
    }
  }
  const toPort = (item: InterfaceRecord, label: string): FaceplatePort => ({
    id: item.id,
    label,
    name: item.key && !item.name.startsWith(item.key) ? `${item.name} (${item.key})` : item.name,
    role: item.role,
    isUp: item.status === "unknown" ? null : item.status === "up",
  });
  const ports = sockets.length > 0
    ? sockets
      .sort((left, right) => left.rank - right.rank
        || socketOrder.compare(left.position, right.position))
      .map(({ item, label }) => toPort(item, label))
    : interfaces.map((item) => toPort(item, item.name));
  return {
    ports,
    upCount: ports.reduce((count, port) => count + Number(port.isUp), 0),
    virtualCount: interfaces.length - ports.length,
  };
}
