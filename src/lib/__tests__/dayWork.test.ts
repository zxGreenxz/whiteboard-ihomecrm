import { describe, expect, it } from "vitest";
import {
  workRows,
  canFinish,
  canReopen,
  isOverdue,
  splitDayResults,
  vnMinuteAt,
  reminderAt,
  type WorkDay,
  type Item,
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
  it("hai lần cập nhật trong cùng phút nhắc dùng chung mốc, không đánh rơi mốc sau", () => {
    const rule = { freq: "daily" as const, step: 1, slot: 1, first_min: 480, gap: 10, times: 2 };
    const times = ["07:59:59", "08:00:13", "08:00:43", "08:01:00", "08:10:11"];
    const marks = times.map((t) => reminderAt(rule, vnMinuteAt(new Date(day + "T" + t + "+07:00"))));
    expect(marks).toEqual([null, 480, 480, null, 490]);
    expect(new Set(marks.filter((minute) => minute !== null)).size).toBe(2);
  });
  it("so hạn theo giờ Việt Nam trên cả hai tab, giữ nguyên giây và mốc cuối ngày", () => {
    const at = (t: string) => vnMinuteAt(new Date(day + "T" + t + "+07:00"));
    for (const exchange of [true, false]) {
      const row = list([job({deadline: day + "T10:00:00Z"})], exchange)[0];
      expect(row.detail).toContain("17:00");
      expect(isOverdue(row, day, at("17:00:00"))).toBe(false);
      expect(isOverdue(row, day, at("17:00:01"))).toBe(true);
      expect(isOverdue(list([job()], exchange)[0], day, 1439)).toBe(false);
      const end = list([job({deadline:day+"T16:59:59.999Z"})],exchange)[0];
      expect(isOverdue(end,day,at("23:59:59"))).toBe(false);
    }
  });
  it.each(["2026-12-31","2027-01-02"])("xong khác ngày hẹn %s chỉ tính một lần, giữ liên kết phiếu", due => {
    const t = job({status:"COMPLETED",deadline:due+"T03:00Z",completion_time:day+"T02:00Z"});
    const view = (d:string) => splitDayResults(workRows(undefined,[t],"staff",d,day,false),d);
    expect(view(due).current).toHaveLength(0);
    expect(view(due).references[0].ticket).toBe(t);
    expect(view(day).current).toHaveLength(1);
    expect(view(day).references).toEqual([]);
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

describe("Hai trạng thái giao nhận", () => {
  const schedule = (state: Item["state"], date = day): WorkDay => ({
    today: day,
    who: "staff",
    owner: false,
    contacts: [],
    members: [],
    confirmed: null,
    summary: null,
    rules: [
      {
        id: "plan",
        author: "owner",
        assignee: "staff",
        title: "Kiểm tra",
        starts: date,
        freq: "once",
        contact: null,
        urgent: false,
        first_min: 480,
        slot: 1,
        times: 1,
        gap: 10,
        step: 1,
        revision: 0,
        paused_from: null,
        stopped_from: null,
      },
    ],
    items: [
      {
        id: "plan",
        day: date,
        state,
        seq: 2,
        happened: date + "T10:00:00+07:00",
        note: "Ghi chú",
      },
    ],
  });
  it.each(["reported", "approved", "done"] as const)(
    "kết quả %s đã xử lý ở cả hai vai",
    (state) => {
      for (const who of ["owner", "staff"]) {
        const rows = workRows(
          schedule(state),
          [],
          who,
          day,
          day,
          who === "owner",
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].finished).toBe(true);
        expect(isOverdue(rows[0], day, 1100)).toBe(false);
      }
    },
  );
  it.each(["open", "blocked", "redo"] as const)(
    "%s ở Đang làm dù quá giờ",
    (state) => {
      const rows = workRows(schedule(state), [], "staff", day, day, false);
      expect(rows).toHaveLength(1);
      expect(rows[0].finished).toBe(false);
      expect(isOverdue(rows[0], day, 1100)).toBe(true);
    },
  );
  it("chỉ người nhận chốt và chỉ người giao trả lại, cả khi xem lịch của người khác", () => {
    const row = (state: Item["state"], date = day) =>
      workRows(schedule(state, date), [], "staff", date, day, false)[0];
    expect(canFinish(row("open"), "staff", day)).toBe(true);
    expect(canFinish(row("open", "2027-01-02"), "staff", day)).toBe(false);
    expect(canFinish(row("redo"), "owner", day)).toBe(false);
    expect(canReopen(row("reported"), "owner", true)).toBe(true);
    expect(canReopen(row("approved"), "owner", true)).toBe(true);
    expect(canReopen(row("reported"), "staff", true)).toBe(false);
    expect(canReopen(row("reported"), "other", true)).toBe(false);
  });
  it("phiếu qua tháng có yêu cầu làm lại vẫn hiện đúng một mã ở cả hai vai", () => {
    const completed = "2026-12-29T16:59:59.123Z";
    const original = job({ status: "COMPLETED", completion_time: completed });
    const issue = {
      state: "redo" as const,
      actor: "owner",
      note: "Xem lại",
      files: [],
      happened: day + "T01:00:00Z",
    };
    const log = {
      id: original.id,
      completed,
      author: "owner",
      assignee: "staff",
      seq: 4,
      history: [issue],
    };
    const data = {
      ...schedule("reported"),
      rules: [],
      items: [],
      followups: [log],
    };
    for (const who of ["staff", "owner"]) {
      const rows = () =>
        workRows(data, [original], who, day, day, who === "owner");
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({
        key: "1",
        finished: false,
        item: { state: "redo", note: "Xem lại" },
      });
      expect(canFinish(rows()[0], who, day)).toBe(who === "staff");
      const closed = {
        ...log,
        history: [
          {
            ...issue,
            state: "reported" as const,
            actor: "staff",
            note: "Đã sửa",
          },
          issue,
        ],
      };
      const finished = workRows(
        { ...data, followups: [closed] },
        [original],
        who,
        day,
        day,
        who === "owner",
      );
      expect(finished).toHaveLength(1);
      expect(finished[0].finished).toBe(true);
      expect(canReopen(finished[0], who, true)).toBe(who === "owner");
      expect(
        workRows(
          { ...data, followups: [{ ...log, assignee: "other" }] },
          [original],
          who,
          day,
          day,
          who === "owner",
        ),
      ).toHaveLength(0);
    }
    expect(original.completion_time).toBe(completed);
  });
  it("kết quả cũ không còn trong việc tồn, giữ đúng ngày hẹn và ngày báo", () => {
    const prev = "2026-12-31";
    const data = schedule("reported", prev);
    expect(workRows(data, [], "staff", day, day, false)).toHaveLength(0);
    expect(workRows(data, [], "staff", prev, day, false)).toHaveLength(1);
    data.items[0].happened = "2026-12-31T17:15:00Z";
    expect(workRows(data, [], "staff", day, day, false)).toHaveLength(1);
    const original = workRows(data, [], "staff", prev, day, false);
    expect(splitDayResults(original,prev).current).toHaveLength(0);
    expect(splitDayResults(original,prev).references).toHaveLength(1);
  });
});
