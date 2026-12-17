import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionCheck";
import { JOB_LIST_SELECT } from "@/hooks/useJobs";
import { readJobs } from "@/lib/accountJobReadModels";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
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
  const rows = await fetchAllRows<unknown>(
    (from, to) =>
      supabase
        .from("jobs")
        .select(`${JOB_LIST_SELECT}, user_id`)
        .eq("organization_id", org)
        .or(`assignee_id.eq.${who},user_id.eq.${who}`)
        .or(parts.join(","))
        .order("id")
        .range(from, to),
    { label: "jobs.day" },
  );
  if (!rows) throw new Error("Chưa tải được công việc");
  return readJobs(rows).map(
    (row, i): Ticket => ({
      ...row,
      user_id: z.object({ user_id: z.string() }).parse(rows[i]).user_id,
    }),
  );
}
export function useDayWork(
  me: string,
  who: string,
  day: string,
  today: string,
  ticketsOnly = false,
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
  const tickets = useQuery({
    queryKey: ["jobs", "day", org, me, who, day, today, followups],
    enabled:
      !!org &&
      !!me &&
      view &&
      (ticketsOnly || who === me || planner.data?.who === who),
    queryFn: () => getTickets(org!, who, day, today, followups),
    retry: 1,
    refetchInterval: 60000,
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
