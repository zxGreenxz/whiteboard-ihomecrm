// Cửa gọi máy chủ cho luật việc Hôm nay đợt 2a (Xong theo ảnh, Dời việc, chủ duyệt lý do dời, chủ đổi hạn).
// Mọi màn đọc công tắc qua useWorkSwitches(): TẮT, thiếu hàm đọc cài đặt, không phải thành viên, hay máy chủ chưa áp đợt 2a
// ⇒ trả SWITCHES_OFF và màn hình chạy y như trước. Hàm của đợt 2a chỉ được gọi khi công tắc BẬT.
import { z } from "zod";
import { useContext } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { OrganizationContext } from "@/contexts/OrganizationContext";
import { supabase } from "@/integrations/supabase/client";
import {
  SWITCHES_OFF,
  completeResultSchema,
  decideResultSchema,
  isMissingServer,
  jobFactsSchema,
  ownerDeadlineResultSchema,
  postponeQueueSchema,
  postponeResultSchema,
  switchesFrom,
  type TakenPhoto,
  type WorkSwitches,
} from "@/lib/jobRules";
import { showSavedJob } from "@/lib/savedJobPatch";

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
type KetQuaRpc = Promise<{ data: unknown; error: unknown }>;
const db = supabase as unknown as { rpc(fn: string, args?: Record<string, unknown>): KetQuaRpc };
// Bảng / cột mới chưa có trong kiểu sinh tự động.
type Doc = PromiseLike<{ data: unknown; error: unknown }>;
type Builder = Doc & { limit(n: number): Doc; eq(col: string, v: string): Builder; maybeSingle(): Doc };
const raw = supabase as unknown as { from(table: string): { select(cols: string): Builder } };

export const jobRuleKeys = {
  switches: (org: string | null | undefined) => ["org-work-switches", org ?? null] as const,
  facts: (job: string | null | undefined) => ["job-rule-facts", job ?? null] as const,
  queue: (org: string | null | undefined) => ["owner-postpone", org ?? null] as const,
};

async function readSwitches(org: string): Promise<WorkSwitches> {
  const { data, error } = await db.rpc("get_org_work_settings_v1", { p_org: org });
  if (error) return SWITCHES_OFF; // chưa có hàm (PGRST202) / không phải thành viên (42501) / lỗi khác ⇒ như cũ
  const switches = switchesFrom(data, org);
  if (!switches.postpone) return switches;
  // Công tắc bật trước khi máy chủ áp đợt 2a ⇒ chưa có complete_job_v1 / postpone_job_v1: giữ màn cũ.
  const probes = await Promise.all([
    raw.from("job_photos").select("id").limit(1),
    raw.from("job_deadline_changes").select("owner_note").limit(1),
  ]);
  return probes.every((p) => !p.error) ? switches : SWITCHES_OFF;
}

export function useWorkSwitches(): WorkSwitches & { ready: boolean } {
  // Không nằm trong khung công ty (màn lẻ, test cũ) ⇒ TẮT, không ném lỗi.
  const org = useContext(OrganizationContext)?.selectedOrganizationId ?? null;
  const query = useQuery({
    queryKey: jobRuleKeys.switches(org),
    enabled: !!org,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: () => readSwitches(org!),
  });
  return { ...(query.data ?? SWITCHES_OFF), ready: !org || query.isSuccess };
}

const FACTS_SELECT =
  "id, status, updated_at, priority, deadline, postpone_count, source_kind, assignee_id, building_id, " +
  // Lịch sử đổi hạn của một việc chỉ vài dòng: lọc «đang chờ chủ» ở máy (postponeBlock).
  "job_type:job_types(system_key, steps, photo_required, on_site), pending:job_deadline_changes(id, status)";

/** Đọc mới một việc khi mở Xong / Dời (cần updated_at đúng bản đang xem để máy chủ chặn PT409). */
export function useJobFacts(jobId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: jobRuleKeys.facts(jobId),
    enabled: enabled && !!jobId,
    staleTime: 0,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await raw
        .from("jobs")
        .select(FACTS_SELECT)
        .eq("id", jobId!)
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Không thấy việc này. Tải lại danh sách.");
      return jobFactsSchema.parse(data);
    },
  });
}

function refreshJobs(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ["jobs"] }),
    qc.invalidateQueries({ queryKey: ["day-work"] }),
    qc.invalidateQueries({ queryKey: ["staff-day"] }),
    qc.invalidateQueries({ queryKey: ["v5-my-missions"] }),
    qc.invalidateQueries({ queryKey: ["job-rule-facts"] }),
  ]);
}

export type CompleteJobArgs = {
  jobId: string;
  photos: TakenPhoto[];
  lat: number | null;
  lng: number | null;
  note?: string | null;
  expectedUpdatedAt: string;
};

