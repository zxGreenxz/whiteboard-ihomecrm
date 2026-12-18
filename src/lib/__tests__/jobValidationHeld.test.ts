import { describe, expect, it } from "vitest";
import { isOverdue } from "../jobValidation";

describe("Việc đang giữ không tính trễ", () => {
  const job = { status: "IN_PROGRESS", deadline: "2020-03-04T00:00:00Z" };

  it.each(["LEAVE", "UNASSIGNED", "BLOCKED"])("bỏ qua %s", held_reason => {
    expect(isOverdue({ ...job, held_reason })).toBe(false);
  });
  it("tính lại khi trả về người phụ trách, giữ tương thích dữ liệu cũ", () => {
    expect(isOverdue({ ...job, held_reason: null })).toBe(true);
    expect(isOverdue(job)).toBe(true);
    expect(isOverdue({ ...job, status: "COMPLETED" })).toBe(false);
  });
});
