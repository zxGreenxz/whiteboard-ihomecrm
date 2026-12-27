import { describe, expect, it, vi } from "vitest";
import {
  dateLabel,
  flagLabels,
  moveStop,
  selections,
  timeLabel,
  timeLeft,
  toggle,
  workBook,
  workRPC,
  type WorkTask,
} from "../workBook";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
describe("Sổ ngày", () => {
  it("chỉ xếp điểm cần đi, mỗi toà một lần, đổi thứ tự không thay dữ liệu gốc", () => {
    const task = {
      id: "j",
      title: "Thử",
      reference: null,
      end: null,
      updated: null,
      room: null,
      building: null,
      site: "a",
      source: null,
      onsite: true,
      deadline: null,
      stage: null,
      result: null,
    } satisfies WorkTask;
    const items = selections([
      task,
      task,
      { ...task, site: "b" },
      { ...task, site: "c", onsite: false },
      { ...task, site: "d", result: "DONE" },
    ]);
    expect(items).toEqual(["a", "b"]);
    expect(selections([task, { ...task, site: "b", deadline: "2027-03-01T17:00:00Z" },
      { ...task, site: "c", deadline: "2027-03-01T16:59:00Z" }], "2027-03-01")).toEqual(["a", "c"]);
    expect(moveStop(items, 1, -1)).toEqual(["b", "a"]);
    expect(moveStop(items, 1, 1)).toBe(items);
    expect(toggle(items, "a")).toEqual(["b"]);
    expect(toggle(items, "c")).toEqual(["a", "b", "c"]);
  });
  it("390 phút sau nghỉ trưa, báo cả thời gian vượt", () => {
    expect(timeLeft(390, { start: 555, end: 1065 })).toBe("Còn 30 phút");
    expect(timeLeft(15, { start: 540, end: 900 })).toBe("Còn 255 phút");
    expect(timeLeft(390)).toBe("Còn 0 phút");
    expect(timeLeft(405)).toBe("Vượt 15 phút");
    expect(timeLabel(555)).toBe("09:15");
    expect(dateLabel("2027-02-15")).toBe("15/02/2027");
  });
  it("không nhận dữ liệu thiếu quyền, không tự bật nguồn", () => {
    expect(workBook.safeParse({ owner: true }).success).toBe(false);
    expect(Object.keys(flagLabels)).toHaveLength(23);
    expect(flagLabels.morning_merge).toContain("một tin sáng");
    expect(flagLabels.morning_merge_push).toContain("điện thoại");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("không coi xung đột phiên bản là thành công", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "PT409" } });
    await expect(workRPC("work_record_v1", { p_action: "rules" })).rejects.toThrow(/đã đổi/);
  });
});
