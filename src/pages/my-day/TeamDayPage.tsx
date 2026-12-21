import { useQuery } from "@tanstack/react-query";
import { useOrganization } from "@/contexts/OrganizationContext";
import { workRPC, workBook, timeLeft, type Book } from "@/lib/workBook";
import { AssignJobSheet } from "@/components/my-day/AssignJobSheet";
import { useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  Building2,
  ChevronDown,
  ChevronRight,
  Clock3,
  ListChecks,
  PauseCircle,
  PhoneCall,
  Plus,
  Route,
  Settings2,
} from "lucide-react";
import { QueryRegion } from "@/components/errors/QueryRegion";
import {
  Card,
  PersonAvatar,
  StaffHeader,
  StatusPill,
} from "@/components/staff-day/StaffShell";
import { TeamPersonPicker } from "@/components/staff-day/PersonPicker";
import { LeaveApprovalCard } from "@/components/staff-day/LeaveApprovalCard";
import { OwnerReviewCard } from "@/components/staff-day/OwnerReviewCard";
import { BuildingDutiesPanel } from "@/components/staff-day/BuildingDutiesPanel";
import { useAuth } from "@/hooks/useAuth";
import { useStaffViewer } from "@/hooks/staff-day/useStaffViewer";
import {
  useStaffDayTeam,
  useStaffDayRoute,
} from "@/hooks/staff-day/useStaffDay";
import { useDayWork } from "@/hooks/staff-day/useDayWork";
import { useOwnerReviewQueue } from "@/hooks/staff-day/useOwnerReviewQueue";
import { heldPageLink } from "@/lib/heldJobs";
import {
  clockText,
  isOverdue,
  labels,
  vnMinuteAt,
  splitDayResults,
  workRows,
} from "@/lib/dayWork";
import {
  dayBadge,
  dayTitle,
  gpsMockText,
  vnDateOf,
  vnTime,
  type StaffTeamMember,
  type StaffTeam,
} from "@/lib/staffDay";
import {
  journeyLink,
  workLink,
  workProgress,
  workVisits,
} from "@/lib/teamWork";

const action =
  "inline-flex min-h-10 items-center justify-center gap-1 rounded-xl px-3 text-[13px] font-semibold";
const small =
  "flex min-h-10 items-center justify-between gap-2 rounded-lg px-2 py-2 text-[13px] font-medium hover:bg-slate-50";

