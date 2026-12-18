// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkRow } from "@/lib/dayWork";
import { TodayList } from "../DayList";

const report = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/staff-day/useJobRules", () => ({ useReportJobBlocked: () => ({ mutate: report }) }));
vi.mock("@/hooks/staff-day/useDayWork", () => ({ useDayWork: () => ({ view: false }) }));
vi.mock("../PostponeSheet", () => ({ PostponeSheet: () => <p>Đang dời</p> }));
afterEach(cleanup);
const today = "2026-12-31";
const row = (key: string, time: number, system_key = "", building_id = ""): WorkRow => ({
  key, title: key, detail: "", time, day: today, group: "received", finished: false, urgent: key === "Chữa cháy",
  ticket: { id: key, updated_at: "stamp", source_kind: "SYSTEM", assignee_id: "me", sys_type: { system_key }, building_id,
    postpone_count: key === "Sửa đèn" ? 1 : 0 } as WorkRow["ticket"],
});

const props = { me: "me", today, max: 3, minute: 540, busy: false, inspect: vi.fn() };
it("xếp việc gấp, tuyến, giờ, gia hạn và chỉ hiện nút hợp lệ trên chi tiết", () => {
  const rows = [row("Cuộc gọi", 450), row("Sửa đèn", 720, "", "a"), row("Chữa cháy", 800),
    row("Gia hạn", 420, "hoi_gia_han"), row("Phát thư", 500)];
  const { container } = render(<TodayList {...props} rows={rows}
    visits={[{ id: "a", title: "Toà A", detail: "", action: "Bắt đầu", start: vi.fn() }]} />);
  const content = container.textContent ?? "";
  expect(content).toMatch(/Còn phải làm · 6.*Chữa cháy.*Toà A.*Sửa đèn.*Cuộc gọi.*Phát thư.*Nhắn khách gia hạn · 1.*Gia hạn/);
  expect(content).toContain("Máy giao · Đã dời 1/3");
  expect(screen.getAllByRole("button", { name: "Xong" })).toHaveLength(5);
  fireEvent.click(screen.getByText("Sửa đèn"));
  fireEvent.click(screen.getByRole("button", { name: "Dời việc" }));
  expect(screen.getByText("Đang dời")).toBeTruthy();
});
it("không cho hoàn thành tay một việc kiểm tra nhà chưa có thẻ tuyến", () => {
  render(<TodayList {...props} rows={[row("Kiểm nhà", 600, "kiem_tra_nha")]} visits={[]} />);
  expect(screen.queryByRole("button", { name: "Xong" })).toBeNull();
  fireEvent.click(screen.getByText("Kiểm nhà"));
  expect(screen.queryByText("Xong")).toBeNull();
  expect(screen.queryByText("Dời việc")).toBeNull();
  expect(screen.getByText("Xem chi tiết")).toBeTruthy();
});

it("việc tự giao có Xong, Dời, Báo vướng và chỉ gửi khi ghi nội dung", () => {
  const job = row("Liên hệ thợ", 600);
  job.group = "mine";
  const inspect = vi.fn();
  render(<TodayList {...props} inspect={inspect} rows={[job]} visits={[]} />);
  fireEvent.click(screen.getByText("Xong"));
  expect(inspect).toHaveBeenCalledWith(job, true);
  fireEvent.click(screen.getByText("Liên hệ thợ"));
  expect(screen.getByText("Dời việc")).toBeTruthy();
  fireEvent.click(screen.getByText("Báo vướng"));
  fireEvent.click(screen.getByText("Gửi báo vướng"));
  expect(report).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Chờ thợ  " } });
  fireEvent.click(screen.getByText("Gửi báo vướng"));
  expect(report).toHaveBeenCalledWith({ jobId: "Liên hệ thợ", note: "Chờ thợ", expectedUpdatedAt: "stamp" }, expect.anything());
});