/** Bấm Xong qua máy chủ. KHÔNG tự cộng thưởng / ngày công: nơi gọi chạy hai bước đó như đường cũ. */
export function useCompleteJobV1() {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (args: CompleteJobArgs) => {
      const { data, error } = await db.rpc("complete_job_v1", {
        p_job: args.jobId,
        p_photos: args.photos.map((p) => ({
          path: p.path,
          ...(p.step ? { step_key: p.step } : {}),
          captured_at: p.capturedAt,
          ...(p.lat !== null && p.lng !== null ? { lat: p.lat, lng: p.lng } : {}),
        })),
        p_lat: args.lat,
        p_lng: args.lng,
        p_accuracy_m: null,
        p_note: args.note?.trim() || null,
        p_expected_updated_at: args.expectedUpdatedAt,
      });
      if (error) throw error;
      const parsed = completeResultSchema.parse(data);
      if (parsed.job_id !== args.jobId) throw new Error("Chưa có biên nhận");
      return parsed;
    },
    onSuccess: ({ job_id, ...saved }) => showSavedJob(qc, { id: job_id, ...saved }),
    onSettled: () => refreshJobs(qc),
  });
}

export type PostponeArgs = {
  jobId: string;
  to: string;
  reasonGroup: string;
  reason: string;
  expectedUpdatedAt: string;
};

export function usePostponeJob() {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (args: PostponeArgs) => {
      const { data, error } = await db.rpc("postpone_job_v1", {
        p_job: args.jobId,
        p_to: args.to,
        p_reason_group: args.reasonGroup,
        p_reason: args.reason.trim(),
        p_expected_updated_at: args.expectedUpdatedAt,
      });
      if (error) throw error;
      const parsed = postponeResultSchema.parse(data);
      if (parsed.job_id !== args.jobId) throw new Error("Chưa có biên nhận");
      return parsed;
    },
    onSettled: () => Promise.all([refreshJobs(qc), qc.invalidateQueries({ queryKey: ["owner-postpone"] })]),
  });
}

export type OwnerDeadlineArgs = { jobId: string; deadline: string; reason: string; expectedUpdatedAt: string };

/** Chủ đổi hạn ngoài luật dời (có lịch sử, không tính lần dời). */
export function useSetJobDeadlineOwner() {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (args: OwnerDeadlineArgs) => {
      const { data, error } = await db.rpc("set_job_deadline_owner_v1", {
        p_job: args.jobId,
        p_deadline: args.deadline,
        p_reason: args.reason.trim(),
        p_expected_updated_at: args.expectedUpdatedAt,
      });
      if (error) throw error;
      const parsed = ownerDeadlineResultSchema.parse(data);
      if (parsed.job_id !== args.jobId) throw new Error("Chưa có biên nhận");
      return parsed;
    },
    onSettled: () => refreshJobs(qc),
  });
}

/** Hộp duyệt lý do dời của chủ. `enabled`: chủ công ty + công tắc bật. */
export function useOwnerPostponeQueue(enabled: boolean) {
  const org = useContext(OrganizationContext)?.selectedOrganizationId ?? null;
  return useQuery({
    queryKey: jobRuleKeys.queue(org),
    enabled: enabled && !!org,
    staleTime: 0,
    refetchInterval: 60_000,
    retry: (count, error) =>
      (error as { code?: string } | null)?.code !== "42501" && !isMissingServer(error) && count < 1,
    queryFn: async () => {
      const { data, error } = await db.rpc("owner_postpone_queue_v1", { p_org: org, p_days: 14 });
      if (error) throw error;
      const parsed = postponeQueueSchema.parse(data);
      if (parsed.organization_id !== org) throw new Error("Sai công ty");
      return parsed;
    },
  });
}

export type DecideArgs = { changeId: string; accept: boolean };

/** Gửi quyết định của chủ. Hàm thường (không gắn vào màn) để còn gửi được khi người dùng rời màn giữa lúc chờ Hoàn tác. */
export async function decideJobPostpone(args: DecideArgs) {
  const { data, error } = await db.rpc("decide_job_postpone_v1", {
    p_change: args.changeId,
    p_accept: args.accept,
    p_note: null,
  });
  if (error) throw error;
  const parsed = decideResultSchema.parse(data);
  if (parsed.change_id !== args.changeId) throw new Error("Chưa có biên nhận");
  return parsed;
}

export function refreshPostponeQueue(qc: QueryClient) {
  return Promise.all([qc.invalidateQueries({ queryKey: ["owner-postpone"] }), refreshJobs(qc)]);
}

export function useReportJobBlocked() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { jobId: string; note: string; expectedUpdatedAt: string }) => {
      const { data, error } = await db.rpc("report_job_blocked_v1", {
        p_job: args.jobId,
        p_note: args.note.trim(),
        p_expected_updated_at: args.expectedUpdatedAt,
      });
      if (error) throw error;
      return z.object({ job_id: z.literal(args.jobId), report_id: z.string().uuid() }).parse(data);
    },
    onSettled: () => refreshJobs(qc),
  });
}
