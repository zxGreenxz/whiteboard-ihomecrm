import WorkAIEntry from "@/components/my-day/WorkAIEntry";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { PageSkeleton } from "@/components/loading/PageSkeleton";
import { useAuth } from "@/hooks/useAuth";
import { useOrganization } from "@/contexts/OrganizationContext";
import {
  useStaffDayRoute,
  useStaffDayTeam,
} from "@/hooks/staff-day/useStaffDay";
import { TeamPersonPicker } from "@/components/staff-day/PersonPicker";
import { LeaveApprovalCard } from "@/components/staff-day/LeaveApprovalCard";
import DayBoard from "@/components/my-day/DayBoard";
import { dayBadge, vnDateOf } from "@/lib/staffDay";
import { selectedWorkDate, workVisits } from "@/lib/teamWork";

export default function SupervisorDay({
  archive,
  owner,
}: {
  archive: boolean;
  owner: boolean;
}) {
  const [params] = useSearchParams();
  const { data: user } = useAuth();
  const { selectedOrganizationId: org, isLoading: orgLoading } = useOrganization();
  const team = useStaffDayTeam(undefined, !!org && !archive, true);
  const today = vnDateOf();
  const date = selectedWorkDate(params.get("ngay"), today);
  const candidate = params.get("ke-hoach");
  const other = candidate && candidate !== user?.id;
  const member = other
    ? team.data?.members.find((m) => m.user.id === candidate)
    : undefined;
  const current = member && date === today;
  const route = useStaffDayRoute(current ? member.user.id : undefined, !archive);
  const visits = workVisits(
    current ? (route.data?.items ?? []) : [],
    member?.rest_day ?? new Date(today + "T12:00Z").getUTCDay() === 0,
  );
  const picker = (
    <TeamPersonPicker
      members={team.data?.members}
      active={member?.user.id ?? "me"}
      day={date === today ? undefined : date}
    />
  );
  const leave =
    current &&
    (member.day.status === "leave_approved" ||
      member.day.status === "pending_leave");
  // Công ty nằm trong key của DayBoard: mở bảng lúc chưa biết công ty thì lát sau cả bảng dựng lại, menu vừa mở đóng theo.
  if (!org && orgLoading && !archive) return <PageSkeleton label="công việc" />;
  return (
    <div hidden={archive} className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-[1080px] px-3 pb-20 pt-3 sm:px-4 sm:pt-5">
          <WorkAIEntry />
        {other && !member ? (
          <div className="space-y-3 text-sm">
            {picker}
            {!org ? (
              "Chọn công ty để xem công việc."
            ) : team.isPending ? (
              "Đang mở công việc…"
            ) : team.isError ? (
              <button onClick={() => void team.refetch()}>
                Chưa tải được danh sách quản lý. Thử lại
              </button>
            ) : (
              <p>Người này không thuộc danh sách quản lý bạn được xem.</p>
            )}
          </div>
        ) : (
          user && (
            <DayBoard
              key={[org, user.id, member?.user.id, owner].join("/")}
              me={user.id}
              myName={
                typeof user.user_metadata?.full_name === "string"
                  ? user.user_metadata.full_name
                  : undefined
              }
              supervisor={{
                owner,
                person: member?.user,
                loadingVisits: !!current && !route.isSuccess,
              }}
              visits={visits.map((v) => ({
                ...v,
                history: <p className="pt-2">{v.reason || v.detail}</p>,
                note: member?.full_notes?.find(
                  (n) => n.building === v.full?.name,
                )?.note,
              }))}
              onJobChange={() => {
                void team.refetch();
                if (current) void route.refetch();
              }}
              header={
                <Link
                  to={member ? "/my-day/team" : "/"}
                  aria-label={member ? "Về cả đội" : "Trang chủ"}
                  className="grid size-9 shrink-0 place-items-center"
                >
                  <ArrowLeft size={19} />
                </Link>
              }
              account={null}
              attendance={null}
              route={null}
              notice={
                <>
                  {picker}
                  {leave && (
                    <p className="text-xs font-semibold text-blue-700">
                      {member.user.name} · {dayBadge(member.day).label}
                    </p>
                  )}
                  {!member && <LeaveApprovalCard />}
                  {current && route.isError && (
                    <button
                      className="text-xs text-amber-800"
                      onClick={() => void route.refetch()}
                    >
                      Chưa tải được lịch kiểm tra tòa. Thử lại
                    </button>
                  )}
                </>
              }
            />
          )
        )}
      </div>
    </div>
  );
}
