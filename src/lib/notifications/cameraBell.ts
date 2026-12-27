import type { QueryClient } from "@tanstack/react-query";
import type { NotificationChangePayload } from "./realtimeSignal";

interface CameraView {
  actorId: string;
  organizationId: string;
  buildingId: string;
  refresh: () => void;
}

const openViews = new WeakMap<QueryClient, Set<CameraView>>();

/** Chỉ tab camera đang mở và đã được kiểm quyền mới đăng ký ở đây. */
export function watchCameraBell(client: QueryClient, view: CameraView) {
  const views = openViews.get(client) ?? new Set<CameraView>();
  openViews.set(client, views);
  views.add(view);
  return () => { views.delete(view); };
}

/** Dùng chung lượt gom, hoãn tab ẩn và dọn của kênh notifications. Không giữ nội dung tin. */
export function createCameraBellRelay(client: QueryClient, uid: string) {
  const pending = new Set<CameraView>();
  return {
    record(payload: NotificationChangePayload) {
      const row = payload.new;
      if (payload.eventType !== "INSERT" || row?.user_id !== uid || row.type !== "CUSTOM" ||
          row.status !== "PENDING" || row.channel !== "IN_APP") return;
      const meta = row.metadata;
      if (!meta || typeof meta !== "object" || !("v5" in meta) || !("url" in meta) || !("kind" in meta)) return;
      for (const view of openViews.get(client) ?? []) {
        if (view.actorId !== uid || view.organizationId !== row.organization_id ||
            meta.url !== `/network-center/buildings/${view.buildingId}?tab=cameras`) continue;
        const change = meta.kind === "OPENED" || meta.kind === "RESOLVED";
        if (meta.v5 === "network_link" && change && "buildingId" in meta && meta.buildingId === view.buildingId) {
          pending.add(view);
        }
        // Chuông gộp chỉ có tòa đích trong URL. Không suy ra các tòa khác từ nội dung.
        if (meta.v5 === "camera_alert" && "deliveryId" in meta && typeof meta.deliveryId === "string" &&
            (change || meta.kind === "DIGEST" || meta.kind === "NIGHT_DIGEST")) pending.add(view);
      }
    },
    flush(resync = false) {
      // Sau gián đoạn có thể mất cả tín hiệu. Chỉ bù các tab camera còn mở
      // của người đang đăng nhập, qua cùng đường đọc có kiểm quyền từng tòa.
      for (const view of openViews.get(client) ?? []) {
        if (view.actorId === uid && (resync || pending.has(view))) view.refresh();
      }
      pending.clear();
    },
    clear() { pending.clear(); },
  };
}
