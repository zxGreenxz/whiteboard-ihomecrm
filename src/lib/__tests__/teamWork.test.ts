import { describe, it, expect } from "vitest";
import {
  selectedWorkDate,
  journeyLink,
  workLink,
  workProgress,
  workVisits,
} from "@/lib/teamWork";
import type { StaffRouteItem } from "@/lib/staffDay";
import type { WorkRow } from "@/lib/dayWork";

const today = "2026-12-17";
const route = (
  priority_bucket: number,
  priority_label: string,
  age: number,
): StaffRouteItem => ({
  building_name: "Tòa " + age,
  building_id: String(age),
  priority_bucket,
  priority_label,
  days_since_full: age,
  full_interval_days: 3,
  days_since_touch: 0,
  touch_sla_days: 4,
  visited_today: true,
  latitude: null,
  longitude: null,
});
const records = [
  route(0, "mandatory_full", 4),
  { ...route(3, "full_later", 1), full_open: true },
  route(3, "full_upcoming", 2),
  route(4, "checked_today", 0),
];
const task: WorkRow = {
  key: "t",
  group: "received",
  title: "Gặp khách",
  detail: "",
  day: today,
  time: 600,
  finished: false,
  urgent: false,
};

describe("Theo dõi đội trên Hôm nay", () => {
  it("đổi người về danh sách, qua hành trình và về đúng ngày, đúng tab", () => {
    expect(workLink("joey")).toBe("/my-day?ke-hoach=joey");
    expect(workLink(undefined, today)).toBe("/my-day?ngay=" + today);
    expect(journeyLink("nathan", today, true)).toBe(
      "/my-day/nguoi/nathan/hanh-trinh?ngay=2026-12-17&giao=1",
    );
    expect(workLink("nathan", today, true)).toBe(
      "/my-day?ke-hoach=nathan&ngay=2026-12-17&giao=1",
    );
  });
  it("không nhận ngày sai hoặc tự thay bằng ngày tháng kế tiếp", () => {
    for (const key of [null, "2026-02-30", "2026-33-12", "abc"])
      expect(selectedWorkDate(key, today)).toBe(today);
    expect(selectedWorkDate("2026-12-16", today)).toBe("2026-12-16");
  });
  it("chỉ hiện FULL bắt buộc, FULL đang dở và toà đã kiểm; toà chưa đến hạn không vào danh sách", () => {
    const view = workVisits(records, false);
    expect(view.map((v) => [v.id, v.detail])).toEqual([
      ["4", "FULL quá hạn 1 ngày"],
      ["1", "FULL đang làm dở"],
      ["0", "Đã kiểm tra FULL"],
    ]);
    expect(view.filter((v) => v.done).map((v) => v.id)).toEqual(["0"]);
    expect(view.some((v) => "start" in v)).toBe(false);
    expect(view.map((v) => v.full?.late)).toEqual([true, undefined, undefined]);
  });
  it("ngày nghỉ: toà đến hạn chờ ngày làm, FULL đang dở vẫn hiện", () => {
    const rest = [route(2, "due_soon", 4), ...records.slice(1)];
    expect(workVisits(rest, true).map((v) => v.id)).toEqual(["1", "0"]);
  });
  it("kiểm nhanh còn nợ và FULL đang dở hiện cả khi toà chưa đến hạn, ngày nghỉ, hoặc người khác vừa FULL xong toà", () => {
    const owed = [
      { ...route(0, "mandatory_full", 3), quick_due: true },
      { ...route(3, "full_later", 1), quick_due: true },
      { ...route(3, "full_upcoming", 2), quick_due: true, full_open: true },
      { ...route(4, "checked_today", 0), quick_due: true },
    ];
    const details = [
      ["3", "FULL bắt buộc"],
      ["1", "Kiểm nhanh sau thu tiền"],
      ["2", "FULL đang làm dở"],
      ["0", "Kiểm nhanh sau thu tiền"],
    ];
    expect(workVisits(owed, false).map((v) => [v.id, v.detail])).toEqual(details);
    expect(workVisits(owed, false).some((v) => v.done)).toBe(false);
    expect(workVisits(owed.slice(1), true).map((v) => [v.id, v.detail])).toEqual(details.slice(1));
  });
  it("công ty chưa dùng hạn FULL bắt buộc giữ danh sách gợi ý như cũ", () => {
    const old = [route(0, "full_overdue", 8), route(1, "visit_due", 4), route(2, "due_soon", 2), route(3, "fresh", 1)];
    expect(workVisits(old, false).map((v) => [v.id, v.detail, v.full])).toEqual([
      ["8", "Đến hạn FULL", undefined],
      ["4", "Nên ghé hôm nay", undefined],
      ["2", "Sắp đến nhịp", undefined],
    ]);
    expect(workVisits(old, true)).toEqual([]);
  });
  it("cả đội và bảng cá nhân cùng tiến độ, bỏ việc hủy khỏi mẫu số", () => {
    const rows: WorkRow[] = [
      task,
      { ...task, key: "2", finished: true },
      {
        ...task,
        key: "3",
        finished: true,
        item: {
          id: "3",
          state: "cancelled",
          day: today,
          seq: 3,
          note: "đổi lịch",
          happened: null,
        },
      },
    ];
    const summary = workProgress(rows, workVisits(records, false), today, 630);
    expect(summary).toEqual({
      total: 5,
      finished: 2,
      cancelled: 1,
      due: 1,
      remaining: 3,
    });
    expect(
      workProgress(
        rows,
        [{ start: () => {} }, { start: () => {} }, {}],
        today,
        630,
      ),
    ).toEqual(summary);
    expect(workProgress([], [], today, 630)).toEqual({
      total: 0,
      finished: 0,
      cancelled: 0,
      due: 0,
      remaining: 0,
    });
  });
});
