// Luật việc Hôm nay đợt 2a, phần màn hình (máy chủ: migration 20261218120141 Xong qua máy chủ, 20261218120143 Dời việc).
//
// Một công tắc `flags.postpone` (org_work_settings, đọc qua get_org_work_settings_v1) bật cả Xong theo ảnh lẫn Dời.
// Màn hình chỉ đổi khi công tắc BẬT và máy chủ đã có phần đợt 2a (bảng job_photos, cột job_deadline_changes.owner_note).
// Thiếu bất kỳ thứ gì ⇒ coi như TẮT: màn hình và hành vi y như trước đợt 2a, không gọi hàm chưa có.
import { z } from "zod";
import { actionErrorMessage } from "@/lib/actionFeedback";
import { jobRuleReason } from "@/lib/friendlyError";
import { addDays, dayTitle, shortDate, vnDateOf } from "@/lib/staffDay";

export type WorkSwitches = {
  /** Xong theo ảnh + Dời việc + chủ duyệt lý do dời + chủ giao việc vào thẳng Hôm nay. */
  postpone: boolean;
  postponeMax: number;
  windowDays: number;
};
export const SWITCHES_OFF: WorkSwitches = { postpone: false, postponeMax: 3, windowDays: 5 };

const settingsSchema = z.object({
  organization_id: z.string(),
  settings: z.object({
    flags: z.object({ postpone: z.boolean().optional() }).passthrough().nullish(),
    postpone_max: z.number().int().positive().optional(),
    postpone_window_days: z.number().int().positive().optional(),
  }).passthrough(),
}).passthrough();

/** Đọc công tắc từ kết quả get_org_work_settings_v1; dữ liệu lạ hoặc sai công ty ⇒ TẮT. */
export function switchesFrom(data: unknown, org: string): WorkSwitches {
  const parsed = settingsSchema.safeParse(data);
  if (!parsed.success || parsed.data.organization_id !== org) return SWITCHES_OFF;
  const s = parsed.data.settings;
  return {
    postpone: s.flags?.postpone === true,
    postponeMax: s.postpone_max ?? SWITCHES_OFF.postponeMax,
    windowDays: s.postpone_window_days ?? SWITCHES_OFF.windowDays,
  };
}

const MISSING_CODES = ["PGRST202", "PGRST200", "PGRST204", "PGRST205", "42883", "42703", "42P01"];
/** Câu cho người dùng: luật việc (HINT job_rule:*) và PT409 hiện nguyên câu máy chủ viết sẵn; lỗi khác dùng câu chung. */
export function serverRuleMessage(error: unknown, fallback: string): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (jobRuleReason(error) || String(e?.code ?? "") === "PT409") return String(e?.message ?? "") || fallback;
  return actionErrorMessage(error, fallback);
}

/** Máy chủ chưa có hàm / bảng / cột (migration chưa áp). */
export function isMissingServer(error: unknown): boolean {
  const e = error as { code?: unknown; status?: unknown } | null;
  return MISSING_CODES.includes(String(e?.code ?? "")) || Number(e?.status ?? 0) === 404;
}

// --- Dữ liệu một việc cho luật Xong / Dời ------------------------------------
const stepSchema = z.object({ key: z.string(), label: z.string(), photos_min: z.number().nonnegative() });
export type JobStep = z.infer<typeof stepSchema>;

export const jobFactsSchema = z.object({
  id: z.string(),
  status: z.string().nullable(),
  updated_at: z.string(),
  priority: z.string().nullable(),
  deadline: z.string().nullable(),
  postpone_count: z.number().int().nonnegative().nullable(),
  source_kind: z.string().nullable(),
  assignee_id: z.string().nullable(),
  building_id: z.string().nullable().optional(),
  job_type: z
    .object({
      system_key: z.string().nullable(),
      steps: z.array(stepSchema).nullable(),
      photo_required: z.boolean().nullable(),
      /** false: việc làm từ xa, không cần tới toà. null: loại cũ chưa khai. */
      on_site: z.boolean().nullable().optional(),
    })
    .nullable(),
  pending: z.array(z.object({ id: z.string(), status: z.string() })).nullable().optional(),
});
export type JobFacts = z.infer<typeof jobFactsSchema>;

