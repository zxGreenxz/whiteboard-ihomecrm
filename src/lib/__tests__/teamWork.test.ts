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
  full_interval_days: 6,
  days_since_touch: 0,
  touch_sla_days: 4,
  visited_today: true,
  latitude: null,
  longitude: null,
});
const records = [
  route(0, "mandatory_full", 7),
  route(1, "full_bundle", 4),
  route(2, "due_soon", 2),
  route(4, "checked_today", 0),
  route(3, "fresh", 1),
  route(3, "full_tomorrow", 5),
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
  it("không tính ghé nhanh thay FULL, không sinh hành động làm thay hoặc đưa lịch hẹn mai vào hôm nay", () => {
    const view = workVisits(records, false);
    expect(view.map((v) => v.id)).toEqual(["7", "4", "2", "0"]);
    expect(view.filter((v) => v.done).map((v) => v.id)).toEqual(["0"]);
    expect(view.some((v) => "start" in v)).toBe(false);
    expect(view[0].full?.late).toBe(true);
    expect(view[1].full?.required).toBe(false);
    expect(workVisits(records, true).map((v) => v.id)).toEqual(["7", "4", "0"]);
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
      total: 6,
      finished: 2,
      cancelled: 1,
      due: 1,
      remaining: 4,
    });
    expect(
      workProgress(
        rows,
        [{ start: () => {} }, { start: () => {} }, { start: () => {} }, {}],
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
