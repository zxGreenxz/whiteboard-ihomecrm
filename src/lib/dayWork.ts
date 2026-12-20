import { z } from "zod";
import { shortDate, vnDateOf, vnTime } from "@/lib/staffDay";
import type { JobWithRelations } from "@/types/jobs";

const rule = z.object({
  id: z.string(),
  author: z.string(),
  assignee: z.string(),
  title: z.string(),
  contact: z.string().nullable(),
  starts: z.string(),
  freq: z.enum(["once", "daily", "weekly", "monthly"]),
  urgent: z.boolean(),
  step: z.number(),
  slot: z.number(),
  first_min: z.number(),
  times: z.number(),
  gap: z.number(),
  revision: z.number(),
  paused_from: z.string().nullable(),
  stopped_from: z.string().nullable(),
});
const event = z.object({
  state: z.enum([
    "reported",
    "approved",
    "done",
    "redo",
    "blocked",
    "cancelled",
    "review",
  ]),
  actor: z.string(),
  note: z.string(),
  happened: z.string(),
  files: z.array(z.string()),
});
export type WorkEvent = z.infer<typeof event>;
const followup = z.object({
  id: z.string().uuid(),
  author: z.string(),
  assignee: z.string(),
  completed: z.string(),
  seq: z.number(),
  history: z.array(event),
});
const item = z.object({
  history: z.array(event).optional(),
  id: z.string(),
  day: z.string(),
  seq: z.number().nullable(),
  note: z.string().nullable(),
  happened: z.string().nullable(),
  state: z.enum([
    "open",
    "reported",
    "approved",
    "done",
    "redo",
    "blocked",
    "cancelled",
  ]),
});
export const dayResult = z.object({
  today: z.string(),
  who: z.string(),
  owner: z.boolean(),
  confirmed: z.string().nullable(),
  workday: z.boolean().optional(),
  plan_required: z.boolean().optional(),
  pending_today: z.boolean().optional(),
  summary: z.string().nullable(),
  full_notes: z.array(z.object({ building: z.string(), note: z.string() })).optional(),
  contacts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      phone: z.string(),
      trade: z.string(),
    }),
  ),
  members: z.array(z.object({ id: z.string(), name: z.string() })),
  rules: z.array(rule),
  items: z.array(item),
  followups: z.array(followup).optional(),
});
export type WorkDay = z.infer<typeof dayResult>;
export type Rule = z.infer<typeof rule>;
export type Item = z.infer<typeof item>;
export type Schedule = Pick<
  Rule,
  "freq" | "step" | "slot" | "first_min" | "times" | "gap"
>;
export type Ticket = JobWithRelations & {
  user_id: string;
  updated_at?: string;
  source_kind?: string | null;
  postpone_count?: number | null;
  sys_type?: { system_key: string | null } | null;
};
export type Change =
  | ({
      op: "create" | "replace";
      id?: string;
      revision?: number;
      title: string;
      date: string;
      urgent: boolean;
      contact: string | null;
      targets: string[];
    } & Schedule)
  | { op: "pause" | "stop" | "resume"; id: string; revision: number }
  | {
      op: "done" | "reported" | "cancelled" | "blocked" | "redo" | "review";
      files?: string[];
      job_id?: string;
      assignee?: string;
      author?: string;
      completed?: string;
      id: string;
      date: string;
      seq: number | null;
      note: string;
    }
  | { op: "contact"; name: string; phone: string; trade: string }
  | { op: "full_note"; date: string; building: string; last_full: string | null; note: string }
  | { op: "confirm"; date: string; note: string };

export const clockText = (m: number) =>
  [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, "0")).join(":");
export const minuteOf = (t: string) =>
  Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const reminders = (s: Schedule) =>
  Array.from({ length: s.times }, (_, i) => s.first_min + i * s.gap);
// Hạn việc so đến giây. Nhắc lịch chỉ phát một lần trong từng phút đã đặt.
export function reminderAt(rule: Schedule, currentMinute: number) {
  const minute = Math.floor(currentMinute);
  return reminders(rule).includes(minute) ? minute : null;
}
export const weekday = (day: string) =>
  new Date(day + "T12:00Z").getUTCDay() || 7;
export const weekdays = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
export function pattern(s: Schedule) {
  if (s.freq === "once") return "Một lần";
  if (s.freq === "daily")
    return s.step === 1 ? "Hằng ngày" : `Mỗi ${s.step} ngày`;
  if (s.freq === "weekly")
    return (
      weekdays[s.slot - 1] +
      (s.step === 1 ? " hằng tuần" : ` · mỗi ${s.step} tuần`)
    );
  return `Ngày ${s.slot} hằng tháng`;
}