/** Việc này phải bấm Xong qua máy chủ (khớp trigger z20_jobs_complete_guard): máy giao, hoặc loại việc có bước. */
export function needsServerComplete(facts: Pick<JobFacts, "source_kind" | "job_type">): boolean {
  return facts.source_kind === "SYSTEM" || (facts.job_type?.steps?.length ?? 0) > 0;
}

export type PhotoSlot = { key: string | null; label: string; need: number };
/** Ô ảnh cần chụp: theo từng bước; không chia bước thì một ô «Ảnh bằng chứng» (trừ loại không cần ảnh). */
export function photoSlots(type: JobFacts["job_type"]): PhotoSlot[] {
  const steps = type?.steps ?? [];
  if (steps.length) return steps.map((s) => ({ key: s.key, label: s.label, need: Math.ceil(s.photos_min) }));
  return type?.photo_required === false ? [] : [{ key: null, label: "Ảnh bằng chứng", need: 1 }];
}

export type TakenPhoto = {
  path: string;
  url: string;
  step: string | null;
  capturedAt: string;
  lat: number | null;
  lng: number | null;
};
export function photosMissing(slots: PhotoSlot[], photos: TakenPhoto[]): number {
  return slots.reduce((n, s) => n + Math.max(0, s.need - photos.filter((p) => p.step === s.key).length), 0);
}

/** Khoá ảnh đúng thư mục máy chủ đòi: `<người chụp>/jobs/<việc>/<tên>`. */
export function jobPhotoPath(uid: string, jobId: string, now = Date.now(), rand = Math.random().toString(36).slice(2, 8)) {
  return `${uid}/jobs/${jobId}/${now}-${rand}.jpg`;
}

/** «Đã dời 1/3» — null khi chưa dời lần nào. */
export function postponedLabel(count: number | null | undefined, max: number): string | null {
  return count && count > 0 ? `Đã dời ${count}/${max}` : null;
}

export function sourceLabel(kind: unknown): string | null {
  if (kind === "SYSTEM") return "Máy giao";
  if (kind === "OWNER") return "Chủ giao";
  if (kind === "SELF") return "Tự tạo";
  if (kind === "OTHER") return "Được giao";
  return null;
}

// --- Dời việc ----------------------------------------------------------------
export const POSTPONE_REASONS = [
  { group: "WAIT_WORKER", label: "Chờ thợ" },
  { group: "WAIT_MATERIAL", label: "Chờ vật tư" },
  { group: "CUSTOMER_LATER", label: "Khách hẹn lại" },
  { group: "NO_ACCESS", label: "Chưa vào được phòng" },
] as const;

export type DayOption = { day: string; label: string; short: string; rest: boolean };
/**
 * Ngày được chọn khi dời (khớp postpone_job_v1): sau ngày của hạn hiện tại, tối đa `windowDays` ngày lịch, không về
 * ngày đã qua. Chủ nhật hiện mờ «nghỉ»; ngày lễ máy chủ mới biết — chọn trúng thì máy chủ trả câu từ chối.
 */
export function postponeDays(deadline: string, today: string, windowDays: number): DayOption[] {
  const current = vnDateOf(deadline);
  const days: DayOption[] = [];
  for (let i = 1; i <= windowDays; i += 1) {
    const day = addDays(current, i);
    if (day < today) continue;
    days.push({
      day,
      label: dayTitle(day).replace(",", ""),
      short: dayTitle(day).split(",")[0] ?? "",
      rest: new Date(day + "T12:00:00Z").getUTCDay() === 0,
    });
  }
  return days;
}

