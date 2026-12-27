// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { workBook } from "@/lib/workBook";
import { BookScores, Timeline } from "../BookScores";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
afterEach(cleanup);

const day = "2026-12-15";
function controls(locked: boolean) {
  const load = { start: 540, end: 900, open: 1, minutes: 15, quick: 0, done: 0, stops: 1, delayed: 0, gap: 120, previous: null };
  const book = workBook.parse({
    day, owner: true, person: "staff", enabled: true, load,
    people: [{ id: "staff", name: "Nhân viên mẫu", boss: false, load }],
    rules: [], buildings: [], evening: null, route: null, blocks: [], pay: null, tasks: [], crews: [], photos: [], exits: [],
    gaps: [{ minute: 540, minutes: 30, choice: "office", note: null, building: null, accepted: null }],
    week_locked: locked, pending_gaps: [{ day, person: "staff", minute: 540, minutes: 30 }],
    scores: [{ day, mode: "live", jobs: 5, done: 4, postponed: 0, abandoned: 1, factor: 0.8,
      score_time: day, gap: 120, private_minutes: 0, minutes: 270, evening_pending: false,
      appeal: null, reply: null, forgiven: null, locked }],
  });
  return { book, me: "boss", org: "org", run: vi.fn(), reload: vi.fn(), save: vi.fn() };
}

it("cảnh báo trước chốt, mở đúng người và đúng ngày, tra danh sách việc ảnh hưởng", () => {
  const c = controls(false);
  const see = vi.fn();
  render(<BookScores c={c} see={see} />);
  fireEvent.click(screen.getByRole("button", { name: /Nhân viên mẫu/ }));
  expect(see).toHaveBeenCalledWith(day, "staff");
  fireEvent.click(screen.getByRole("button", { name: /Xem kết quả từng việc/ }));
  expect(see).toHaveBeenCalledWith(day, "staff", "tasks");
  fireEvent.click(screen.getByRole("button", { name: /Chốt điểm tuần/ }));
  expect(c.save).toHaveBeenCalledWith("lock", { person: "boss" }, expect.stringContaining("1 giải thích chờ duyệt"));
});

it("gọi đúng tên chứng cứ, gộp lượt kiểm tra và chỉ hiện nhãn vị trí", () => {
  const c = controls(false);
  c.book.blocks = [
    { m: 540, span: 15, kind: "office", proof: ["crm_invoices", "crm_meter_readings", "crm_income_expenses"], explanation: null, detail: null },
    { m: 555, span: 15, kind: "work", proof: ["session_open", "session_photos", "session_done", "payment", "gps"], explanation: null, detail: null },
  ];
  render(<MemoryRouter><Timeline c={c} /></MemoryRouter>);
  expect(screen.getByText("Lập hoá đơn · Ghi điện nước · Lập phiếu thu chi")).toBeTruthy();
  expect(screen.getByText("Kiểm tra nhà · Thu tiền · Vị trí")).toBeTruthy();
});

it("ẩn thao tác duyệt và chốt khi tuần đã khóa", () => {
  const c = controls(true);
  render(<MemoryRouter><Timeline c={c} /><BookScores c={c} see={vi.fn()} /></MemoryRouter>);
  expect(screen.queryByRole("button", { name: /Đồng ý|Từ chối|Chốt điểm tuần/ })).toBeNull();
  expect(screen.getByText(/Chưa duyệt trước khi chốt/)).toBeTruthy();
  expect(screen.getByText(/Từ 09:00 đến 15:00/)).toBeTruthy();
});