function MemberCard({
  member,
  day,
  me,
  owner,
  overdue,
  held = 0,
  quickAssign,
  workload,
}: {
  member: StaffTeamMember;
  day: string;
  me: string;
  owner: boolean;
  overdue: StaffTeam["overdue_buildings"];
  /** Số việc máy đang giữ vì người này nghỉ phép (chỉ chủ đọc được). */
  held?: number;
  quickAssign: boolean;
  workload?: Book["load"];
}) {
  const { id, name } = member.user;
  const [assign, setAssign] = useState(false);
  const work = useDayWork(me, id, day, day, !owner);
  const { permissions, view, planner, tickets } = work;
  const route = useStaffDayRoute(id);
  const plan = owner ? planner.data : undefined;
  const date = new Date(day + "T12:00Z");
  const { current: rows } = splitDayResults(workRows(
    plan,
    view ? (tickets.data ?? []) : [],
    id,
    day,
    day,
    false,
  ), day);
  const visits = workVisits(route.data?.items ?? [], member.rest_day ?? (plan?.workday === false || date.getUTCDay() === 0));
  const [minute, setMinute] = useState(() => vnMinuteAt(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setMinute(vnMinuteAt(new Date())), 30000);
    return () => clearInterval(timer);
  }, []);
  const { total, finished, remaining, due } = workProgress(
    rows,
    visits,
    day,
    minute,
  );
  const open = rows.filter((row) => !row.finished);
  const blocked = open.filter((row) => row.item?.state === "blocked");
  const late = open.filter((row) => isOverdue(row, day, minute));
  const focus = [
    ...new Set([
      ...blocked,
      ...late,
      ...open.filter((row) => row.urgent),
      ...open,
    ]),
  ].slice(0, 2);
  const full = visits.filter((v) => v.full?.required);
  const combined = visits.filter(
    (v) => v.full && !v.full.required && !v.full.tomorrow,
  );
  const missed = full.filter((v) => v.full?.late);
  const assigned = new Set(route.data?.items.map((item) => item.building_id));
  const overdueVisits = overdue.filter(
    (o) => o.kind === "touch" && assigned.has(o.building_id),
  );
  const onLeave = member.day.status === "leave_approved";
  const leaveBadge =
    onLeave || member.day.status === "pending_leave"
      ? dayBadge(member.day)
      : null;
  const mock = gpsMockText(member.gps.counts);
  const list = workLink(id);
  const failed =
    permissions.isError ||
    (owner && planner.isError) ||
    (view && tickets.isError) ||
    route.isError;
  const ready =
    !!work.org &&
    permissions.isSuccess &&
    (!owner || !!plan) &&
    (!view || tickets.isSuccess) &&
    route.isSuccess;
  const retry = () => {
    if (permissions.isError) void permissions.refetch();
    if (owner && planner.isError) void planner.refetch();
    if (view && tickets.isError) void tickets.refetch();
    if (route.isError) void route.refetch();
  };
  return (
    <Card label={"Việc của " + name} className="min-w-0 gap-3 p-3.5 sm:p-4">
      <div className="flex items-center gap-2">
        <Link
          to={list}
          className="flex min-w-0 flex-1 items-center gap-2.5"
          aria-label={"Công việc của " + name}
        >
          <PersonAvatar name={name} />
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-bold">{name}</h2>
            <div className="text-xs text-muted-foreground">
              {member.buildings_assigned} tòa phụ trách
            </div>
          </div>
        </Link>
        {leaveBadge ? (
          <StatusPill tone={leaveBadge.tone}>{leaveBadge.label}</StatusPill>
        ) : owner && plan ? (
          <StatusPill tone={plan.confirmed ? "success" : plan.plan_required === false ? "neutral" : "warning"}>
            {plan.confirmed
              ? "Đã xác nhận · " + vnTime(plan.confirmed)
              : plan.plan_required === false ? "Ngày nghỉ" : "Chưa xác nhận kế hoạch"}
          </StatusPill>
        ) : null}
      </div>

      {failed ? (
        <button
          onClick={retry}
          className="rounded-lg bg-amber-50 p-3 text-left text-sm text-amber-900"
        >
          Chưa tải đủ công việc · Thử lại
        </button>
      ) : !ready ? (
        <div role="status" className="rounded-lg bg-slate-50 p-3 text-sm">
          Đang tải công việc…
        </div>
      ) : (
        <>
          <Link
            to={list}
            className="space-y-2"
            aria-label={"Xem tiến độ của " + name}
          >
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <b className="text-[15px]">
                {total === 0
                  ? "Chưa có việc"
                  : remaining
                    ? "Còn " + remaining + " việc"
                    : "Đã xử lý hết"}
              </b>
              <span className="text-slate-600">
                Đã xử lý{" "}
                <b className="tabular-nums text-emerald-800">
                  {finished}/{total}
                </b>
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-emerald-600"
                style={{ width: (100 * finished) / Math.max(1, total) + "%" }}
              />
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(["mine", "received", "outside"] as const).map((g, i) => (
                <div
                  className={
                    "rounded-lg px-2 py-1.5 " +
                    [
                      "bg-emerald-50 text-emerald-900",
                      "bg-blue-50 text-blue-800",
                      "bg-amber-50 text-amber-900",
                    ][i]
                  }
                  key={g}
                >
                  <div className="text-[11px] font-medium">{labels[g]}</div>
                  <b className="text-base tabular-nums">
                    {open.filter((r) => r.group === g).length +
                      (i === 0 ? visits.filter((v) => !v.done).length : 0)}
                  </b>
                </div>
              ))}
            </div>
          </Link>
          {!owner || !view ? (
            <p className="text-xs text-muted-foreground">
              Chỉ tính các mục trong phạm vi được xem.
            </p>
          ) : null}
          {onLeave && remaining > 0 && (
            <p className="rounded-lg bg-sky-50 px-2.5 py-2 text-xs font-medium text-sky-900">
              Đang nghỉ phép · Xem việc cần người hỗ trợ
            </p>
          )}
          {held > 0 && (
            <Link
              to={heldPageLink(id)}
              className="flex min-h-11 items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900"
            >
              <PauseCircle size={18} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <b className="block text-[13px]">{held} việc đang hoãn vì nghỉ phép</b>
                <span className="block text-xs">Chờ bạn xử lý hoặc hoãn lại.</span>
              </span>
              <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
            </Link>
          )}
          {(due > 0 ||
            blocked.length > 0 ||
            full.length > 0 ||
            combined.length > 0) && (
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-semibold">
              {due > 0 && (
                <Link
                  to={list}
                  className="flex items-center gap-1 text-red-700"
                >
                  <Clock3 size={14} />
                  {due} quá giờ
                </Link>
              )}
              {blocked.length > 0 && (
                <Link to={list} className="text-amber-800">
                  {blocked.length} đang vướng
                </Link>
              )}
              {full.length > 0 && (
                <Link to={list} className="text-red-700">
                  {full.length} FULL bắt buộc
                  {missed.length ? " · " + missed.length + " quá hạn" : ""}
                </Link>
              )}
              {combined.length > 0 && (
                <Link to={list} className="text-blue-700">
                  {combined.length} ghép FULL
                </Link>
              )}
            </div>
          )}
          {focus.length > 0 && (
            <div className="divide-y divide-slate-100">
              {focus.map((row) => (
                <Link to={list} className={small + " px-0"} key={row.key}>
                  <span className="min-w-0 truncate">{row.title}</span>
                  <span
                    className={
                      "shrink-0 text-xs " +
                      (isOverdue(row, day, minute)
                        ? "text-red-700"
                        : "text-slate-500")
                    }
                  >
                    {row.item?.state === "blocked"
                      ? "Đang vướng"
                      : row.day < day
                        ? "Quá hạn"
                        : row.ticket && !row.ticket.deadline
                          ? labels[row.group]
                          : clockText(Math.floor(row.time))}
                  </span>
                </Link>
              ))}
            </div>
          )}
          {full.length + combined.length + overdueVisits.length > 0 && (
            <details className="group rounded-lg bg-slate-50 px-2.5 text-xs">
              <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1 font-medium text-slate-700">
                <ListChecks size={15} /> Tòa cần chú ý
                <ChevronDown
                  className="ml-auto group-open:rotate-180"
                  size={14}
                />
              </summary>
              {[...full, ...combined].map((v) => (
                <Link key={v.id} to={list} className={small}>
                  <b>{v.full?.name}</b>
                  <span>{v.detail}</span>
                </Link>
              ))}
              {overdueVisits
                .filter(
                  (o) =>
                    ![...full, ...combined].some((v) => v.id === o.building_id),
                )
                .map((o) => (
                  <Link key={o.building_id} className={small} to={list}>
                    {o.building_name}
                    <span>Quá hạn ghé</span>
                  </Link>
                ))}
            </details>
          )}
        </>
      )}
      {member.full_notes?.map((n, i) => (
        <p
          key={i}
          className="break-words rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900"
        >
          <b>
            {n.building} · {n.early ? "Hẹn FULL ngày mai" : "Đã báo vướng FULL"}
          </b>{" "}
          · {n.note}
        </p>
      ))}
      {(member.now || mock) && (
        <Link
          to={"/my-day/nguoi/" + id}
          className="flex flex-wrap items-center gap-1 text-xs text-slate-600"
        >
          {member.now && (
            <span>
              Đang kiểm tra {member.now.building_name} · {member.now.type}
            </span>
          )}
          {mock && (
            <span className="text-red-700">
              <AlertTriangle className="inline" size={14} /> {mock}
            </span>
          )}
          <ChevronRight size={14} />
        </Link>
      )}
      {workload && <p className="rounded-lg bg-teal-50 p-2 text-sm text-teal-900">
        {timeLeft(workload.minutes,workload)} · {workload.done} xong · {workload.delayed} dời · {workload.gap} phút trống
        {workload.previous && <span className="block">Hôm qua bỏ dở {workload.previous.abandoned}/{workload.previous.jobs}</span>}
      </p>}
      <div className="mt-auto flex gap-1.5">
        <Link
          className={action + " flex-1 bg-primary text-primary-foreground"}
          to={list}
        >
          Xem việc
        </Link>
        {owner && (quickAssign ? <>
          <button type="button" className={action + " flex-1 border border-emerald-200 bg-emerald-50 text-emerald-800"} onClick={() => setAssign(true)}>
            <Plus size={15} /> Giao việc
          </button>
          {assign && <AssignJobSheet workload={workload} person={id} name={name} day={day} onClose={() => setAssign(false)} />}
        </> :
          <Link
            className={
              action +
              " flex-1 border border-emerald-200 bg-emerald-50 text-emerald-800"
            }
            to={list + "&them=1"}
          >
            <Plus size={15} /> Giao việc
          </Link>
        )}
        <Link
          className={action + " border bg-white"}
          to={journeyLink(id, day)}
          aria-label={"Xem hành trình " + name}
        >
          <Route size={16} />
          <span className="hidden min-[375px]:inline">Hành trình</span>
        </Link>
      </div>
    </Card>
  );
}

