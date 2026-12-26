import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
const str = z.string(),
  num = z.number(),
  bool = z.boolean(),
  nullable = str.nullable();
const load = z.object({
  start: num,
  end: num,
  open: num,
  minutes: num,
  quick: num,
  done: num,
  stops: num,
  delayed: num,
  gap: num,
  previous: z.object({ done: num, jobs: num, abandoned: num }).nullable(),
});
const option = z.object({ id: str, name: str });
export const workBook = z.object({
  owner: bool,
  day: str,
  person: str,
  load,
  people: z.array(option.extend({ boss: bool, load })),
  enabled: bool,
  buildings: z.array(option),
  rules: z.array(
    z.object({
      first_day: str,
      rev: num,
      mode: str,
      people: z.array(str),
      threshold: num,
      starts: num,
      ends: num,
      standards: z.record(str, num),
    }),
  ),
  evening: z.object({ checked: bool.nullable(), answer: nullable, buildings: z.array(str) }).nullable(),
  route: z.object({ stops: z.array(str), reason: str }).nullable(),
  blocks: z.array(
    z.object({
      m: num,
      span: num,
      kind: str,
      proof: z.array(str).nullable(),
      explanation: nullable,
      detail: nullable,
    }),
  ),
  week_locked: bool.optional(),
  pending_gaps: z.array(z.object({ person: str, day: str, minute: num, minutes: num })).optional(),
  gaps: z.array(
    z.object({
      minute: num,
      minutes: num,
      choice: nullable,
      note: nullable,
      building: nullable,
      accepted: bool.nullable(),
    }),
  ),
  scores: z.array(
    z.object({
      day: str,
      mode: str,
      jobs: num,
      done: num,
      postponed: num,
      abandoned: num,
      factor: num,
      score_time: str,
      gap: num,
      private_minutes: num,
      minutes: num,
      evening_pending: bool,
      appeal: nullable,
      reply: nullable,
      forgiven: bool.nullable(),
      locked: bool,
    }),
  ),
  pay: z
    .object({
      preview: z.object({ amount: num.nullable(), equivalent: num }),
      current: z.object({ attend_amount: num.nullable() }).nullish(),
      live: bool,
    })
    .nullable(),
  calendar: z.array(z.object({
    id: str, title: str, deadline: nullable, result: nullable, returned: bool,
  })).optional(),
  tasks: z.array(
    z.object({
      id: str,
      building: nullable,
      room: nullable,
      title: str,
      deadline: nullable,
      source: nullable,
      reference: nullable,
      end: nullable,
      updated: nullable,
      site: nullable,
      result: nullable,
      onsite: bool,
      stage: nullable,
    }),
  ),
  crews: z.array(option.extend({ expires: nullable })),
  photos: z.array(z.object({ name: str, note: nullable, action: str, title: str, date: str })),
  exits: z.array(z.object({ id: str, version: num, title: nullable, day: nullable })),
});
export type Book = z.infer<typeof workBook>;
export type WorkTask = Book["tasks"][number];
export const settings = z.object({
  can_edit: bool,
  version: num,
  settings: z.object({
    flags: z.record(str, bool),
    decor_mode: nullable,
    decor_user_id: nullable,
    decor_capacity_per_person_day: num,
  }),
});
type Input = Record<string, unknown>;
type DB = {
  rpc: (name: string, args: Input) => Promise<{ data: unknown; error: { code?: string } | null }>;
};
const db = supabase as unknown as DB;
export async function crewAction(
  token: string,
  action: "list" | "upcoming" | "issue" | "finish",
  job?: string,
  path?: string,
  note?: string,
) {
  const { data, error } = await db.rpc("crew_work_v1", {
    p_token: token,
    p_action: action,
    p_job: job,
    p_path: path,
    p_note: note,
  });
  if (error) throw Error("Chưa xác nhận được link và phòng");
  return data;
}
const actions = {
  work_book_v1: (args: Input) => db.rpc("work_book_v1", args),
  work_record_v1: (args: Input) => db.rpc("work_record_v1", args),
  crew_link_v1: (args: Input) => db.rpc("crew_link_v1", args),
  cancel_contract_exit_case_v1: (args: Input) => db.rpc("cancel_contract_exit_case_v1", args),
  decide_turnover_clean_v1: (args: Input) => db.rpc("decide_turnover_clean_v1", args),
  get_org_work_settings_v1: (args: Input) => db.rpc("get_org_work_settings_v1", args),
  set_org_work_settings_v1: (args: Input) => db.rpc("set_org_work_settings_v1", args),
};
export async function workRPC(name: keyof typeof actions, args: Input) {
  const { data, error } = await actions[name](args);
  if (error)
    throw Error(
      error.code === "PT409"
        ? "Dữ liệu đã đổi, đã chốt hoặc còn mục chờ duyệt. Hãy tải lại."
        : "Chưa thực hiện được. Kiểm tra quyền, thời hạn và thông tin đã chọn.",
    );
  return data;
}
export const vnToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
export const dateLabel = (s: string) => s.slice(0, 10).split("-").reverse().join("/");
export const timeLabel = (m: number) =>
  String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
export const timeLeft = (minutes: number, shift?: { start: number; end: number }) => {
  const capacity = shift ? shift.end - shift.start - 90 : 390;
  return minutes > capacity
    ? "Vượt " + (minutes - capacity) + " phút"
    : "Còn " + (capacity - minutes) + " phút";
};
export const flagLabels: Record<string, string> = {
  autogen: "Tự sinh việc",
  inspection_jobs: "Kiểm tra nhà",
  morning_digest: "Báo việc đầu ngày",
  morning_merge: "Gộp việc và nhắc hạn vào một tin sáng",
  morning_merge_push: "Đẩy tin sáng đã gộp về điện thoại",
  leave_auto_return: "Trả việc sau nghỉ phép",
  postpone: "Dời việc có lý do",
  renewal_ask: "Nhắc khách gia hạn",
  overdue_close: "Chốt hợp đồng quá hạn",
  turnover: "Trả phòng và vệ sinh",
  cleaning_portal: "Link cho đội vệ sinh",
  decor: "Decor sau vệ sinh",
  decor_backlog: "Decor phòng trống tồn",
  sale_info: "Báo sale cập nhật phòng",
  ai_review: "AI đọc lý do dời",
  collection: "Thu tiền",
  repair: "Sửa chữa",
  arrival: "Nhận phòng",
  deposit: "Đặt cọc",
  reservation: "Giữ chỗ",
  network: "Mạng",
  meter: "Chốt chỉ số",
  residence: "Cư trú",
};
export const toggle = (ids: string[], id: string) =>
  ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id];
export const selections = (items: WorkTask[], day = vnToday()) =>
  Array.from(
    new Set(items.filter((t) => t.onsite && !t.result &&
      (!t.deadline || Date.parse(t.deadline) < Date.parse(day + "T00:00:00+07:00") + 86400000)
    ).flatMap((t) => (t.site ? [t.site] : []))),
  );
export function moveStop(ids: string[], index: number, delta: number) {
  const next = index + delta;
  if (index < 0 || index >= ids.length || next < 0 || next >= ids.length) return ids;
  const copy = [...ids];
  [copy[index], copy[next]] = [ids[next], ids[index]];
  return copy;
}
