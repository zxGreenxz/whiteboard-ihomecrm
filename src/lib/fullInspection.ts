// Hạn kiểm tra FULL của một toà: câu chữ và luật dùng chung cho màn của quản lý, bảng xếp tuyến và câu hỏi lúc hoàn thành
// việc. Máy chủ tính hạn (app_private.full_building_due_v1); ở đây chỉ đọc lại từ tuyến, không tự tính ngày nghỉ.
import { addDays, dayTitle } from "@/lib/staffDay";
import { normalizePriorityBucket } from "@/lib/v5Routing";

type FullStop = {
  priority_bucket: number;
  priority_label: string;
  last_full_date: string | null;
  days_since_full: number | null;
  full_interval_days: number;
};

/** Ngày cuối phải FULL lại. Chưa từng FULL ⇒ null. */
export function fullDueDate(stop: Pick<FullStop, "last_full_date" | "full_interval_days">): string | null {
  return stop.last_full_date ? addDays(stop.last_full_date, stop.full_interval_days) : null;
}

export function fullDueText(
  stop: Pick<FullStop, "last_full_date" | "full_interval_days"> & { checked_today?: boolean; reason?: string | null },
): string {
  // Vừa FULL xong trên máy này (showPassedInspection để trống reason): kỳ mới dài mấy ngày do máy chủ tính, chưa về thì chưa nêu.
  if (stop.checked_today && !stop.reason) return "Đang cập nhật hạn FULL mới";
  const due = fullDueDate(stop);
  return due ? "Hạn FULL: " + dayTitle(due) : "Chưa từng kiểm tra FULL";
}

/** Đã đến hạn FULL nhưng hôm nay là ngày nghỉ: máy chủ để nhóm 2, chỉ hiện khi người dùng tự mở tuyến. */
export function fullDueOnRestDay(stop: Pick<FullStop, "priority_bucket" | "days_since_full" | "full_interval_days">): boolean {
  return normalizePriorityBucket(stop.priority_bucket) === 2
    && (stop.days_since_full == null || stop.days_since_full >= stop.full_interval_days);
}

/** Toà lên danh sách vì lâu chưa ghé hoặc sắp đến nhịp. Chỉ còn ở công ty chưa dùng hạn FULL bắt buộc. */
export function isVisitSuggestion(stop: Pick<FullStop, "priority_bucket" | "days_since_full" | "full_interval_days">): boolean {
  const bucket = normalizePriorityBucket(stop.priority_bucket);
  return bucket === 1 || (bucket === 2 && !fullDueOnRestDay(stop));
}

/**
 * Câu báo hạn để hỏi «Kiểm tra FULL luôn hay để sau?» khi hoàn thành một việc tại toà. Máy chủ đã chọn sẵn toà cần hỏi
 * bằng nhãn: đến hạn hôm nay, quá hạn, chưa từng FULL (mandatory_full) hoặc hạn không quá ngày làm kế tiếp (full_upcoming).
 */
export function fullAskReason(stop: FullStop): string | null {
  if (stop.priority_label !== "mandatory_full" && stop.priority_label !== "full_upcoming") return null;
  const due = fullDueDate(stop);
  if (!due || stop.days_since_full == null) return "chưa từng được kiểm tra FULL";
  const left = stop.full_interval_days - stop.days_since_full;
  if (left < 0) return "đã quá hạn kiểm tra FULL " + -left + " ngày";
  return "đến hạn kiểm tra FULL " + (left === 0 ? "hôm nay" : dayTitle(due));
}

/**
 * Đang FULL dở ở toà khác thì hỏi trước: máy chủ sẽ tạm dừng phiên đó khi mở toà này. `sessions` để trống là chưa đọc được
 * phiên nào đang chạy: vẫn hỏi, không tự tạm dừng mà người dùng không biết.
 */
export function confirmLeaveFull(
  sessions: readonly { type: string; paused?: boolean; building_id: string; building_name: string | null }[] | undefined,
  buildingId: string,
): boolean {
  if (!sessions) return window.confirm(
    "Chưa xem được bạn có đang FULL dở ở tòa khác hay không. Nếu có, phiên đó sẽ tạm dừng: ảnh đã nộp được giữ, " +
    "khi quay lại cần kiểm tra đủ 10 phút. Tiếp tục?",
  );
  const active = sessions.find((s) => s.type === "FULL" && !s.paused && s.building_id !== buildingId);
  return !active || window.confirm(
    "Chuyển tòa sẽ tạm dừng FULL tại " + (active.building_name ?? "tòa trước") +
    ". Ảnh đã nộp được giữ. Khi quay lại cần kiểm tra đủ 10 phút. Tiếp tục?",
  );
}
