// Lưu một việc xong thì dòng đó đổi ngay trong các danh sách việc đang giữ ở máy, lấy từ kết quả máy chủ vừa trả. Lượt hỏi
// lại ở nơi gọi vẫn chạy như cũ và là số cuối cùng.
// KHÔNG dùng cách này cho phiếu thu chi, tiền, ngày công, quyền: các số đó chỉ lấy từ lượt hỏi lại.
import type { QueryClient } from "@tanstack/react-query";
import type { Database } from "@/integrations/supabase/types";
import { readRecord } from "@/lib/accountProfitReadModels";

type SavedJob = Partial<Database["public"]["Tables"]["jobs"]["Row"]> & { id: string };
type Row = Record<string, unknown>;

// Dòng hiện TÊN toà, phòng, loại việc, người nhận mà kết quả ghi chỉ có mã: đổi một ô này thì chờ lượt hỏi lại.
const NAMED = ["building_id", "room_id", "job_type_id", "assignee_id"] as const;
const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);

/** Dòng mới, hoặc nguyên dòng cũ khi máy này không tự suy ra được dòng đúng. */
function savedRow(row: Row, saved: SavedJob): Row {
  // Bảng đối soát lương (["jobs","month-check",…]) không mang `status`: chỉ lấy từ lượt hỏi lại.
  if (!("status" in row)) return row;
  // Hai lần lưu về ngược thứ tự: giữ bản ghi sau.
  if (time(row.updated_at) > time(saved.updated_at)) return row;
  if (NAMED.some((field) => saved[field] !== undefined && saved[field] !== row[field])) return row;
  // Chỉ chép ô mà danh sách có đọc; `updated_at` luôn chép để so ở lần lưu sau.
  const next: Row = { ...row };
  for (const [field, value] of Object.entries(saved))
    if (value !== undefined && (field in row || field === "updated_at")) next[field] = value;
  // Việc xong mà thiếu giờ xong thì không biết xếp vào ngày nào.
  return next.status === "COMPLETED" && !next.completion_time ? row : next;
}

/**
 * Gọi ngay TRƯỚC `invalidateQueries`, không `await` ở giữa. Thứ tự huỷ → sửa → hỏi lại là bắt buộc:
 * - lượt đọc đang bay bắt đầu trước khi ghi nên mang dòng cũ, về muộn là đè mất dòng mới (danh sách không ai đang xem thì
 *   `invalidateQueries` không huỷ hộ);
 * - sửa khi lượt đọc còn bay rồi mới huỷ thì TanStack Query mất mốc quay về, danh sách nhảy sang trạng thái lỗi.
 */
export function showSavedJob(qc: QueryClient, saved: SavedJob) {
  void qc.cancelQueries({ queryKey: ["jobs"] });
  for (const [key, rows] of qc.getQueriesData<Row[]>({ queryKey: ["jobs"] })) {
    // Lỗi ném ra từ đây sẽ biến một lần lưu ĐÃ XONG thành «chưa lưu được», nên không tin hình dạng dữ liệu.
    const row = Array.isArray(rows) ? rows.find((item) => item?.id === saved.id) : undefined;
    if (!rows || !row) continue;
    const next = savedRow(row, saved);
    if (next === row) continue;
    // Không còn hợp bộ lọc của danh sách thì rời đi ngay. Danh sách việc chuyển TỚI chờ lượt hỏi lại: máy này không biết
    // việc có khớp các bộ lọc còn lại không.
    const filters: Row = readRecord(key[1]) ? key[1] : {};
    const left = ["status", "priority"].some((field) => filters[field] && filters[field] !== next[field]);
    qc.setQueryData(key, left ? rows.filter((item) => item !== row) : rows.map((item) => (item === row ? next : item)));
  }
}
