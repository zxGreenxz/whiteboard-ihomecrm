// Dữ liệu các màn «xem theo người». Mọi lời gọi đi qua hàm có cổng quyền ở máy chủ.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useAuth } from "@/hooks/useAuth";
import { useStaffViewer } from "./useStaffViewer";
import { supabase } from "@/integrations/supabase/client";
import {
  calendarSchema, journeySchema, reportSchema, routeSchema, summarySchema, teamSchema,
} from "@/lib/staffDay";

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
type KetQuaRpc = Promise<{ data: unknown; error: unknown }>;
const db = supabase as unknown as { rpc(fn: string, args?: Record<string, unknown>): KetQuaRpc };

async function read<S extends z.ZodTypeAny>(call: KetQuaRpc, schema: S): Promise<z.output<S>> {
  const { data, error } = await call;
  if (error) throw error;
  return schema.parse(data) as z.output<S>;
}

const omitEmpty = (args: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));

/** Màn đang diễn ra làm mới 30 giây/lần khi tab đang mở; lịch sử thì không cần. */
const LIVE = { staleTime: 20_000, refetchInterval: 30_000, refetchOnWindowFocus: true } as const;
/** Danh sách cả đội tốn khoảng 1 giây máy chủ mỗi lượt, nên thưa hơn. */
const TEAM_LIVE = { ...LIVE, refetchInterval: 120_000 } as const;
const HISTORY = { staleTime: 60_000 } as const;

// Danh sách và tuyến phụ thuộc cả người đang xem. Giữ tiền tố để mọi thao tác
// giao việc, nghỉ phép và điểm danh vẫn làm mới được các truy vấn đang mở.
export function useTeamScope() {
  const { selectedOrganizationId: org } = useOrganization();
  const { data: actor } = useAuth();
  const viewer = useStaffViewer();
  const role = viewer.isOwner ? "owner" : viewer.canView ? "admin" : null;
  return { org, actorId: actor?.id, role };
}

/** `background`: bộ chọn người ở đầu màn; lỗi ở đây không được bật thông báo chung. */
export function useStaffDayTeam(date?: string, enabled = true, background = false) {
  const { org, actorId, role } = useTeamScope();
  return useQuery({
    queryKey: ["staff-day", "team", date ?? "today", org, actorId, role],
    enabled: enabled && !!org && !!actorId && !!role,
    queryFn: async () => {
      const team = await read(db.rpc("staff_day_team_v1", omitEmpty({ p_date: date, p_org: org })), teamSchema);
      if (team.organization_id !== org) throw new Error("Sai công ty");
      return team;
    },
    ...(date ? HISTORY : TEAM_LIVE),
    meta: background ? { silent: true } : undefined,
  });
}

export function useStaffDaySummary(userId: string | undefined, date?: string) {
  return useQuery({
    queryKey: ["staff-day", "summary", userId, date ?? "today"],
    enabled: !!userId,
    queryFn: () => read(db.rpc("staff_day_summary_v1", omitEmpty({ p_user: userId, p_date: date })), summarySchema),
    ...(date ? HISTORY : LIVE),
  });
}

export function useStaffDayRoute(userId: string | undefined, enabled = true) {
  const { org, actorId, role } = useTeamScope();
  return useQuery({
    queryKey: ["staff-day", "route", userId, org, actorId, role],
    enabled: enabled && !!userId && !!actorId && !!role,
    queryFn: () => read(db.rpc("staff_day_route_v1", { p_user: userId }), routeSchema),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
}

export function useStaffJourney(userId: string | undefined, date: string | undefined, isToday: boolean) {
  const { org, actorId, role } = useTeamScope();
  return useQuery({
    queryKey: ["staff-day", "journey", userId, date, org, actorId, role],
    enabled: !!userId && !!date && !!actorId && !!role,
    queryFn: () => read(db.rpc("staff_day_journey_v1", { p_user: userId, p_date: date }), journeySchema),
    ...(isToday ? LIVE : HISTORY),
  });
}

export function useStaffCalendar(userId: string | undefined, monthFirstDay: string | undefined) {
  return useQuery({
    queryKey: ["staff-day", "calendar", userId, monthFirstDay],
    enabled: !!userId && !!monthFirstDay,
    queryFn: () => read(db.rpc("staff_day_calendar_v1", { p_user: userId, p_month: monthFirstDay }), calendarSchema),
    ...HISTORY,
  });
}

export function useStaffPeriodReport(from: string | undefined, to: string | undefined) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ["staff-day", "report", from, to, org],
    enabled: !!from && !!to && !!org,
    queryFn: async () => {
      if (!org) throw new Error("Chọn công ty để xem báo cáo");
      const report = await read(db.rpc("staff_period_report_v1", { p_org: org, p_from: from, p_to: to }), reportSchema);
      if (report.organization_id !== org) throw new Error("Sai công ty");
      return report;
    },
    ...HISTORY,
  });
}

export interface StaffReviewInput {
  organizationId: string;
  userId: string;
  from: string;
  to: string;
  rating: "A" | "B" | "C" | null;
  note: string;
}

export function useSaveStaffReview() {
  const { selectedOrganizationId: org } = useOrganization();
  const client = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (input: StaffReviewInput) => {
      if (!org || input.organizationId !== org) throw new Error("Công ty đã đổi. Hãy tải lại báo cáo.");
      const { data, error } = await db.rpc("staff_period_review_set_v2", {
        p_org: org,
        p_user: input.userId,
        p_from: input.from,
        p_to: input.to,
        p_rating: input.rating,
        p_note: input.note,
      });
      if (error) throw error;
      if (!data || typeof data !== "object" || !("organization_id" in data) || data.organization_id !== org ||
          !("user_id" in data) || data.user_id !== input.userId) {
        throw new TypeError("Chưa xác nhận được người và công ty đã lưu nhận xét.");
      }
      return data;
    },
    onSuccess: (_data, input) => {
      void client.invalidateQueries({ queryKey: ["staff-day", "report", input.from, input.to, input.organizationId] });
    },
  });
}
