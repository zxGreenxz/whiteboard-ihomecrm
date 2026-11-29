// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { StaffRouteItem } from "@/lib/staffDay";
import { StaffRouteCard } from "./StaffDayPage";

const item: StaffRouteItem = {
  building_id: "a", building_name: "Tòa A", priority_bucket: 0, priority_label: "mandatory_full",
  days_since_full: 4, full_interval_days: 4, days_since_touch: 0, touch_sla_days: 4,
  visited_today: true, latitude: null, longitude: null,
};
afterEach(cleanup);

it("giữ cảnh báo ở hạn cuối và khi quá hạn dù đã ghé, rồi gỡ khi máy chủ ghi FULL đạt", () => {
  const view = render(<StaffRouteCard items={[item]} />);
  expect(screen.getByText("Bắt buộc FULL · hạn hôm nay").className).toContain("bg-amber");
  expect(screen.queryByText("đã ghé")).toBeNull();
  view.rerender(<StaffRouteCard items={[{ ...item, days_since_full: 20 }]} />);
  expect(screen.getByText("Bắt buộc FULL · trễ 16 ngày").className).toContain("bg-red");
  expect(screen.getByText(/1\/1/)).toBeTruthy();
  view.rerender(<StaffRouteCard items={[{ ...item, days_since_full: 0, priority_label: "checked_today", priority_bucket: 4 }]} />);
  expect(screen.queryByText(/Bắt buộc FULL/)).toBeNull();
  expect(screen.getByText("đã ghé")).toBeTruthy();
});

it("yêu cầu FULL lần đầu và giữ cách hiển thị cho tuyến ngoài phạm vi áp dụng", () => {
  const view = render(<StaffRouteCard items={[{ ...item, days_since_full: null }]} />);
  expect(screen.getByText("Bắt buộc FULL · chưa có lần đạt").className).toContain("bg-red");
  view.rerender(<StaffRouteCard items={[{ ...item, priority_label: "full_overdue", visited_today: false }]} />);
  expect(screen.getByText("đến nhịp")).toBeTruthy();
  expect(screen.queryByText(/Bắt buộc FULL/)).toBeNull();
});
