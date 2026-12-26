import { NETWORK_CENTER_FLEET_BATCH_SIZE, type NetworkFleetDetailDto } from "./dto";
import { NetworkCenterRepositoryError } from "./supabaseRepository";

type ReadDetails = (ids: string[], signal: AbortSignal) => Promise<Map<string, NetworkFleetDetailDto | null>>;
interface PendingRead {
  id: string;
  signal: AbortSignal;
  resolve: (row: NetworkFleetDetailDto) => void;
  reject: (error: unknown) => void;
  abort: () => void;
  group?: { controller: AbortController; remaining: number };
}

/**
 * Một hàng đợi cho một người xem bảng. React Query vẫn lưu và hủy riêng
 * từng tòa. Chỉ gửi một lô mỗi lần, theo đúng thứ tự ưu tiên của bảng.
 */
export function createFleetDetailBatch(read: ReadDetails) {
  const pending = new Set<PendingRead>();
  let running = false;

  async function drain() {
    while (pending.size) {
      const group = { controller: new AbortController(), remaining: 0 };
      const entries: PendingRead[] = [];
      const ids = new Set<string>();
      for (const item of pending) {
        if (!ids.has(item.id) && ids.size === NETWORK_CENTER_FLEET_BATCH_SIZE) break;
        pending.delete(item);
        item.group = group;
        group.remaining++;
        ids.add(item.id);
        entries.push(item);
      }
      try {
        const rows = await read([...ids], group.controller.signal);
        for (const item of entries) {
          if (item.signal.aborted) continue;
          const row = rows.get(item.id);
          if (row) item.resolve(row);
          else if (row === null) item.reject(new NetworkCenterRepositoryError("Không thể đọc đủ chi tiết tòa nhà."));
          else item.reject(new NetworkCenterRepositoryError("Bạn không có quyền xem chi tiết tòa nhà.", { code: "42501" }));
        }
      } catch (error) {
        // Không tách một lô lỗi thành hàng chục lần gọi lại.
        for (const item of entries) item.reject(error);
      } finally {
        for (const item of entries) item.signal.removeEventListener("abort", item.abort);
      }
    }
    running = false;
  }

  return (id: string, signal: AbortSignal) => new Promise<NetworkFleetDetailDto>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const item: PendingRead = {
      id: id.toLowerCase(), signal, resolve, reject,
      abort: () => {
        pending.delete(item);
        if (item.group && --item.group.remaining === 0) item.group.controller.abort();
        reject(signal.reason);
      },
    };
    pending.add(item);
    signal.addEventListener("abort", item.abort, { once: true });
    if (!running) {
      running = true;
      // Các observer mới trong cùng một lượt của React đăng ký xong trước khi gửi.
      void Promise.resolve().then(drain);
    }
  });
}