export const labels = {
  mine: "Cần làm",
  received: "Được giao",
  outside: "Giao ngoài",
  sent: "Tôi đã giao",
} as const;
export const states = {
  open: "Đang làm",
  reported: "Đã xử lý",
  approved: "Đã xử lý",
  done: "Đã xử lý",
  redo: "Đang làm",
  blocked: "Đang làm",
  cancelled: "Đã hủy",
};
export type Group = keyof typeof labels;
export type WorkRow = {
  key: string;
  group: Group;
  title: string;
  detail: string;
  day: string;
  time: number;
  urgent: boolean;
  finished: boolean;
  // Chỉ dẫn về kết quả của ngày khác, không cộng vào sản lượng hôm đang xem.
  resultDay?: string;
  item?: Item;
  rule?: Rule;
  ticket?: Ticket;
};

export function canFinish(row: WorkRow, me: string, today: string, todayList = false) {
  if (todayList && row.ticket) {
    return !row.finished && row.ticket.assignee_id === me && !row.item &&
      row.ticket.sys_type?.system_key !== "kiem_tra_nha";
  }
  if (row.finished || row.group !== "received") return false;
  if (row.ticket) return row.ticket.assignee_id === me;
  return row.rule?.assignee === me && row.day <= today;
}
export function canReopen(row: WorkRow, me: string, owner: boolean) {
  if (row.item?.state !== "reported" && row.item?.state !== "approved")
    return false;
  if (row.ticket)
    return (
      row.ticket.user_id === me &&
      !!row.ticket.assignee_id &&
      row.ticket.assignee_id !== me
    );
  return owner && row.rule?.author === me && row.rule.assignee !== me;
}
function ticketItem(
  j: Ticket,
  log: z.infer<typeof followup> | undefined,
): Item | undefined {
  if (
    j.status !== "COMPLETED" ||
    !j.completion_time ||
    !j.assignee_id ||
    j.assignee_id === j.user_id
  )
    return;
  const valid =
    log &&
    log.author === j.user_id &&
    log.assignee === j.assignee_id &&
    Date.parse(log.completed) === Date.parse(j.completion_time);
  const history = valid ? log.history : [];
  const last = history.find((e) => e.state !== "review");
  return {
    id: j.id,
    day: vnDateOf(j.completion_time),
    seq: valid ? log.seq : null,
    history,
    state:
      last?.state === "redo" || last?.state === "blocked"
        ? last.state
        : "reported",
    note: last?.note ?? j.completion_description,
    happened: last?.happened ?? j.completion_time,
  };
}

export function vnMinuteAt(now: Date) {
  return minuteOf(vnTime(now.toISOString())) + now.getSeconds() / 60 + now.getMilliseconds() / 60000;
}

