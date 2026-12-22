import { Query, type QueryClient } from "@tanstack/react-query";

/**
 * Duyệt / chi CẢ LOẠT phiếu trong tab này. Mỗi phiếu ghi xong đều làm các danh sách tiền hết hạn (mutation tự báo, rồi
 * realtime báo lại), nên màn đang mở tải lại danh sách, thống kê, quyền huỷ… sau từng phiếu trong khi cả loạt chưa xong.
 *
 * Trong lúc loạt chạy, query nào khai `enabled: … && readsBetweenBatches` và ĐÃ có dữ liệu thì chỉ bị đánh dấu hết hạn;
 * loạt xong (kể cả lỗi giữa chừng) mới tải lại mỗi query đúng một lần. Query chưa có dữ liệu (người dùng đổi bộ lọc giữa
 * chừng) vẫn đọc ngay. Thay đổi của người khác không mất: nó nằm trong lần tải lại đó.
 */
let running = 0;
/** Query đã bị giữ trong loạt đang chạy: chính những query này phải tải lại khi loạt xong. */
const held = new Set<object>();

/** Quá lâu không xong thêm phiếu nào (mạng treo) thì thôi giữ, để màn không đứng số cũ. */
const STALL_MS = 20_000;
/** Bên chờ lượt tải lại cuối loạt chỉ chờ tới đây; mạng chậm hơn thì đi tiếp, màn vẫn tự cập nhật khi đọc xong. */
const RELOAD_WAIT_MS = 5_000;

/** Dùng làm `enabled` của query. Tham số khai `object` để không làm lệch kiểu dữ liệu mà useQuery suy từ queryFn. */
export function readsBetweenBatches(query: object): boolean {
  if (running === 0 || !(query instanceof Query) || query.state.data === undefined) return true;
  held.add(query);
  return false;
}

export interface MoneyBatch {
  /** Gọi sau mỗi phiếu đã có kết quả. */
  progress: () => void;
  /**
   * Gọi trong `finally`, SAU khi đã báo hết hạn các khoá của mình. Gọi thừa không sao. Promise xong khi màn đã có số mới
   * (hoặc quá 5 giây): nơi nào cho người dùng thao tác tiếp trên chính danh sách đó thì chờ nó.
   */
  end: () => Promise<void>;
}

export function startMoneyBatch(queryClient: QueryClient): MoneyBatch {
  running += 1;
  let holding = true;
  const release = async () => {
    clearTimeout(timer);
    if (!holding) return;
    holding = false;
    running -= 1;
    if (running > 0) return;
    // Chỉ query đã bị giữ, đang hiện, và hết hạn hoặc vừa bị xoá trắng (đổi công ty giữa loạt). Query không giữ đã tự tải.
    // Lượt đọc bắt đầu TRƯỚC loạt mà còn đang bay thì huỷ, đọc lại: nó mang số trước khi ghi.
    const waiting = new Set(held);
    held.clear();
    const reload = queryClient.refetchQueries({
      type: "active",
      predicate: (query) => waiting.has(query) && (query.state.isInvalidated || query.state.data === undefined),
    });
    let limit: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([reload, new Promise<void>((resolve) => { limit = setTimeout(resolve, RELOAD_WAIT_MS); })]);
    clearTimeout(limit);
  };
  let timer = setTimeout(() => void release(), STALL_MS);
  return {
    progress: () => {
      if (!holding) return;
      clearTimeout(timer);
      timer = setTimeout(() => void release(), STALL_MS);
    },
    end: release,
  };
}
