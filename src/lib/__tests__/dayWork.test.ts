import { describe, expect, it } from "vitest";
import {
  workRows,
  reviewTicket,
  monthBounds,
  type Ticket,
} from "@/lib/dayWork";
const day = "2027-01-01";
function job(override: Partial<Ticket> = {}): Ticket {
  return {
    id: "1",
    user_id: "owner",
    assignee_id: "staff",
    title: "Kiểm tra",
    code: "CV1",
    assignee_name: null,
    deadline: null,
    priority: "NORMAL",
    completion_time: null,
    description: null,
    created_at: "2026-08-02T00:00:00Z",
    status: "IN_PROGRESS",
    building_id: null,
    room_id: null,
    job_type_id: null,
    attachments: null,
    completion_description: null,
    buildings: null,
    rooms: null,
    job_types: null,
    profiles: null,
    ...override,
  };
}
const list = (jobs: Ticket[], exchange = false) =>
  workRows(undefined, jobs, "staff", day, day, exchange);
describe("Công việc và Hôm nay dùng cùng phiếu", () => {
  it("không cắt 5 phiếu, giữ việc cũ chưa hẹn và việc tồn qua tháng", () => {
    const old = Array.from({ length: 11 }, (_, i) => job({ id: String(i) }));
    expect(list(old)).toHaveLength(11);
    expect(list([job({ deadline: "2026-12-31T16:59:59Z" })])[0].day).toBe(
      "2026-12-31",
    );
  });
  it("đổi người thì bỏ khỏi việc của tôi, người tạo còn thấy trong Giao Nhận", () => {
    const next = job({ assignee_id: "other" });
    expect(list([next])).toEqual([]);
    expect(list([next], true)).toEqual([]);
    expect(list([{ ...next, user_id: "staff" }], true)[0].group).toBe("sent");
  });
  it("phân biệt người thuê ngoài và người được giao", () => {
    const external = job({
      user_id: "staff",
      assignee_id: null,
      assignee_name: "Thợ mẫu",
    });
    expect(list([external])[0].group).toBe("outside");
    expect(list([job({ user_id: "staff" })])[0].group).toBe("mine");
    expect(list([job()])[0].group).toBe("received");
  });
  it("phiếu xong sau nửa đêm Việt Nam vào kỳ mới đúng một lần, không xét ngày tạo", () => {
    const cross = job({
      status: "COMPLETED",
      deadline: "2026-12-31T16:59:59Z",
      completion_time: "2026-12-31T17:00:00Z",
    });
    expect(monthBounds("2026-12")[1]).toEqual(monthBounds("2027-01")[0]);
    expect(Date.parse(monthBounds("2027-01")[0])).toEqual(
      Date.parse(cross.completion_time!),
    );
    expect(list([cross]).map((r) => r.key)).toEqual([cross.id]);
    expect(
      list([{ ...cross, completion_time: "2026-12-31T16:59:59Z" }]),
    ).toHaveLength(0);
    expect(list([{ ...cross, deadline: cross.completion_time }])).toHaveLength(
      1,
    );
  });
  it("cảnh báo trường hợp thiếu người hoặc loại việc không có mức thưởng", () => {
    const row = {
      ...job(),
      completion_time: "2026-12-31T17:00Z",
      exclude_from_salary: false,
      job_types: {
        is_repair: false,
        is_contract: false,
        counts_for_salary: true,
        bonus_amount: 0,
      },
    };
    expect(reviewTicket(row).carried).toBe(true);
    expect(reviewTicket(row).flags).toHaveLength(1);
    expect(
      reviewTicket({
        ...row,
        assignee_id: null,
        job_types: { ...row.job_types, bonus_amount: 1 },
      }).flags,
    ).toEqual(["Chưa gắn tài khoản"]);
    expect(
      reviewTicket({ ...row, job_types: { ...row.job_types, is_repair: true } })
        .flags,
    ).toEqual([]);
  });
});