export type PostponeBlock = { title: string; text: string; hint?: string };
/** Lý do biết trước là không dời được (máy chủ vẫn là nguồn đúng, đây chỉ để khỏi bắt người dùng điền rồi mới biết). */
export function postponeBlock(
  facts: JobFacts,
  me: string | undefined,
  today: string,
  windowDays: number,
): PostponeBlock | null {
  if (facts.status !== "IN_PROGRESS") return { title: "Việc đã xong hoặc đã đóng", text: "Việc này không còn đang làm nên không dời được." };
  if (!me || facts.assignee_id !== me)
    return { title: "Không dời được", text: "Chỉ người nhận việc mới dời được việc này." };
  if (facts.priority === "URGENT")
    return { title: "Việc gấp không dời được", text: "Việc gấp không dời được. Làm trong hôm nay." };
  if (facts.job_type?.system_key === "kiem_tra_nha")
    return {
      title: "Không dời được",
      text: "Việc kiểm tra nhà không dời được. Không làm được thì bấm Báo vướng ở thẻ kiểm tra nhà.",
    };
  if (!facts.deadline) return { title: "Không cần dời", text: "Việc chưa có hạn nên không cần dời." };
  if ((facts.pending ?? []).some((p) => p.status === "PENDING_OWNER"))
    return { title: "Chờ chủ quyết", text: "Đã gửi chủ. Chủ chọn cho dời thêm hoặc không." };
  if (!postponeDays(facts.deadline, today, windowDays).some((d) => !d.rest))
    return {
      title: "Không dời được",
      text: `Hạn cũ ${shortDate(vnDateOf(facts.deadline))} đã qua quá ${windowDays} ngày nên không dời được nữa. Làm trong hôm nay.`,
    };
  return null;
}

// --- Kết quả máy chủ trả ---------------------------------------------------
export const completeResultSchema = z.object({
  job_id: z.string(),
  status: z.literal("COMPLETED"),
  updated_at: z.string(),
  completion_time: z.string().nullish(),
});
export const postponeResultSchema = z.object({
  status: z.enum(["APPLIED", "PENDING_OWNER"]),
  change_id: z.string(),
  job_id: z.string(),
  deadline: z.string(),
  requested_deadline: z.string().optional(),
  postpone_count: z.number().int(),
  postpone_max: z.number().int(),
  updated_at: z.string(),
});
export type PostponeResult = z.infer<typeof postponeResultSchema>;
export const ownerDeadlineResultSchema = z.object({
  job_id: z.string(),
  changed: z.boolean(),
  deadline: z.string().nullable(),
  updated_at: z.string(),
});
export const decideResultSchema = z.object({
  change_id: z.string(),
  job_id: z.string(),
  status: z.string(),
  owner_decision: z.enum(["ACCEPTED", "REJECTED"]),
});

const queueItemSchema = z.object({
  change_id: z.string(),
  job_id: z.string(),
  job_code: z.string().nullable(),
  job_title: z.string().nullable(),
  building_name: z.string().nullable(),
  room_name: z.string().nullable(),
  actor_name: z.string().nullable(),
  postpone_no: z.number().int(),
  old_deadline: z.string().nullable(),
  new_deadline: z.string(),
  reason_group: z.string().nullable(),
  reason_text: z.string().nullable(),
  status: z.string(),
  ai_verdict: z.string().nullish(),
  ai_note: z.string().nullish(),
  review_state: z.enum(["FOURTH_REQUEST", "WAITING_REVIEW", "DONE"]),
  owner_decision: z.string().nullable(),
  created_at: z.string(),
});
export const postponeQueueSchema = z.object({
  organization_id: z.string(),
  today: z.string(),
  postpone_max: z.number().int(),
  items: z.array(queueItemSchema),
});
export type PostponeQueueItem = z.infer<typeof queueItemSchema>;
export type PostponeQueue = z.infer<typeof postponeQueueSchema>;

export function reasonLabel(group: string | null | undefined): string | null {
  return POSTPONE_REASONS.find((r) => r.group === group)?.label ?? null;
}
