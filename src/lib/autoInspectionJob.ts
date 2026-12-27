// =============================================================================
// autoInspectionJob.ts — nhận ra việc «kiểm tra nhà» do máy sinh (sổ nguồn việc, migration 20261218092556).
//
// Việc này tự xong khi người nhận hoàn tất lượt kiểm tra FULL của toà (trigger z50_inspection_full_done_jobs).
// Bấm «Hoàn thành» tay ở /tasks thì việc đóng mà không có lượt kiểm tra nào, nên trang việc không cho bấm, chỉ chỉ
// đường sang Hôm nay. Nơi chưa áp migration (thiếu cột / thiếu quan hệ) thì đọc như cũ: không việc nào là việc máy.
// =============================================================================
import { z } from "zod";

/** Cột sổ nguồn việc ghép thêm vào câu chọn việc. `updated_at`: để kết quả lưu về muộn không đè bản mới hơn (savedJobPatch). */
export const JOB_SOURCE_SELECT = "updated_at, held_reason, source_kind, sys_type:job_types(system_key)";

const sourceMeta = z.object({
  source_kind: z.string().nullable().optional(),
  sys_type: z.object({ system_key: z.string().nullable() }).nullable().optional(),
});

/** Lỗi do máy chủ chưa có cột / quan hệ sổ nguồn việc ⇒ đọc lại không kèm cột đó. */
export function missingJobSourceColumns(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42703" || code === "PGRST200";
}

/** Việc «kiểm tra nhà» máy sinh: source_kind = SYSTEM và loại việc hệ thống kiem_tra_nha. */
export function isAutoInspectionJob(row: unknown): boolean {
  const meta = sourceMeta.safeParse(row);
  return meta.success && meta.data.source_kind === "SYSTEM" && meta.data.sys_type?.system_key === "kiem_tra_nha";
}

// Máy giao việc nào chỉ giao một lần, trừ ba loại dưới đây (migration 20261227040306 và khoá của từng nguồn).
const AFTER_DELETE: Record<string, string> = {
  giu_cho: "Máy sẽ nhắc lại vào ngày làm việc sau nếu phòng vẫn đang giữ chỗ.",
  thu_no: "Máy sẽ nhắc lại vào ngày làm việc sau nếu vẫn còn nợ.",
  kiem_tra_nha: "Máy chỉ giao việc kiểm tra toà này trở lại sau lần kiểm tra đủ nhà kế tiếp.",
};

/** Xoá việc máy giao thì sau đó máy làm gì; việc người tạo ⇒ null. */
export function machineJobDeleteNote(row: unknown): string | null {
  const meta = sourceMeta.safeParse(row);
  if (!meta.success || meta.data.source_kind !== "SYSTEM") return null;
  return AFTER_DELETE[meta.data.sys_type?.system_key ?? ""] ?? "Máy sẽ không giao lại việc này.";
}

export const AUTO_INSPECTION_NOTE = "Việc này tự xong khi bạn hoàn tất lượt kiểm tra nhà";
/** Lượt kiểm tra nhà bắt đầu từ thẻ tuyến ở Hôm nay. */
export const INSPECTION_ENTRY_PATH = "/my-day";