export function isOverdue(r: WorkRow, today: string, minute: number) {
  return (
    !r.finished &&
    (!r.ticket || !!r.ticket.deadline) &&
    (r.day < today || (r.day === today && r.time < minute))
  );
}
export function workRows(
  data: WorkDay | undefined,
  jobs: Ticket[],
  who: string,
  date: string,
  today: string,
  exchange: boolean,
) {
  const rows: WorkRow[] = [];
  const rules = new Map(data?.rules.map((r) => [r.id, r]));
  const name = (id: string) => data?.members.find((m) => m.id === id)?.name;
  for (const i of data?.items ?? []) {
    const r = rules.get(i.id);
    if (!r) throw new Error("Thiếu lịch gốc");
    // API cũ có thể trả cả kết quả đã báo từ các ngày trước như việc tồn.
    if (
      i.state === "reported" &&
      i.day !== date &&
      i.happened &&
      vnDateOf(i.happened) !== date
    )
      continue;
    const contact = data?.contacts.find((c) => c.id === r.contact);
    const group =
      r.assignee !== who
        ? "sent"
        : r.author !== who
          ? "received"
          : r.contact
            ? "outside"
            : "mine";
    if (exchange ? group === "mine" : group === "sent") continue;
    const detail = [
      group === "sent"
        ? name(r.assignee)
        : group === "received"
          ? "Chủ giao"
          : "",
      contact?.name,
      r.freq !== "once" ? pattern(r) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    rows.push({
      key: r.id + i.day,
      resultDay: i.happened && ["reported", "approved", "done"].includes(i.state)
        ? vnDateOf(i.happened) : undefined,
      group,
      title: r.title,
      detail,
      day: i.day,
      time: r.first_min,
      urgent: r.urgent,
      finished: ["reported", "approved", "done", "cancelled"].includes(i.state),
      rule: r,
      item: i,
    });
  }
  const logs = new Map(data?.followups?.map((log) => [log.id, log]));
  for (const j of jobs) {
    const own = j.user_id === who;
    if (!own && j.assignee_id !== who) continue;
    const group: Group = !own
      ? "received"
      : j.assignee_id && j.assignee_id !== who
        ? "sent"
        : !j.assignee_id && j.assignee_name
          ? "outside"
          : "mine";
    if (exchange ? group === "mine" : group === "sent") continue;
    const due = j.deadline ? vnDateOf(j.deadline) : null;
    const time = j.deadline ? vnMinuteAt(new Date(j.deadline)) : 1439;
    const item = ticketItem(j, logs.get(j.id));
    const finished = item
      ? item.state === "reported"
      : j.status === "COMPLETED";
    const completed = j.completion_time ? vnDateOf(j.completion_time) : null;
    if (
      due !== date &&
      completed !== date &&
      !(
        item?.happened &&
        item.state === "reported" &&
        vnDateOf(item.happened) === date
      ) &&
      !(item && !finished && date === today) &&
      !(date === today && !finished && (exchange || !due || due < today))
    )
      continue;
    const detail = [
      j.code,
      j.buildings?.name,
      j.rooms?.name,
      j.profiles?.full_name ||
        j.assignee_name ||
        (group === "sent" && j.assignee_id ? name(j.assignee_id) : ""),
      due && j.deadline ? "Hạn " + shortDate(due) + " · " + vnTime(j.deadline) : "Chưa hẹn",
    ]
      .filter(Boolean)
      .join(" · ");
    rows.push({
      key: j.id,
      group,
      title: j.title,
      detail,
      day: due ?? date,
      time,
      resultDay: finished ? (item?.happened ? vnDateOf(item.happened) : completed ?? undefined) : undefined,
      urgent: j.priority === "URGENT",
      finished,
      ticket: j,
      item,
    });
  }
  return rows.sort(
    (a, b) =>
      Number(a.finished) - Number(b.finished) ||
      a.day.localeCompare(b.day) ||
      Number(b.urgent) - Number(a.urgent) ||
      a.time - b.time,
  );
}

export function splitDayResults(rows: WorkRow[], date: string) {
  const current: WorkRow[] = [], references: WorkRow[] = [];
  for (const row of rows) {
    if (row.finished && row.resultDay && row.resultDay !== date) references.push(row);
    else current.push(row);
  }
  return { current, references };
}

export const monthTicket = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  created_at: z.string(),
  completion_time: z.string(),
  assignee_id: z.string().nullable(),
  exclude_from_salary: z.boolean(),
  job_types: z
    .object({
      is_repair: z.boolean(),
      counts_for_salary: z.boolean(),
      bonus_amount: z.number(),
      is_contract: z.boolean(),
    })
    .nullable(),
});
export type MonthTicket = z.infer<typeof monthTicket>;
export function monthBounds(month: string) {
  if (!/^\d{4}-(0[1-9]|1[012])$/.test(month))
    throw new RangeError("Tháng không hợp lệ");
  const next = new Date(month + "-01T12:00:00Z");
  next.setUTCMonth(next.getUTCMonth() + 1);
  return [
    month + "-01T00:00:00+07:00",
    next.toISOString().slice(0, 10) + "T00:00:00+07:00",
  ];
}
export function reviewTicket(job: MonthTicket) {
  const flags: string[] = [];
  const kind = job.job_types;
  if (!job.assignee_id) flags.push("Chưa gắn tài khoản");
  if (job.exclude_from_salary) flags.push("Đã loại khỏi lương");
  if (!kind) flags.push("Chưa rõ loại việc");
  else if (!kind.counts_for_salary) flags.push("Loại không tính lương");
  else if (!kind.is_repair && kind.bonus_amount <= 0)
    flags.push("Không phải sửa chữa, chưa có mức thưởng");
  else if (kind.is_contract) flags.push("Đối chiếu giờ hợp đồng");
  return {
    flags,
    carried:
      vnDateOf(job.created_at).slice(0, 7) !==
      vnDateOf(job.completion_time).slice(0, 7),
  };
}
