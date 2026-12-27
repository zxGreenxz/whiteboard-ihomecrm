import { useEffect, useState, type ComponentType } from "react";
import { toast } from "sonner";
import { importInBackground, reloadBustingChunkCache } from "@/lib/chunkReload";
import { onPendingValveSignal } from "@/lib/pendingValveSignal";

/**
 * Chỗ gắn hộp cảnh báo «chờ đối chiếu» ở gốc ứng dụng. Hộp chỉ được nạp khi có lần ghi bị chặn, để gói tải
 * đầu không phải mang bộ hộp thoại mà đa số phiên làm việc không dùng tới.
 *
 * Nạp hụt (mất mạng, vừa có bản mới) thì không tự tải lại trang vì người dùng có thể đang gõ dở. Nhưng phải mời họ
 * tải lại: trình duyệt nhớ lần nạp hỏng cho tới khi tải lại trang, im lặng thì bấm bao nhiêu lần hộp cũng không hiện.
 */
export function PendingValveHost() {
  const [Dialog, setDialog] = useState<ComponentType | null>(null);
  useEffect(() => onPendingValveSignal(() => {
    importInBackground(() => import("./PendingValveDialog")).then(
      (module) => setDialog(() => module.PendingValveDialog),
      (error: unknown) => toast.error("Chưa mở được hộp cảnh báo của yêu cầu đang chờ. Tải lại trang rồi bấm lại.", {
        id: "pending-valve-dialog", duration: Infinity,
        action: { label: "Tải lại", onClick: () => reloadBustingChunkCache(error) },
      }),
    );
  }), []);
  return Dialog ? <Dialog /> : null;
}
