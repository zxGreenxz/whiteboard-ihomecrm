import { describe, expect, it } from "vitest";
import {
  fullAskReason,
  fullDueDate,
  fullDueOnRestDay,
  fullDueText,
  isVisitSuggestion,
  routeReadOn,
} from "@/lib/fullInspection";

const stop = (priority_label: string, last_full_date: string | null, days_since_full: number | null, full_interval_days = 3, priority_bucket = 0) =>
  ({ priority_label, last_full_date, days_since_full, full_interval_days, priority_bucket });

describe("hạn kiểm tra FULL", () => {
  it("lần FULL cuối cộng số ngày máy chủ đưa", () => {
    expect(fullDueText(stop("fresh", "2026-12-28", 0))).toBe("Hạn FULL: Thứ Năm, 31/12");
    expect(fullDueDate(stop("fresh", "2027-01-07", 0, 2))).toBe("2027-01-09"); // hạn Chủ nhật lùi về Thứ Bảy
    expect(fullDueText(stop("mandatory_full", null, null))).toBe("Chưa từng kiểm tra FULL");
  });

  it("câu hỏi lúc hoàn thành việc chỉ có ở toà máy chủ đánh dấu", () => {
    expect(fullAskReason(stop("mandatory_full", "2026-12-28", 3))).toBe("đến hạn kiểm tra FULL hôm nay");
    expect(fullAskReason(stop("mandatory_full", "2026-12-28", 5))).toBe("đã quá hạn kiểm tra FULL 2 ngày");
    expect(fullAskReason(stop("mandatory_full", null, null))).toBe("chưa từng được kiểm tra FULL");
    expect(fullAskReason(stop("full_upcoming", "2026-12-28", 2, 3, 3))).toBe("đến hạn kiểm tra FULL Thứ Năm, 31/12");
    for (const label of ["fresh", "due_soon", "checked_today", "visit_due", "full_overdue", "never_full"])
      expect(fullAskReason(stop(label, "2026-12-28", 3))).toBeNull();
  });

  it("tuyến đọc từ hôm qua không dùng cho hôm nay, kể cả khi một toà vừa được sửa tại máy", () => {
    const rows = [stop("fresh", "2026-12-28", 1), stop("mandatory_full", "2026-12-25", 4), stop("mandatory_full", null, null)];
    expect(routeReadOn(rows, "2026-12-29")).toBe(true);
    expect(routeReadOn(rows, "2026-12-30")).toBe(false);
    expect(routeReadOn([...rows, stop("checked_today", "2026-12-30", 0)], "2026-12-30")).toBe(false);
    expect(routeReadOn([], "2026-12-30")).toBe(true);
  });

  it("phân biệt toà đến hạn vào ngày nghỉ với toà chỉ được gợi ý ghé", () => {
    expect(fullDueOnRestDay(stop("due_soon", "2026-12-24", 3, 3, 2))).toBe(true);
    expect(fullDueOnRestDay(stop("due_soon", null, null, 3, 2))).toBe(true);
    expect(fullDueOnRestDay(stop("due_soon", "2026-12-24", 3, 7, 2))).toBe(false);
    expect(isVisitSuggestion(stop("due_soon", "2026-12-24", 3, 7, 2))).toBe(true);
    expect(isVisitSuggestion(stop("visit_due", "2026-12-24", 3, 7, 1))).toBe(true);
    expect(isVisitSuggestion(stop("due_soon", "2026-12-24", 3, 3, 2))).toBe(false);
    expect(isVisitSuggestion(stop("fresh", "2026-12-24", 1, 3, 3))).toBe(false);
  });
});
