// Việc đang giữ chờ chủ quyết (migration 20261218103101 — owner_review_queue_v1 / owner_handle_held_job_v1).
//
// Máy giữ việc ở hai trường hợp:
//   LEAVE       — người nhận nghỉ phép đúng ngày hạn. Không đổi người nhận, không đổi hạn; việc không hiện ở Hôm nay
//                 của người nghỉ mà nằm ở hộp chờ quyết của chủ.
//   UNASSIGNED  — việc kiểm tra nhà của toà chưa có người phụ trách.
// Chủ bấm: Tôi xử lý (TAKE) · Hoãn lại cho người nghỉ (DEFER_TO_STAFF, chỉ LEAVE) · Đóng (CLOSE, bắt ghi lý do).
import { z } from "zod";
import { actionErrorMessage } from "@/lib/actionFeedback";
import { dayTitle, shortDate } from "@/lib/staffDay";

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const heldJobSchema = z.object({
  job_id: uuid,
  code: z.string(),
  title: z.string().nullable(),
  held_reason: z.string(),
  held_at: z.string().nullable(),
  deadline: z.string().nullable(),
  original_deadline: z.string().nullable(),
  updated_at: z.string(),
  priority: z.string().nullable(),
  source_kind: z.string().nullable(),
  source_type: z.string().nullable(),
  assignee_id: uuid.nullable(),
  assignee_name: z.string().nullable(),
  building_id: uuid.nullable(),
  building_name: z.string().nullable(),
  room_name: z.string().nullable(),
  job_type_name: z.string().nullable(),
  system_key: z.string().nullable(),
  leave_day: day.nullable(),
  return_day: day.nullable(),
});
export type HeldJob = z.infer<typeof heldJobSchema>;

/** Kiểu trả về mở rộng được: đợt sau thêm khoá mới (lý do dời AI chưa rõ, khoảng trống…) — khoá lạ được bỏ qua. */
export const ownerReviewQueueSchema = z.object({
  organization_id: uuid,
  version: z.number().int().positive(),
  today: day,
  held_jobs: z.array(heldJobSchema),
});
export type OwnerReviewQueue = z.infer<typeof ownerReviewQueueSchema>;

export const heldJobResultSchema = z.object({
  job_id: uuid,
  action: z.enum(["TAKE", "DEFER_TO_STAFF", "CLOSE"]),
  status: z.string(),
  assignee_id: uuid.nullable(),
  deadline: z.string().nullable(),
  updated_at: z.string(),
  return_day: day.nullable(),
});
export type HeldJobAction = z.infer<typeof heldJobResultSchema>["action"];

export type HeldGroup = {
  /** id người nghỉ, hoặc "unassigned". */
  key: string;
  kind: "LEAVE" | "UNASSIGNED";
  name: string;
  leaveDays: string[];
  returnDay: string | null;
  urgent: number;
  jobs: HeldJob[];
};

export const UNASSIGNED_KEY = "unassigned";

/** Màn việc đang giữ; `key` = id người nghỉ hoặc "unassigned" để chỉ xem một nhóm. */
export function heldPageLink(key?: string) {
  return "/my-day/nghi-phep" + (key ? "?nguoi=" + encodeURIComponent(key) : "");
}

export function isUrgent(job: Pick<HeldJob, "priority">) {
  return job.priority === "URGENT";
}

export function isAutoInspection(job: Pick<HeldJob, "source_kind" | "system_key">) {
  return job.source_kind === "SYSTEM" && job.system_key === "kiem_tra_nha";
}

/** Nhóm theo người nghỉ (tên A→Z), nhóm «chưa có người phụ trách» cuối. Lý do giữ lạ (đợt sau) gộp vào nhóm cuối. */
export function groupHeldJobs(jobs: readonly HeldJob[]): HeldGroup[] {
  const map = new Map<string, HeldGroup>();
  for (const job of jobs) {
    const leave = job.held_reason === "LEAVE" && job.assignee_id !== null;
    const key = leave ? job.assignee_id! : UNASSIGNED_KEY;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        kind: leave ? "LEAVE" : "UNASSIGNED",
        name: leave ? job.assignee_name?.trim() || "Người nghỉ phép" : "Chưa có người phụ trách",
        leaveDays: [],
        returnDay: null,
        urgent: 0,
        jobs: [],
      };
      map.set(key, group);
    }
    group.jobs.push(job);
    if (isUrgent(job)) group.urgent += 1;
    if (job.leave_day && !group.leaveDays.includes(job.leave_day)) group.leaveDays.push(job.leave_day);
    if (job.return_day && (!group.returnDay || job.return_day > group.returnDay)) group.returnDay = job.return_day;
  }
  for (const group of map.values()) group.leaveDays.sort();
  return [...map.values()].sort((a, b) =>
    a.kind !== b.kind ? (a.kind === "LEAVE" ? -1 : 1) : a.name.localeCompare(b.name, "vi"),
  );
}

/** «Thứ Năm 11/03». */
export function weekdayDate(key: string) {
  return dayTitle(key).replace(",", "");
}

/** Dòng tóm tắt một nhóm cho khối «Cần bạn xem». */
export function heldGroupLine(group: HeldGroup) {
  const n = group.jobs.length;
  if (group.kind === "LEAVE") {
    return {
      title: `${n} việc phát sinh khi ${group.name} nghỉ phép`,
      sub: [group.urgent ? `${group.urgent} việc gấp` : null, "đang tạm hoãn"].filter(Boolean).join(" · "),
    };
  }
  return {
    title: `${n} việc chưa có người nhận`,
    sub: "Toà chưa có người phụ trách · chờ bạn xử lý",
  };
}

export function heldJobSub(job: HeldJob, today: string) {
  const place = [job.building_name, job.room_name ? "P." + job.room_name.replace(/^P\.?\s*/i, "") : null]
    .filter(Boolean)
    .join(" · ");
  const due = job.leave_day ? (job.leave_day === today ? "hạn hôm nay" : "hạn " + shortDate(job.leave_day)) : null;
  const kind = isAutoInspection(job) ? "đến nhịp kiểm tra" : job.job_type_name;
  return [place || null, kind, due].filter(Boolean).join(" · ");
}

export function heldJobErrorMessage(error: unknown, fallback: string): string {
  const e = error as { code?: string; hint?: string } | null;
  if (e?.code === "PT409") return "Việc này vừa được xử lý ở nơi khác. Đã tải lại danh sách.";
  if (e?.code === "42501") return "Chỉ chủ công ty xử lý được việc đang giữ.";
  if (e?.code === "22023") {
    if (e.hint === "held_job_note_required") return "Ghi lý do trước khi đóng việc.";
    if (e.hint === "held_job_note_too_long") return "Lý do dài quá 500 ký tự.";
    if (e.hint === "held_job_not_leave") return "Chỉ hoãn lại được việc của người đang nghỉ phép.";
    if (e.hint === "held_job_no_return_day") return "Chưa tìm được ngày người này đi làm lại. Chọn Tôi xử lý hoặc Đóng.";
  }
  return actionErrorMessage(error, fallback);
}