export default function TeamDayPage() {
  const query = useStaffDayTeam();
  const switches = useWorkSwitches();
  const { data: user } = useAuth();
  const viewer = useStaffViewer();
  // Cùng khoá truy vấn với khối «Cần bạn xem» ⇒ một lần gọi.
  const review = useOwnerReviewQueue(viewer.isOwner);
  const heldBy = new Map<string, number>();
  for (const job of review.data?.held_jobs ?? []) {
    if (job.held_reason === "LEAVE" && job.assignee_id)
      heldBy.set(job.assignee_id, (heldBy.get(job.assignee_id) ?? 0) + 1);
  }
  // Bảng người phụ trách chỉ tải khi chủ mở mục.
  const [dutiesOpen, setDutiesOpen] = useState(false);
  const data = query.data;
  const day = data?.date ?? vnDateOf();
  const { selectedOrganizationId: org } = useOrganization();
  const load = useQuery({
    queryKey: ["work-book", org, user?.id, user?.id, day],
    enabled: !!org && !!user?.id && viewer.isOwner && day === vnDateOf(),
    retry: false,
    staleTime: 60000,
    refetchInterval: 60000,
    queryFn: async () => workBook.parse(await workRPC("work_book_v1", {p_org:org,p_day:day,p_user:user?.id})),
  });
  return (
    <div className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-[1080px] space-y-3 px-3 pb-20 pt-3 sm:px-4 sm:pt-5">
        <StaffHeader
          backTo="/my-day"
          backLabel="Về việc của tôi"
          title="Cả đội"
          sub={dayTitle(day) + "/" + day.slice(0, 4)}
          right={
            <Link
              to="/my-day/bao-cao"
              aria-label="Báo cáo KPI"
              className={action + " border bg-white text-primary"}
            >
              <BarChart3 size={17} /> KPI
            </Link>
          }
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            {viewer.canView && <TeamPersonPicker active="team" members={data?.members} />}
          </div>
          {viewer.isOwner && (
            <Link
              className={
                action + " border bg-white text-emerald-800 max-sm:w-full"
              }
              to={workLink(undefined, undefined, true)}
            >
              <ArrowLeftRight size={16} /> Giao nhận việc và xem kết quả
            </Link>
          )}
        </div>
        <OwnerReviewCard isOwner={viewer.isOwner} />
        <LeaveApprovalCard />
        <QueryRegion
          label="việc của cả đội"
          skeleton="list"
          rows={4}
          queries={[query]}
        >
          {!data?.members.length && (
            <p className="rounded-xl border bg-white p-4 text-sm">
              Chưa có quản lý trong danh sách hôm nay.
            </p>
          )}
          {viewer.isOwner && <Link className="block rounded-xl bg-teal-800 p-3 text-center font-semibold text-white" to="/my-day/so-ngay">Điểm ngày, giải trình và cài đặt việc →</Link>}
          <div className="grid gap-3 md:grid-cols-2">
            {user &&
              data?.members.map((m) => (
                <MemberCard
                  key={m.user.id}
                  member={m}
                  workload={load.data?.people.find(x => x.id === m.user.id)?.load}
                  day={day}
                  me={user.id}
                  owner={viewer.isOwner}
                  quickAssign={switches.postpone && day === vnDateOf()}
                  overdue={data.overdue_buildings}
                  held={heldBy.get(m.user.id) ?? 0}
                />
              ))}
          </div>
          <details className="group rounded-xl border bg-white px-3.5 text-sm">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-slate-700">
              <Settings2 size={16} /> Theo dõi hoạt động và cài đặt
              <ChevronDown
                size={15}
                className="ml-auto group-open:rotate-180"
              />
            </summary>
            <div className="grid gap-1 pb-2 sm:grid-cols-2">
              {data?.members.map((m) => (
                <Link
                  className={small}
                  key={m.user.id}
                  to={"/my-day/nguoi/" + m.user.id}
                >
                  {m.user.name} · Hoạt động hiện tại
                  <ChevronRight size={15} />
                </Link>
              ))}
              <Link className={small} to="/my-day/diem-danh/cai-dat">
                Cài đặt điểm danh tự động
                <Settings2 size={15} />
              </Link>
              <Link className={small} to="/my-day/cuoc-goi">
                Nhật ký cuộc gọi
                <PhoneCall size={15} />
              </Link>
            </div>
          </details>
        </QueryRegion>
        {viewer.isOwner && (
          <details
            className="group rounded-xl border bg-white px-3.5 text-sm"
            onToggle={(e) => setDutiesOpen(e.currentTarget.open)}
          >
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-slate-700">
              <Building2 size={16} /> Người phụ trách và bên vệ sinh theo toà
              <ChevronDown
                size={15}
                className="ml-auto group-open:rotate-180"
              />
            </summary>
            {dutiesOpen && (
              <div className="pb-3">
                <BuildingDutiesPanel />
              </div>
            )}
          </details>
        )}
      </div>
    </div>
  );
}
