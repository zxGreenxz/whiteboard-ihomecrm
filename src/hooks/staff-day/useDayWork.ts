import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionCheck";
import { JOB_LIST_SELECT } from "@/hooks/useJobs";
import { readJobs } from "@/lib/accountJobReadModels";
import { demTrangDau, fetchAllRows } from "@/lib/supabaseFetchAll";
import { addDays } from "@/lib/staffDay";
import {
  monthTicket,
  monthBounds,
  dayResult,
  type Change,
  type Ticket,
} from "@/lib/dayWork";

type DayRequest = Change | { op: "read"; date: string; who: string };

async function dayCall(org: string, p: DayRequest) {
  const { data, error } = await supabase.rpc("day_work_v1", { p_org: org, p });
  if (error) throw error;
  return data;
}

// Cột sổ nguồn việc (migration 20261218092556). Máy chủ lên trước màn hình; nơi chưa áp migration (thiếu cột / thiếu
// quan hệ) thì đọc như cũ, không làm hỏng Hôm nay.
const SOURCE_SELECT = "updated_at, held_reason, source_kind, postpone_count, system_close_reason, sys_type:job_types(system_key)";
const sourceMeta = z.object({
  updated_at: z.string().optional(),
  held_reason: z.string().nullable().optional(),
  postpone_count: z.number().nullable().optional(),
  source_kind: z.string().nullable().optional(),
  system_close_reason: z.string().nullable().optional(),
  sys_type: z.object({ system_key: z.string().nullable() }).nullable().optional(),
});
const missingSourceColumns = (error: unknown) =>
  ["42703", "PGRST200"].includes((error as { code?: string } | null)?.code ?? "");

/**
 * Việc không hiện thành thẻ ở Hôm nay:
 * - việc máy đang giữ (nghỉ phép / chưa có người nhận) — nằm ở hộp chờ quyết của chủ;
 * - việc chủ đóng (OWNER_CLOSED) hoặc máy đóng vì hết nguồn (SOURCE_GONE) — trạng thái COMPLETED nhưng không ai làm,
 *   không được tính là việc xong của nhân viên (review đợt 1, S2);
 * - việc «kiểm tra nhà» máy sinh — lượt ghé toà đã có thẻ tuyến, việc này chỉ để đếm. Trừ khi chủ xem Hôm nay của
 *   chính mình (chủ bấm «Tôi xử lý» thì việc về tay chủ, chủ không có thẻ tuyến).
 */
export function hiddenFromDay(row: unknown, showAutoInspection: boolean) {
  const meta = sourceMeta.safeParse(row);
  if (!meta.success) return false;
  if (meta.data.held_reason || meta.data.system_close_reason) return true;
  return (
    !showAutoInspection &&
    meta.data.source_kind === "SYSTEM" &&
    meta.data.sys_type?.system_key === "kiem_tra_nha"
  );
}

