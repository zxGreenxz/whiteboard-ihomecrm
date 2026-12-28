import { afterEach, describe, expect, it, vi } from "vitest";
import {
  confirmLeaveFull,
  fullAskReason,
  fullDueDate,
  fullDueOnRestDay,
  fullDueText,
  isVisitSuggestion,
} from "@/lib/fullInspection";

const stop = (priority_label: string, last_full_date: string | null, days_since_full: number | null, full_interval_days = 3, priority_bucket = 0) =>
  ({ priority_label, last_full_date, days_since_full, full_interval_days, priority_bucket });

describe("hạn kiểm tra FULL", () => {
  it("lần FULL cuối cộng số ngày máy chủ đưa", () => {
    expect(fullDueText(stop("fresh", "2026-12-28", 0))).toBe("Hạn FULL: Thứ Năm, 31/12");
    expect(fullDueDate(stop("fresh", "2027-01-07", 0, 2))).toBe("2027-01-09"); // hạn Chủ nhật lùi về Thứ Bảy
    expect(fullDueText(stop("mandatory_full", null, null))).toBe("Chưa từng kiểm tra FULL");
  });

  it("vừa FULL xong trên máy thì chưa nêu hạn kỳ mới, đợi máy chủ tính (hạn có thể kéo về trước ngày nghỉ)", () => {
    const done = { ...stop("checked_today", "2027-01-07", 0), checked_today: true };
    expect(fullDueText({ ...done, reason: "" })).toBe("Đang cập nhật hạn FULL mới");
    expect(fullDueText({ ...done, full_interval_days: 2, reason: "Đã FULL hôm nay" })).toBe("Hạn FULL: Thứ Bảy, 09/01");
  });

  it("câu hỏi lúc hoàn thành việc chỉ có ở toà máy chủ đánh dấu", () => {
    expect(fullAskReason(stop("mandatory_full", "2026-12-28", 3))).toBe("đến hạn kiểm tra FULL hôm nay");
    expect(fullAskReason(stop("mandatory_full", "2026-12-28", 5))).toBe("đã quá hạn kiểm tra FULL 2 ngày");
    expect(fullAskReason(stop("mandatory_full", null, null))).toBe("chưa từng được kiểm tra FULL");
    expect(fullAskReason(stop("full_upcoming", "2026-12-28", 2, 3, 3))).toBe("đến hạn kiểm tra FULL Thứ Năm, 31/12");
    for (const label of ["fresh", "full_later", "due_soon", "checked_today", "visit_due", "full_overdue", "never_full"])
      expect(fullAskReason(stop(label, "2026-12-28", 3))).toBeNull();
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

describe("mở FULL khi có thể đang FULL ở toà khác", () => {
  afterEach(() => vi.unstubAllGlobals());
  const other = { type: "FULL", building_id: "khac", building_name: "Toà Hai" };
  it.each([
    ["đang chạy ở toà khác", [other], "tạm dừng FULL tại Toà Hai"],
    ["chưa đọc được phiên", undefined, "Chưa xem được bạn có đang FULL dở ở tòa khác hay không."],
    ["đã tạm dừng", [{ ...other, paused: true }], null],
    ["đang chạy chính toà này", [{ ...other, building_id: "nay" }], null],
    ["chỉ có kiểm nhanh", [{ ...other, type: "QUICK" }], null],
    ["không có phiên nào", [], null],
  ])("%s", (_name, sessions, text) => {
    const confirm = vi.fn((_message: string) => false);
    vi.stubGlobal("window", { confirm });
    expect(confirmLeaveFull(sessions, "nay")).toBe(text === null);
    expect(confirm.mock.calls.length).toBe(text === null ? 0 : 1);
    if (text) expect(confirm.mock.calls[0][0]).toContain(text);
  });
});