async function getTickets(
  org: string,
  who: string,
  day: string,
  today: string,
  followups: string[],
) {
  const start = day + "T00:00:00+07:00";
  const end = addDays(day, 1) + "T00:00:00+07:00";
  const parts = ["deadline", "completion_time"].map(
    (k) => `and(${k}.gte.${start},${k}.lt.${end})`,
  );
  if (day === today) parts.push("status.eq.IN_PROGRESS");
  if (followups.length) parts.push("id.in.(" + followups.join(",") + ")");
  const read = (select: string) =>
    fetchAllRows<unknown>(
      (from, to) =>
        supabase
          .from("jobs")
          .select(select, demTrangDau(from))
          .eq("organization_id", org)
          .or(`assignee_id.eq.${who},user_id.eq.${who}`)
          .or(parts.join(","))
          .order("id")
          .range(from, to),
      { label: "jobs.day" },
    );
  let rows: unknown[] | null;
  try {
    rows = await read(`${JOB_LIST_SELECT}, user_id, ${SOURCE_SELECT}`);
  } catch (error) {
    if (!missingSourceColumns(error)) throw error;
    rows = await read(`${JOB_LIST_SELECT}, user_id`);
  }
  if (!rows) throw new Error("Chưa tải được công việc");
  // Giữ việc «kiểm tra nhà» trong kết quả: useDayWork lọc sau khi tải.
  const shown = rows.filter((row) => !hiddenFromDay(row, true));
  return readJobs(shown).map((row, i): Ticket => {
    const meta = sourceMeta.parse(shown[i]);
    return {
      ...row,
      user_id: z.object({ user_id: z.string() }).parse(shown[i]).user_id,
      updated_at: meta.updated_at,
      source_kind: meta.source_kind,
      postpone_count: meta.postpone_count,
      sys_type: meta.sys_type ? { system_key: meta.sys_type.system_key ?? null } : null,
    };
  });
}
export function useDayWork(
  me: string,
  who: string,
  day: string,
  today: string,
  ticketsOnly = false,
  showAutoInspection = false,
) {
  const { selectedOrganizationId: org } = useOrganization();
  const permissions = useMyPermissions();
  const view =
    permissions.isSuccess && canUse(permissions.data, "tasks", "view");
  const create = view && canUse(permissions.data, "tasks", "create");
  const qc = useQueryClient();
  const scope = ["day-work", org, me];
  const planner = useQuery({
    queryKey: [...scope, who, day, today],
    enabled: !!org && !!me && !ticketsOnly,
    queryFn: async () => {
      const data = dayResult.parse(
        await dayCall(org!, { op: "read", date: day, who }),
      );
      if (data.who !== who) throw new Error("Sai người nhận");
      return data;
    },
    retry: 1,
    refetchInterval: 60000,
  });
  const followups = ticketsOnly
    ? []
    : (planner.data?.followups?.map((entry) => entry.id).sort() ?? []);
  const visible = useCallback(
    (rows: Ticket[]) => rows.filter((row) => !hiddenFromDay(row, showAutoInspection)),
    [showAutoInspection],
  );
  const tickets = useQuery({
    // Không đưa showAutoInspection vào khoá: công tắc và vai chủ về sau quyền, đổi khoá là danh sách biến mất rồi tải lại.
    queryKey: ["jobs", "day", org, me, who, day, today, followups],
    enabled:
      !!org &&
      !!me &&
      view &&
      (ticketsOnly || who === me || planner.data?.who === who),
    queryFn: () => getTickets(org!, who, day, today, followups),
    select: visible,
    retry: 1,
    // Hub realtime phủ `jobs` và tải bù sau khi rớt kết nối; nhịp này chỉ là lưới an toàn, ngày cũ không cần.
    refetchInterval: day === today ? 5 * 60_000 : false,
  });
  const save = useMutation({
    mutationFn: async (change: Change) => {
      if (!org) throw new Error("Chưa chọn công ty");
      const receipt = z
        .object({
          saved: z.literal(true),
          id: z.string().optional(),
          ids: z.array(z.string()).optional(),
        })
        .parse(await dayCall(org, change));
      if (
        (change.op === "contact" && !receipt.id) ||
        ((change.op === "create" || change.op === "replace") &&
          !receipt.ids?.length)
      )
        throw new Error("Chưa có biên nhận");
      return receipt;
    },
    retry: false,
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: scope }),
        qc.invalidateQueries({ queryKey: ["work-book", org] }),
        qc.invalidateQueries({ queryKey: ["v5-my-missions"] }),
        qc.invalidateQueries({ queryKey: ["staff-day"] }),
      ]),
  });
  return { org, planner, tickets, save, view, create, permissions };
}
/** Đối soát độc lập với mốc tạo phiếu, ngày hẹn và bộ lọc cá nhân trên kho phiếu. RLS vẫn áp dụng. */
export function useMonthJobs(
  org: string,
  me: string,
  month: string,
  team: boolean,
) {
  return useQuery({
    queryKey: ["jobs", "month-check", org, me, month, team],
    queryFn: async () => {
      const [start, end] = monthBounds(month);
      const rows = await fetchAllRows<unknown>(
        (from, to) => {
          let query = supabase
            .from("jobs")
            .select(
              "id,code,title,created_at,completion_time,assignee_id,exclude_from_salary,job_types(is_repair,counts_for_salary,bonus_amount,is_contract)",
            )
            .eq("organization_id", org)
            .eq("status", "COMPLETED")
            .gte("completion_time", start)
            .lt("completion_time", end);
          if (!team) query = query.eq("assignee_id", me);
          return query
            .order("completion_time", { ascending: false })
            .order("id")
            .range(from, to);
        },
        { label: "jobs.review" },
      );
      return monthTicket.array().parse(rows);
    },
    retry: 1,
  });
}
